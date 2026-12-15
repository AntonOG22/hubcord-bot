'use strict';
// Supervisor (runs as root inside the container). Starts the panel as an unprivileged user and the runner as root,
// each with only the secrets it needs. Bots run as yet other unprivileged users and can read none of these.
const { spawn } = require('child_process');
const PANEL_UID = 1000;
const E = process.env;
const PORT = E.PORT || '3000';

const panelEnv = {
  PATH: E.PATH, NODE_ENV: 'production', PORT, PUBLIC_URL: E.PUBLIC_URL, SESSION_SECRET: E.SESSION_SECRET, ENC_KEY: E.ENC_KEY,
  SUPABASE_URL: E.SUPABASE_URL, SUPABASE_ANON_KEY: E.SUPABASE_ANON_KEY, HOSTING_DB_SECRET: E.HOSTING_DB_SECRET,
  DISCORD_CLIENT_ID: E.DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET: E.DISCORD_CLIENT_SECRET, ADMIN_DISCORD_IDS: E.ADMIN_DISCORD_IDS, DEBUG_IP: E.DEBUG_IP, MIN_ACCOUNT_DAYS: E.MIN_ACCOUNT_DAYS, EMERALD_BOT_TOKEN: E.EMERALD_BOT_TOKEN, EMERALD_URL: E.EMERALD_URL, DEV_DISCORD_ID: E.DEV_DISCORD_ID,
  RUNNER_URL: 'http://127.0.0.1:10001', RUNNER_SECRET: E.RUNNER_SECRET, BOT_MEM_MB: E.BOT_MEM_MB, HOME: '/tmp',
};
const runnerEnv = {
  PATH: E.PATH, NODE_ENV: 'production', RUNNER_PORT: '10001', PANEL_URL: `http://127.0.0.1:${PORT}`, RUNNER_SECRET: E.RUNNER_SECRET,
  MAX_BOTS: E.MAX_BOTS, RESERVE_MB: E.RESERVE_MB, INSTALL_NEED_MB: E.INSTALL_NEED_MB, DEFAULT_BOT_MB: E.DEFAULT_BOT_MB, TOTAL_MEM_MB: E.TOTAL_MEM_MB, BOT_MEM_MB: E.BOT_MEM_MB, INSTALL_MEM_MB: E.INSTALL_MEM_MB, BOT_DISK_MB: E.BOT_DISK_MB, BOT_CPU: E.BOT_CPU, BOTS_DIR: '/var/hosting', HOME: '/root',
};
const children = {};
function start(name, file, env, opts) {
  const c = spawn('node', [file], { env, stdio: 'inherit', ...opts });
  children[name] = c;
  c.on('exit', (code, sig) => { console.log(`[supervisor] ${name} exited (${code || sig}), restarting in 3 s`); setTimeout(() => start(name, file, env, opts), 3000); });
}
// Optional extra (on by default for worker nodes; EXTRA_SCAN=0 switches it off): domain-lookup helper for the findsite project, see extras/scan/worker.js.
// Own unprivileged user (uid 5000: not root, not a bot uid >= 20000, not group 1000), only the env it needs (no RUNNER_SECRET),
// small heap, backs off when it keeps failing. It opens no port; it only polls the coordinator over HTTPS.
const SCAN_UID = 5000;
// Shared enrolment token for the scan coordinator ("findsite"). It can only fetch candidate host names and report page facts;
// it gives no access to this platform. Each node derives its own key from it: HMAC_SHA256(token, "scan:" + NODE_ID).
// To rotate: change it here and in findsite/fleet.py (or set FLEET_SECRET there and SCAN_TOKEN here as env).
const SCAN_TOKEN = E.SCAN_TOKEN || 'fba08ec7292723209c464c7630fd2116f7a1cdb50802c6f7932e48ae568aed35';
const scanKey = () => require('crypto').createHmac('sha256', SCAN_TOKEN).update('scan:' + E.NODE_ID).digest('hex');
function startExtraScan() {
  const env = { PATH: E.PATH, NODE_ENV: 'production', HOME: '/tmp', NODE_ID: E.NODE_ID, SCAN_URL: E.SCAN_URL || 'https://findsite-icf8.onrender.com', SCAN_KEY: E.SCAN_KEY || scanKey(), SCAN_CONC: E.SCAN_CONC, SCAN_RATE: E.SCAN_RATE, SCAN_MAX_RSS_MB: E.SCAN_MAX_RSS_MB, SCAN_MIN_FREE_MB: E.SCAN_MIN_FREE_MB };
  let delay = 5000, t0 = 0, scheduled = false;
  const report = (state) => { try { // tiny signed status ping (the helper itself may be unable to start)
    const raw = JSON.stringify({ state: String(state).slice(0, 120), build: 'sup' }), ts = String(Date.now()), c = require('crypto');
    const sig = c.createHmac('sha256', env.SCAN_KEY).update(`${E.NODE_ID}.${ts}.${c.createHash('sha256').update(raw).digest('hex')}`).digest('hex');
    fetch(env.SCAN_URL + '/api/work/hello', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Node': E.NODE_ID, 'X-Ts': ts, 'X-Sig': sig }, body: raw, signal: AbortSignal.timeout(8000) }).catch(() => {});
  } catch {} };
  const again = () => { if (scheduled) return; scheduled = true; delay = Date.now() - t0 > 120000 ? 5000 : Math.min(delay * 2, 600000); console.log(`[supervisor] scan helper stopped, restarting in ${Math.round(delay / 1000)} s`); setTimeout(() => { scheduled = false; run(); }, delay); };
  const run = () => {
    t0 = Date.now();
    const c = spawn('node', ['--max-old-space-size=64', '--max-semi-space-size=1', '--expose-gc', 'extras/scan/worker.js'], { env, stdio: 'inherit', uid: SCAN_UID, gid: SCAN_UID });
    children.scan = c;
    c.on('error', (e) => { console.log('[supervisor] scan helper could not start:', e.code || e.message); report('spawn failed: ' + (e.code || e.message)); again(); });
    c.on('exit', (code, sig) => { report(`helper exited (${code === null ? sig : code})`); again(); });
  };
  run();
}
if (E.ROLE === 'worker') {
  // worker node: only the runner, reachable over HTTPS (every request is HMAC-signed); the panel lives on the main service
  Object.assign(runnerEnv, { RUNNER_PORT: PORT, RUNNER_HOST: '0.0.0.0', NODE_ID: E.NODE_ID, PANEL_URL: E.PANEL_URL, NODE_URL: E.RENDER_EXTERNAL_URL || E.NODE_URL });
  start('runner', 'runner.js', runnerEnv, {});
  if (E.EXTRA_SCAN !== '0' && /^w\d{1,2}$/.test(E.NODE_ID || '')) startExtraScan(); // on by default for nodes w1..w99; EXTRA_SCAN=0 switches it off
} else {
  start('panel', 'server.js', panelEnv, { uid: PANEL_UID, gid: PANEL_UID });
  start('runner', 'runner.js', runnerEnv, {});
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { for (const c of Object.values(children)) { c.removeAllListeners('exit'); try { c.kill(s); } catch {} } setTimeout(() => process.exit(0), 1500); });
