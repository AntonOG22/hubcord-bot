# Discord bot + web dashboard in one file (Python).
#
# - The BOT answers /ping with a message you can change per server.
# - The DASHBOARD lives at your dashboard address (see the Dashboard tab). Emerald Hosting
#   handles "Log in with Discord" and the access rules; this code only reads who is calling.
import html
import json
import os

import discord
from aiohttp import web
from discord import app_commands

from emerald import get_user

# ---------- settings storage ----------
# A simple JSON file. It survives restarts of the bot, but NOT a full re-deploy of the platform,
# so use an external database for data you cannot lose.
FILE = "data.json"
try:
    with open(FILE, encoding="utf8") as f:
        data = json.load(f)
except Exception:
    data = {}


def save():
    with open(FILE, "w", encoding="utf8") as f:
        json.dump(data, f)


# ---------- the bot ----------
class MyBot(discord.Client):
    def __init__(self):
        super().__init__(intents=discord.Intents.default())
        self.tree = app_commands.CommandTree(self)

    async def setup_hook(self):
        await self.tree.sync()
        await start_dashboard()


bot = MyBot()


@bot.tree.command(name="ping", description="Replies with the message set in the dashboard")
async def ping(interaction: discord.Interaction):
    cfg = data.get(str(interaction.guild_id), {})
    await interaction.response.send_message(cfg.get("pingMessage") or "Pong!")


@bot.event
async def on_ready():
    print(f"Logged in as {bot.user}", flush=True)


# ---------- the dashboard ----------
def page(user, guilds):
    e = html.escape
    cards = "".join(
        f"""<div class="card"><b>{e(g['name'])}</b>
        <input id="m-{e(g['id'])}" maxlength="200" placeholder="Reply for /ping (default: Pong!)" value="{e(data.get(g['id'], {}).get('pingMessage', ''))}">
        <button onclick="saveMsg('{e(g['id'])}')">Save</button> <span class="ok" id="s-{e(g['id'])}"></span></div>"""
        for g in guilds
    ) or '<div class="card muted">The bot is not on any server you manage yet. Invite it, then reload this page.</div>'
    avatar = f'<img src="{e(user["avatar"])}" alt="">' if user["avatar"] else ""
    return f"""<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bot dashboard</title>
<style>
  body{{margin:0;background:#050908;color:#eef5f1;font-family:system-ui,sans-serif;padding:24px}}
  .w{{max-width:760px;margin:0 auto}} .top{{display:flex;align-items:center;gap:12px;margin-bottom:24px}}
  .top img{{width:40px;height:40px;border-radius:50%}} .top form{{margin-left:auto}} h1{{margin:0;font-size:1.4rem}}
  .card{{background:#0f1613;border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:18px;margin-bottom:12px}}
  input{{width:100%;padding:11px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#0b110e;color:#fff;margin:8px 0;box-sizing:border-box}}
  button{{padding:10px 18px;border:0;border-radius:99px;background:#3ecf8e;color:#04140c;font-weight:700;cursor:pointer}}
  .muted{{color:#93a39b;font-size:.9rem}} .ok{{color:#7af0c0}}
</style></head><body><div class="w">
<div class="top">{avatar}<div><h1>Hello, {e(user['name'])}</h1><span class="muted">Servers you manage where this bot is installed</span></div>
<form method="post" action="_emerald/logout"><button type="submit">Log out</button></form></div>
{cards}
</div>
<script>
async function saveMsg(id){{
  const r = await fetch('api/guild/' + id, {{method:'POST', headers:{{'content-type':'application/json'}}, body: JSON.stringify({{pingMessage: document.getElementById('m-' + id).value}})}});
  document.getElementById('s-' + id).textContent = r.ok ? 'Saved' : 'Error';
}}
</script></body></html>"""


def managed_guilds(user):
    # servers the person can manage AND the bot is in
    return [g for g in user["guilds"] if bot.get_guild(int(g["id"]))]


async def index(request):
    user = get_user(request)
    if not user:
        return web.Response(status=401, text="Please log in through the dashboard address.")
    return web.Response(text=page(user, managed_guilds(user)), content_type="text/html")


async def save_guild(request):
    user = get_user(request)
    if not user:
        return web.Response(status=401, text="Login required")
    gid = request.match_info["gid"]
    if not any(g["id"] == gid for g in managed_guilds(user)):
        return web.Response(status=403, text="No access to this server")
    try:
        body = await request.json()
        data.setdefault(gid, {})["pingMessage"] = str(body.get("pingMessage", ""))[:200]
        save()
    except Exception:
        return web.Response(status=400, text="bad request")
    return web.Response(text="ok")


async def start_dashboard():
    app = web.Application(client_max_size=10_000)
    app.router.add_get("/", index)
    app.router.add_post("/api/guild/{gid:\\d+}", save_guild)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", int(os.environ["PORT"])).start()
    print("Dashboard is listening", flush=True)


# The token comes from the Environment tab (DISCORD_TOKEN), never write it in the code.
bot.run(os.environ["DISCORD_TOKEN"])
