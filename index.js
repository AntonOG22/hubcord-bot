require('dotenv').config();
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { setupCounting } = require('./counting');
const { startDashboard } = require('./dashboard');
const { patchConsole } = require('./logBuffer');
const { setupActivityTracking } = require('./activity');
const { setupModLogTracking } = require('./modLogTracker');
const { setupXp } = require('./xpSystem');
const { setupSticky } = require('./stickyMessages');
const { setupAutoResponses } = require('./autoResponses');
const { setupGiveaways } = require('./giveaways');
const { setupPolls } = require('./polls');
const { setupReminders } = require('./reminders');
const { setupAutomod } = require('./automod');
const { setupAntiRaid } = require('./antiRaid');
const { setupReactionRoles } = require('./reactionRoles');
const { setupStats } = require('./stats');
const verificationGate = require('./verificationGate');
const { setupCommandHandler } = require('./commandHandler');
const { setupSlashCommands } = require('./slashCommands');
const guildConfig = require('./guildConfig');
const { uploadMissingApplicationEmojis } = require('./emoji');
const { setupTickets } = require('./tickets');
const { setupRolePanels } = require('./rolePanels');
const { setupJoinLeaveMessages } = require('./joinLeaveMessages');
const { setupStreamAlerts } = require('./streamAlerts');
const { setupAiAutomod } = require('./aiAutomod');
const { preloadAll, flushPendingSaves } = require('./guildStore');
const { setupBridgeListener } = require('./bridge');
const { setupMusic } = require('./music');
const { setupTicTacToe } = require('./ticTacToe');
const { setupImposter } = require('./imposter');
const { setupTranslate } = require('./translate');
const vipAnnouncements = require('./vipAnnouncements');

patchConsole();

// Last-resort safety net: without this, ANY uncaught error anywhere in the
// bot (a bad property access deep inside a library callback, a rejected
// promise nobody attached a .catch to) crashes the entire Node process —
// taking down every feature (moderation, dashboard, music, everything),
// not just whatever was misbehaving, until the host notices and restarts
// it. Every module here already catches its own expected failures; this
// only catches what slipped through, logs it, and keeps the process (and
// every unrelated server it's serving) alive instead of going dark.
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception (bot kept running):', err && err.stack || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (bot kept running):', reason && reason.stack || reason);
});

