'use strict';
// Emerald Hosting — runner. Executes user bots as unprivileged, resource-limited processes.
// Never exposed to browsers: every endpoint except /health needs an HMAC signature from the panel.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const express = require('express');
const http = require('http');
const { signedFetch, verifySigned, validEnvKey, validPath, validStart, sig, SKEW_MS } = require('./lib/common');

const PORT = Number(process.env.RUNNER_PORT) || 10001;
const NODE_ID = process.env.NODE_ID || 'main'; // 'main' = the service that also runs the panel; workers are w1, w2, ...
const HOST = process.env.RUNNER_HOST || '127.0.0.1'; // workers listen publicly (every request is signed)
const NODE_URL = process.env.NODE_URL || '';
const PANEL_URL = process.env.PANEL_URL || '';
const SECRET = process.env.RUNNER_SECRET || '';
const BASE = process.env.BOTS_DIR || '/var/hosting';
// Marker of the runner code; raise it with every change to the runner so the admin map shows which servers run the newest one.
const BUILD = 'r16';
const MAX_BOTS = Number(process.env.MAX_BOTS) || 2;
const MEM_MB = Number(process.env.BOT_MEM_MB) || 128;
const HARD_MEM_MB = Number(process.env.BOT_HARD_MEM_MB) || 200; // above this a bot is stopped at once and locked until its files change
const OVER_GRACE_MS = 10000; // above MEM_MB for this long: stopped
const INSTALL_MEM_MB = Number(process.env.INSTALL_MEM_MB) || 250;
// Capacity is decided by real memory, not by a fixed number: MAX_BOTS is only the ceiling (number of sandbox slots).
const RESERVE_MB = Number(process.env.RESERVE_MB) || 70;           // always keep this much free for the panel, the runner and spikes
const INSTALL_NEED_MB = Number(process.env.INSTALL_NEED_MB) || 170; // free memory needed to start a bot (npm install peaks here)
const DEFAULT_BOT_MB = Number(process.env.DEFAULT_BOT_MB) || 80;    // guess for a bot that has not run yet; replaced by what it really used
const TOTAL_MB_ENV = Number(process.env.TOTAL_MEM_MB) || 0;
const DISK_MB = Number(process.env.BOT_DISK_MB) || 150;
// Per-account quotas set by the admin arrive with the signed desired list; they are re-validated here, so a bad value can never
// raise a limit beyond what this machine allows.
const MAX_Q_MEM = Math.max(MEM_MB, Number(process.env.QUOTA_MAX_MEM_MB) || 400), MAX_Q_DISK = Math.max(DISK_MB, Number(process.env.QUOTA_MAX_DISK_MB) || 2000);
const clampInt = (v, lo, hi, dflt) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
const memOf = (b) => (b && b.mem) || MEM_MB;
const hardOf = (b) => memOf(b) + (HARD_MEM_MB - MEM_MB);
const diskOf = (b) => (b && b.disk) || DISK_MB;
// d = the bot's entry from the panel: d.mem is the memory the owner gave this bot, d.quota.disk the account's disk limit
function applyQuota(b, d) { d = d && typeof d === 'object' ? d : {}; const q = d.quota && typeof d.quota === 'object' ? d.quota : {}; b.mem = clampInt(d.mem, 64, MAX_Q_MEM, 300); b.disk = clampInt(q.disk, DISK_MB, MAX_Q_DISK, DISK_MB); }
const CPU_LIMIT = Number(process.env.BOT_CPU) || 0.8;   // average share of one core, sustained
const UID_BASE = Number(process.env.UID_BASE) || 20000;
const INSTALL_TIMEOUT_MS = 180000;
const TICK = 5000;
const GUARD_NODE = path.join(__dirname, 'lib', 'guard-node.js');
const GUARD_PY = path.join(__dirname, 'lib', 'guard-py');

const log = (...a) => console.log('[runner]', ...a);
const WEB_PORT_BASE = Number(process.env.WEB_PORT_BASE) || 21000;
const slots = Array.from({ length: MAX_BOTS }, (_, i) => ({ uid: UID_BASE + i, id: null, dir: path.join(BASE, 'slot' + i) }));
const bots = new Map(); // id -> bot
let isolated = false;

// ---------- isolation self-test: fail closed ----------
function selfTest() {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return process.env.ALLOW_UNISOLATED === '1';
  const t = spawnSync('id', ['-u'], { uid: UID_BASE, gid: UID_BASE, encoding: 'utf8' });
  return t.status === 0 && t.stdout.trim() === String(UID_BASE);
}
function prepareDirs() {
  fs.mkdirSync(BASE, { recursive: true });
  if (process.getuid && process.getuid() === 0) fs.chmodSync(BASE, 0o711);
  for (const s of slots) { fs.mkdirSync(s.dir, { recursive: true }); chownTree(s.dir, s.uid); try { fs.chmodSync(s.dir, 0o700); } catch {} }
}
function chownTree(p, uid) {
  if (!(process.getuid && process.getuid() === 0)) return;
  try { const st = fs.lstatSync(p); if (st.isFile() && st.nlink > 1) { fs.rmSync(p, { force: true }); return; } /* a hard link could point at a platform file: drop it, never re-own it */ fs.lchownSync(p, uid, uid); if (st.isDirectory()) for (const f of fs.readdirSync(p)) chownTree(path.join(p, f), uid); } catch {}
}
function rmContents(dir) { for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true }); }

