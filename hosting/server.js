'use strict';
// Emerald Hosting — panel server. Login, API, bot management. Bots never run here (see runner.js).
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieSession = require('cookie-session');
const rateLimit = require('express-rate-limit');
const { autofix } = require('./lib/autofix');
const legal = require('./lib/legal');
const images = require('./lib/images');
const { scan: modScan, summary: modSummary } = require('./lib/moderation');
const { db, encrypt, decrypt, signedFetch, verifySigned, validEnvKey, validPath, validStart } = require('./lib/common');
const { zipToFiles } = require('./lib/zip');
const { makeZip } = require('./lib/zipwrite');
const ai = require('./lib/ai');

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
const dash = require('./lib/dash')(app, {
  db, runner: (...a) => runner(...a), callBot: (...a) => nodes.callBot(...a), target: (b) => nodes.target(b), PUBLIC_URL, PROD, CLIENT_ID, CLIENT_SECRET, ENC_KEY: process.env.ENC_KEY, clientIp: (r) => clientIp(r),
});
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
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/internal/') || /^Bearer ehk_/.test(req.headers.authorization || '')) return next();
  const origin = req.headers.origin;
  if (PUBLIC_URL ? origin !== PUBLIC_URL : (origin && new URL(origin).host !== req.headers.host)) return res.status(403).json({ error: 'bad_origin' });
  if (req.path !== '/auth/logout' && !/^(application\/(json|zip|octet-stream)|image\/(png|jpeg|gif|webp)$)/.test(req.headers['content-type'] || '') && req.headers['content-length'] !== '0' && req.headers['content-length'] !== undefined) return res.status(415).json({ error: 'bad_content_type' });
  next();
});

