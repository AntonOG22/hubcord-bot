'use strict';
// Supervisor (runs as root inside the container). Starts the panel as an unprivileged user and the runner as root,
// each with only the secrets it needs. Bots run as yet other unprivileged users and can read none of these.
const { spawn } = require('child_process');
const PANEL_UID = 1000;
const E = process.env;
const PORT = E.PORT || '3000';

const panelEnv = {
  PATH: E.PATH, NODE_ENV: 'production', PORT, PUBLIC_URL: E.PUBLIC_URL, SESSION_SECRET: E.SESSION_SECRET, ENC_KEY: E.ENC_KEY,
  SUPABASE_URL: E.SUPABASE_URL, SUPABASE_ANON_KEY: E.SUPABASE_ANON_KEY, HOSTING_DB_SECRET: E.HOSTING_DB_SECRET,
  DISCORD_CLIENT_ID: E.DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET: E.DISCORD_CLIENT_SECRET, ADMIN_DISCORD_IDS: E.ADMIN_DISCORD_IDS, DEBUG_IP: E.DEBUG_IP, MIN_ACCOUNT_DAYS: E.MIN_ACCOUNT_DAYS, EMERALD_BOT_TOKEN: E.EMERALD_BOT_TOKEN, EMERALD_URL: E.EMERALD_URL, DEV_DISCORD_ID: E.DEV_DISCORD_ID,
  RUNNER_URL: 'http://127.0.0.1:10001', RUNNER_SECRET: E.RUNNER_SECRET, BOT_MEM_MB: E.BOT_MEM_MB, HOME: '/tmp',
};
const runnerEnv = {
  PATH: E.PATH, NODE_ENV: 'production', RUNNER_PORT: '10001', PANEL_URL: `http://127.0.0.1:${PORT}`, RUNNER_SECRET: E.RUNNER_SECRET,
  MAX_BOTS: E.MAX_BOTS, RESERVE_MB: E.RESERVE_MB, INSTALL_NEED_MB: E.INSTALL_NEED_MB, DEFAULT_BOT_MB: E.DEFAULT_BOT_MB, TOTAL_MEM_MB: E.TOTAL_MEM_MB, BOT_MEM_MB: E.BOT_MEM_MB, INSTALL_MEM_MB: E.INSTALL_MEM_MB, BOT_DISK_MB: E.BOT_DISK_MB, BOT_CPU: E.BOT_CPU, BOTS_DIR: '/var/hosting', HOME: '/root',
};
const children = {};
function start(name, file, env, opts) {
  const c = spawn('node', [file], { env, stdio: 'inherit', ...opts });
  children[name] = c;
  c.on('exit', (code, sig) => { console.log(`[supervisor] ${name} exited (${code || sig}), restarting in 3 s`); setTimeout(() => start(name, file, env, opts), 3000); });
}
if (E.ROLE === 'worker') {
  // worker node: only the runner, reachable over HTTPS (every request is HMAC-signed); the panel lives on the main service
  Object.assign(runnerEnv, { RUNNER_PORT: PORT, RUNNER_HOST: '0.0.0.0', NODE_ID: E.NODE_ID, PANEL_URL: E.PANEL_URL, NODE_URL: E.RENDER_EXTERNAL_URL || E.NODE_URL });
  start('runner', 'runner.js', runnerEnv, {});
} else {
  start('panel', 'server.js', panelEnv, { uid: PANEL_UID, gid: PANEL_UID });
  start('runner', 'runner.js', runnerEnv, {});
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { for (const c of Object.values(children)) { c.removeAllListeners('exit'); try { c.kill(s); } catch {} } setTimeout(() => process.exit(0), 1500); });
