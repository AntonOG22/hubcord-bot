'use strict';
// Multi-node scheduling. The "main" node is this service (panel + local runner). Worker nodes are the same image
// started with ROLE=worker on other Render accounts: they run only the runner and register themselves here
// (hello). Everything the user sees (panel, console, dashboards) still goes through the main node, which
// forwards calls to whichever node runs the bot.
const { db, signedFetch, nodeSecret } = require('./common');

const HELLO_TTL = 70000;        // a worker that has not said hello for this long is considered gone
const DOWN_REASSIGN_MS = 120000; // bots on a node that has been down this long are moved
const KEEPALIVE_MS = 240000;    // free workers sleep after 15 minutes without a request; one small request every 4 minutes keeps them awake
const INFO_FRESH_MS = 45000;    // load figures a worker sent with its hello are used as long as they are this fresh
const QUEUE_REASSIGN_MS = 45000; // a bot queued this long on a full node moves to a node that has room
const URL_OK = (u, suffix) => { try { const x = new URL(u); if (process.env.NODE_ALLOW_INSECURE === '1' && x.protocol === 'http:' && x.hostname === '127.0.0.1') return true; return x.protocol === 'https:' && !x.port && !x.username && (x.hostname === suffix.replace(/^\./, '') || x.hostname.endsWith(suffix)) && x.pathname === '/'; } catch { return false; } };

