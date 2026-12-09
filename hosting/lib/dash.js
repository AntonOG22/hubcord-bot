'use strict';
// Bot dashboards: every bot may expose a web app (its PORT) at /d/<slug>/.
// The platform adds Discord login + access control in front of it and tells the bot
// who is calling through signed-by-secret headers. Everything here runs BEFORE helmet,
// because dashboards bring their own HTML. To keep them from touching the panel (same
// origin!), every response is sandboxed into an opaque origin and cookies are stripped.
const http = require('http');
const https = require('https');
const { sig } = require('./common');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length']);
const MAX_BODY = 2 * 1024 * 1024;
const MAX_RESP = 25 * 1024 * 1024;
const MAX_CONC = 40;
const SANDBOX = 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-popups-to-escape-sandbox';
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Pages run in a sandbox (opaque origin), so same-site fetch/XHR need credentials to carry the Discord login, and
// they must prove they are OUR page (not an attacker's sandboxed iframe) with a token only the real page can see.
const shim = (t) => '<script>(function(T){function same(u){try{return new URL(u,location.href).origin===location.origin}catch(e){return false}}'
  + 'var f=window.fetch;window.fetch=function(i,o){if(!(i instanceof Request)&&same(i)){o=Object.assign({},o||{});if(!o.credentials)o.credentials="include";var h=new Headers(o.headers||{});h.set("x-emerald-csrf",T);o.headers=h}return f.call(this,i,o)};'
  + 'var x=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var r=x.apply(this,arguments);try{if(same(u)){this.withCredentials=true;this.setRequestHeader("x-emerald-csrf",T)}}catch(e){}return r};'
  + 'function mem(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}'
  + 'try{window.localStorage.getItem("x")}catch(e){try{Object.defineProperty(window,"localStorage",{value:mem()});Object.defineProperty(window,"sessionStorage",{value:mem()})}catch(e2){}}'
  + 'document.addEventListener("submit",function(e){var f=e.target;try{if(String(f.method).toLowerCase()=="post"&&same(f.action||location.href)){var a=new URL(f.action||location.href,location.href);a.searchParams.set("_ec",T);f.action=a.href}}catch(x){}},true)'
  + '})("' + t + '")</script>';
const SLUG = /^[a-z0-9][a-z0-9-]{1,29}$/;

