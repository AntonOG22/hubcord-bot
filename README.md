# Emerald

A public, multi-tenant Discord bot dashboard. Anyone can log in with their own
Discord account and manage only the servers where Discord confirms they have
Manage Server — moderation, tickets, leveling, automod, giveaways, custom
commands, self-assign role panels, and more.

## Security model

- No shared password. Every session is a real Discord OAuth2 login.
- Every guild-scoped API request re-verifies, live against Discord, that the
  logged-in user currently has Manage Server (or Administrator, or is the
  owner) on the requested server — never trusted from a stale cookie.
- The bot must also actually be a member of that server.
- Per-server data (tickets, XP, warnings, audit log, etc.) is fully isolated —
  one server's admins never see another server's data.
- DM history viewing and the raw console log were deliberately left out of
  the dashboard, since a global inbox/log would leak across unrelated tenants.

## Running locally

```bash
npm install
cp .env.example .env   # fill in real values
node index.js
```

Requires a Discord Application with:
- A bot user (Bot tab) with **Message Content** and **Server Members** privileged intents enabled
- An OAuth2 Client Secret (OAuth2 tab)
- A redirect URI registered: `http://localhost:3001/auth/callback` (or your deployed URL + `/auth/callback`)

### Music

`!musik <name or link>` plays audio in a voice channel — resolved via a
standalone `yt-dlp` binary (downloaded straight from GitHub releases by
`scripts/download-yt-dlp.js` on `npm install`; deliberately not the
`yt-dlp-exec` npm package, whose own preinstall hard-requires a `python`
binary in the build image just for a leftover version-check, which broke
the very first Railway build), transcoded with `ffmpeg-static` (bundles its
own `ffmpeg` binary), and Opus-encoded with `opusscript` (pure JS, no
native build step). No extra system packages or build tools are required
on Render/Railway, and `npm install` works the same on any host including
plain Windows dev machines with no C++ build tools installed. (A native
encoder like `@discordjs/opus` is faster, but needs node-gyp + a C++
toolchain at install time — not worth the deploy fragility here.)
Per-command role permissions and playback controls live in the dashboard's
**Music** tab; `!stop` is Administrator-only by default (grantable to other
roles from there).

### VIP image cards

VIP servers (dashboard → Admin → Grant VIP) get real generated PNG cards —
welcome/leave banners and `!rank` — via `@napi-rs/canvas` (prebuilt native
binaries for linux-x64-gnu/musl and more, same reasoning as the Music
section above: `npm install` alone is enough, no node-gyp/C++ toolchain).
Text is drawn with a bundled font (`@fontsource/inter`) instead of relying
on whatever's installed on the host OS, since a bare Render/Railway
container often has no TrueType fonts at all. Icons (crown, star) are
hand-drawn vector shapes rather than emoji glyphs for the same reason — no
color-emoji font dependency. See `vipImageCards.js`.

## Deploying to Render

1. Push to a GitHub repo.
2. Create a Render Web Service pointed at it. Build: `npm install`. Start: `node index.js`.
3. Set environment variables from `.env.example` — leave `PUBLIC_URL` set to your Render URL.
4. Add `<your-render-url>/auth/callback` as a redirect URI in the Discord app's OAuth2 settings.
5. Set up a free uptime pinger (UptimeRobot etc.) hitting the Render URL every 5-10 minutes so the free tier doesn't sleep.
