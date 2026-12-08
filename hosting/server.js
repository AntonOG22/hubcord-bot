'use strict';
// Emerald Hosting — panel server. Login, API, bot management. Bots never run here (see runner.js).
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieSession = require('cookie-session');
const rateLimit = require('express-rate-limit');
const { db, encrypt, decrypt, signedFetch, verifySigned, validEnvKey, validPath, validStart } = require('./lib/common');
const { zipToFiles } = require('./lib/zip');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const CLIENT_ID = process.env.DISCORD_CLIENT_ID || '';
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
const RUNNER_URL = process.env.RUNNER_URL || '';
const RUNNER_SECRET = process.env.RUNNER_SECRET || '';
const ADMINS = new Set((process.env.ADMIN_DISCORD_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));
const PROD = process.env.NODE_ENV === 'production';
if (PROD && (process.env.SESSION_SECRET || '').length < 32) throw new Error('SESSION_SECRET missing');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:', 'https://cdn.discordapp.com'],
      connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'", 'https://discord.com'], frameAncestors: ["'none'"],
    },
  },
  crossOriginResourcePolicy: { policy: 'same-origin' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
app.use(express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(cookieSession({ name: 'ehs', keys: [process.env.SESSION_SECRET || 'dev-only-secret-change-me'], maxAge: 7 * 24 * 3600 * 1000, sameSite: 'lax', secure: PROD, httpOnly: true }));

// CSRF: state-changing requests must come from our own origin and be JSON/raw (never plain form posts)
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/internal/')) return next();
  const origin = req.headers.origin;
  if (PUBLIC_URL ? origin !== PUBLIC_URL : (origin && new URL(origin).host !== req.headers.host)) return res.status(403).json({ error: 'bad_origin' });
  if (req.path !== '/auth/logout' && !/^application\/(json|zip|octet-stream)/.test(req.headers['content-type'] || '') && req.headers['content-length'] !== '0' && req.headers['content-length'] !== undefined) return res.status(415).json({ error: 'bad_content_type' });
  next();
});