module.exports = function createNodes(o) {
  const { RUNNER_URL, RUNNER_SECRET, audit, log = () => {} } = o;
  const SUFFIX = process.env.NODE_HOST_SUFFIX || '.onrender.com';
  const nodes = new Map(); // id -> { id, url, secret, up, info, at, downSince, lastHello, pending }
  const assign = new Map(); // bot id -> node id (cache of h_bots.node)
  const queuedSince = new Map();
  let lastList = [];

  if (RUNNER_URL) nodes.set('main', { id: 'main', url: RUNNER_URL, secret: RUNNER_SECRET, up: false, info: null, at: 0, downSince: Date.now(), lastHello: Infinity, pending: 0 });

  const secretFor = (id) => (id === 'main' ? RUNNER_SECRET : nodeSecret(RUNNER_SECRET, id));
  const validId = (id) => id === 'main' || /^w[0-9]{1,2}$/.test(String(id));

  // keep only plain numbers/booleans from what a worker reports about itself
  const cleanInfo = (i) => { if (!i || typeof i !== 'object') return null; const o = {}; for (const k of ['max', 'running', 'memMb', 'totalMb', 'freeMb', 'moreFit']) { const v = Number(i[k]); if (!Number.isFinite(v) || v < 0 || v > 1e6) return null; o[k] = v; } o.egress = !!i.egress; o.isolated = !!i.isolated; o.nodeVersion = String(i.nodeVersion || '').replace(/[^0-9a-zA-Z.v-]/g, '').slice(0, 12); return o; };

  function hello(id, url, info) {
    if (id === 'main' || !validId(id) || !URL_OK(url, SUFFIX)) return false;
    let n = nodes.get(id);
    if (!n) { n = { id, url, secret: secretFor(id), up: false, info: null, at: 0, downSince: Date.now(), lastHello: 0, pending: 0 }; nodes.set(id, n); log(`node ${id} registered (${url})`); }
    n.url = url; n.lastHello = Date.now();
    const ci = cleanInfo(info);
    if (ci) { n.info = ci; n.at = Date.now(); n.up = true; n.downSince = 0; n.pending = 0; n.pushed = true; }
    return true;
  }

  const call = (nodeId, method, p, body, ms) => {
    const n = nodes.get(nodeId || 'main');
    if (!n || !n.url) return Promise.reject(Object.assign(new Error('node_unavailable'), { status: 502 }));
    return signedFetch(n.url, n.secret, method, p, body, ms);
  };
  const nodeOf = (bot) => (bot && (assign.get(bot.id) || bot.node)) || 'main';
  const callBot = (bot, method, p, body, ms) => call(nodeOf(bot), method, p, body, ms);
  const target = (bot) => { const n = nodes.get(nodeOf(bot)); return n && n.id !== 'main' ? { url: n.url, secret: n.secret, id: n.id } : null; };

  async function poll() {
    await Promise.all([...nodes.values()].map(async (n) => {
      if (n.id !== 'main' && Date.now() - n.lastHello > HELLO_TTL) { n.up = false; n.info = null; if (!n.downSince) n.downSince = Date.now(); return; }
      // a worker that reports its own load needs no polling; it only gets a small request now and then to stay awake
      if (n.id !== 'main' && n.pushed && n.up && Date.now() - n.at < INFO_FRESH_MS && Date.now() - (n.kaAt || 0) < KEEPALIVE_MS) return;
      try {
        const i = await signedFetch(n.url, n.secret, 'GET', '/info', undefined, 5000);
        n.kaAt = Date.now();
        n.info = i; n.up = true; n.at = Date.now(); n.downSince = 0; n.pending = 0;
      } catch { if (n.up || !n.downSince) n.downSince = n.downSince || Date.now(); n.up = false; }
    }));
  }

  function pick(exclude, needMb) {
    let best = null, bestScore = -Infinity;
    for (const n of nodes.values()) {
      if (!n.up || !n.info || n.id === exclude) continue;
      if (needMb && (n.info.freeMb || 0) < needMb) continue; // a bot with a bigger memory quota needs a node with that much room
      const room = (n.info.moreFit || 0) - n.pending;
      // spread evenly: the node with the most remaining room wins, ties go to the one with more free memory
      const score = room * 1e6 + (n.info.freeMb || 0) - (n.info.running || 0);
      if (score > bestScore) { best = n; bestScore = score; }
    }
    return best;
  }

  async function place(botId, needMb) {
    const n = pick(undefined, needMb);
    if (!n) return null;
    n.pending++;
    assign.set(botId, n.id);
    await db('h_bot_node', { id: botId, node: n.id }).catch(() => {});
    call(n.id, 'POST', '/nudge', {}, 4000).catch(() => {});
    return n.id;
  }

  // memory a bot needs beyond the default share (only bots with an admin-granted quota)
  const extraMb = (b) => { const m = Number(b.quota && b.quota.mem); return m > 128 ? m + 20 : 0; };

  // bots that want to run and have no node yet get one; bots stuck on a dead or full node are moved
  async function schedule(list) {
    lastList = list;
    const now = Date.now(), ids = new Set(list.map((b) => b.id));
    for (const id of assign.keys()) if (!ids.has(id)) assign.delete(id);
    for (const [id] of queuedSince) if (!ids.has(id)) queuedSince.delete(id);
    for (const b of list) {
      if (b.node) assign.set(b.id, b.node); else assign.delete(b.id);
      const cur = b.node || null;
      if (!cur) { await place(b.id, extraMb(b)); continue; }
      const n = nodes.get(cur);
      if (!n) { await db('h_bot_node', { id: b.id, node: '' }).catch(() => {}); assign.delete(b.id); continue; }
      if (!n.up && n.downSince && now - n.downSince > DOWN_REASSIGN_MS && [...nodes.values()].some((x) => x.up && x.id !== cur)) {
        await db('h_bot_node', { id: b.id, node: '' }).catch(() => {}); assign.delete(b.id); audit && audit('system', b.id, 'node_moved', `${cur} down`);
        continue;
      }
      if (b.status === 'queued') {
        if (!queuedSince.has(b.id)) queuedSince.set(b.id, now);
        else if (now - queuedSince.get(b.id) > QUEUE_REASSIGN_MS) {
          const other = pick(cur, extraMb(b));
          if (other && (other.info.moreFit || 0) - other.pending > 0) { queuedSince.delete(b.id); await db('h_bot_node', { id: b.id, node: '' }).catch(() => {}); assign.delete(b.id); log(`bot ${b.id} moves from full ${cur} to ${other.id}`); }
        }
      } else queuedSince.delete(b.id);
    }
  }

  async function scheduleNow() { try { await schedule(await db('h_desired_list', {})); } catch (e) { log('scheduler: ' + (e.message || e)); } }
  let running = false;
  async function tick() {
    if (running) return; running = true;
    try {
      await poll();
      const list = await db('h_desired_list', {});
      await schedule(list);
    } catch (e) { log('scheduler: ' + (e.message || e)); } finally { running = false; }
  }

  const snapshot = () => [...nodes.values()].map((n) => ({ id: n.id, up: n.up, running: n.info?.running ?? 0, slots: n.info?.max ?? 0, freeMb: n.info?.freeMb ?? 0, totalMb: n.info?.totalMb ?? 0, memMb: n.info?.memMb ?? 0, moreFit: n.info?.moreFit ?? 0, egress: !!n.info?.egress, nodeVersion: n.info?.nodeVersion || null, rtt: n.rtt ?? null, sinceSeen: n.at ? Math.round((Date.now() - n.at) / 1000) : null, downFor: n.up || !n.downSince ? 0 : Math.round((Date.now() - n.downSince) / 1000) }));
  // round-trip time to each node (signed GET /info), measured in the background at most every 30 s per node
  function pingAll() {
    for (const n of nodes.values()) {
      if (!n.url || !n.up || Date.now() - (n.pingAt || 0) < 30000) continue;
      n.pingAt = Date.now(); const t0 = Date.now();
      signedFetch(n.url, n.secret, 'GET', '/info', undefined, 6000).then(() => { n.rtt = Date.now() - t0; n.kaAt = Date.now(); }).catch(() => { n.rtt = null; });
    }
  }
  const capacity = () => {
    let slots = 0, running = 0, freeMb = 0, moreFit = 0, up = 0;
    for (const n of nodes.values()) if (n.up && n.info) { up++; slots += n.info.max || 0; running += n.info.running || 0; freeMb += n.info.freeMb || 0; moreFit += n.info.moreFit || 0; }
    return { available: up > 0, slots, running, freeMb, moreFit, nodes: up };
  };
  const nudgeAll = () => { for (const n of nodes.values()) if (n.up || n.id === 'main') call(n.id, 'POST', '/nudge', {}, 4000).catch(() => {}); };
  const nudgeBot = (bot) => call(nodeOf(bot), 'POST', '/nudge', {}, 4000).catch(() => {});

  return { scheduleNow, hello, call, callBot, target, nodeOf, place, tick, snapshot, pingAll, capacity, nudgeAll, nudgeBot, secretFor, validId, start() { tick(); setInterval(tick, 8000); }, assignCache: assign };
};