// ---------- /proc helpers ----------
function procs() {
  const out = [];
  let names; try { names = fs.readdirSync('/proc'); } catch { return out; }
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const st = fs.readFileSync(`/proc/${n}/status`, 'utf8');
      const uid = Number(/^Uid:\s+(\d+)/m.exec(st)[1]);
      const rss = Number((/^VmRSS:\s+(\d+)/m.exec(st) || [0, 0])[1]) / 1024;
      const stat = fs.readFileSync(`/proc/${n}/stat`, 'utf8');
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      out.push({ pid: Number(n), uid, rss, ticks: Number(f[11]) + Number(f[12]) });
    } catch {}
  }
  return out;
}
const seenMb = new Map(); // bot id -> highest memory it used so far (learned, kept in RAM only)
function totalMb() {
  if (TOTAL_MB_ENV) return TOTAL_MB_ENV;
  try { const m = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim(); if (m !== 'max') return Math.round(Number(m) / 1048576); } catch {}
  return 512;
}
// How much memory is really free for bots right now, counting what starting bots will still grow into.
function memBudget() {
  const all = procs();
  const lo = UID_BASE, hi = UID_BASE + MAX_BOTS;
  let base = 0; const used = new Map();
  for (const p of all) {
    if (p.uid >= lo && p.uid < hi) { used.set(p.uid, (used.get(p.uid) || 0) + p.rss); continue; }
    // platform processes: PSS splits shared pages fairly, RSS would count the shared Node libraries once per process
    let mb = p.rss;
    try { const m = /^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p.pid}/smaps_rollup`, 'utf8')); if (m) mb = Number(m[1]) / 1024; } catch {}
    base += mb;
  }
  let committed = 0, installing = 0, running = 0;
  for (const b of bots.values()) {
    if (!b.slot || !b.slot.id) continue;
    const now = used.get(b.slot.uid) || 0;
    if (b.phase === 'install' || (b.phase === 'idle' && !b.child)) { installing++; committed += Math.max(now, INSTALL_NEED_MB); }
    else { running++; committed += Math.max(now, Math.min(memOf(b), seenMb.get(b.id) || DEFAULT_BOT_MB)); }
  }
  const total = totalMb();
  const free = total - RESERVE_MB - base - committed;
  return { total, base: Math.round(base), committed: Math.round(committed), free: Math.round(free), installing, running };
}
function killUid(uid, errs) {
  let denied = false;
  for (const p of procs()) if (p.uid === uid) { try { process.kill(p.pid, 'SIGKILL'); } catch (e) { if (e.code === 'EPERM') denied = true; else if (e.code !== 'ESRCH' && errs) errs.push('uid:' + e.code); } }
  // Some hosts (Render) take CAP_KILL away from root. A process may always signal its own uid, so a short helper that runs
  // as the bot's uid ends every process of that uid ("kill -9 -1" from a non-root user only reaches its own processes).
  if (denied && uid >= UID_BASE) { try { spawnSync('/bin/bash', ['-c', 'kill -9 -1'], { uid, gid: uid, timeout: 3000, stdio: 'ignore' }); } catch (e) { if (errs) errs.push('helper:' + (e.code || e.message)); } }
}
function dirSizeMb(dir) {
  let total = 0;
  (function walk(d) { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { try { total += fs.lstatSync(p).size; } catch {} } } })(dir);
  return total / 1048576;
}

// ---------- logging (bounded ring buffer, rate limited) ----------
function addLog(b, stream, text) {
  const now = Date.now();
  if (now - b.rate.t > 1000) { if (b.rate.dropped) pushLog(b, 'sys', `(${b.rate.dropped} log lines dropped: too much output)`); b.rate = { t: now, n: 0, dropped: 0 }; }
  for (const line of String(text).split(/\r?\n/)) {
    if (!line) continue;
    if (++b.rate.n > 150) { b.rate.dropped++; continue; }
    pushLog(b, stream, line.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 400));
  }
}
function pushLog(b, s, m) { b.seq++; b.logs.push({ n: b.seq, t: Date.now(), s, m }); if (b.logs.length > 400) b.logs.shift(); }

// ---------- panel communication ----------
const panel = (method, p, body) => signedFetch(PANEL_URL, SECRET, method, p, body, 15000, { 'x-node': NODE_ID });
async function report(b, status, lastExit) {
  if (b.stopping && status !== 'stopped') return; // a stop request wins over late status updates
  b.state = status; b.pending = { status, lastExit: lastExit || null }; // kept until the panel confirms; resent by the watchdog if it did not arrive
  for (let i = 0; i < 2; i++) { try { await panel('POST', '/internal/status', { id: b.id, status, last_exit: lastExit || null, restarts: b.restarts }); if (b.pending && b.pending.status === status) b.pending = null; return; } catch {} }
}
async function resendReports() {
  for (const b of [...bots.values()]) {
    if (!b.pending) continue;
    const p = b.pending;
    try { await panel('POST', '/internal/status', { id: b.id, status: p.status, last_exit: p.lastExit, restarts: b.restarts }); if (b.pending === p) b.pending = null; } catch {}
  }
}

// ---------- process execution ----------
function baseEnv(b, install) {
  const home = path.join(b.slot.dir, 'home');
  const env = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, TMPDIR: path.join(b.slot.dir, 'tmp'), LANG: 'C.UTF-8', NODE_ENV: 'production', npm_config_cache: path.join(b.slot.dir, '.npm'), npm_config_update_notifier: 'false', npm_config_fund: 'false', PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: path.join(b.slot.dir, 'app', '.libs') };
  if (b.runtime === 'node') env.NODE_OPTIONS = `--max-old-space-size=${Math.max(48, Math.floor((install ? INSTALL_MEM_MB : memOf(b)) * 0.7))} --max-semi-space-size=2`;
  for (const [k, v] of Object.entries(b.env || {})) if (validEnvKey(k) && typeof v === 'string') env[k] = v;
  if (!install) { env.NODE_OPTIONS = (env.NODE_OPTIONS ? env.NODE_OPTIONS + ' ' : '') + `--require=${GUARD_NODE}`; env.PYTHONPATH = GUARD_PY + ':' + env.PYTHONPATH; }
  if (!install) for (const k of ['EMERALD_SECRET', 'EMERALD_BASE']) if (b.platform && typeof b.platform[k] === 'string') env[k] = b.platform[k];
  if (!install) env.PORT = String(WEB_PORT_BASE + slots.indexOf(b.slot));
  return env;
}
function run(b, cmd, args, install) {
  const app = path.join(b.slot.dir, 'app');
  const wrapper = 'ulimit -c 0 && ulimit -f 200000 && ulimit -n 512 && ulimit -u 256 && exec "$@" || { echo "sandbox limits could not be applied" >&2; exit 126; }';
  const opts = { cwd: app, env: baseEnv(b, install), detached: true, stdio: [install ? 'ignore' : 'pipe', 'pipe', 'pipe'] };
  if (process.getuid && process.getuid() === 0) { opts.uid = b.slot.uid; opts.gid = b.slot.uid; }
  const child = spawn('/bin/bash', ['-c', wrapper, 'bash', cmd, ...args], opts);
  if (child.stdin) child.stdin.on('error', () => {});
  child.stdout.on('data', (d) => addLog(b, 'out', d.toString('utf8')));
  child.stderr.on('data', (d) => addLog(b, 'err', d.toString('utf8')));
  child.on('error', (e) => addLog(b, 'sys', 'Failed to start process: ' + e.message));
  return child;
}
function killBot(b, reason) {
  if (reason && !b.killReason) b.killReason = reason;
  const errs = [];
  try { if (b.child && b.child.pid) process.kill(-b.child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') errs.push('group:' + e.code); }
  try { if (b.child && b.child.pid) process.kill(b.child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') errs.push('pid:' + e.code); }
  killUid(b.slot.uid, errs);
  if (errs.some((x) => x.startsWith('helper') || x.startsWith('uid')) && !b.killErrLogged) { b.killErrLogged = true; pushLog(b, 'sys', 'kill problem: ' + errs.join(',')); }
}
async function waitGone(b) { for (let i = 0; i < 20; i++) { if (!procs().some((p) => p.uid === b.slot.uid)) return; killUid(b.slot.uid); await new Promise((r) => setTimeout(r, 100)); } }

async function writeFiles(b, files) {
  const dir = b.slot.dir, app = path.join(dir, 'app');
  killUid(b.slot.uid);
  await waitGone(b);
  // this runs as root inside a folder the bot's user can write to: nothing of the bot may still be alive, or it could plant a
  // symlink between the cleanup and the writes below and make root write outside of the folder
  if (procs().some((p) => p.uid === b.slot.uid)) throw new Error('The previous process of this bot could not be stopped.');
  rmContents(dir);
  for (const sub of ['app', 'home', 'tmp']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  for (const f of files) {
    if (!validPath(f.path) || typeof f.content !== 'string') continue;
    const p = path.join(app, f.path);
    if (!p.startsWith(app + path.sep)) continue;
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const fd = fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
    try { fs.writeSync(fd, f.content); } finally { fs.closeSync(fd); }
  }
  chownTree(dir, b.slot.uid);
  try { fs.chmodSync(dir, 0o700); } catch {}
}

// "npm start" and "npm run x" would need a shell (npm runs scripts through "sh -c"), and bots may not start shells. So the runner reads the
// script from package.json itself and starts the program directly when it is a plain "node file [options]" command.
function resolveCmd(b, runtime, startCmd) {
  const parts = startCmd.trim().split(/\s+/);
  if (runtime === 'python' && parts[0] === 'python') parts[0] = 'python3';
  if (runtime === 'node' && parts[0] === 'npm') {
    const name = parts[1] === 'run' ? parts[2] : 'start';
    let script = null;
    try { const pkg = JSON.parse(fs.readFileSync(path.join(b.slot.dir, 'app', 'package.json'), 'utf8')); if (pkg && pkg.scripts && typeof pkg.scripts[name] === 'string') script = pkg.scripts[name].trim(); } catch {}
    if (script === null && name === 'start' && fs.existsSync(path.join(b.slot.dir, 'app', 'server.js'))) script = 'node server.js';
    if (script === null) return { error: `package.json has no "${name}" script. Add one like "${name}": "node index.js", or change the start command to "node index.js".` };
    const t = script.split(/\s+/);
    const safe = /^(node|nodejs)$/.test(t[0]) && t.length >= 2 && t.length <= 12 && t.slice(1).every((x) => /^[A-Za-z0-9_./:=@+-]{1,120}$/.test(x) && !x.startsWith('/') && !x.includes('..'));
    if (!safe) return { error: `The "${name}" script in package.json ("${script.slice(0, 80)}") is not a plain "node <file>" command. Shell features are not available here. Use a script like "node index.js", or set the start command to "node index.js".` };
    return { cmd: 'node', args: t.slice(1) };
  }
  return { cmd: parts[0], args: parts.slice(1) };
}

async function install(b) {
  const app = path.join(b.slot.dir, 'app');
  let job = null;
  if (b.runtime === 'node' && fs.existsSync(path.join(app, 'package.json'))) job = ['npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-progress', '--loglevel=error']];
  if (b.runtime === 'python' && fs.existsSync(path.join(app, 'requirements.txt'))) job = ['python3', ['-m', 'pip', 'install', '--no-cache-dir', '--disable-pip-version-check', '--break-system-packages', '--only-binary=:all:', '--target', path.join(app, '.libs'), '-r', 'requirements.txt']];
  if (!job) return true;
  addLog(b, 'sys', 'Installing dependencies…');
  b.phase = 'install';
  const child = run(b, job[0], job[1], true);
  b.child = child;
  const timer = setTimeout(() => killBot(b, 'Install timed out after 3 minutes'), INSTALL_TIMEOUT_MS);
  const code = await new Promise((res) => child.on('close', (c) => res(c)));
  clearTimeout(timer);
  b.child = null;
  await waitGone(b);
  if (b.stopping) return false;
  if (code !== 0) { addLog(b, 'sys', `Install failed (exit ${code}${b.killReason ? ', ' + b.killReason : ''}).`); return false; }
  addLog(b, 'sys', 'Dependencies installed.');
  return true;
}

function allocSlot() { return slots.find((s) => !s.id); }

async function launch(b) {
  b.stopping = false; b.killReason = null; b.cpuHigh = 0; b.overSince = 0; b.lockIt = false; b.strike = false; b.launching = true;
  await report(b, 'installing');
  if (b.stopping) return release(b);
  const bundle = await panel('GET', `/internal/bundle/${b.id}`).catch(() => null);
  if (!bundle || b.stopping) { release(b); return; }
  b.autoRestart = bundle.auto_restart !== false; b.rev = bundle.rev; b.runtime = bundle.runtime; b.env = bundle.env; b.platform = bundle.platform || {}; b.slug = bundle.slug;
  if (!validStart(bundle.runtime, bundle.start_cmd)) { addLog(b, 'sys', 'Start command rejected.'); await report(b, 'error', 'Invalid start command'); release(b); return; }
  await writeFiles(b, bundle.files);
  if (b.stopping) return release(b);
  b.logs = []; b.seq = b.seq || 0;
  pushLog(b, 'sys', `Deploying revision ${b.rev}…`);
  if (!(await install(b))) { if (!b.stopping) { await report(b, 'error', b.killReason || 'Dependency install failed'); } release(b); return; }
  if (b.stopping) return release(b);
  await startProcess(b, bundle.start_cmd);
}

async function startProcess(b, startCmd) {
  if (b.stopping) return release(b);
  b.startCmd = startCmd;
  const rc = resolveCmd(b, b.runtime, startCmd);
  if (rc.error) { pushLog(b, 'sys', rc.error); b.launching = false; await report(b, 'error', rc.error.slice(0, 280)); return release(b); }
  const { cmd, args } = rc;
  b.phase = 'run';
  await report(b, 'starting');
  if (b.stopping) return release(b);
  pushLog(b, 'sys', `Starting: ${startCmd}`);
  const child = run(b, cmd, args, false);
  b.child = child; b.startedAt = Date.now(); b.launching = false;
  const confirm = setTimeout(() => { if (b.child === child && !b.stopping) report(b, 'running'); }, 6000);
  child.on('close', async (code, signal) => {
    clearTimeout(confirm);
    if (b.child !== child) return;
    b.child = null;
    await waitGone(b);
    if (b.stopping) return release(b);
    const why = b.killReason || (signal ? `signal ${signal}` : `exit code ${code}`);
    pushLog(b, 'sys', `Process stopped (${why}).`);
    const now = Date.now();
    b.crashes = b.crashes.filter((t) => now - t < 600000); b.crashes.push(now);
    if (b.killReason || b.crashes.length > 5 || b.autoRestart === false) {
      b.restarts = b.crashes.length;
      pushLog(b, 'sys', b.killReason ? `Stopped by the platform: ${b.killReason}.` : b.autoRestart === false ? 'Auto-restart is off, so the bot stays stopped. Press Start to run it again.' : 'Crashed too many times. Fix the problem and press Start.');
      if (b.lockIt) { try { await panel('POST', '/internal/lock', { id: b.id, reason: String(b.killReason || '').slice(0, 200), strike: !!b.strike }); } catch {} }
      await report(b, 'crashed', b.killReason || `Crashed repeatedly (${why})`);
      return release(b);
    }
    b.restarts = b.crashes.length;
    const wait = Math.min(5000 * 2 ** (b.crashes.length - 1), 120000);
    pushLog(b, 'sys', `Restarting in ${Math.round(wait / 1000)} s…`);
    await report(b, 'starting', `Exited (${why}), restarting`);
    b.timer = setTimeout(() => { b.timer = null; startProcess(b, startCmd); }, wait);
  });
}

function release(b) {
  if (b.timer) clearTimeout(b.timer);
  if (b.released) return; // a bot is released exactly once, a late second call must not free someone else's slot
  b.released = true;
  if (b.slot && b.slot.id === b.id) b.slot.id = null;
  b.child = null; b.phase = 'idle';
  if (b.state !== 'queued' && bots.get(b.id) === b) bots.delete(b.id);
  if (b.stopping) report(b, 'stopped').catch(() => {}); // tell the panel the bot is really off
}

async function stopBot(id) {
  const b = bots.get(id);
  if (!b) return;
  b.stopping = true;
  if (b.timer) { clearTimeout(b.timer); b.timer = null; }
  if (b.state === 'queued') { bots.delete(id); report(b, 'stopped').catch(() => {}); return; }
  killBot(b);
  if (!b.child && !b.launching) { await waitGone(b); release(b); } // a bot that is still launching releases itself at its next checkpoint
}

// ---------- reconcile with the panel (desired state lives in the database) ----------
let reconciling = false;
async function reconcile() {
  if (reconciling || !isolated) return;
  reconciling = true;
  try {
    const desired = await panel('GET', '/internal/desired');
    const want = new Map(desired.map((d) => [d.id, d]));
    for (const sl of slots) if (sl.id) { const o = bots.get(sl.id); if (!o || o.slot !== sl) sl.id = null; } // free slots that no live bot owns
    await resendReports();
    for (const id of [...bots.keys()]) if (!want.has(id)) await stopBot(id);
    for (const d of desired) {
      let b = bots.get(d.id);
      if (b) applyQuota(b, d);
      if (b && b.rev !== undefined && b.rev !== d.rev && b.slot.id === d.id && b.state !== 'queued') { log(`rev changed for ${d.id}: ${b.rev} -> ${d.rev}, restarting`); await stopBot(d.id); await new Promise((r) => setTimeout(r, 300)); b = null; }
      if (b && b.state !== 'queued') continue;
      const slot = allocSlot();
      const mb = memBudget();
      const dq = { mem: clampInt(d.mem, 64, MAX_Q_MEM, 300) };
      const need = Math.max(Math.min(dq.mem, seenMb.get(d.id) || DEFAULT_BOT_MB), INSTALL_NEED_MB);
      const fits = mb.free >= need && mb.installing === 0;
      if (!slot || !fits) {
        if (!b) {
          b = newBot(d.id, null); b.state = 'queued'; applyQuota(b, d); bots.set(d.id, b);
          pushLog(b, 'sys', !slot ? 'Waiting for a free slot on the platform…' : 'Waiting for free memory on the platform. Your bot starts by itself as soon as another bot stops or needs less memory.');
          await report(b, 'queued');
        }
        continue;
      }
      if (!b) { b = newBot(d.id, slot); bots.set(d.id, b); } else b.slot = slot;
      applyQuota(b, d);
      slot.id = d.id;
      launch(b).catch((e) => { log('launch error', e.message); release(b); });
    }
  } catch (e) { log('reconcile skipped:', e.message); }
  reconciling = false;
}
function newBot(id, slot) { return { id, slot, state: 'starting', logs: [], seq: 0, rate: { t: 0, n: 0, dropped: 0 }, crashes: [], restarts: 0, startedAt: 0, stats: { rss: 0, cpu: 0 }, cpuHist: [], cpuHigh: 0, phase: 'idle' }; }

// ---------- outside view of every bot's sockets (cannot be bypassed from inside the bot) ----------
const NET_BAD_PORTS = new Set([22, 23, 25, 465, 587, 2525, 6666, 6667, 6697, 3333, 4444, 5555, 7777, 14433, 14444, 45700]);
function hexIp(h) {
  if (h.length === 8) { const b = Buffer.from(h, 'hex'); return [b[3], b[2], b[1], b[0]]; }
  const w = []; for (let i = 0; i < 4; i++) { const b = Buffer.from(h.slice(i * 8, i * 8 + 8), 'hex'); w.push(b[3], b[2], b[1], b[0]); }
  if (w.slice(0, 10).every((x) => x === 0) && w[10] === 255 && w[11] === 255) return w.slice(12); // ::ffff:a.b.c.d
  return w; // 16 bytes
}
function netBlocked(a) {
  if (a.length === 4) return a[0] === 0 || a[0] === 10 || a[0] === 127 || (a[0] === 100 && a[1] >= 64 && a[1] <= 127) || (a[0] === 169 && a[1] === 254) || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168) || a[0] >= 224;
  const loop = a.slice(0, 15).every((x) => x === 0) && (a[15] === 1 || a[15] === 0);
  return loop || (a[0] & 0xfe) === 0xfc || (a[0] === 0xfe && (a[1] & 0xc0) === 0x80) || a[0] === 0xff;
}
const netIsLoop = (a) => (a.length === 4 && a[0] === 127) || (a.length === 16 && a.slice(0, 15).every((x) => x === 0) && a[15] === 1);
function scanNet(lo, hi, ownPortOf) {
  const out = new Map();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let t; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const lines = t.split('\n'); lines.shift();
    for (const ln of lines) {
      const c = ln.trim().split(/\s+/); if (c.length < 8) continue;
      const uid = Number(c[7]); if (!(uid >= lo && uid <= hi)) continue;
      const st = c[3]; if (st === '0A' || st === '06') continue; // listening, time-wait
      const [lip, lport] = c[1].split(':'), [rip, rport] = c[2].split(':');
      const lp = parseInt(lport, 16), rp = parseInt(rport, 16), own = ownPortOf(uid);
      let e = out.get(uid); if (!e) { e = { total: 0, syn: 0, bad: null }; out.set(uid, e); }
      if (lp === own) continue; // a visitor connected to the bot's own web port
      e.total++; if (st === '02') e.syn++;
      const ra = hexIp(rip);
      if (rp === 53) continue; // DNS over TCP to the platform resolver
      if (NET_BAD_PORTS.has(rp)) e.bad = e.bad || `connection to port ${rp}`;
      else if (netBlocked(ra) && !(rp === own && netIsLoop(ra))) e.bad = e.bad || 'connection to a private or internal address';
    }
  }
  return out;
}

// ---------- watchdog: memory, CPU, disk ----------
let lastSample = Date.now(), lastTicks = new Map(), diskTick = 0;
function watchdog() {
  const now = Date.now(), dt = (now - lastSample) / 1000; lastSample = now;
  const all = procs(), byUid = new Map();
  for (const p of all) { const e = byUid.get(p.uid) || { rss: 0, ticks: 0 }; e.rss += p.rss; e.ticks += p.ticks; byUid.set(p.uid, e); }
  diskTick++;
  for (const b of bots.values()) {
    if (!b.slot || !b.slot.id || b.stopping) continue;
    const u = byUid.get(b.slot.uid) || { rss: 0, ticks: 0 };
    const prev = lastTicks.get(b.slot.uid) || u.ticks;
    const cpu = Math.max(0, u.ticks - prev) / 100 / dt;
    lastTicks.set(b.slot.uid, u.ticks);
    b.stats = { rss: Math.round(u.rss), cpu: Math.round(cpu * 100) };
    if (b.phase === 'run' && Date.now() - b.startedAt > 45000 && u.rss > (seenMb.get(b.id) || 0)) { seenMb.set(b.id, Math.round(u.rss * 1.1)); if (seenMb.size > 300) seenMb.delete(seenMb.keys().next().value); }
    if (b.phase === 'install') { if (u.rss > INSTALL_MEM_MB) { killBot(b, `Memory limit exceeded while installing (${Math.round(u.rss)} MB of ${INSTALL_MEM_MB} MB)`); continue; } }
    else {
      if (u.rss > hardOf(b)) { b.lockIt = true; killBot(b, `Memory far over the limit (${Math.round(u.rss)} MB, hard limit ${hardOf(b)} MB). The bot is locked until you change its files`); continue; }
      if (u.rss > memOf(b)) {
        if (!b.overSince) { b.overSince = now; pushLog(b, 'sys', `Warning: using ${Math.round(u.rss)} MB, the limit is ${memOf(b)} MB. The bot is stopped if this lasts 10 seconds.`); }
        else if (now - b.overSince >= OVER_GRACE_MS) { killBot(b, `Memory limit exceeded for 10 s (${Math.round(u.rss)} MB of ${memOf(b)} MB)`); continue; }
      } else b.overSince = 0;
    }
    b.cpuHist.push(cpu); if (b.cpuHist.length > 12) b.cpuHist.shift();
    const avg = b.cpuHist.reduce((a, c) => a + c, 0) / b.cpuHist.length;
    b.cpuHigh = b.cpuHist.length >= 12 && avg > CPU_LIMIT ? b.cpuHigh + 1 : 0;
    if (b.cpuHigh >= 24) { killBot(b, 'CPU limit exceeded for 2+ minutes'); continue; }
    if (diskTick % 6 === 0 && dirSizeMb(b.slot.dir) > diskOf(b)) killBot(b, `Disk limit exceeded (${diskOf(b)} MB)`);
  }
  try {
    const nets = scanNet(UID_BASE, UID_BASE + MAX_BOTS - 1, (uid) => WEB_PORT_BASE + (uid - UID_BASE));
    for (const b of bots.values()) {
      if (!b.slot || !b.slot.id || b.stopping || b.phase !== 'run') continue;
      const e = nets.get(b.slot.uid); if (!e) continue;
      if (e.bad) { b.lockIt = true; b.strike = true; killBot(b, `Network policy violated (${e.bad}). The bot is locked until you change its files`); }
      else if (e.syn > 60 || e.total > 400) { b.lockIt = true; b.strike = true; killBot(b, `Too many connections at once (${e.total}, looks like scanning or flooding). The bot is locked until you change its files`); }
    }
  } catch {}
  for (const k of [...lastTicks.keys()]) if (!byUid.has(k)) lastTicks.delete(k);
  // whole-container guard: if memory gets critical, stop the biggest bot
  try {
    const max = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
    if (max !== 'max') { const cur = Number(fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8')); if (cur / Number(max) > 0.93) { const big = [...bots.values()].filter((b) => b.child).sort((a, b) => b.stats.rss - a.stats.rss)[0]; if (big) killBot(big, 'Platform memory pressure'); } }
  } catch {}
}

// ---------- HTTP ----------
const app = express();
app.disable('x-powered-by');
if (NODE_ID !== 'main') { app.set('trust proxy', 1); app.use(require('express-rate-limit')({ windowMs: 60000, limit: 900, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } })); }
// dashboard traffic for bots on this node (streamed, so it must come before the JSON body parser)
const seenWeb = new Map();
app.use('/web/:id', (req, res) => {
  const ts = String(req.headers['x-ts'] || ''), got = String(req.headers['x-sig'] || '');
  if (!SECRET || !/^\d{13}$/.test(ts) || !/^[0-9a-f]{64}$/.test(got) || Math.abs(Date.now() - Number(ts)) > SKEW_MS) return res.status(401).json({ error: 'unauthorized' });
  const want = sig(SECRET, req.method, req.originalUrl, ts, 'stream');
  if (!require('crypto').timingSafeEqual(Buffer.from(want), Buffer.from(got)) || seenWeb.has(got)) return res.status(401).json({ error: 'unauthorized' });
  const now = Date.now(); for (const [k, t] of seenWeb) if (now - t > SKEW_MS * 2) seenWeb.delete(k); seenWeb.set(got, now);
  const b = bots.get(req.params.id);
  if (!b || !b.slot || !b.slot.id || b.state !== 'running') return res.status(502).json({ error: 'not_running' });
  const port = WEB_PORT_BASE + slots.indexOf(b.slot);
  const headers = { ...req.headers, host: `127.0.0.1:${port}` }; delete headers['x-ts']; delete headers['x-sig'];
  const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url || '/', headers, timeout: 25000 }, (ur) => { res.writeHead(ur.statusCode, ur.headers); ur.pipe(res); });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', () => { if (!res.headersSent) res.status(502).json({ error: 'bot_unreachable' }); else res.destroy(); });
  res.on('close', () => up.destroy());
  req.pipe(up);
});
app.use(express.json({ limit: '10kb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.get('/health', (req, res) => res.json({ ok: true }));
app.use(verifySigned(SECRET));
app.post('/nudge', (req, res) => { reconcile(); res.json({ ok: true }); });
function infoPayload() {
  const mb = memBudget(), per = Math.max(DEFAULT_BOT_MB, 1);
  const more = Math.max(0, Math.min(MAX_BOTS - mb.running - mb.installing, mb.free >= INSTALL_NEED_MB ? Math.floor((mb.free - 0) / per) : 0));
  return { node: NODE_ID, isolated, max: MAX_BOTS, running: [...bots.values()].filter((b) => b.child).length, memMb: MEM_MB, nodeVersion: process.version, build: BUILD, totalMb: mb.total, freeMb: Math.max(0, mb.free), moreFit: more, egress };
}
app.get('/info', (req, res) => { res.json(infoPayload()); });
app.get('/bots/:id/logs', (req, res) => {
  const b = bots.get(req.params.id);
  const after = Math.max(0, parseInt(req.query.after, 10) || 0);
  if (!b) return res.json({ lines: [], next: after, state: 'stopped', stats: null });
  const lines = b.logs.filter((l) => l.n > after).slice(-300);
  res.json({ lines, next: b.seq, state: b.state, stats: { rss: b.stats.rss, cpu: b.stats.cpu, uptime: b.child && b.phase === 'run' ? Math.round((Date.now() - b.startedAt) / 1000) : 0, memLimit: memOf(b), diskLimit: diskOf(b) } });
});
app.get('/bots/:id/port', (req, res) => {
  const b = bots.get(req.params.id);
  if (!b || !b.slot || !b.slot.id || b.state !== 'running') return res.json({ port: null, state: b ? b.state : 'stopped' });
  res.json({ port: WEB_PORT_BASE + slots.indexOf(b.slot), state: b.state });
});
app.post('/bots/:id/stdin', (req, res) => {
  const b = bots.get(req.params.id);
  const line = String((req.body || {}).line == null ? '' : (req.body || {}).line).replace(/[\u0000\r]/g, '').slice(0, 500);
  if (!b || !b.child || b.state !== 'running' || !b.child.stdin || b.child.stdin.destroyed) return res.status(409).json({ error: 'The bot is not running.' });
  if (b.child.stdin.writableLength > 8192) return res.status(429).json({ error: 'The bot is not reading its input.' });
  b.child.stdin.write(line + '\n');
  pushLog(b, 'sys', '> ' + line);
  res.json({ ok: true });
});
app.post('/bots/:id/stop', async (req, res) => { await stopBot(req.params.id); res.json({ ok: true }); });
app.use((err, req, res, next) => { res.status(400).json({ error: 'bad_request' }); });

// ---------- outbound firewall for bot users (best effort: needs NET_ADMIN and the iptables tool) ----------
let egress = false;
function applyEgress() {
  const { spawnSync } = require('child_process');
  const ipt = (bin, args) => spawnSync(bin, args, { encoding: 'utf8', timeout: 8000 });
  const lo = UID_BASE, hi = UID_BASE + MAX_BOTS - 1;
  let okAny = false;
  for (const bin of ['iptables', 'ip6tables']) {
    const v6 = bin === 'ip6tables';
    if (ipt(bin, ['-w', '-L', 'OUTPUT', '-n']).status !== 0) continue;
    ipt(bin, ['-w', '-D', 'OUTPUT', '-m', 'owner', '--uid-owner', `${lo}-${hi}`, '-j', 'EMERALD_BOTS']);
    ipt(bin, ['-w', '-F', 'EMERALD_BOTS']); ipt(bin, ['-w', '-X', 'EMERALD_BOTS']);
    if (ipt(bin, ['-w', '-N', 'EMERALD_BOTS']).status !== 0) continue;
    const R = (...a) => ipt(bin, ['-w', '-A', 'EMERALD_BOTS', ...a]).status === 0;
    // replies of connections that came IN (the panel proxy talking to the bot's own web port) are always fine
    if (!R('-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'RETURN')) R('-m', 'state', '--state', 'ESTABLISHED,RELATED', '-j', 'RETURN');
    // never reach the platform itself, other services in the private network or cloud metadata
    for (const net of v6 ? ['::1/128', '::/128', 'fc00::/7', 'fe80::/10', 'ff00::/8'] : ['0.0.0.0/8', '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10', '192.0.0.0/24', '198.18.0.0/15', '224.0.0.0/3']) R('-d', net, '-j', 'REJECT');
    // no mail (spam), telnet/ssh (brute force), IRC and common mining pool ports
    R('-p', 'tcp', '-m', 'multiport', '--dports', '22,23,25,465,587,2525,6666,6667,6697,3333,4444,5555,7777,14433,14444,45700', '-j', 'REJECT');
    // flood protection: new connections and UDP packets per second, per bot user
    for (let u = lo; u <= hi; u++) {
      ipt(bin, ['-w', '-A', 'EMERALD_BOTS', '-m', 'owner', '--uid-owner', String(u), '-p', 'tcp', '--syn', '-m', 'hashlimit', '--hashlimit-name', `emb${v6 ? 6 : 4}${u}`, '--hashlimit-above', '25/second', '--hashlimit-burst', '60', '--hashlimit-mode', 'srcip', '-j', 'DROP']);
      ipt(bin, ['-w', '-A', 'EMERALD_BOTS', '-m', 'owner', '--uid-owner', String(u), '-p', 'udp', '!', '--dport', '53', '-m', 'hashlimit', '--hashlimit-name', `emu${v6 ? 6 : 4}${u}`, '--hashlimit-above', '1500/second', '--hashlimit-burst', '3000', '--hashlimit-mode', 'srcip', '-j', 'DROP']);
    }
    if (ipt(bin, ['-w', '-I', 'OUTPUT', '1', '-m', 'owner', '--uid-owner', `${lo}-${hi}`, '-j', 'EMERALD_BOTS']).status === 0) okAny = true;
  }
  egress = okAny;
  log(okAny ? 'egress firewall active for bot users' : 'egress firewall NOT available here (no NET_ADMIN / iptables); the other limits still apply');
}

async function main() {
  if (!SECRET || SECRET.length < 32 || !PANEL_URL) { console.error('[runner] RUNNER_SECRET (>=32 chars) and PANEL_URL are required'); process.exit(1); }
  isolated = selfTest();
  log(`uid=${process.getuid ? process.getuid() : '?'} isolation=${isolated} maxBots=${MAX_BOTS} mem=${MEM_MB}MB`);
  if (!isolated) log('REFUSING to run bots: cannot drop privileges. Bots stay stopped.');
  else { prepareDirs(); try { applyEgress(); } catch (e) { log('egress setup failed: ' + e.message); } }
  app.listen(PORT, HOST, () => log(`node ${NODE_ID} listening on ${HOST}:${PORT}` + (HOST === '127.0.0.1' ? ' (internal only)' : ' (signed requests only)')));
  if (NODE_ID !== 'main') {
    // a worker announces itself to the main node (and keeps doing so); the main node then schedules bots onto it
    const hello = () => panel('POST', '/internal/node/hello', { url: NODE_URL, info: infoPayload() }).catch((e) => log('hello failed: ' + (e.message || e)));
    setTimeout(hello, 1500); setInterval(hello, 20000);
  }
  setInterval(watchdog, TICK);
  setInterval(reconcile, 15000);
  setTimeout(reconcile, 1500);
  const bye = () => { for (const b of bots.values()) killBot(b); process.exit(0); };
  process.on('SIGTERM', bye); process.on('SIGINT', bye);
}
if (require.main === module) main();
module.exports = { app };