const limitIp = rateLimit({ windowMs: 60000, limit: 240, standardHeaders: true, legacyHeaders: false });
const limitAuth = rateLimit({ windowMs: 10 * 60000, limit: 30, standardHeaders: true, legacyHeaders: false });
const limitWrite = rateLimit({ windowMs: 60000, limit: 60, keyGenerator: (r) => r.session?.uid || r.ip, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
const limitPower = rateLimit({ windowMs: 60000, limit: 12, keyGenerator: (r) => r.session?.uid || r.ip, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
const limitCreate = rateLimit({ windowMs: 3600000, limit: 10, keyGenerator: (r) => r.session?.uid || r.ip, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
app.use('/api', limitIp);
app.use('/auth', limitAuth);

// ---------- helpers ----------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const userCache = new Map();
async function loadUser(id) {
  const c = userCache.get(id);
  if (c && Date.now() - c.at < 15000) return c.u;
  const u = await db('h_user_get', { id });
  userCache.set(id, { u, at: Date.now() });
  return u;
}
const requireUser = wrap(async (req, res, next) => {
  if (!req.session?.uid) return res.status(401).json({ error: 'login_required' });
  const u = await loadUser(req.session.uid);
  if (!u || u.banned) { req.session = null; return res.status(403).json({ error: 'banned' }); }
  req.user = u;
  next();
});
const requireAdmin = (req, res, next) => (ADMINS.has(req.user.id) ? next() : res.status(404).json({ error: 'not_found' }));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const loadBot = wrap(async (req, res, next) => {
  const id = req.params.id;
  const bot = UUID.test(id) ? await db('h_bot_get', { id, owner: req.user.id }) : await db('h_bot_get', { slug: String(id), owner: req.user.id });
  if (!bot) return res.status(404).json({ error: 'not_found' });
  req.bot = bot;
  next();
});
const pub = (b) => ({ id: b.id, name: b.name, slug: b.slug, runtime: b.runtime, start_cmd: b.start_cmd, source: b.source, repo: b.repo, desired: b.desired, status: b.status, restarts: b.restarts, last_exit: b.last_exit, created_at: b.created_at });
const audit = (actor, bot_id, action, detail) => db('h_audit_add', { actor, bot_id, action, detail }).catch(() => {});
const runner = (method, p, body, ms) => signedFetch(RUNNER_URL, RUNNER_SECRET, method, p, body, ms);
const nudge = () => { if (RUNNER_URL) runner('POST', '/nudge', {}, 4000).catch(() => {}); };

const DB_ERRORS = { bot_limit: [409, 'Free limit reached: every account can host 3 bots.'], platform_full: [503, 'The platform is full right now. Please try again later.'], slug_taken: [409, 'That address is already taken.'], slug_reserved: [400, 'That address is reserved.'], too_many_files: [413, 'Too many files (max 300).'], too_large: [413, 'Project is too large (max 4 MB of text).'], banned: [403, 'This account is suspended.'], too_many_vars: [400, 'Too many variables (max 30).'] };

// ---------- auth (Discord OAuth2, identify scope only) ----------
function redirectUri() { return `${PUBLIC_URL || ''}/auth/callback`; }
app.get('/auth/login', (req, res) => {
  if (!CLIENT_ID || !PUBLIC_URL) return res.status(503).send('Login is not configured yet.');
  const state = crypto.randomBytes(16).toString('hex');
  req.session.state = state;
  res.redirect('https://discord.com/oauth2/authorize?' + new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: redirectUri(), response_type: 'code', scope: 'identify', state, prompt: 'none' }));
});
app.get('/auth/callback', wrap(async (req, res) => {
  const { code, state } = req.query;
  if (typeof code !== 'string' || typeof state !== 'string' || !req.session?.state || state !== req.session.state) return res.redirect('/?auth=failed');
  req.session.state = null;
  try {
    const tr = await fetch('https://discord.com/api/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: redirectUri() }) });
    if (!tr.ok) return res.redirect('/?auth=failed');
    const tok = await tr.json();
    const ur = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(10000) });
    if (!ur.ok) return res.redirect('/?auth=failed');
    const du = await ur.json();
    const u = await db('h_user_upsert', { id: du.id, username: du.global_name || du.username, avatar: du.avatar ? `https://cdn.discordapp.com/avatars/${du.id}/${du.avatar}.png?size=64` : null });
    if (u.banned) return res.redirect('/?auth=banned');
    req.session = { uid: du.id };
    res.redirect('/dashboard');
  } catch { res.redirect('/?auth=failed'); }
}));
app.post('/auth/logout', (req, res) => { req.session = null; res.json({ ok: true }); });

app.get('/api/me', wrap(async (req, res) => {
  if (!req.session?.uid) return res.status(401).json({ error: 'login_required' });
  const u = await loadUser(req.session.uid);
  if (!u || u.banned) { req.session = null; return res.status(401).json({ error: 'login_required' }); }
  res.json({ id: u.id, username: u.username, avatar: u.avatar, admin: ADMINS.has(u.id), limits: { bots: 3, memoryMb: Number(process.env.BOT_MEM_MB) || 128 } });
}));
app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------- bots ----------
app.get('/api/bots', requireUser, wrap(async (req, res) => { res.json((await db('h_bots_list', { owner: req.user.id })).map(pub)); }));

function slugify(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30); }
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

async function fetchGithubZip(repo) {
  const m = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9_.-]{1,39})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/.exec(String(repo || '').trim());
  if (!m) throw Object.assign(new Error('Enter a public GitHub repository like owner/name.'), { status: 400 });
  const r = await fetch(`https://codeload.github.com/${m[1]}/${m[2]}/zip/HEAD`, { redirect: 'error', signal: AbortSignal.timeout(20000) }).catch(() => null);
  if (!r || !r.ok) throw Object.assign(new Error('Could not download that repository. It must be public.'), { status: 400 });
  const chunks = []; let n = 0;
  for await (const c of r.body) { n += c.length; if (n > 8 * 1024 * 1024) throw Object.assign(new Error('Repository archive is larger than 8 MB.'), { status: 413 }); chunks.push(c); }
  return { buf: Buffer.concat(chunks), repo: `${m[1]}/${m[2]}` };
}
const importZip = (buf) => { try { return zipToFiles(buf); } catch (e) { throw Object.assign(new Error({ zip_too_many_files: 'Too many files (max 300).', zip_too_large: 'Project is too large (max 4 MB of text).', zip_too_many_entries: 'Archive has too many entries.' }[e.message] || 'That is not a valid zip file.'), { status: 400 }); } };