const limitIp = rateLimit({ windowMs: 60000, limit: 240, keyGenerator: (r) => clientIp(r), standardHeaders: true, legacyHeaders: false });
const limitAuth = rateLimit({ windowMs: 10 * 60000, limit: 30, keyGenerator: (r) => clientIp(r), standardHeaders: true, legacyHeaders: false });
const limitWrite = rateLimit({ windowMs: 60000, limit: 60, keyGenerator: (r) => r.session?.uid || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
const limitPower = rateLimit({ windowMs: 60000, limit: 12, keyGenerator: (r) => r.session?.uid || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
const limitCreate = rateLimit({ windowMs: 3600000, limit: 10, keyGenerator: (r) => r.session?.uid || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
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
// per-account limits: the defaults, raised only by what the admin stored for that account (never taken from the request)
const QUOTA_DEFAULT = { bots: 3, mem: 350, disk: 150, img: 8 };
const quotaOf = (u) => { const q = (u && u.quota) || {}; const o = { ...QUOTA_DEFAULT }; for (const k of Object.keys(o)) if (Number.isInteger(q[k]) && q[k] >= o[k]) o[k] = q[k]; return o; };
const BOT_MEM_DEFAULT = 300, BOT_MEM_MIN = 64;
const QUOTA_MAX = { bots: 20, mem: 400, disk: 2000, img: 200 };
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const IP_KEY = crypto.createHmac('sha256', process.env.ENC_KEY || 'dev').update('ip-hash').digest();
function clientIp(req) {
  const h = req.headers;
  const ip = (PROD && h['cf-connecting-ip']) || req.ip || ''; // only the header Cloudflare always sets; true-client-ip can be sent by anyone
  return String(ip).split(',')[0].trim();
}
function ipHash(ip) {
  ip = String(ip).replace(/^::ffff:/, '');
  if (ip.includes(':')) ip = ip.split(':').slice(0, 4).join(':'); // IPv6: one household usually owns a whole /64
  return crypto.createHmac('sha256', IP_KEY).update(ip).digest('hex').slice(0, 40);
}
const MIN_AGE_DAYS = process.env.MIN_ACCOUNT_DAYS === undefined ? 14 : Number(process.env.MIN_ACCOUNT_DAYS);
const discordAgeDays = (id) => (Date.now() - Number((BigInt(id) >> 22n) + 1420070400000n)) / 86400000;
const requireUser = wrap(async (req, res, next) => {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const tok = auth.slice(7);
    if (!/^ehk_[0-9a-f]{48}$/.test(tok)) return res.status(401).json({ error: 'invalid_token' });
    const t = await db('h_token_user', { hash: sha256(tok) });
    const u = t && await loadUser(t.id);
    if (!u) return res.status(401).json({ error: 'invalid_token' });
    if (u.banned) return res.status(403).json({ error: 'banned' });
    req.user = u; req.viaToken = true;
    return next();
  }
  if (!req.session?.uid) return res.status(401).json({ error: 'login_required' });
  const u = await loadUser(req.session.uid);
  if (!u || u.banned) { req.session = null; return res.status(403).json({ error: 'banned' }); }
  req.user = u;
  next();
});
const requireAdmin = (req, res, next) => (ADMINS.has(req.user.id) && !req.viaToken ? next() : res.status(404).json({ error: 'not_found' }));
const requireCookie = (req, res, next) => (req.viaToken ? res.status(403).json({ error: 'This action needs a normal login, not an API token.' }) : next());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const loadBot = wrap(async (req, res, next) => {
  const id = req.params.id;
  const bot = UUID.test(id) ? await db('h_bot_get', { id, owner: req.user.id }) : await db('h_bot_get', { slug: String(id), owner: req.user.id });
  if (!bot) return res.status(404).json({ error: 'not_found' });
  req.bot = bot;
  next();
});
const pub = (b) => ({ mem_mb: b.mem_mb || 300, dash_enabled: !!b.dash_enabled, dash_access: b.dash_access || 'login', dash_allow: Array.isArray(b.dash_allow) ? b.dash_allow : [], dash_admin_off: !!b.dash_admin_off, auto_restart: b.auto_restart !== false, notify_dm: !!b.notify_dm, has_webhook: !!b.webhook_enc, id: b.id, name: b.name, slug: b.slug, runtime: b.runtime, start_cmd: b.start_cmd, source: b.source, repo: b.repo, desired: b.desired, status: b.status, restarts: b.restarts, last_exit: b.last_exit, created_at: b.created_at });
const audit = (actor, bot_id, action, detail) => db('h_audit_add', { actor, bot_id, action, detail }).catch(() => {});
const runner = (method, p, body, ms) => signedFetch(RUNNER_URL, RUNNER_SECRET, method, p, body, ms);
const nodes = require('./lib/nodes')({ RUNNER_URL, RUNNER_SECRET, audit, log: (m) => console.log('[nodes] ' + m) });
const nudge = () => { if (RUNNER_URL) nodes.nudgeAll(); };

const DB_ERRORS = { img_count: [409, 'You have reached the maximum number of images.'], img_quota: [409, 'Your image storage is full. Delete some images first.'], bot_limit: [409, 'Bot limit reached for this account.'], too_many_tokens: [400, 'You can have at most 5 API tokens.'], platform_full: [503, 'The platform is full right now. Please try again later.'], slug_taken: [409, 'That address is already taken.'], slug_reserved: [400, 'That address is reserved.'], too_many_files: [413, 'Too many files (max 300).'], too_large: [413, 'Project is too large (max 4 MB of text).'], banned: [403, 'This account is suspended.'], mem_locked: [423, 'This bot was locked because it used far too much memory. Change its code (for example fix a memory leak), then you can start it again.'], too_many_vars: [400, 'Too many variables (max 30).'] };

// ---------- auth (Discord OAuth2, identify scope only) ----------
function redirectUri() { return `${PUBLIC_URL || ''}/auth/callback`; }
app.get('/auth/login', (req, res) => {
  if (!CLIENT_ID || !PUBLIC_URL) return res.status(503).send('Login is not configured yet.');
  const state = crypto.randomBytes(16).toString('hex');
  req.session.state = state;
  // where to go after the login: only our own report page or the panel
  const nx = String(req.query.next || '');
  req.session.next = /^\/report(\?image=[a-f0-9]{16}(\.[a-z]{3,4})?)?$/.test(nx) || nx === '/dashboard' ? nx : null;
  res.redirect('https://discord.com/oauth2/authorize?' + new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: redirectUri(), response_type: 'code', scope: 'identify', state, prompt: 'none' }));
});
app.get('/auth/callback', wrap(async (req, res) => {
  const { code, state } = req.query;
  if (typeof state === 'string' && state.startsWith('d.')) return dash.callback(req, res);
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
    db('h_ip_touch', { id: du.id, ip_hash: ipHash(clientIp(req)) }).catch(() => {});
    const back = req.session.next; req.session = { uid: du.id };
    res.redirect(typeof back === 'string' && back ? back : '/dashboard');
  } catch { res.redirect('/?auth=failed'); }
}));
app.post('/auth/logout', (req, res) => { req.session = null; res.json({ ok: true }); });

app.get('/api/me', wrap(async (req, res) => {
  if (!req.session?.uid) return res.status(401).json({ error: 'login_required' });
  const u = await loadUser(req.session.uid);
  if (!u || u.banned) { req.session = null; return res.status(401).json({ error: 'login_required' }); }
  res.json({ id: u.id, username: u.username, avatar: u.avatar, admin: ADMINS.has(u.id), terms_ok: (u.terms_v || 0) >= legal.TERMS_V, terms_v: legal.TERMS_V, limits: (() => { const q = quotaOf(u); return { bots: q.bots, memoryMb: q.mem, botDefaultMb: BOT_MEM_DEFAULT, diskMb: q.disk, imgMb: q.img }; })() });
}));
let platCache = { t: 0, v: null };
app.get('/api/platform', wrap(async (req, res) => {
  if (Date.now() - platCache.t > 5000) {
    let v = { available: false };
    const cap = nodes.capacity(); v = { available: cap.available, slots: cap.slots, running: cap.running, freeMb: cap.freeMb, moreFit: cap.moreFit, servers: cap.servers, freeServers: cap.freeServers };
    platCache = { t: Date.now(), v };
  }
  res.json({ ...platCache.v, dmAvailable: !!EMERALD_BOT_TOKEN, emeraldUrl: EMERALD_URL });
}));
app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------- bots ----------
app.get('/api/bots', requireUser, wrap(async (req, res) => { res.json((await db('h_bots_list', { owner: req.user.id })).map(pub)); }));

function slugify(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30); }
const TEMPLATES = {
  discordjs: [
    { path: 'package.json', content: JSON.stringify({ name: 'my-discord-bot', version: '1.0.0', main: 'index.js', scripts: { start: 'node index.js' }, dependencies: { 'discord.js': '^14.16.3' } }, null, 2) + '\n' },
    { path: 'index.js', content: "// A tiny Discord bot with one slash command: /ping\nconst { Client, GatewayIntentBits, Events } = require('discord.js');\n\nconst client = new Client({ intents: [GatewayIntentBits.Guilds] });\n\nclient.once(Events.ClientReady, async (c) => {\n  console.log(`Logged in as ${c.user.tag}`);\n  await c.application.commands.set([{ name: 'ping', description: 'Replies with Pong!' }]);\n});\n\nclient.on(Events.InteractionCreate, async (interaction) => {\n  if (interaction.isChatInputCommand() && interaction.commandName === 'ping') {\n    await interaction.reply('Pong!');\n  }\n});\n\n// The token comes from the Environment tab (DISCORD_TOKEN), never write it in the code.\nclient.login(process.env.DISCORD_TOKEN);\n" },
  ],
  discordpy: [
    { path: 'requirements.txt', content: 'discord.py>=2.4\n' },
    { path: 'main.py', content: '# A tiny Discord bot with one slash command: /ping\nimport os\nimport discord\nfrom discord import app_commands\n\n\nclass MyBot(discord.Client):\n    def __init__(self):\n        super().__init__(intents=discord.Intents.default())\n        self.tree = app_commands.CommandTree(self)\n\n    async def setup_hook(self):\n        await self.tree.sync()\n\n\nbot = MyBot()\n\n\n@bot.tree.command(name="ping", description="Replies with Pong!")\nasync def ping(interaction: discord.Interaction):\n    await interaction.response.send_message("Pong!")\n\n\n@bot.event\nasync def on_ready():\n    print(f"Logged in as {bot.user}", flush=True)\n\n\n# The token comes from the Environment tab (DISCORD_TOKEN), never write it in the code.\nbot.run(os.environ["DISCORD_TOKEN"])\n' },
  ],
};
const fs = require('fs');
for (const [key, dir] of [['dashjs', 'dashboard-js'], ['dashpy', 'dashboard-py'], ['modjs', 'moderation-js'], ['funjs', 'fun-js']]) {
  TEMPLATES[key] = fs.readdirSync(path.join(__dirname, 'templates', dir), { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name).map((f) => ({ path: f, content: fs.readFileSync(path.join(__dirname, 'templates', dir, f), 'utf8') }));
}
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

const needTerms = (req, res, next) => ((req.user.terms_v || 0) >= legal.TERMS_V || ADMINS.has(String(req.user.id)) ? next() : res.status(403).json({ error: 'terms_required' }));
const SLUG_BAD = /(?:^|-)(?:discord|nitro|steam|official|support|staff|moderator|mod|admin|emerald|ddos|hack|hacker|nuke|nuker|raid|grabber|stealer|phish|phishing|cheat|exploit|porn|nsfw|xxx|nazi|rat|botnet|miner|crypto)(?:-|$)/i;
app.post('/api/bots', requireUser, needTerms, limitCreate, wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim().replace(/[\u0000-\u001f]/g, '');
  const slug = String(b.slug || slugify(name));
  const runtime = b.runtime, source = b.source || 'empty';
  if (!name || name.length > 40) return res.status(400).json({ error: 'Name must be 1–40 characters.' });
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: 'Address must be 3–30 characters: letters, numbers and dashes.' });
  if (['images', 'report', 'rules', 'terms', 'privacy', 'account', 'activity'].includes(slug) || (SLUG_BAD.test(slug) && !ADMINS.has(req.user.id)) || (SLUG_BAD.test(name.replace(/\s+/g, '-')) && !ADMINS.has(req.user.id))) return res.status(400).json({ error: 'That name or address is not allowed (it looks like impersonation or forbidden software). Please choose another.' });
  if (!['node', 'python'].includes(runtime)) return res.status(400).json({ error: 'Choose Node.js or Python.' });
  if (!['empty', 'github', 'upload'].includes(source)) return res.status(400).json({ error: 'Bad source.' });
  const template = ['discordjs', 'discordpy', 'dashjs', 'dashpy', 'modjs', 'funjs'].includes(b.template) ? b.template : null;
  const start = String(b.start_cmd || (runtime === 'node' ? (source === 'empty' && !template ? 'node index.js' : 'npm start') : 'python main.py')).trim();
  if (!validStart(runtime, start)) return res.status(400).json({ error: runtime === 'node' ? 'Start command must be "npm start", "npm run <script>" or "node <file>".' : 'Start command must be "python <file>".' });
  const myQ = quotaOf(await loadUser(req.user.id));
  if ((await db('h_bots_list', { owner: req.user.id })).length >= myQ.bots) return res.status(409).json({ error: myQ.bots > 3 ? `Bot limit reached: your account can host ${myQ.bots} bots.` : DB_ERRORS.bot_limit[1] });
  if (!ADMINS.has(req.user.id) && myQ.bots <= 3) {
    if (MIN_AGE_DAYS > 0 && discordAgeDays(req.user.id) < MIN_AGE_DAYS) return res.status(403).json({ error: `Your Discord account must be at least ${MIN_AGE_DAYS} days old to host a bot. This protects the free service from abuse.` });
    const ih = ipHash(clientIp(req));
    await db('h_ip_touch', { id: req.user.id, ip_hash: ih });
    const chk = await db('h_ip_check', { ip_hash: ih });
    if (!chk.allowed) return res.status(409).json({ error: 'The free limit is 3 bots per person. Other accounts on your network already use the free slots. If you share a network with family or friends, ask the admin to allow it.' });
  }
  if (template && { discordjs: 'node', dashjs: 'node', modjs: 'node', funjs: 'node', discordpy: 'python', dashpy: 'python' }[template] !== runtime) return res.status(400).json({ error: 'That starter needs a different language.' });
  let imported = null, repo = null;
  if (source === 'github') { const z = await fetchGithubZip(b.repo); imported = importZip(z.buf); repo = z.repo; if (!imported.files.length) return res.status(400).json({ error: 'No usable text files found in that repository.' }); }
  const bot = await db('h_bot_create', { owner: req.user.id, name, slug, runtime, start_cmd: start, source, repo });
  if (imported) await db('h_files_replace', { bot_id: bot.id, files: imported.files });
  else if (template) { for (const f of TEMPLATES[template]) await db('h_file_put', { bot_id: bot.id, path: f.path, content: f.content }); }
  else if (source === 'empty') await db('h_file_put', { bot_id: bot.id, path: runtime === 'node' ? 'index.js' : 'main.py', content: runtime === 'node' ? "// Your bot's entry point\nconsole.log('Hello from Emerald Hosting!');\nsetInterval(() => {}, 60000);\n" : "# Your bot's entry point\nimport time\nprint('Hello from Emerald Hosting!', flush=True)\nwhile True:\n    time.sleep(60)\n" });
  if (template && template.startsWith('dash')) { Object.assign(bot, await db('h_bot_update', { id: bot.id, owner: req.user.id, dash_enabled: true, dash_access: 'login' })); }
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
  if (b.mem_mb !== undefined) {
    const m = Number(b.mem_mb), q = quotaOf(await loadUser(req.user.id));
    if (!Number.isInteger(m) || m < BOT_MEM_MIN || m > q.mem) return res.status(400).json({ error: `Memory must be between ${BOT_MEM_MIN} and ${q.mem} MB (your account total).` });
    if (cur.desired === 'running') {
      const others = (await db('h_bots_list', { owner: req.user.id })).filter((x) => x.id !== cur.id && x.desired === 'running').reduce((a, x) => a + (x.mem_mb || BOT_MEM_DEFAULT), 0);
      if (others + m > q.mem) return res.status(409).json({ error: `Your other running bots already use ${others} MB of your ${q.mem} MB. This bot can have at most ${Math.max(0, q.mem - others)} MB while they run.` });
    }
    patch.mem_mb = m;
  }
  if (b.auto_restart !== undefined) patch.auto_restart = !!b.auto_restart;
  if (b.notify_dm !== undefined) patch.notify_dm = !!b.notify_dm;
  if (b.dash_enabled !== undefined) patch.dash_enabled = !!b.dash_enabled;
  if (b.dash_access !== undefined) {
    if (!['public', 'login', 'allow', 'owner'].includes(b.dash_access)) return res.status(400).json({ error: 'Bad access mode.' });
    patch.dash_access = b.dash_access;
  }
  if (b.dash_allow !== undefined) {
    const ids = Array.isArray(b.dash_allow) ? b.dash_allow : String(b.dash_allow).split(/[\s,;]+/);
    const clean = [...new Set(ids.map((x) => String(x).trim()).filter(Boolean))];
    if (clean.length > 100 || clean.some((x) => !/^\d{15,22}$/.test(x))) return res.status(400).json({ error: 'The allow list needs Discord user IDs (numbers, up to 100).' });
    patch.dash_allow = clean;
  }
  if (b.webhook !== undefined) {
    const w = String(b.webhook).trim();
    if (w && !/^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{20,100}$/.test(w)) return res.status(400).json({ error: 'That is not a Discord webhook URL.' });
    patch.webhook_enc = w ? encrypt(w) : '';
  }
  const updated = await db('h_bot_update', patch);
  dash.invalidate(req.bot.slug);
  res.json(pub(updated));
}));
app.delete('/api/bots/:id', requireUser, limitWrite, loadBot, wrap(async (req, res) => {
  await db('h_bot_desired', { id: req.bot.id, owner: req.user.id, desired: 'stopped' });
  await db('h_bot_delete', { id: req.bot.id, owner: req.user.id });
  audit(req.user.id, null, 'bot_deleted', req.bot.name);
  nudge();
  res.json({ ok: true });
}));