module.exports = function mountDash(app, o) {
  const { db, runner, PUBLIC_URL, PROD, CLIENT_ID, CLIENT_SECRET, ENC_KEY } = o;
  const sessions = new Map(); // sid -> { exp, by: { slug: user } }
  const pending = new Map(); // state -> { slug, next, nonce, exp }
  const botCache = new Map(); // slug -> { bot, exp }
  const portCache = new Map(); // bot id -> { port, exp }
  const conc = new Map(); // slug -> open requests
  const rate = new Map(); // slug -> { t, n }
  const stats = new Map(); // slug -> { since, hits, users:Set, offline }
  const stat = (slug) => { let s = stats.get(slug); if (!s) { s = { since: Date.now(), hits: 0, users: new Set(), logins: 0, offline: 0 }; stats.set(slug, s); if (stats.size > 2000) stats.delete(stats.keys().next().value); } return s; };
  o.stats = (slug) => { const s = stats.get(slug); return s ? { since: s.since, hits: s.hits, visitors: s.users.size, logins: s.logins, offline: s.offline } : { since: Date.now(), hits: 0, visitors: 0, logins: 0, offline: 0 }; };

  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of sessions) if (v.exp < now) sessions.delete(k);
    for (const [k, v] of pending) if (v.exp < now) pending.delete(k);
    for (const [k, v] of botCache) if (v.exp < now) botCache.delete(k);
    for (const [k, v] of portCache) if (v.exp < now) portCache.delete(k);
  }, 60000).unref();

  const secretFor = (id) => crypto.createHmac('sha256', ENC_KEY || 'dev').update('emerald-dash:' + id).digest('hex');
  const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split(/=(.*)/s).slice(0, 2)).filter((x) => x[0]));
  const setCookie = (res, name, val, maxAge, path) => {
    const c = `${name}=${val}; Path=${path}; HttpOnly; Max-Age=${maxAge}; SameSite=None; Secure`;
    const prev = res.getHeader('set-cookie');
    res.setHeader('set-cookie', prev ? [].concat(prev, c) : c);
  };

  function pageHeaders(res, status) {
    res.status(status);
    res.set({
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `sandbox allow-forms; default-src 'none'; style-src 'unsafe-inline'; img-src https://cdn.discordapp.com data:; form-action 'self' https://discord.com; base-uri 'none'`,
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
    });
  }
  function page(res, status, title, body) {
    pageHeaders(res, status);
    res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#050908;color:#eef5f1;font-family:Inter,system-ui,sans-serif;padding:20px;background-image:radial-gradient(60vmax 40vmax at 12% -8%,rgba(18,168,106,.26),transparent 70%),radial-gradient(rgba(255,255,255,.08) 1px,transparent 1.4px);background-size:auto,28px 28px}
.c{max-width:440px;width:100%;padding:34px;border-radius:24px;background:rgba(15,22,19,.85);border:1px solid rgba(255,255,255,.09);text-align:center}
h1{margin:0 0 10px;font-size:1.4rem}p{color:#93a39b;line-height:1.6;font-size:.95rem;margin:8px 0}small{color:#6e7d76;display:block;margin-top:18px;line-height:1.5}
.b{display:inline-block;margin-top:14px;padding:13px 26px;border-radius:99px;border:0;font:700 .95rem system-ui;color:#04140c;background:linear-gradient(135deg,#7af0c0,#2fc486);cursor:pointer;text-decoration:none}
.av{width:56px;height:56px;border-radius:50%;margin-bottom:8px}.tag{display:inline-block;font-size:.72rem;color:#7af0c0;border:1px solid rgba(62,207,142,.3);border-radius:99px;padding:3px 10px;margin-bottom:14px}
</style></head><body><div class="c"><div class="tag">Emerald Hosting</div>${body}</div></body></html>`);
  }

  async function getBot(slug) {
    const c = botCache.get(slug);
    if (c && c.exp > Date.now()) return c.bot;
    const bot = await db('h_bot_get', { slug });
    botCache.set(slug, { bot: bot || null, exp: Date.now() + (bot ? 8000 : 4000) });
    return bot || null;
  }
  o.invalidate = (slug) => botCache.delete(slug);

  async function getPort(bot) {
    const c = portCache.get(bot.id);
    if (c && c.exp > Date.now()) return c.port;
    let port = null;
    try { port = (await o.callBot(bot, 'GET', `/bots/${bot.id}/port`, undefined, 3000)).port; } catch {}
    portCache.set(bot.id, { port, exp: Date.now() + (port ? 5000 : 2000) });
    return port;
  }

  function allowed(bot, user) {
    switch (bot.dash_access) {
      case 'public': return true;
      case 'login': return !!user;
      case 'owner': return !!user && user.id === bot.owner_id;
      case 'allow': return !!user && (user.id === bot.owner_id || (Array.isArray(bot.dash_allow) && bot.dash_allow.includes(user.id)));
      default: return false;
    }
  }

  const ascii = (s) => s.replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  function identity(bot, user) {
    const h = {};
    if (!user) return h;
    h['x-emerald-user-id'] = user.id;
    h['x-emerald-username'] = encodeURIComponent(user.name).slice(0, 200);
    if (user.avatar) h['x-emerald-avatar'] = user.avatar;
    h['x-emerald-is-owner'] = user.id === bot.owner_id ? '1' : '0';
    h['x-emerald-guilds'] = ascii(JSON.stringify(user.guilds || []));
    return h;
  }

  // ---------- login ----------
  // Pages are sandboxed (opaque origin "null"); so is an attacker's sandboxed iframe. They are told apart by a token
  // (HMAC of session + dashboard) that only our injected script knows. Requests without a session have nothing to protect.
  const csrfKey = crypto.createHmac('sha256', ENC_KEY || 'dev').update('dash-csrf').digest();
  const csrfToken = (sid, slug) => (sid ? crypto.createHmac('sha256', csrfKey).update(sid + '|' + slug).digest('hex').slice(0, 40) : '');
  const tokenOk = (sid, slug, given) => { const t = csrfToken(sid, slug); return !!t && typeof given === 'string' && given.length === t.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(t)); };
  function originAllowed(req) { const o = req.headers.origin; return !o || o === 'null'; }

  const limit = rateLimit({ windowMs: 60000, limit: 600, standardHeaders: true, legacyHeaders: false, message: 'Too many requests. Please slow down.' });
  const limitLogin = rateLimit({ windowMs: 10 * 60000, limit: 40, standardHeaders: true, legacyHeaders: false, message: 'Too many login attempts.' });

  app.use('/d', limit);

  app.get('/d/:slug/_emerald/login', limitLogin, async (req, res) => {
    const slug = req.params.slug;
    if (!SLUG.test(slug) || !CLIENT_ID || !PUBLIC_URL) return page(res, 404, 'Not found', '<h1>Not found</h1>');
    const bot = await getBot(slug);
    if (!bot || !bot.dash_enabled || bot.dash_admin_off) return page(res, 404, 'Not found', '<h1>Not found</h1><p>This dashboard does not exist.</p>');
    let next = String(req.query.next || '/');
    if (!/^\/(?!\/)[^\\\r\n]{0,400}$/.test(next) || next.startsWith('/_emerald')) next = '/';
    const state = crypto.randomBytes(18).toString('hex'), nonce = crypto.randomBytes(18).toString('hex');
    pending.set(state, { slug, next, nonce, exp: Date.now() + 10 * 60000 });
    if (pending.size > 5000) pending.delete(pending.keys().next().value);
    res.setHeader('set-cookie', `ehd_n=${nonce}; Path=/auth; HttpOnly; Max-Age=600; SameSite=Lax${PROD ? '; Secure' : ''}`);
    res.set('cache-control', 'no-store');
    res.redirect('https://discord.com/oauth2/authorize?' + new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: PUBLIC_URL + '/auth/callback', response_type: 'code', scope: 'identify guilds', state: 'd.' + state }));
  });

  app.post('/d/:slug/_emerald/logout', (req, res) => {
    const sid = cookies(req).ehd, s = sid && sessions.get(sid);
    if (s) delete s.by[req.params.slug];
    res.redirect(303, `/d/${encodeURIComponent(req.params.slug)}/`);
  });

  // called from the shared /auth/callback when state starts with "d."
  o.callback = async (req, res) => {
    const st = pending.get(String(req.query.state || '').slice(2));
    const code = req.query.code;
    pending.delete(String(req.query.state || '').slice(2));
    if (!st || st.exp < Date.now() || typeof code !== 'string' || cookies(req)['ehd_n'] !== st.nonce) return page(res, 400, 'Login failed', '<h1>Login failed</h1><p>The login link expired. Go back to the dashboard and try again.</p>');
    const back = `/d/${st.slug}/`;
    try {
      const tr = await fetch('https://discord.com/api/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: PUBLIC_URL + '/auth/callback' }) });
      if (!tr.ok) return page(res, 400, 'Login failed', `<h1>Login failed</h1><p>Discord did not accept the login. <a style="color:#7af0c0" href="${esc(back)}">Try again</a>.</p>`);
      const tok = await tr.json();
      const auth = { Authorization: `Bearer ${tok.access_token}` };
      const [ur, gr] = await Promise.all([
        fetch('https://discord.com/api/users/@me', { headers: auth, signal: AbortSignal.timeout(10000) }),
        fetch('https://discord.com/api/users/@me/guilds', { headers: auth, signal: AbortSignal.timeout(10000) }),
      ]);
      if (!ur.ok) return page(res, 400, 'Login failed', '<h1>Login failed</h1>');
      const du = await ur.json();
      let guilds = [];
      if (gr.ok) {
        // only servers the person can manage (Manage Server / Administrator / owner), capped
        guilds = (await gr.json()).filter((g) => g.owner || (BigInt(g.permissions || 0) & 0x28n) !== 0n).slice(0, 60)
          .map((g) => ({ id: String(g.id), name: String(g.name || '').slice(0, 60), icon: g.icon || null, owner: !!g.owner }));
      }
      const user = { id: String(du.id), name: du.global_name || du.username || 'user', avatar: du.avatar ? `https://cdn.discordapp.com/avatars/${du.id}/${du.avatar}.png?size=64` : null, guilds };
      let sid = cookies(req).ehd;
      let s = sid && sessions.get(sid);
      if (!s) { sid = crypto.randomBytes(24).toString('hex'); s = { by: {}, exp: 0 }; sessions.set(sid, s); if (sessions.size > 20000) sessions.delete(sessions.keys().next().value); }
      stat(st.slug).logins++;
      s.by[st.slug] = user; s.exp = Date.now() + 12 * 3600 * 1000;
      setCookie(res, 'ehd', sid, 12 * 3600, '/d');
      res.set('cache-control', 'no-store');
      res.redirect(back.slice(0, -1) + st.next);
    } catch { page(res, 502, 'Login failed', '<h1>Login failed</h1><p>Discord is not reachable right now. Please try again.</p>'); }
  };

  // ---------- reverse proxy ----------
  app.all(/^\/d\/([a-z0-9][a-z0-9-]{1,29})(\/.*)?$/, async (req, res) => {
    const slug = req.params[0];
    let rest = req.params[1];
    if (rest === undefined) return res.redirect(301, `/d/${slug}/`);
    if (rest.startsWith('/_emerald/')) return page(res, 404, 'Not found', '<h1>Not found</h1>');
    const bot = await getBot(slug);
    if (!bot || !bot.dash_enabled || bot.dash_admin_off) return page(res, 404, 'Dashboard not available', '<h1>Dashboard not available</h1><p>This bot has no public dashboard.</p>');
    if (bot.banned) return page(res, 404, 'Not found', '<h1>Not found</h1>');
    if (!originAllowed(req)) return page(res, 403, 'Blocked', '<h1>Blocked</h1><p>This request came from another website.</p>');
    const fromPage = req.headers.origin === 'null';
    if (req.method === 'OPTIONS' && fromPage) {
      res.set({ 'access-control-allow-origin': 'null', 'access-control-allow-credentials': 'true', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-headers': req.headers['access-control-request-headers'] || 'content-type,x-emerald-csrf', 'access-control-max-age': '600', vary: 'Origin' });
      return res.status(204).end();
    }

    const sid = cookies(req).ehd, sess = sid && sessions.get(sid);
    const user = sess && sess.exp > Date.now() ? sess.by[slug] : null;
    if (user && (fromPage || !['GET', 'HEAD'].includes(req.method))) {
      const given = req.headers['x-emerald-csrf'] || new URL(req.url, 'http://x').searchParams.get('_ec');
      if (!tokenOk(sid, slug, given)) return page(res, 403, 'Blocked', '<h1>Blocked</h1><p>This request did not come from the dashboard page. Reload the page and try again.</p>');
    }
    if (fromPage) res.set({ 'access-control-allow-origin': 'null', 'access-control-allow-credentials': 'true', vary: 'Origin' });
    const pageToken = user ? csrfToken(sid, slug) : '';
    if (!allowed(bot, user)) {
      const isDoc = req.method === 'GET' && /text\/html/.test(req.headers.accept || '');
      if (!user && bot.dash_access !== 'public') {
        if (!isDoc) { res.status(401).set({ 'content-type': 'application/json', 'cache-control': 'no-store' }).send('{"error":"login_required"}'); return; }
        return page(res, 200, `Log in · ${bot.name}`, `<h1>${esc(bot.name)}</h1><p>This dashboard needs a Discord login.</p><form method="get" action="/d/${slug}/_emerald/login"><input type="hidden" name="next" value="${esc(req.url.slice(`/d/${slug}`.length).split('?')[0] === '/' ? '/' : req.url.slice(`/d/${slug}`.length))}"><button class="b" type="submit"><svg style="width:1.1em;height:1.1em;margin-right:8px;vertical-align:-.2em" xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.545 2.907a13.2 13.2 0 0 0-3.257-1.011.05.05 0 0 0-.052.025c-.141.25-.297.577-.406.833a12.2 12.2 0 0 0-3.658 0 8 8 0 0 0-.412-.833.05.05 0 0 0-.052-.025c-1.125.194-2.22.534-3.257 1.011a.04.04 0 0 0-.021.018C.356 6.024-.213 9.047.066 12.032q.003.022.021.037a13.3 13.3 0 0 0 3.995 2.02.05.05 0 0 0 .056-.019q.463-.63.818-1.329a.05.05 0 0 0-.01-.059l-.018-.011a9 9 0 0 1-1.248-.595.05.05 0 0 1-.02-.066l.015-.019q.127-.095.248-.195a.05.05 0 0 1 .051-.007c2.619 1.196 5.454 1.196 8.041 0a.05.05 0 0 1 .053.007q.121.1.248.195a.05.05 0 0 1-.004.085 8 8 0 0 1-1.249.594.05.05 0 0 0-.03.03.05.05 0 0 0 .003.041c.24.465.515.909.817 1.329a.05.05 0 0 0 .056.019 13.2 13.2 0 0 0 4.001-2.02.05.05 0 0 0 .021-.037c.334-3.451-.559-6.449-2.366-9.106a.03.03 0 0 0-.02-.019m-8.198 7.307c-.789 0-1.438-.724-1.438-1.612s.637-1.613 1.438-1.613c.807 0 1.45.73 1.438 1.613 0 .888-.637 1.612-1.438 1.612m5.316 0c-.788 0-1.438-.724-1.438-1.612s.637-1.613 1.438-1.613c.807 0 1.451.73 1.438 1.613 0 .888-.631 1.612-1.438 1.612"/></svg>Log in with Discord</button></form><small>The dashboard will see your Discord name, avatar and the servers you can manage. It never sees your password. Dashboards are made by other people, so only log in to ones you trust.</small>`);
      }
      return page(res, 403, 'No access', `<h1>No access</h1><p>${user ? `You are logged in as <b>${esc(user.name)}</b>, but you are not allowed to open this dashboard.` : 'You are not allowed to open this dashboard.'}</p><form method="post" action="/d/${slug}/_emerald/logout"><button class="b" type="submit">Log out</button></form>`);
    }

    const port = await getPort(bot);
    if (!port) { stat(slug).offline++; }
    if (!port) return page(res, 503, 'Dashboard offline', `<h1>${esc(bot.name)} is offline</h1><p>The bot is not running, so its dashboard is not available. If you own this bot, press Start in your panel.</p>`);

    const now = Date.now(), r = rate.get(slug) || { t: now, n: 0 };
    if (now - r.t > 60000) { r.t = now; r.n = 0; } r.n++; rate.set(slug, r);
    if (r.n > 3000) return page(res, 429, 'Busy', '<h1>Busy</h1><p>This dashboard gets too many requests right now. Try again in a minute.</p>');
    const open = conc.get(slug) || 0;
    if (open >= MAX_CONC) return page(res, 503, 'Busy', '<h1>Busy</h1><p>Too many people are using this dashboard at the moment.</p>');
    const cl = Number(req.headers['content-length'] || 0);
    if (cl > MAX_BODY) return res.status(413).send('Request too large');

    { const st2 = stat(slug); st2.hits++; if (user && st2.users.size < 5000) st2.users.add(user.id); }
    conc.set(slug, open + 1);
    let done = false;
    const finish = () => { if (!done) { done = true; conc.set(slug, Math.max(0, (conc.get(slug) || 1) - 1)); } };
    res.on('close', finish);

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (HOP.has(k) || k === 'cookie' || k.startsWith('x-emerald') || k.startsWith('x-forwarded') || k === 'forwarded' || k === 'x-real-ip' || k === 'cf-connecting-ip' || k === 'true-client-ip' || k === 'accept-encoding') continue;
      headers[k] = v;
    }
    Object.assign(headers, identity(bot, user), {
      host: `127.0.0.1:${port}`, 'x-emerald-secret': secretFor(bot.id), 'x-forwarded-prefix': `/d/${slug}`, 'x-forwarded-proto': 'https',
      'x-forwarded-host': new URL(PUBLIC_URL || 'http://localhost').host, 'x-forwarded-for': o.clientIp(req), connection: 'close',
    });
    if (cl) headers['content-length'] = String(cl);

    let upQuery = '';
    if (req.url.includes('?')) { upQuery = req.url.slice(req.url.indexOf('?')); }
    if (/[?&]_ec=/.test(upQuery)) { const qs = new URLSearchParams(upQuery.slice(1)); qs.delete('_ec'); const t = qs.toString(); upQuery = t ? '?' + t : ''; }
    // the bot may run on another node: then the request goes (signed, over HTTPS) to that node, which hands it to the bot's local port
    const tgt = o.target(bot);
    let client = http, ropts = { host: '127.0.0.1', port, method: req.method, path: (rest || '/') + upQuery, headers, timeout: 25000 };
    if (tgt) {
      const u = new URL(tgt.url), p2 = `/web/${bot.id}${rest || '/'}${upQuery}`, ts = String(Date.now());
      headers['x-ts'] = ts; headers['x-sig'] = sig(tgt.secret, req.method, p2, ts, 'stream'); headers.host = u.host;
      client = u.protocol === 'http:' ? http : https; ropts = { host: u.hostname, port: Number(u.port) || 443, method: req.method, path: p2, headers, timeout: 25000 };
    }
    const up = client.request(ropts, (ur) => {
      const out = {};
      for (const [k, v] of Object.entries(ur.headers)) {
        if (HOP.has(k) || k === 'set-cookie' || k === 'content-security-policy' || k === 'content-security-policy-report-only' || k === 'strict-transport-security' || k === 'x-frame-options' || k === 'referrer-policy' || k === 'access-control-allow-origin' || k === 'access-control-allow-credentials') continue;
        out[k] = v;
      }
      if (out.location && /^\/(?!\/)/.test(out.location) && !out.location.startsWith(`/d/${slug}/`)) out.location = `/d/${slug}` + out.location;
      const ownCsp = ur.headers['content-security-policy'];
      out['content-security-policy'] = SANDBOX + (ownCsp ? '; ' + String(ownCsp).replace(/\bsandbox\b[^;]*;?/gi, '') : '');
      if (fromPage) { out['access-control-allow-origin'] = 'null'; out['access-control-allow-credentials'] = 'true'; out.vary = 'Origin'; }
      out['referrer-policy'] = 'origin'; out['x-content-type-options'] = 'nosniff'; out['x-frame-options'] = 'DENY';
      if (!out['cache-control']) out['cache-control'] = 'private, no-cache';
      res.writeHead(ur.statusCode, out);
      let sent = 0;
      const isHtml = /^text\/html/i.test(String(ur.headers['content-type'] || '')) && !ur.headers['content-encoding'] && ur.statusCode === 200;
      let head = [], headLen = 0, injected = !isHtml;
      const inject = () => {
        if (injected) return; injected = true;
        let t = Buffer.concat(head).toString('utf8'); head = [];
        t = /<head[^>]*>/i.test(t) ? t.replace(/<head[^>]*>/i, (m) => m + shim(pageToken)) : /<html[^>]*>/i.test(t) ? t.replace(/<html[^>]*>/i, (m) => m + shim(pageToken)) : shim(pageToken) + t;
        res.write(t);
      };
      ur.on('data', (c) => {
        sent += c.length; if (sent > MAX_RESP) { ur.destroy(); res.destroy(); return; }
        if (injected) return void res.write(c);
        head.push(c); headLen += c.length; if (headLen >= 4096 || /<\/head>|<body/i.test(Buffer.concat(head).toString('utf8'))) inject();
      });
      ur.on('end', () => { inject(); res.end(); });
      ur.on('error', () => res.destroy());
    });
    up.on('timeout', () => up.destroy(new Error('timeout')));
    up.on('error', () => { if (!res.headersSent) page(res, 502, 'Dashboard error', '<h1>The dashboard did not answer</h1><p>The bot may be starting, busy or crashed. Try again in a few seconds.</p>'); else res.destroy(); });
    res.on('close', () => up.destroy());
    let got = 0;
    req.on('data', (c) => { got += c.length; if (got > MAX_BODY) { up.destroy(); req.destroy(); } });
    req.pipe(up);
  });

  o.secretFor = secretFor;
  return o;
};