app.post('/api/bots', requireUser, limitCreate, wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim().replace(/[\u0000-\u001f]/g, '');
  const slug = String(b.slug || slugify(name));
  const runtime = b.runtime, source = b.source || 'empty';
  if (!name || name.length > 40) return res.status(400).json({ error: 'Name must be 1–40 characters.' });
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: 'Address must be 3–30 characters: letters, numbers and dashes.' });
  if (!['node', 'python'].includes(runtime)) return res.status(400).json({ error: 'Choose Node.js or Python.' });
  if (!['empty', 'github', 'upload'].includes(source)) return res.status(400).json({ error: 'Bad source.' });
  const start = String(b.start_cmd || (runtime === 'node' ? (source === 'empty' ? 'node index.js' : 'npm start') : 'python main.py')).trim();
  if (!validStart(runtime, start)) return res.status(400).json({ error: runtime === 'node' ? 'Start command must be "npm start", "npm run <script>" or "node <file>".' : 'Start command must be "python <file>".' });
  if ((await db('h_bots_list', { owner: req.user.id })).length >= 3) return res.status(409).json({ error: DB_ERRORS.bot_limit[1] });
  let imported = null, repo = null;
  if (source === 'github') { const z = await fetchGithubZip(b.repo); imported = importZip(z.buf); repo = z.repo; if (!imported.files.length) return res.status(400).json({ error: 'No usable text files found in that repository.' }); }
  const bot = await db('h_bot_create', { owner: req.user.id, name, slug, runtime, start_cmd: start, source, repo });
  if (imported) await db('h_files_replace', { bot_id: bot.id, files: imported.files });
  else if (source === 'empty') await db('h_file_put', { bot_id: bot.id, path: runtime === 'node' ? 'index.js' : 'main.py', content: runtime === 'node' ? "// Your bot's entry point\nconsole.log('Hello from Emerald Hosting!');\nsetInterval(() => {}, 60000);\n" : "# Your bot's entry point\nimport time\nprint('Hello from Emerald Hosting!', flush=True)\nwhile True:\n    time.sleep(60)\n" });
  audit(req.user.id, bot.id, 'bot_created', `${name} (${source})`);
  res.status(201).json({ ...pub(bot), skipped: imported ? imported.skippedCount : 0 });
}));

app.get('/api/bots/:id', requireUser, loadBot, (req, res) => res.json(pub(req.bot)));
app.patch('/api/bots/:id', requireUser, limitWrite, loadBot, wrap(async (req, res) => {
  const b = req.body || {}, cur = req.bot, patch = { id: cur.id, owner: req.user.id };
  if (b.name !== undefined) { const n = String(b.name).trim().replace(/[\u0000-\u001f]/g, ''); if (!n || n.length > 40) return res.status(400).json({ error: 'Name must be 1–40 characters.' }); patch.name = n; }
  const runtime = b.runtime || cur.runtime, start = b.start_cmd !== undefined ? String(b.start_cmd).trim() : cur.start_cmd;
  if (b.runtime !== undefined && !['node', 'python'].includes(b.runtime)) return res.status(400).json({ error: 'Bad runtime.' });
  if (!validStart(runtime, start)) return res.status(400).json({ error: 'That start command is not allowed for this runtime.' });
  patch.runtime = runtime; patch.start_cmd = start;
  res.json(pub(await db('h_bot_update', patch)));
}));
app.delete('/api/bots/:id', requireUser, limitWrite, loadBot, wrap(async (req, res) => {
  await db('h_bot_desired', { id: req.bot.id, owner: req.user.id, desired: 'stopped' });
  await db('h_bot_delete', { id: req.bot.id, owner: req.user.id });
  audit(req.user.id, null, 'bot_deleted', req.bot.name);
  nudge();
  res.json({ ok: true });
}));

app.post('/api/bots/:id/power', requireUser, limitPower, loadBot, wrap(async (req, res) => {
  const action = (req.body || {}).action;
  if (!['start', 'stop', 'restart'].includes(action)) return res.status(400).json({ error: 'Bad action.' });
  if (action !== 'stop' && !(await db('h_files_list', { bot_id: req.bot.id })).length) return res.status(400).json({ error: 'Add some files first.' });
  const bot = await db('h_bot_desired', { id: req.bot.id, owner: req.user.id, desired: action === 'stop' ? 'stopped' : 'running', bump: action === 'restart' });
  audit(req.user.id, bot.id, 'bot_' + action, bot.name);
  nudge();
  res.json(pub(bot));
}));