// moderation: scan before every start; high-confidence abuse cannot run, repeat offenders are suspended
async function moderate(user, botRow) {
  const r = modScan(await db('h_files_get', { bot_id: botRow.id }));
  if (r.warns.length) audit(user.id, botRow.id, 'mod_warn', modSummary(r.warns).slice(0, 280));
  if (!r.blocks.length) return;
  await audit(user.id, botRow.id, 'mod_block', modSummary(r.blocks).slice(0, 280));
  await db('h_bot_lock', { id: botRow.id }).catch(() => {});
  let strikes = 0; try { strikes = (await db('h_mod_strikes', { actor: user.id })).n; } catch {}
  if (strikes >= 3 && !ADMINS.has(String(user.id))) { await db('h_user_ban', { id: String(user.id), banned: true }).catch(() => {}); userCache.delete(String(user.id)); audit(user.id, null, 'mod_autoban', `${strikes} blocked starts in 7 days`); nudge(); throw Object.assign(new Error('Your account was suspended after repeated attempts to run forbidden software. Contact the developer if you think this is a mistake.'), { status: 403 }); }
  throw Object.assign(new Error(`Moderation blocked this bot: ${modSummary(r.blocks)}. This kind of software is not allowed on Emerald Hosting. Remove it from your files to start the bot (strike ${strikes} of 3).`), { status: 403 });
}
async function doPower(user, botRow, action) {
  if (action !== 'stop' && !(await db('h_files_list', { bot_id: botRow.id })).length) throw Object.assign(new Error('Add some files first.'), { status: 400 });
  if (action !== 'stop' && !ADMINS.has(String(user.id))) await moderate(user, botRow);
  if (action !== 'stop') {
    const mine = await db('h_bots_list', { owner: user.id }), q = quotaOf(await loadUser(user.id));
    const others = mine.filter((x) => x.id !== botRow.id && x.desired === 'running').reduce((a, x) => a + (x.mem_mb || BOT_MEM_DEFAULT), 0), my = (mine.find((x) => x.id === botRow.id) || botRow).mem_mb || BOT_MEM_DEFAULT;
    if (others + my > q.mem) throw Object.assign(new Error(`Not enough memory in your account: you have ${q.mem} MB in total, your other running bots use ${others} MB and this bot needs ${my} MB. Lower its memory in Settings or stop another bot first.`), { status: 409 });
    if (!(await nodes.userNode(user.id, false))) throw Object.assign(new Error('All servers are in use right now. Every account gets its own server, so please try again a bit later.'), { status: 503 });
  }
  const bot = await db('h_bot_desired', { id: botRow.id, owner: user.id, desired: action === 'stop' ? 'stopped' : 'running', bump: action === 'restart' });
  audit(user.id, bot.id, 'bot_' + action, bot.name);
  if (action !== 'stop') await nodes.scheduleNow();
  if (action === 'stop') { await db('h_bot_status', { id: bot.id, status: 'stopped', last_exit: null, restarts: 0 }).catch(() => {}); bot.status = 'stopped'; }
  nodes.nudgeBot(bot);
  return bot;
}
app.post('/api/bots/:id/power', requireUser, limitPower, loadBot, (req, res, next) => ((req.body || {}).action === 'stop' ? next() : needTerms(req, res, next)), wrap(async (req, res) => {
  const action = (req.body || {}).action;
  if (!['start', 'stop', 'restart'].includes(action)) return res.status(400).json({ error: 'Bad action.' });
  res.json(pub(await doPower(req.user, req.bot, action)));
}));
// send a line to the bot's standard input (console input box)
const limitStdin = rateLimit({ windowMs: 60000, limit: 40, keyGenerator: (r) => r.user?.id || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'Slow down a little.' } });
app.post('/api/bots/:id/stdin', requireUser, loadBot, limitStdin, wrap(async (req, res) => {
  const line = (req.body || {}).line;
  if (typeof line !== 'string' || !line.length || line.length > 500) return res.status(400).json({ error: 'Type something up to 500 characters.' });
  try { await nodes.callBot(req.bot, 'POST', `/bots/${req.bot.id}/stdin`, { line }, 5000); } catch (e) { return res.status(e.status === 429 ? 429 : 409).json({ error: e.status === 429 ? 'The bot is not reading its input.' : 'The bot is not running.' }); }
  res.json({ ok: true });
}));

