# Worker nodes (extra Render accounts)

The main service (panel + website + dashboards) can hand bots to worker services running on other Render
accounts. Users never see this: console, dashboards and control still go through the main site.

How it works
- A worker is the same Docker image started with `ROLE=worker`. It runs only the runner.
- The worker tells the main service where it is (`/internal/node/hello`, every 20 s). Nothing has to be changed on
  the main service when a worker is added.
- The main service polls every node, and gives each new/restarted bot to the node with the most free room
  (`moreFit`, then free memory), so bots spread evenly. Bots stay on their node until they are restarted or stopped.
  A bot that stays queued on a full node for 45 s, or whose node has been offline for 2 min, is moved.
- Every request between nodes is HMAC-signed. Each worker has its own secret, derived from the main `RUNNER_SECRET`:
  `HMAC_SHA256(RUNNER_SECRET, "node:" + id)` (hex). A worker cannot act as another node.

Worker service (Docker, same repo and branch as the main service, free plan)
- `ROLE=worker`
- `NODE_ID=w1` (w1 ... w5 are planned (up to w99 are accepted))
- `RUNNER_SECRET=<derived secret for that id>`
- `PANEL_URL=https://<main service url>`
- `MAX_BOTS=8`, `RESERVE_MB=50`
- health check path: `/health`

Render sets `RENDER_EXTERNAL_URL` itself; the worker announces it. Only `https://*.onrender.com` is accepted.

Security layers for bots (the Render free plan does not allow a firewall)
- `lib/guard-node.js` and `lib/guard-py/sitecustomize.py` are preloaded into every bot process: no connections to
  private/internal addresses (except the bot's own web port), no mail/SSH/IRC/mining ports, no unix sockets, rate limits,
  no shells, only Node/Python may be started, and children inherit the guard.
- The runner also reads `/proc/net/tcp*` from outside: a bot with a socket to a private address or a forbidden port, or with
  far too many connections, is stopped at once and locked until its files change (counts as a strike).
- `pip` installs wheels only (`--only-binary=:all:`), `npm` runs with `--ignore-scripts`.