app.post('/api/bots/:id/deploy', requireUser, limitPower, loadBot, wrap(async (req, res) => {
  if (req.bot.source !== 'github' || !req.bot.repo) return res.status(400).json({ error: 'Only GitHub bots can be re-deployed from the repository.' });
  const z = await fetchGithubZip(req.bot.repo), imp = importZip(z.buf);
  if (!imp.files.length) return res.status(400).json({ error: 'No usable text files found in that repository.' });
  await db('h_files_replace', { bot_id: req.bot.id, files: imp.files });
  const bot = await db('h_bot_desired', { id: req.bot.id, owner: req.user.id, desired: 'running', bump: true });
  audit(req.user.id, bot.id, 'bot_deploy', req.bot.repo);
  nudge();
  res.json(pub(bot));
}));

app.post('/api/bots/:id/upload', requireUser, limitWrite, loadBot, express.raw({ type: () => true, limit: '8mb' }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No file received.' });
  const imp = importZip(req.body);
  if (!imp.files.length) return res.status(400).json({ error: 'No usable text files found in that zip.' });
  await db('h_files_replace', { bot_id: req.bot.id, files: imp.files });
  audit(req.user.id, req.bot.id, 'files_uploaded', `${imp.files.length} files`);
  res.json({ count: imp.files.length, skipped: imp.skippedCount });
}));

// ---------- files ----------
app.get('/api/bots/:id/files', requireUser, loadBot, wrap(async (req, res) => {
  if (req.query.path === undefined) return res.json(await db('h_files_list', { bot_id: req.bot.id }));
  if (!validPath(req.query.path)) return res.status(400).json({ error: 'Bad path.' });
  const f = (await db('h_files_get', { bot_id: req.bot.id })).find((x) => x.path === req.query.path);
  f ? res.json(f) : res.status(404).json({ error: 'not_found' });
}));
app.put('/api/bots/:id/files', requireUser, limitWrite, loadBot, wrap(async (req, res) => {
  const { path: p, content } = req.body || {};
  if (!validPath(p)) return res.status(400).json({ error: 'File names may use letters, numbers and . _ - / only.' });
  if (typeof content !== 'string' || content.length > 500000 || content.includes('\u0000')) return res.status(400).json({ error: 'File is too large (max 500 KB) or not text.' });
  await db('h_file_put', { bot_id: req.bot.id, path: p, content });
  res.json({ ok: true });
}));
app.delete('/api/bots/:id/files', requireUser, limitWrite, loadBot, wrap(async (req, res) => {
  if (!validPath(req.query.path)) return res.status(400).json({ error: 'Bad path.' });
  await db('h_file_delete', { bot_id: req.bot.id, path: req.query.path });
  res.json({ ok: true });
}));

// ---------- environment (values are write-only: encrypted, never sent back) ----------
app.get('/api/bots/:id/env', requireUser, loadBot, wrap(async (req, res) => { res.json((await db('h_env_get', { bot_id: req.bot.id })).map((e) => ({ key: e.key }))); }));
app.put('/api/bots/:id/env', requireUser, limitWrite, loadBot, wrap(async (req, res) => {
  const items = (req.body || {}).items;
  if (!Array.isArray(items) || items.length > 30) return res.status(400).json({ error: 'Too many variables (max 30).' });
  const existing = new Map((await db('h_env_get', { bot_id: req.bot.id })).map((e) => [e.key, e.value_enc]));
  const out = new Map();
  for (const it of items) {
    if (!it || !validEnvKey(it.key)) return res.status(400).json({ error: `"${String(it && it.key).slice(0, 40)}" is not an allowed variable name.` });
    if (it.value === null || it.value === undefined) { if (existing.has(it.key)) out.set(it.key, existing.get(it.key)); continue; }
    if (typeof it.value !== 'string' || it.value.length > 2000 || it.value.includes('\u0000')) return res.status(400).json({ error: `Value of ${it.key} is too long (max 2000).` });
    out.set(it.key, encrypt(it.value));
  }
  await db('h_env_put', { bot_id: req.bot.id, items: [...out].map(([key, value_enc]) => ({ key, value_enc })) });
  audit(req.user.id, req.bot.id, 'env_updated', `${out.size} variables`);
  res.json({ ok: true, count: out.size });
}));

