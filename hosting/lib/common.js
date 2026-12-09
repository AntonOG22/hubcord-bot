'use strict';
const crypto = require('crypto');

// ---------- database (Supabase RPC, gated by a shared secret; no service key lives on this server) ----------
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const DB_SECRET = process.env.HOSTING_DB_SECRET || '';

async function db(fn, payload) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !DB_SECRET) throw Object.assign(new Error('db_not_configured'), { status: 500 });
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_secret: DB_SECRET, p: payload || {} }),
    signal: AbortSignal.timeout(12000),
  });
  const text = await r.text();
  if (!r.ok) {
    let msg = 'db_error';
    try { msg = JSON.parse(text).message || msg; } catch {}
    throw Object.assign(new Error(msg), { db: true, status: r.status });
  }
  return text ? JSON.parse(text) : null;
}

// ---------- encryption of bot environment variables (AES-256-GCM) ----------
function encKey() {
  const k = process.env.ENC_KEY || '';
  if (!/^[0-9a-f]{64}$/i.test(k)) throw new Error('ENC_KEY must be 64 hex chars');
  return Buffer.from(k, 'hex');
}
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1.' + [iv, c.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
}
function decrypt(s) {
  const [v, iv, tag, ct] = String(s).split('.');
  if (v !== 'v1') throw new Error('bad_cipher');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

// ---------- signed server-to-server requests (panel <-> runner) ----------
const SKEW_MS = 30000;
function sig(secret, method, path, ts, body) {
  const h = crypto.createHash('sha256').update(body || '').digest('hex');
  return crypto.createHmac('sha256', secret).update(`${ts}\n${method.toUpperCase()}\n${path}\n${h}`).digest('hex');
}
async function signedFetch(base, secret, method, path, bodyObj, timeoutMs = 10000, extra) {
  const body = bodyObj === undefined ? '' : JSON.stringify(bodyObj);
  const ts = String(Date.now());
  const headers = { 'x-ts': ts, 'x-sig': sig(secret, method, path, ts, body), ...(extra || {}) };
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(base.replace(/\/$/, '') + path, { method, headers, body: body || undefined, signal: AbortSignal.timeout(timeoutMs) });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) throw Object.assign(new Error((json && json.error) || `http_${r.status}`), { status: r.status });
  return json;
}
const seen = new Map();
function verifySigned(secret) {
  return (req, res, next) => {
    const ts = String(req.headers['x-ts'] || ''), got = String(req.headers['x-sig'] || '');
    if (!secret || !/^\d{13}$/.test(ts) || !/^[0-9a-f]{64}$/.test(got) || Math.abs(Date.now() - Number(ts)) > SKEW_MS) return res.status(401).json({ error: 'unauthorized' });
    const want = sig(secret, req.method, req.originalUrl, ts, req.rawBody ? req.rawBody.toString('utf8') : '');
    if (!crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got))) return res.status(401).json({ error: 'unauthorized' });
    const now = Date.now();
    for (const [k, t] of seen) if (now - t > SKEW_MS * 2) seen.delete(k);
    if (seen.has(got)) return res.status(401).json({ error: 'unauthorized' });
    seen.set(got, now);
    next();
  };
}

// ---------- shared validation ----------
const RESERVED_ENV = /^(PATH|HOME|TMPDIR|USER|LOGNAME|SHELL|PWD|IFS|BASH_ENV|ENV|NODE_(?!ENV$).*|NPM_.*|npm_.*|LD_.*|PYTHON.*|PIP_.*|PORT|EMERALD_.*)$/;
function validEnvKey(k) { return typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && !RESERVED_ENV.test(k); }
function validPath(p) {
  return typeof p === 'string' && /^[A-Za-z0-9_./@+-]{1,200}$/.test(p) && !p.startsWith('/') && !p.split('/').some((s) => s === '..' || s === '' || s === '.') && !/^\.git(\/|$)/.test(p);
}
function validStart(runtime, cmd) {
  if (typeof cmd !== 'string') return false;
  const parts = cmd.trim().split(/\s+/);
  if (!parts[0] || parts.length > 5 || cmd.length > 200) return false;
  if (!parts.every((p) => /^[A-Za-z0-9_./:=@+-]{1,80}$/.test(p) && !p.startsWith('-') && !p.includes('..') && !p.startsWith('/'))) return false;
  if (runtime === 'node') return parts[0] === 'node' ? parts.length >= 2 : parts[0] === 'npm' && (parts[1] === 'start' || (parts[1] === 'run' && parts.length === 3));
  if (runtime === 'python') return (parts[0] === 'python' || parts[0] === 'python3') && parts.length >= 2;
  return false;
}

// per-node secret: a worker can only prove its own identity, never another node's
const nodeSecret = (master, id) => crypto.createHmac('sha256', master).update('node:' + id).digest('hex');
module.exports = { db, encrypt, decrypt, signedFetch, verifySigned, sig, nodeSecret, SKEW_MS, validEnvKey, validPath, validStart };