// copy a bot (files only, never variables) into a new bot; counts toward the 3-bot limit
app.post('/api/bots/:id/clone', requireUser, requireCookie, loadBot, limitCreate, wrap(async (req, res) => {
  if ((await db('h_bots_list', { owner: req.user.id })).length >= quotaOf(await loadUser(req.user.id)).bots) return res.status(409).json({ error: DB_ERRORS.bot_limit[1] });
  const files = await db('h_files_get', { bot_id: req.bot.id });
  const base = req.bot.slug.replace(/-copy(-\d+)?$/, '').slice(0, 22);
  let bot = null;
  for (let i = 1; i <= 6 && !bot; i++) {
    const slug = i === 1 ? `${base}-copy` : `${base}-copy-${i}`;
    try { bot = await db('h_bot_create', { owner: req.user.id, name: (req.bot.name + ' copy').slice(0, 40), slug, runtime: req.bot.runtime, start_cmd: req.bot.start_cmd, source: 'empty', repo: null }); }
    catch (e) { if (e.message !== 'slug_taken') throw e; }
  }
  if (!bot) return res.status(409).json({ error: 'Could not find a free address for the copy.' });
  if (files.length) await db('h_files_replace', { bot_id: bot.id, files });
  audit(req.user.id, bot.id, 'bot_cloned', req.bot.slug);
  res.status(201).json(pub(bot));
}));

// check the bot token saved in DISCORD_TOKEN against Discord (only name/id/avatar come back, never the token)
const limitTok = rateLimit({ windowMs: 10 * 60000, limit: 20, keyGenerator: (r) => r.user?.id || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'Please wait a few minutes before checking again.' } });
app.post('/api/bots/:id/token-check', requireUser, requireCookie, loadBot, limitTok, wrap(async (req, res) => {
  const e = (await db('h_env_get', { bot_id: req.bot.id })).find((x) => x.key === 'DISCORD_TOKEN');
  if (!e) return res.json({ ok: false, reason: 'missing' });
  let tok; try { tok = decrypt(e.value_enc); } catch { return res.json({ ok: false, reason: 'unreadable' }); }
  try {
    const r = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: 'Bot ' + tok }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401) return res.json({ ok: false, reason: 'invalid' });
    if (!r.ok) return res.json({ ok: false, reason: 'unavailable' });
    const u = await r.json();
    res.json({ ok: true, id: String(u.id), name: u.username, avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : null });
  } catch { res.json({ ok: false, reason: 'unavailable' }); }
}));
app.get('/api/bots/:id/dash-stats', requireUser, loadBot, (req, res) => res.json(dash.stats(req.bot.slug)));

// search text inside the bot's files (case-insensitive), capped
app.get('/api/bots/:id/search', requireUser, loadBot, wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80).toLowerCase();
  if (q.length < 2) return res.status(400).json({ error: 'Type at least 2 characters.' });
  const out = [];
  for (const f of await db('h_files_get', { bot_id: req.bot.id })) {
    const lines = f.content.split('\n');
    for (let i = 0; i < lines.length && out.length < 60; i++) if (lines[i].toLowerCase().includes(q)) out.push({ path: f.path, line: i + 1, text: lines[i].trim().slice(0, 160) });
    if (out.length >= 60) break;
  }
  res.json(out);
}));

const limitHook = rateLimit({ windowMs: 10 * 60000, limit: 6, keyGenerator: (r) => r.user?.id || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'Please wait a few minutes before testing again.' } });
// Direct message from the Emerald bot (needs EMERALD_BOT_TOKEN on this service). Returns true/false, never throws.
const EMERALD_BOT_TOKEN = process.env.EMERALD_BOT_TOKEN || '';
const EMERALD_URL = /^https:\/\/[a-z0-9.-]+(?:\/[^\s]*)?$/i.test(process.env.EMERALD_URL || '') ? process.env.EMERALD_URL.replace(/\/+$/, '') : '';
const DEV_ID = /^\d{15,25}$/.test(process.env.DEV_DISCORD_ID || '') ? process.env.DEV_DISCORD_ID : null; // set DEV_DISCORD_ID in the environment; without it the live Discord status stays offline
async function dmUser(userId, content) {
  if (!EMERALD_BOT_TOKEN || !/^\d{15,25}$/.test(String(userId))) return false;
  const h = { authorization: 'Bot ' + EMERALD_BOT_TOKEN, 'content-type': 'application/json' };
  try {
    const c = await fetch('https://discord.com/api/v10/users/@me/channels', { method: 'POST', headers: h, signal: AbortSignal.timeout(8000), body: JSON.stringify({ recipient_id: String(userId) }) });
    if (!c.ok) return false;
    const ch = await c.json();
    if (!/^\d{15,25}$/.test(String(ch.id))) return false;
    const m = await fetch('https://discord.com/api/v10/channels/' + ch.id + '/messages', { method: 'POST', headers: h, signal: AbortSignal.timeout(8000), body: JSON.stringify({ content: String(content).slice(0, 1800), allowed_mentions: { parse: [] } }) });
    return m.ok;
  } catch { return false; }
}
app.post('/api/bots/:id/dm-test', requireUser, requireCookie, loadBot, limitHook, wrap(async (req, res) => {
  if (!EMERALD_BOT_TOKEN) return res.status(503).json({ error: 'Direct messages are not set up on this platform yet.' });
  const ok = await dmUser(req.user.id, `✅ Test message for **${String(req.bot.name).slice(0, 40)}**. If you can read this, crash alerts by direct message work.`);
  if (!ok) return res.status(502).json({ error: 'Discord blocked the message. Turn on "Direct Messages" for servers you share with Emerald (User Settings, Content & Social, Social Permissions), then try again.' });
  res.json({ ok: true });
}));
// live status of the developer (public, cached; data comes from the Lanyard presence API)
// The profile (picture, name, tag) is always shown, even when Discord says offline or the status service is down. Live status is added on top when available.
const DEV_PROFILE = { username: 'Anton23456', handle: 'anton234560105', avatar: 'https://cdn.discordapp.com/avatars/1496498092004868279/5db79298bb9baffe223a02d989e9061b.png?size=128', tag: 'ANBS', tagBadge: 'https://cdn.discordapp.com/guild-tag-badges/1494720909645189252/344636899e7eb3b32b36250bb97bd6bf.png?size=64' };
let devProfile = { ...DEV_PROFILE };
let devCache = { t: 0, v: { ...DEV_PROFILE, live: false, status: 'offline', customStatus: null, activities: [], platform: null } };
app.get('/api/public/dev-presence', wrap(async (req, res) => {
  res.set('Cache-Control', 'public, max-age=10');
  if (DEV_ID && Date.now() - devCache.t > 15000) {
    let v = { ...devProfile, live: false, status: 'offline', customStatus: null, activities: [], platform: null };
    try {
      const j = await (await fetch('https://api.lanyard.rest/v1/users/' + DEV_ID, { signal: AbortSignal.timeout(5000) })).json();
      if (j.success) {
        const d = j.data, u = d.discord_user || {}, act = (d.activities || []).filter((a) => a.type !== 4), cs = (d.activities || []).find((a) => a.type === 4);
        const t = (x, n) => (x == null ? null : String(x).slice(0, n));
        const pg = u.primary_guild || {};
        devProfile = {
          username: t(u.global_name || u.username, 40) || devProfile.username, handle: t(u.username, 40) || devProfile.handle,
          avatar: u.avatar && /^[a-f0-9_]+$/i.test(u.avatar) && /^\d+$/.test(String(u.id)) ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : devProfile.avatar,
          tag: t(pg.tag, 8) || devProfile.tag,
          tagBadge: pg.badge && /^[a-f0-9_]+$/i.test(pg.badge) && /^\d+$/.test(String(pg.identity_guild_id)) ? `https://cdn.discordapp.com/guild-tag-badges/${pg.identity_guild_id}/${pg.badge}.png?size=64` : devProfile.tagBadge,
        };
        v = { ...devProfile, live: true, status: ['online', 'idle', 'dnd'].includes(d.discord_status) ? d.discord_status : 'offline',
          customStatus: cs ? { text: t(cs.state, 80) || '', emoji: cs.emoji ? t(cs.emoji.name, 20) : null } : null,
          activities: act.slice(0, 3).map((a) => ({ name: t(a.name, 60), details: t(a.details, 80), state: t(a.state, 80), type: a.type })),
          platform: d.active_on_discord_mobile ? 'mobile' : d.active_on_discord_desktop ? 'desktop' : d.active_on_discord_web ? 'web' : null };
      }
    } catch {}
    devCache = { t: Date.now(), v };
  }
  res.json(devCache.v);
}));
// send a test message to the saved crash-alert webhook
app.post('/api/bots/:id/webhook-test', requireUser, requireCookie, loadBot, limitHook, wrap(async (req, res) => {
  if (!req.bot.webhook_enc) return res.status(400).json({ error: 'No webhook is saved yet.' });
  let url; try { url = decrypt(req.bot.webhook_enc); } catch { return res.status(400).json({ error: 'The saved webhook could not be read. Save it again.' }); }
  if (!/^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\//.test(url)) return res.status(400).json({ error: 'Bad webhook.' });
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000), body: JSON.stringify({ username: 'Emerald Hosting', allowed_mentions: { parse: [] }, content: `✅ Test alert for **${String(req.bot.name).slice(0, 40)}**. If you can read this, crash alerts work.` }) }).catch(() => null);
  if (!r || !r.ok) return res.status(502).json({ error: 'Discord did not accept the webhook. Is it still valid?' });
  res.json({ ok: true });
}));