// ---------- live logs / stats (proxied to the runner) ----------
app.get('/api/bots/:id/logs', requireUser, loadBot, wrap(async (req, res) => {
  const after = Math.max(0, parseInt(req.query.after, 10) || 0);
  if (!RUNNER_URL) return res.status(503).json({ error: 'runner_unavailable' });
  try { res.json(await runner('GET', `/bots/${req.bot.id}/logs?after=${after}`, undefined, 6000)); } catch { res.status(502).json({ error: 'runner_unavailable' }); }
}));
app.get('/api/activity', requireUser, wrap(async (req, res) => { res.json(await db('h_audit_list', { actor: req.user.id })); }));

// ---------- admin ----------
app.get('/api/admin/bots', requireUser, requireAdmin, wrap(async (req, res) => { res.json(await db('h_admin_list', {})); }));
app.post('/api/admin/ban', requireUser, requireAdmin, limitWrite, wrap(async (req, res) => {
  const { id, banned } = req.body || {};
  if (!/^[0-9]{5,30}$/.test(String(id)) || ADMINS.has(String(id))) return res.status(400).json({ error: 'Bad user.' });
  await db('h_user_ban', { id: String(id), banned: banned !== false });
  userCache.delete(String(id)); audit(req.user.id, null, 'admin_ban', String(id)); nudge();
  res.json({ ok: true });
}));
app.post('/api/admin/stop/:id', requireUser, requireAdmin, limitWrite, wrap(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const bot = await db('h_bot_get', { id: req.params.id });
  if (!bot) return res.status(404).json({ error: 'not_found' });
  await db('h_bot_desired', { id: bot.id, owner: bot.owner_id, desired: 'stopped' });
  audit(req.user.id, bot.id, 'admin_stop', bot.name); nudge();
  res.json({ ok: true });
}));

// ---------- internal API for the runner (HMAC-signed, not usable from a browser) ----------
const internal = express.Router();
internal.use(verifySigned(RUNNER_SECRET));
internal.get('/desired', wrap(async (req, res) => { res.json(await db('h_desired_list', {})); }));
internal.get('/bundle/:id', wrap(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'bad_id' });
  const bot = await db('h_bot_get', { id: req.params.id });
  if (!bot || bot.desired !== 'running') return res.status(404).json({ error: 'not_found' });
  const env = {};
  for (const e of await db('h_env_get', { bot_id: bot.id })) { try { env[e.key] = decrypt(e.value_enc); } catch {} }
  res.json({ id: bot.id, rev: bot.rev, slug: bot.slug, runtime: bot.runtime, start_cmd: bot.start_cmd, files: await db('h_files_get', { bot_id: bot.id }), env });
}));
internal.post('/status', wrap(async (req, res) => {
  const b = req.body || {};
  if (!UUID.test(String(b.id)) || !['stopped', 'queued', 'installing', 'starting', 'running', 'crashed', 'error'].includes(b.status)) return res.status(400).json({ error: 'bad_request' });
  await db('h_bot_status', { id: b.id, status: b.status, last_exit: b.last_exit ? String(b.last_exit).slice(0, 300) : null, restarts: Number.isInteger(b.restarts) ? b.restarts : null });
  res.json({ ok: true });
}));
app.use('/internal', internal);

// ---------- static site + client-side routes (/dashboard, /<bot-slug>) ----------
const PUB = path.join(__dirname, 'public');
app.use(express.static(PUB, { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
app.get(/^\/(?!api\/|auth\/|internal\/)(?!.*\.\w+$).*/, (req, res) => res.sendFile(path.join(PUB, 'index.html')));
app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.db && DB_ERRORS[err.message]) return res.status(DB_ERRORS[err.message][0]).json({ error: DB_ERRORS[err.message][1] });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
  if (err && err.status && err.status < 500 && err.expose !== false) return res.status(err.status).json({ error: err.message });
  console.error('[panel]', err && err.message);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`[panel] listening on ${PORT}`));
  // Free hosting sleeps after ~15 min without inbound traffic; a light self-request through the public URL keeps the bots running.
  if (PUBLIC_URL && PROD) setInterval(() => { fetch(PUBLIC_URL + '/api/health', { signal: AbortSignal.timeout(15000) }).catch(() => {}); }, 8 * 60 * 1000);
}
module.exports = app;