// Every guildStore save() writes to Supabase fire-and-forget (an event
// handler awaiting a full round-trip on every XP gain/ticket/warning would
// be far too slow) — which meant a redeploy's SIGTERM landing in the small
// window right after a real action (a ticket channel actually created, a
// warning actually issued) killed the process before that write reached
// Supabase. The action itself had already happened; only its record was
// lost, so the next boot looked like it never happened at all — e.g. a
// ticket channel that exists in Discord but has no ticket record ("ghost"
// tickets, closing them fails with "not an open ticket"). Waiting here for
// every in-flight save before actually exiting closes that window instead
// of racing it. Railway sends SIGTERM on every deploy and on manual
// restarts; SIGINT covers Ctrl+C in local dev.
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received — flushing pending state saves before exit...`);
  await flushPendingSaves().catch((err) => console.error('Error while flushing pending saves:', err.message));
  console.log('Pending state saves flushed, exiting.');
  process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

const TOKEN = process.env.DISCORD_TOKEN;
const DASHBOARD_PORT = parseInt(process.env.PORT || process.env.DASHBOARD_PORT || '3000', 10);

if (!TOKEN) {
  console.error('Error: DISCORD_TOKEN is missing in the .env file.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates, // required by @discordjs/voice to join/track voice channels for music playback
  ],
  partials: [Partials.Channel, Partials.Message, Partials.Reaction],
});

// Every feature module here (XP, auto-responses, sticky messages, counting,
// custom commands, automod, imposter's word-leak guard, ...) registers its
// own client.on('messageCreate', ...) listener — well past Node's default
// EventEmitter cap of 10, which otherwise logs a false-positive
// "MaxListenersExceededWarning: possible memory leak" on every boot. This
// is genuinely many independent, intentional listeners, not a leak.
client.setMaxListeners(30);

client.once('ready', async () => {
  console.log(`Bot logged in as ${client.user.tag}, in ${client.guilds.cache.size} server(s)`);

  // No "home guild" here — this bot is multi-tenant, every server it's in configures
  // itself entirely through the dashboard, with no .env fallback for any of them.

  // Populates client.application.emojis.cache, which emoji.js reads from for
  // the "custom" emoji style — application emojis aren't guild-scoped, so
  // this one fetch covers every server the bot is in. Best-effort: if it
  // fails (or nothing's been uploaded yet), emoji.js just keeps falling
  // back to the standard Unicode emoji, nothing else depends on this.
  try {
    await client.application.fetch();
    await client.application.emojis.fetch();
    console.log(`Loaded ${client.application.emojis.cache.size} custom application emoji(s).`);
    await uploadMissingApplicationEmojis(client);
  } catch (err) {
    console.error('Could not load/upload application emojis (custom emoji style will fall back to standard):', err.message);
  }

  setupCounting(client);
  setupActivityTracking(client);
  setupModLogTracking(client);
  setupXp(client, { excludedChannelIds: [] });
  setupSticky(client);
  setupAutoResponses(client);
  setupGiveaways(client);
  setupPolls(client);
  setupReminders(client);
  setupAutomod(client);
  setupAntiRaid(client);
  setupReactionRoles(client);
  setupStats(client);
  setupTickets(client);
  setupRolePanels(client);
  setupJoinLeaveMessages(client);
  setupStreamAlerts(client);
  setupAiAutomod(client);
  verificationGate.setupVerificationGate(client);
  setupBridgeListener(client);
  setupMusic(client);
  setupTicTacToe(client);
  setupImposter(client);
  setupTranslate(client);
  vipAnnouncements.setup(client);

  setupCommandHandler(client, { client });
  setupSlashCommands(client, { client });
});

client.on('guildMemberAdd', async (member) => {
  const memberRoleId = guildConfig.getConfig(member.guild.id).memberRoleId;
  if (!memberRoleId) return;
  if (verificationGate.isEnabled(member.guild.id)) return;
  try {
    await member.roles.add(memberRoleId);
    console.log(`Gave Member role to ${member.user.tag} in ${member.guild.name}`);
  } catch (err) {
    console.error(`Could not give Member role to ${member.user.tag}:`, err.message);
  }
});

// Load every per-server state store from Supabase (if configured) before logging in,
// so the very first reads see the real persisted data instead of empty defaults.
(async () => {
  await preloadAll();

  // The web dashboard starts immediately here, independent of the Discord
  // gateway login below — it used to wait for the bot's 'ready' event, which
  // meant a slow or rate-limited Discord login took the *entire website*
  // down with it (landing page, login, Terms — none of which need the bot to
  // be connected). Guild-scoped routes already handle an empty/not-yet-ready
  // client.guilds.cache gracefully (they 403 with "bot not in that server"),
  // so there's no correctness cost to starting the server first.
  if (process.env.DASHBOARD_SESSION_SECRET) {
    startDashboard(client, {
      port: DASHBOARD_PORT,
      clientId: process.env.DISCORD_CLIENT_ID,
      clientSecret: process.env.DISCORD_CLIENT_SECRET,
      sessionSecret: process.env.DASHBOARD_SESSION_SECRET,
      publicUrl: process.env.PUBLIC_URL,
    });
  } else {
    console.log('DASHBOARD_SESSION_SECRET not set, web dashboard is disabled.');
  }

  client.login(TOKEN).catch((err) => {
    console.error('Login failed. Is the token correct?', err);
    process.exit(1);
  });
})();