app.get('/api/bots/:id/export', requireUser, loadBot, wrap(async (req, res) => {
  const files = await db('h_files_get', { bot_id: req.bot.id });
  res.set({ 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${req.bot.slug}.zip"` });
  res.send(makeZip(files));
}));

app.post('/api/bots/:id/deploy', requireUser, limitPower, loadBot, wrap(async (req, res) => {
  if (req.bot.source !== 'github' || !req.bot.repo) return res.status(400).json({ error: 'Only GitHub bots can be re-deployed from the repository.' });
  const z = await fetchGithubZip(req.bot.repo), imp = importZip(z.buf);
  if (!imp.files.length) return res.status(400).json({ error: 'No usable text files found in that repository.' });
  await db('h_files_replace', { bot_id: req.bot.id, files: imp.files });
  const bot = await db('h_bot_desired', { id: req.bot.id, owner: req.user.id, desired: 'running', bump: true });
  await nodes.scheduleNow();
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

// ---------- rule-based auto-fix (no AI): checks the code, proposes verified fixes, applies on request ----------
const limitFix = rateLimit({ windowMs: 60000, limit: 12, keyGenerator: (r) => r.session?.uid || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'Slow down a little.' } });
app.post('/api/bots/:id/autofix', requireUser, limitFix, loadBot, wrap(async (req, res) => {
  const files = await db('h_files_get', { bot_id: req.bot.id });
  let logText = '';
  try { const r = await nodes.callBot(req.bot, 'GET', `/bots/${req.bot.id}/logs?after=0`, undefined, 6000); logText = r.lines.slice(-80).map((l) => l.m).join('\n'); } catch {}
  const r = await autofix(files, req.bot.runtime, logText);
  const out = r.fixes.filter((f) => validPath(f.path) && typeof f.content === 'string' && f.content.length <= 500000);
  if ((req.body || {}).apply === true) {
    for (const f of out) await db('h_file_put', { bot_id: req.bot.id, path: f.path, content: f.content });
    audit(req.user.id, req.bot.id, 'autofix', out.map((f) => f.path).join(',').slice(0, 200));
    dash.invalidate(req.bot.slug);
  }
  res.json({ applied: (req.body || {}).apply === true && out.length > 0, fixes: out.map((f) => ({ path: f.path, notes: f.notes })), notes: r.notes });
}));

// ---------- live logs / stats (proxied to the runner) ----------
app.get('/api/bots/:id/logs', requireUser, loadBot, wrap(async (req, res) => {
  const after = Math.max(0, parseInt(req.query.after, 10) || 0);
  if (!RUNNER_URL) return res.status(503).json({ error: 'runner_unavailable' });
  try { res.json(await nodes.callBot(req.bot, 'GET', `/bots/${req.bot.id}/logs?after=${after}`, undefined, 6000)); } catch { res.status(502).json({ error: 'runner_unavailable' }); }
}));
app.get('/api/activity', requireUser, wrap(async (req, res) => { res.json(await db('h_audit_list', { actor: req.user.id })); }));

// ---------- API tokens (for your own scripts and external AI tools) ----------
app.get('/api/tokens', requireUser, requireCookie, wrap(async (req, res) => { res.json(await db('h_token_list', { owner: req.user.id })); }));
app.post('/api/tokens', requireUser, requireCookie, limitWrite, wrap(async (req, res) => {
  const name = String((req.body || {}).name || '').trim().replace(/[\u0000-\u001f]/g, '').slice(0, 40);
  if (!name) return res.status(400).json({ error: 'Give the token a name.' });
  const token = 'ehk_' + crypto.randomBytes(24).toString('hex');
  const t = await db('h_token_create', { owner: req.user.id, name, hash: sha256(token) });
  audit(req.user.id, null, 'token_created', name);
  res.status(201).json({ id: t.id, name: t.name, token });
}));
app.delete('/api/tokens/:id', requireUser, requireCookie, limitWrite, wrap(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  await db('h_token_delete', { id: req.params.id, owner: req.user.id });
  res.json({ ok: true });
}));

// ---------- built-in AI assistant (bring your own API key; the key is encrypted and never sent back) ----------
const aiModels = Object.fromEntries(Object.entries(ai.PROVIDERS).map(([k, v]) => [k, { label: v.label, models: v.models }]));
app.get('/api/ai/settings', requireUser, requireCookie, wrap(async (req, res) => {
  const s = await db('h_ai_get', { owner: req.user.id });
  res.json({ providers: aiModels, provider: s ? s.provider : null, model: s ? s.model : null, hasKey: !!s });
}));
app.put('/api/ai/settings', requireUser, requireCookie, limitWrite, wrap(async (req, res) => {
  const { provider, model, key } = req.body || {};
  if (!ai.PROVIDERS[provider]) return res.status(400).json({ error: 'Choose a provider.' });
  if (typeof model !== 'string' || !/^[A-Za-z0-9._:/-]{1,80}$/.test(model)) return res.status(400).json({ error: 'Bad model name.' });
  const cur = await db('h_ai_get', { owner: req.user.id });
  let key_enc;
  if (key) { if (typeof key !== 'string' || !/^[A-Za-z0-9._~+\/=-]{10,300}$/.test(key)) return res.status(400).json({ error: 'That does not look like an API key.' }); key_enc = encrypt(key); }
  else if (cur) key_enc = cur.key_enc;
  else return res.status(400).json({ error: 'Paste your API key.' });
  await db('h_ai_put', { owner: req.user.id, provider, model, key_enc });
  audit(req.user.id, null, 'ai_configured', provider);
  res.json({ ok: true });
}));
app.delete('/api/ai/settings', requireUser, requireCookie, limitWrite, wrap(async (req, res) => { await db('h_ai_delete', { owner: req.user.id }); res.json({ ok: true }); }));

const limitAi = rateLimit({ windowMs: 3600000, limit: 30, keyGenerator: (r) => r.user?.id || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'You sent many AI messages. Please wait a bit.' } });
app.post('/api/bots/:id/ai', requireUser, requireCookie, loadBot, limitAi, wrap(async (req, res) => {
  const s = await db('h_ai_get', { owner: req.user.id });
  if (!s) return res.status(400).json({ error: 'Set up the AI assistant first (add your own API key).' });
  const messages = ai.cleanMessages((req.body || {}).messages);
  const bot = req.bot;
  const runTool = async (name, a) => {
    switch (name) {
      case 'list_files': return await db('h_files_list', { bot_id: bot.id });
      case 'read_file': { if (!validPath(a.path)) return { error: 'Bad path.' }; const f = (await db('h_files_get', { bot_id: bot.id })).find((x) => x.path === a.path); return f ? { path: f.path, content: f.content.slice(0, 20000), truncated: f.content.length > 20000 } : { error: 'File not found.' }; }
      case 'write_file': { if (!validPath(a.path) || typeof a.content !== 'string' || a.content.length > 500000 || a.content.includes('\u0000')) return { error: 'Bad path or content (text only, max 500 KB).' }; await db('h_file_put', { bot_id: bot.id, path: a.path, content: a.content }); audit(req.user.id, bot.id, 'ai_write_file', a.path); return { ok: true }; }
      case 'delete_file': { if (!validPath(a.path)) return { error: 'Bad path.' }; await db('h_file_delete', { bot_id: bot.id, path: a.path }); audit(req.user.id, bot.id, 'ai_delete_file', a.path); return { ok: true }; }
      case 'get_logs': { try { const r = await nodes.callBot(bot, 'GET', `/bots/${bot.id}/logs?after=0`, undefined, 6000); return { state: r.state, lines: r.lines.slice(-60).map((l) => l.m) }; } catch { return { error: 'Logs are not available right now.' }; } }
      case 'get_status': { const b = await db('h_bot_get', { id: bot.id, owner: req.user.id }); return { status: b.status, desired: b.desired, restarts: b.restarts, last_exit: b.last_exit }; }
      case 'list_env_names': return (await db('h_env_get', { bot_id: bot.id })).map((e) => e.key);
      case 'restart_bot': { const b = await doPower(req.user, bot, 'restart'); return { status: b.status, note: 'Restart requested. It takes a few seconds; check get_logs.' }; }
      case 'stop_bot': { const b = await doPower(req.user, bot, 'stop'); return { status: b.status }; }
      default: return { error: 'Unknown tool.' };
    }
  };
  let key;
  try { key = decrypt(s.key_enc); } catch { return res.status(400).json({ error: 'Please enter your API key again.' }); }
  const files = await db('h_files_list', { bot_id: bot.id });
  const system = ai.SYSTEM + `\n\nThis bot: name "${bot.name}", runtime ${bot.runtime}, start command "${bot.start_cmd}", status ${bot.status}. Files: ${files.map((f) => f.path).join(', ') || '(none yet)'}.`;
  const out = await ai.chat({ provider: s.provider, model: s.model, key, system, messages, runTool });
  audit(req.user.id, bot.id, 'ai_message', `${out.steps.length} steps`);
  res.json(out);
}));

// ---------- admin ----------
app.post('/api/admin/dash/:id', requireUser, requireAdmin, limitWrite, wrap(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const b = await db('h_bot_get', { id: req.params.id });
  if (!b) return res.status(404).json({ error: 'not_found' });
  await db('h_bot_update', { id: b.id, dash_admin_off: (req.body || {}).off !== false });
  dash.invalidate(b.slug);
  audit(req.user.id, b.id, 'admin_dash_' + ((req.body || {}).off !== false ? 'off' : 'on'), b.slug);
  res.json({ ok: true });
}));
app.get('/api/admin/ips', requireUser, requireAdmin, wrap(async (req, res) => { res.json(await db('h_admin_ips', {})); }));
app.post('/api/admin/ip-allow', requireUser, requireAdmin, limitWrite, wrap(async (req, res) => {
  const { ip_hash, allow } = req.body || {};
  if (!/^[0-9a-f]{40}$/.test(String(ip_hash))) return res.status(400).json({ error: 'Bad network id.' });
  await db('h_ip_allow_set', { ip_hash, allow: allow !== false, note: 'allowed by admin' });
  audit(req.user.id, null, 'admin_ip_allow', allow !== false ? 'allow' : 'remove');
  res.json({ ok: true });
}));
app.get('/api/admin/nodes', requireUser, requireAdmin, wrap(async (req, res) => { res.json(nodes.snapshot()); }));
let clusterDb = { at: 0, v: null };
app.get('/api/admin/cluster', requireUser, requireAdmin, wrap(async (req, res) => {
  nodes.pingAll();
  if (Date.now() - clusterDb.at > 15000) {
    clusterDb.at = Date.now(); const t0 = Date.now();
    try { const s = await db('h_stats', {}); clusterDb.v = { ok: true, ms: Date.now() - t0, sizeMb: Math.round(Number(s.size || 0) / 1048576 * 10) / 10, users: s.users, bots: s.bots, running: s.running, images: s.images, audit: s.audit, conns: s.conns, maxConns: s.maxConns, tables: s.tables, uptime: s.uptime, cache: s.cache }; }
    catch { clusterDb.v = { ok: false, ms: null }; }
  }
  res.json({ at: Date.now(), nodes: nodes.snapshot(), db: clusterDb.v, panel: { rssMb: Math.round(process.memoryUsage().rss / 1048576), uptime: Math.round(process.uptime()) } });
}));
app.get('/api/admin/flags', requireUser, requireAdmin, wrap(async (req, res) => { res.json(await db('h_mod_flags', {})); }));
app.get('/api/admin/bots', requireUser, requireAdmin, wrap(async (req, res) => { res.json(await db('h_admin_list', {})); }));
app.post('/api/admin/ban', requireUser, requireAdmin, limitWrite, wrap(async (req, res) => {
  const { id, banned } = req.body || {};
  if (!/^[0-9]{5,30}$/.test(String(id)) || ADMINS.has(String(id))) return res.status(400).json({ error: 'Bad user.' });
  await db('h_user_ban', { id: String(id), banned: banned !== false });
  userCache.delete(String(id)); audit(req.user.id, null, 'admin_ban', String(id)); nudge();
  res.json({ ok: true });
}));
app.get('/api/admin/users', requireUser, requireAdmin, wrap(async (req, res) => { res.json(await db('h_admin_users', {})); }));
// Per-account limits. Only an admin session can change them (not an API token, not a bot), values are whole numbers inside fixed
// ranges, and the database clamps them again. Running bots pick the change up within seconds.
app.post('/api/admin/quota', requireUser, requireAdmin, requireCookie, limitWrite, wrap(async (req, res) => {
  const b = req.body || {}, id = String(b.id);
  if (!/^[0-9]{5,30}$/.test(id)) return res.status(400).json({ error: 'Bad user.' });
  if (b.reset === true) { await db('h_user_quota', { id, reset: 'true' }); userCache.delete(id); audit(req.user.id, null, 'admin_quota', `${id} reset to default`); nudge(); return res.json({ ok: true, quota: {} }); }
  const p = { id };
  for (const k of Object.keys(QUOTA_MAX)) {
    if (b[k] === undefined || b[k] === null || b[k] === '') continue;
    const v = Number(b[k]);
    if (!Number.isInteger(v) || v < QUOTA_DEFAULT[k] || v > QUOTA_MAX[k]) return res.status(400).json({ error: `${k} must be a whole number from ${QUOTA_DEFAULT[k]} to ${QUOTA_MAX[k]}.` });
    p[k] = String(v);
  }
  if (Object.keys(p).length < 2) return res.status(400).json({ error: 'Nothing to change.' });
  const r = await db('h_user_quota', p);
  userCache.delete(id); audit(req.user.id, null, 'admin_quota', `${id} ${JSON.stringify(r.quota)}`); nudge();
  res.json({ ok: true, quota: r.quota });
}));
app.post('/api/admin/stop/:id', requireUser, requireAdmin, limitWrite, wrap(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const bot = await db('h_bot_get', { id: req.params.id });
  if (!bot) return res.status(404).json({ error: 'not_found' });
  await db('h_bot_desired', { id: bot.id, owner: bot.owner_id, desired: 'stopped' });
  audit(req.user.id, bot.id, 'admin_stop', bot.name); nudge();
  res.json({ ok: true });
}));

