'use strict';
// Optional extra (EXTRA_SCAN=1): domain-lookup helper for the "findsite" project.
// Outbound only: long-polls the coordinator for small chunks of candidate host names, fetches them, and reports facts back.
// Runs as its own unprivileged user, never sees RUNNER_SECRET, opens no port, and pauses when the node is short on memory.
const https = require('https'), http = require('http'), dns = require('dns'), net = require('net'), crypto = require('crypto'), fs = require('fs');
const E = process.env;
const NODE = E.NODE_ID || 'w?';
const BASE = (E.SCAN_URL || '').replace(/\/+$/, '');
const KEY = E.SCAN_KEY || '';
const CONC = Math.max(1, Math.min(Number(E.SCAN_CONC) || 4, 8));
const RATE = Math.max(1, Math.min(Number(E.SCAN_RATE) || 12, 40));          // probe starts per second, hard cap
const MAX_RSS_MB = Number(E.SCAN_MAX_RSS_MB) || 100;                          // above this the helper exits (the supervisor backs off)
const MIN_FREE_MB = Number(E.SCAN_MIN_FREE_MB) || 45;                         // below this free memory on the node the helper pauses
const ALLOW_PRIVATE = E.SCAN_ALLOW_PRIVATE === '1';                           // tests only
const BUILD = 's2';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const log = (...a) => console.log('[scan]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!BASE || !KEY) { log('SCAN_URL / SCAN_KEY missing, exiting'); process.exit(0); }

// ---------- memory guard: never compete with customer bots ----------
function freeMb() {
  try {
    const max = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
    if (max !== 'max') {
      let used = Number(fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8'));
      try { const m = /^inactive_file (\d+)/m.exec(fs.readFileSync('/sys/fs/cgroup/memory.stat', 'utf8')); if (m) used -= Number(m[1]); } catch {} // page cache can be reclaimed: not "used"
      return (Number(max) - used) / 1048576;
    }
  } catch {}
  try { const m = /MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8')); if (m) return Number(m[1]) / 1024; } catch {}
  return 9999;
}
const rssMb = () => process.memoryUsage().rss / 1048576;
let lastHello = 0;
async function hello(state, force) {  // status ping, so the coordinator can show why a node is idle
  if (!force && Date.now() - lastHello < 30000) return;
  lastHello = Date.now();
  try { await api('/api/work/hello', { state: String(state).slice(0, 120), build: BUILD, rss: Math.round(rssMb()), free: Math.round(freeMb()) }, 10000); } catch {}
}
async function waitForRoom() {
  while (freeMb() < MIN_FREE_MB) { await hello(`paused: low memory (free ${Math.round(freeMb())} MB < ${MIN_FREE_MB})`); await sleep(15000); }
  if (rssMb() > MAX_RSS_MB) { log('rss limit, exiting'); process.exit(3); }
}

// ---------- SSRF guard: only public addresses, enforced on the address the socket really uses ----------
function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::' || l === '::1' || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb') || l.startsWith('fc') || l.startsWith('fd')) return false;
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l);
    return m ? isPublicIp(m[1]) : true;
  }
  return false;
}
function safeLookup(host, opts, cb) {
  dns.lookup(host, { all: true, family: 0 }, (err, addrs) => {
    if (err) return cb(err);
    const ok = addrs.filter((a) => ALLOW_PRIVATE || isPublicIp(a.address));
    if (!ok.length) return cb(new Error('blocked address'));
    if (opts && opts.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

// ---------- tiny HTTP client ----------
function getOnce(url, maxBytes, timeoutMs) {
  return new Promise((resolve) => {
    let u; try { u = new URL(url); } catch { return resolve(null); }
    const lib = u.protocol === 'https:' ? https : http;
    let done = false, timer;
    const fin = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const req = lib.get(u, { lookup: safeLookup, headers: { 'User-Agent': UA, 'Accept': 'text/html,application/javascript;q=0.8,*/*;q=0.5', 'Accept-Language': 'de,en;q=0.7', 'Accept-Encoding': 'identity' }, timeout: timeoutMs }, (res) => {
      const chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n <= maxBytes) chunks.push(c); else { res.destroy(); fin({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }); } });
      res.on('end', () => fin({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => fin(null)); res.on('close', () => fin({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => { req.destroy(); fin(null); });
    req.on('error', () => fin(null));
    timer = setTimeout(() => { req.destroy(); fin(null); }, timeoutMs + 3000);
  });
}
async function get(url, maxBytes = 1500000, timeoutMs = 8000) {
  for (let hop = 0; hop < 4; hop++) {
    const r = await getOnce(url, maxBytes, timeoutMs);
    if (!r) return null;
    if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location) {
      try { url = new URL(r.headers.location, url).toString(); } catch { return null; }
      if (!/^https?:/.test(url)) return null;
      continue;
    }
    r.url = url; return r;
  }
  return null;
}

// ---------- probe ----------
const HDRS = ['server', 'x-nf-request-id', 'x-vercel-id', 'x-github-request-id', 'cf-ray', 'x-served-by', 'x-render-origin-server'];
async function probe(item, kws) {
  const d = item.d;
  if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(d)) return null;
  if (item.m === 'tld') { try { await dns.promises.lookup(d); } catch { return null; } }
  let r = await get('https://' + d + '/');
  if (!r) r = await get('http://' + d + '/');
  if (!r || r.status >= 400) return null;
  const html = r.body, matched = new Set();
  const scan = (s) => { const t = s.toLowerCase(); for (const k of kws) if (!matched.has(k) && t.includes(k)) matched.add(k); };
  scan(html);
  if (html.length < 60000) {
    const host = new URL(r.url).hostname; let total = 0;
    const srcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].slice(0, 4);
    for (const m of srcs) {
      let su; try { su = new URL(m[1], r.url); } catch { continue; }
      if (su.hostname !== host) continue;
      const sr = await get(su.toString(), 1500000, 10000);
      if (sr && sr.status < 400) { scan(sr.body); total += sr.body.length; }
      if (total > 3000000) break;
    }
  }
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const l = /<html[^>]*\blang=["']?([a-zA-Z-]+)/i.exec(html);
  const hdr = HDRS.filter((h) => r.headers[h]).map((h) => h + ':' + String(r.headers[h]).slice(0, 40).toLowerCase()).join(' ');
  return { d, url: r.url, st: r.status, title: t ? t[1].replace(/\s+/g, ' ').trim().slice(0, 90) : '', lang: l ? l[1].toLowerCase().slice(0, 2) : '', matched: [...matched], hdr };
}

// start-rate limiter shared by all concurrent probes
let nextStart = 0;
async function slot() { const now = Date.now(); const at = Math.max(now, nextStart); nextStart = at + 1000 / RATE; if (at > now) await sleep(at - now); }

async function runChunk(chunk) {
  const kws = (chunk.keywords || []).map((k) => String(k).toLowerCase()).slice(0, 80);
  const items = chunk.items || [], out = []; let i = 0, checked = 0;
  async function lane() {
    while (i < items.length) {
      const it = items[i++];
      await slot();
      try { const r = await probe(it, kws); if (r) out.push(r); } catch {}
      checked++;
      if (checked % 20 === 0) { if (freeMb() < MIN_FREE_MB || rssMb() > MAX_RSS_MB) { i = items.length; } }
    }
  }
  await Promise.all(Array.from({ length: CONC }, lane));
  return { out, checked, aborted: checked < items.length };
}

// ---------- coordinator API (HMAC-signed, outbound only) ----------
function api(path, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(body), ts = String(Date.now());
    const sig = crypto.createHmac('sha256', KEY).update(`${NODE}.${ts}.${crypto.createHash('sha256').update(raw).digest('hex')}`).digest('hex');
    const u = new URL(BASE + path), lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: 'POST', timeout: timeoutMs, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw), 'X-Node': NODE, 'X-Ts': ts, 'X-Sig': sig } }, (res) => {
      const ch = []; res.on('data', (c) => ch.push(c)); res.on('end', () => {
        const txt = Buffer.concat(ch).toString('utf8');
        if (res.statusCode === 204) return resolve(null);
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
        try { resolve(JSON.parse(txt)); } catch { reject(new Error('bad json')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject); req.end(raw);
  });
}

(async () => {
  log(`worker ${NODE} build ${BUILD} conc=${CONC} rate=${RATE}/s coordinator=${BASE}`);
  let backoff = 2000;
  await hello('started', true);
  for (;;) {
    try {
      await waitForRoom();
      const chunk = await api('/api/work/next', { build: BUILD, rss: Math.round(rssMb()), free: Math.round(freeMb()) }, 40000);
      backoff = 2000;
      if (!chunk) { await sleep(500); continue; }
      const res = await runChunk(chunk);
      await api('/api/work/result', { chunk: chunk.id, lease: chunk.lease, checked: res.checked, aborted: res.aborted, results: res.out }, 30000);
      if (global.gc) global.gc(); // hand memory back after every chunk
    } catch (e) {
      log('retry in', backoff / 1000, 's:', e.message);
      await hello('error: ' + e.message);
      await sleep(backoff); backoff = Math.min(backoff * 2, 60000);
    }
  }
})();
