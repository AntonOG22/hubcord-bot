// Discord bot + web dashboard in one file (Node.js).
//
// - The BOT answers /ping with a message you can change per server.
// - The DASHBOARD lives at your dashboard address (see the Dashboard tab). Emerald Hosting
//   handles "Log in with Discord" and the access rules for you; this code only reads who is calling.
const http = require('http');
const fs = require('fs');
const { Client, GatewayIntentBits, Events } = require('discord.js');
const { getUser } = require('./emerald');

// ---------- settings storage ----------
// A simple JSON file. It survives restarts of the bot, but NOT a full re-deploy of the platform,
// so use an external database (Supabase, MongoDB Atlas ...) for data you cannot lose.
const FILE = 'data.json';
let data = {};
try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
const save = () => fs.writeFile(FILE, JSON.stringify(data), () => {});

// ---------- the bot ----------
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  await c.application.commands.set([{ name: 'ping', description: 'Replies with the message set in the dashboard' }]);
});
client.on(Events.InteractionCreate, async (i) => {
  if (i.isChatInputCommand() && i.commandName === 'ping') {
    const cfg = (i.guildId && data[i.guildId]) || {};
    await i.reply(cfg.pingMessage || 'Pong!');
  }
});
client.login(process.env.DISCORD_TOKEN);

// ---------- the dashboard ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PAGE = (user, guilds) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bot dashboard</title>
<style>
  body{margin:0;background:#050908;color:#eef5f1;font-family:system-ui,sans-serif;padding:24px}
  .w{max-width:760px;margin:0 auto}
  .top{display:flex;align-items:center;gap:12px;margin-bottom:24px}
  .top img{width:40px;height:40px;border-radius:50%}
  .top form{margin-left:auto}
  h1{margin:0;font-size:1.4rem}
  .card{background:#0f1613;border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:18px;margin-bottom:12px}
  input{width:100%;padding:11px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#0b110e;color:#fff;margin:8px 0;box-sizing:border-box}
  button{padding:10px 18px;border:0;border-radius:99px;background:#3ecf8e;color:#04140c;font-weight:700;cursor:pointer}
  .muted{color:#93a39b;font-size:.9rem}
  .ok{color:#7af0c0}
</style></head><body><div class="w">
<div class="top">${user.avatar ? `<img src="${esc(user.avatar)}" alt="">` : ''}<div><h1>Hello, ${esc(user.name)}</h1><span class="muted">Servers you manage where this bot is installed</span></div>
<form method="post" action="_emerald/logout"><button type="submit">Log out</button></form></div>
${guilds.length ? guilds.map((g) => `<div class="card"><b>${esc(g.name)}</b>
  <input id="m-${esc(g.id)}" maxlength="200" placeholder="Reply for /ping (default: Pong!)" value="${esc((data[g.id] || {}).pingMessage || '')}">
  <button onclick="saveMsg('${esc(g.id)}')">Save</button> <span class="ok" id="s-${esc(g.id)}"></span></div>`).join('')
  : '<div class="card muted">The bot is not on any server you manage yet. Invite it, then reload this page.</div>'}
</div>
<script>
async function saveMsg(id){
  const r = await fetch('api/guild/' + id, {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({pingMessage: document.getElementById('m-' + id).value})});
  document.getElementById('s-' + id).textContent = r.ok ? 'Saved' : 'Error';
}
</script></body></html>`;

const server = http.createServer((req, res) => {
  const user = getUser(req); // null when the request did not come through Emerald Hosting with a login
  if (!user) { res.writeHead(401); return res.end('Please log in through the dashboard address.'); }

  // servers the person can manage AND the bot is in
  const guilds = user.guilds.filter((g) => client.guilds.cache.has(g.id));
  const path = req.url.split('?')[0];

  if (req.method === 'GET' && path === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(PAGE(user, guilds));
  }
  const m = path.match(/^\/api\/guild\/(\d+)$/);
  if (req.method === 'POST' && m) {
    if (!guilds.some((g) => g.id === m[1])) { res.writeHead(403); return res.end('No access to this server'); }
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 5000) req.destroy(); });
    req.on('end', () => {
      try { data[m[1]] = { ...(data[m[1]] || {}), pingMessage: String(JSON.parse(body).pingMessage || '').slice(0, 200) }; save(); res.writeHead(200); res.end('ok'); }
      catch { res.writeHead(400); res.end('bad request'); }
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
});
server.listen(process.env.PORT, '127.0.0.1', () => console.log('Dashboard is listening'));