async function notifyWebhook(botId, status, reason) {
  const bot = await db('h_bot_get', { id: botId });
  if (!bot) return;
  const text = `⚠️ Your bot **${String(bot.name).slice(0, 40)}** stopped (${status}).\nReason: ${String(reason || 'unknown').slice(0, 300)}\nOpen the panel to read the logs: ${PUBLIC_URL}/${bot.slug}`;
  if (bot.notify_dm && bot.owner_id) dmUser(bot.owner_id, text).catch(() => {});
  if (!bot.webhook_enc) return;
  const url = decrypt(bot.webhook_enc);
  if (!/^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\//.test(url)) return;
  await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ username: 'Emerald Hosting', allowed_mentions: { parse: [] }, content: `⚠️ Your bot **${String(bot.name).slice(0, 40)}** stopped (${status}).\nReason: ${String(reason || 'unknown').slice(0, 300)}\nOpen the panel to read the logs: ${PUBLIC_URL}/${bot.slug}` }) });
}

// ---------- internal API for the runner (HMAC-signed, not usable from a browser) ----------
const internal = express.Router();
// every node signs with its own derived secret; the node id header only selects which secret to check against
internal.use((req, res, next) => {
  const id = String(req.headers['x-node'] || 'main');
  if (!nodes.validId(id)) return res.status(401).json({ error: 'unauthorized' });
  verifySigned(nodes.secretFor(id))(req, res, () => { req.nodeId = id; next(); });
});
internal.post('/node/hello', wrap(async (req, res) => {
  if (req.nodeId === 'main' || !nodes.hello(req.nodeId, String((req.body || {}).url || ''), (req.body || {}).info)) return res.status(400).json({ error: 'bad_request' });
  res.json({ ok: true });
}));
internal.get('/desired', wrap(async (req, res) => { res.json((await db('h_desired_list', {})).filter((b) => b.node === req.nodeId).map(({ status, node, ...rest }) => rest)); }));
internal.get('/bundle/:id', wrap(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'bad_id' });
  const bot = await db('h_bot_get', { id: req.params.id });
  if (!bot || bot.desired !== 'running' || bot.node !== req.nodeId) return res.status(404).json({ error: 'not_found' });
  { const mr = modScan(await db('h_files_get', { bot_id: bot.id })); if (mr.blocks.length) { await audit(bot.owner_id, bot.id, 'mod_runner_block', modSummary(mr.blocks).slice(0, 280)); await db('h_bot_status', { id: bot.id, status: 'error', last_exit: ('Blocked by moderation: ' + modSummary(mr.blocks)).slice(0, 290), restarts: 0 }).catch(() => {}); return res.status(404).json({ error: 'not_found' }); } }
  const env = {};
  for (const e of await db('h_env_get', { bot_id: bot.id })) { try { env[e.key] = decrypt(e.value_enc); } catch {} }
  res.json({ platform: { EMERALD_SECRET: dash.secretFor(bot.id), EMERALD_BASE: `${PUBLIC_URL}/d/${bot.slug}` }, id: bot.id, rev: bot.rev, auto_restart: bot.auto_restart !== false, slug: bot.slug, runtime: bot.runtime, start_cmd: bot.start_cmd, files: await db('h_files_get', { bot_id: bot.id }), env });
}));
internal.post('/lock', wrap(async (req, res) => {
  if (!UUID.test(String((req.body || {}).id))) return res.status(400).json({ error: 'bad_request' });
  const bot = await db('h_bot_get', { id: req.body.id });
  if (!bot || bot.node !== req.nodeId) return res.status(404).json({ error: 'not_found' }); // a node may only act on bots that are assigned to it
  await db('h_bot_lock', { id: bot.id });
  const reason = String(req.body.reason || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200);
  if (req.body.strike === true) {
    await audit(bot.owner_id, bot.id, 'mod_block', ('Runtime: ' + reason).slice(0, 280));
    let strikes = 0; try { strikes = (await db('h_mod_strikes', { actor: bot.owner_id })).n; } catch {}
    if (strikes >= 3 && !ADMINS.has(String(bot.owner_id))) { await db('h_user_ban', { id: String(bot.owner_id), banned: true }).catch(() => {}); userCache.delete(String(bot.owner_id)); audit(bot.owner_id, null, 'mod_autoban', `${strikes} violations in 7 days`); nudge(); }
  } else audit(bot.owner_id, bot.id, 'bot_locked', reason);
  res.json({ ok: true });
}));
internal.post('/status', wrap(async (req, res) => {
  const b = req.body || {};
  if (!UUID.test(String(b.id)) || !['stopped', 'queued', 'installing', 'starting', 'running', 'crashed', 'error'].includes(b.status)) return res.status(400).json({ error: 'bad_request' });
  { const cached = nodes.assignCache.get(b.id); const owner = cached || ((await db('h_bot_get', { id: b.id }))?.node); if (owner !== req.nodeId) return res.status(409).json({ error: 'not_your_bot' }); }
  await db('h_bot_status', { id: b.id, status: b.status, last_exit: b.last_exit ? String(b.last_exit).slice(0, 300) : null, restarts: Number.isInteger(b.restarts) ? b.restarts : null });
  if (b.status === 'crashed' || b.status === 'error') notifyWebhook(b.id, b.status, b.last_exit).catch(() => {});
  res.json({ ok: true });
}));
app.use('/internal', internal);

// ---------- terms, legal pages, reports ----------
app.post('/api/terms/accept', requireUser, limitWrite, wrap(async (req, res) => {
  if ((req.body || {}).v !== legal.TERMS_V) return res.status(400).json({ error: 'Please reload the page and try again.' });
  await db('h_terms_accept', { id: req.user.id, v: legal.TERMS_V });
  userCache.delete(req.user.id); audit(req.user.id, null, 'terms_accepted', 'v' + legal.TERMS_V);
  res.json({ ok: true });
}));
for (const k of ['terms', 'privacy', 'rules']) app.get('/' + k, (req, res) => { res.set('Cache-Control', 'public, max-age=300').type('html').send(legal.page(k)); });
app.get('/report', (req, res) => { const img = /^[a-f0-9]{16}(\.[a-z]{3,4})?$/.test(String(req.query.image || '')) ? '?image=' + req.query.image : ''; res.set('Cache-Control', 'no-store').type('html').send(legal.reportPage(!!req.session?.uid, '/report' + img)); });
const limitReport = rateLimit({ windowMs: 3600000, limit: 6, keyGenerator: (r) => r.user?.id || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'You sent several reports already. Please try again later.' } });
app.post('/api/report', requireUser, requireCookie, limitReport, wrap(async (req, res) => {
  const b = req.body || {};
  if (b.hp) return res.json({ ok: true }); // honeypot field: bots fill it, people do not see it
  const type = ['image', 'bot', 'security', 'privacy', 'other'].includes(b.type) ? b.type : 'other';
  const reason = String(b.reason || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 500), target = String(b.target || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200), contact = String(b.contact || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
  if (reason.length < 5) return res.status(400).json({ error: 'Please describe the problem in a few words.' });
  const rep = 'rep:' + crypto.createHmac('sha256', IP_KEY).update('u' + req.user.id).digest('hex').slice(0, 12); // one stable id per logged-in reporter
  const im = /\/i\/([a-f0-9]{16})/.exec(target);
  if (type === 'image' && im) { const rr = await db('h_img_report', { id: im[1], reporter: rep, reason }).catch(() => null); if (rr && rr.reports >= 3) imgCache.delete(im[1]); }
  await audit(rep, null, 'mod_report', `${type} ${target.slice(0, 80)} | ${reason.slice(0, 120)}${contact ? ' | ' + contact.slice(0, 30) : ''}`.slice(0, 295));
  res.json({ ok: true });
}));

// ---------- image hosting (PNG/JPG/GIF/WebP only, checked, public links /i/<id>.<ext>) ----------
const limitUpload = rateLimit({ windowMs: 3600000, limit: 30, keyGenerator: (r) => r.session?.uid || r.user?.id || clientIp(r), standardHeaders: true, legacyHeaders: false, message: { error: 'Too many uploads. Please try again later.' } });
app.get('/api/images', requireUser, wrap(async (req, res) => { res.json({ images: await db('h_img_list', { owner: req.user.id }), base: PUBLIC_URL || '', limits: (() => { const q = quotaOf(req.user); return { count: q.img > 8 ? 60 : 15, bytes: q.img * 1000000, each: images.MAX_BYTES }; })() }); }));
app.post('/api/images', requireUser, needTerms, limitUpload, express.raw({ type: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/octet-stream'], limit: '1100kb' }), wrap(async (req, res) => {
  const buf = req.body;
  const v = images.validate(buf);
  if (v.error) return res.status(400).json({ error: v.error });
  const name = images.safeName(decodeURIComponent(String(req.headers['x-name'] || 'image').slice(0, 120)).replace(/\.[a-z0-9]{2,4}$/i, ''));
  const r = await db('h_img_put', { owner: req.user.id, name, mime: v.mime, size: buf.length, w: v.w, h: v.h, data: buf.toString('base64') });
  audit(req.user.id, null, 'image_upload', `${name}.${v.ext} ${Math.round(buf.length / 1024)} KB`);
  res.json({ id: r.id, url: `${PUBLIC_URL || ''}/i/${r.id}.${v.ext}`, name, w: v.w, h: v.h, size: buf.length });
}));
app.delete('/api/images/:id', requireUser, limitWrite, wrap(async (req, res) => {
  if (!/^[a-f0-9]{16}$/.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  await db('h_img_delete', { id: req.params.id, owner: req.user.id }); imgCache.delete(req.params.id);
  res.json({ ok: true });
}));
app.get('/api/admin/images', requireUser, requireAdmin, wrap(async (req, res) => { res.json(await db('h_img_admin', {})); }));
app.post('/api/admin/images/:id', requireUser, requireAdmin, limitWrite, wrap(async (req, res) => {
  if (!/^[a-f0-9]{16}$/.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const a = (req.body || {}).action;
  if (a === 'delete') await db('h_img_delete', { id: req.params.id }); else await db('h_img_admin', { id: req.params.id, hide: a === 'hide' });
  imgCache.delete(req.params.id); audit(req.user.id, null, 'admin_image_' + a, req.params.id);
  res.json({ ok: true });
}));
const imgCache = new Map(); let imgCacheBytes = 0;
const limitImgView = rateLimit({ windowMs: 60000, limit: 300, keyGenerator: (r) => clientIp(r), standardHeaders: true, legacyHeaders: false });
app.get(/^\/i\/([a-f0-9]{16})\.(png|jpg|gif|webp)$/, limitImgView, wrap(async (req, res) => {
  const id = req.params[0], ext = req.params[1];
  let e = imgCache.get(id);
  if (!e || Date.now() - e.at > 120000) {
    const r = await db('h_img_get', { id });
    if (!r) { if (e) { imgCacheBytes -= e.buf.length; imgCache.delete(id); } return res.status(404).type('text').send('Not found'); }
    if (e) imgCacheBytes -= e.buf.length;
    e = { buf: Buffer.from(r.data, 'base64'), mime: r.mime, at: Date.now() };
    imgCache.set(id, e); imgCacheBytes += e.buf.length;
    while (imgCacheBytes > 24e6 && imgCache.size) { const k = imgCache.keys().next().value; imgCacheBytes -= imgCache.get(k).buf.length; imgCache.delete(k); }
  }
  const want = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[e.mime];
  if (want !== ext) return res.status(404).type('text').send('Not found');
  res.set({ 'Content-Type': e.mime, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'public, max-age=3600', 'Content-Disposition': 'inline; filename="image.' + ext + '"', 'Content-Length': e.buf.length });
  res.end(req.method === 'HEAD' ? undefined : e.buf);
}));

// ---------- static site + client-side routes (/dashboard, /<bot-slug>) ----------
const PUB = path.join(__dirname, 'public');
// Text files are compressed once (brotli/gzip) and kept in memory; versioned URLs (?v=) are cached for a year.
const zlib = require('zlib');
const TEXT_TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml' };
const zCache = new Map();
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const p = req.path === '/' ? '/index.html' : req.path;
  const ext = path.extname(p).toLowerCase();
  if (!TEXT_TYPES[ext] || p.includes('..')) return next();
  const file = path.join(PUB, p);
  if (!file.startsWith(PUB + path.sep)) return next();
  let st; try { st = fs.statSync(file); } catch { return next(); }
  if (!st.isFile()) return next();
  const enc = /\bbr\b/.test(req.headers['accept-encoding'] || '') ? 'br' : /\bgzip\b/.test(req.headers['accept-encoding'] || '') ? 'gzip' : '';
  const key = file + '|' + enc + '|' + st.mtimeMs;
  let body = zCache.get(key);
  if (!body) {
    const raw = fs.readFileSync(file);
    body = enc === 'br' ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }) : enc === 'gzip' ? zlib.gzipSync(raw, { level: 9 }) : raw;
    if (zCache.size > 60) zCache.clear();
    zCache.set(key, body);
  }
  res.set({ 'Content-Type': TEXT_TYPES[ext], Vary: 'Accept-Encoding', 'Cache-Control': req.query.v && ext !== '.html' ? 'public, max-age=31536000, immutable' : 'no-cache', ETag: 'W/"' + st.size + '-' + Math.round(st.mtimeMs) + '-' + enc + '"' });
  if (enc) res.set('Content-Encoding', enc);
  if (req.fresh) return res.status(304).end();
  res.set('Content-Length', body.length);
  res.end(req.method === 'HEAD' ? undefined : body);
});
app.use(express.static(PUB, { setHeaders: (res, f) => res.setHeader('Cache-Control', /\.(png|jpe?g|webp|ico|woff2)$/i.test(f) ? 'public, max-age=86400' : 'no-cache') }));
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
  app.listen(PORT, () => { console.log(`[panel] listening on ${PORT}`); if (RUNNER_URL) setTimeout(() => nodes.start(), 1000); });
  // Free hosting sleeps after ~15 min without inbound traffic; a light self-request through the public URL keeps the bots running.
  if (PUBLIC_URL && PROD) setInterval(() => { fetch(PUBLIC_URL + '/api/health', { signal: AbortSignal.timeout(15000) }).catch(() => {}); }, 8 * 60 * 1000);
}
module.exports = app;
