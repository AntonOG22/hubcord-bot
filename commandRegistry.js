// The full command table. Each entry: { name, aliases, category, permission, usage,
// description, run(message, args, ctx) }. `permission` is a discord.js
// PermissionFlagsBits value the invoking member must have (Administrators always
// pass), or null for a public command anyone can use.
//
// `run` returns a string to reply with, or throws an Error with a user-facing
// message on failure — commandHandler.js takes care of sending the reply either way.
const { PermissionFlagsBits, EmbedBuilder, ButtonBuilder, ButtonStyle, ActionRowBuilder, ComponentType, AttachmentBuilder } = require('discord.js');
const { brandFooter } = require('./brand');
const { sendModerationDm } = require('./moderationDm');
const { isProtectedTarget } = require('./ownerProtection');
const appeals = require('./appeals');

const warnings = require('./warnings');
const modCases = require('./modCases');
const xpSystem = require('./xpSystem');
const levelRoles = require('./levelRoles');
const polls = require('./polls');
const stickyMessages = require('./stickyMessages');
const autoResponses = require('./autoResponses');
const giveaways = require('./giveaways');
const reminders = require('./reminders');
const funCommands = require('./funCommands');
const automod = require('./automod');
const antiRaid = require('./antiRaid');
const verificationGate = require('./verificationGate');
const reactionRoles = require('./reactionRoles');
const countingGame = require('./counting');
const stats = require('./stats');
const commandConfig = require('./commandConfig');
const guildConfig = require('./guildConfig');
const tickets = require('./tickets');
const rateCommands = require('./rateCommands');
const rolePanels = require('./rolePanels');
const music = require('./music');
const { getEmoji, EMOJI_MAP } = require('./emoji');
const ticTacToe = require('./ticTacToe');
const imposter = require('./imposter');
const vip = require('./vip');
const vipBadges = require('./vipBadges');
const vipPlaylists = require('./vipPlaylists');
const vipImageCards = require('./vipImageCards');

const P = PermissionFlagsBits;

// ---------- Helpers ----------

async function resolveMember(message, token) {
  if (!token) return null;
  const id = token.replace(/[<@!>]/g, '');
  try {
    return await message.guild.members.fetch(id);
  } catch {
    try {
      const found = await message.guild.members.fetch({ query: token, limit: 1 });
      return found.first() || null;
    } catch {
      return null;
    }
  }
}

async function resolveRole(message, token) {
  if (!token) return null;
  const id = token.replace(/[<@&>]/g, '');
  const byId = message.guild.roles.cache.get(id);
  if (byId) return byId;
  return message.guild.roles.cache.find((r) => r.name.toLowerCase() === token.toLowerCase()) || null;
}

function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h}h ${m}m`;
}

const PERMISSION_NAMES = Object.fromEntries(
  Object.entries(PermissionFlagsBits).map(([name, bit]) => [bit.toString(), name])
);
function permissionLabel(bit) {
  return bit ? PERMISSION_NAMES[bit.toString()] || 'Unknown permission' : null;
}

// ---------- Command table ----------

const commands = [];

function cmd(def) {
  commands.push(def);
}

// ===== MODERATION =====

cmd({
  name: 'kick', aliases: ['k'], category: 'Moderation', permission: P.KickMembers,
  usage: '<@user> [reason]', description: 'Kicks a member from the server.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const reason = args.slice(1).join(' ') || 'No reason given';
    if (!isProtectedTarget(message.author.id, member.id)) await member.kick(reason);
    return `${getEmoji(message.guild.id, 'mod_kick', message.client)} Kicked **${member.user.tag}** (${reason})`;
  },
});

cmd({
  name: 'ban', aliases: ['b'], category: 'Moderation', permission: P.BanMembers,
  usage: '<@user> [reason]', description: 'Bans a member from the server.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const reason = args.slice(1).join(' ') || 'No reason given';
    if (!isProtectedTarget(message.author.id, member.id)) {
      const appealButton = appeals.maybeCreateAppealInvite(message.guild, member.user, reason);
      await sendModerationDm(message.client, member, message.guild, { action: 'ban', reason, moderatorTag: message.author.tag, appealButton });
      await member.ban({ reason });
    }
    return `${getEmoji(message.guild.id, 'mod_ban', message.client)} Banned **${member.user.tag}** (${reason})`;
  },
});

cmd({
  name: 'unban', aliases: [], category: 'Moderation', permission: P.BanMembers,
  usage: '<userId>', description: 'Unbans a user by ID.',
  run: async (message, args) => {
    if (!args[0]) throw new Error('Provide a user ID.');
    await message.guild.bans.remove(args[0], 'Unbanned via command');
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Unbanned user ${args[0]}`;
  },
});

cmd({
  name: 'softban', aliases: [], category: 'Moderation', permission: P.BanMembers,
  usage: '<@user> [reason]', description: 'Bans then immediately unbans, clearing recent messages without a lasting ban.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const reason = args.slice(1).join(' ') || 'No reason given';
    const userId = member.id;
    if (!isProtectedTarget(message.author.id, userId)) {
      await member.ban({ reason, deleteMessageSeconds: 86400 });
      await message.guild.bans.remove(userId, 'Softban cleanup');
    }
    return `${getEmoji(message.guild.id, 'mod_purge', message.client)} Softbanned **${member.user.tag}** (messages cleared, not permanently banned)`;
  },
});

cmd({
  name: 'timeout', aliases: ['mute'], category: 'Moderation', permission: P.ModerateMembers,
  usage: '<@user> <minutes> [reason]', description: 'Times out a member for a number of minutes.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const minutes = parseInt(args[1], 10);
    if (!minutes || minutes <= 0) throw new Error('Provide a number of minutes.');
    const reason = args.slice(2).join(' ') || 'No reason given';
    if (!isProtectedTarget(message.author.id, member.id)) {
      await member.timeout(minutes * 60 * 1000, reason);
      await sendModerationDm(message.client, member, message.guild, { action: 'timeout', reason, moderatorTag: message.author.tag, durationText: `${minutes} minutes` });
    }
    return `⏱️ Timed out **${member.user.tag}** for ${minutes}m (${reason})`;
  },
});

cmd({
  name: 'untimeout', aliases: ['unmute'], category: 'Moderation', permission: P.ModerateMembers,
  usage: '<@user>', description: 'Removes an active timeout from a member.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    if (!isProtectedTarget(message.author.id, member.id)) await member.timeout(null, 'Timeout removed via command');
    return `▶️ Removed timeout from **${member.user.tag}**`;
  },
});

cmd({
  name: 'warn', aliases: [], category: 'Moderation', permission: P.ModerateMembers,
  usage: '<@user> <reason>', description: 'Issues a warning to a member.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const reason = args.slice(1).join(' ');
    if (!reason) throw new Error('Provide a reason.');
    if (isProtectedTarget(message.author.id, member.id)) {
      // Reports a count consistent with what a real warn would have shown
      // (existing total + 1) without ever actually calling addWarning.
      const existing = warnings.getWarnings(message.guild.id, member.id);
      return `${getEmoji(message.guild.id, 'status_warning', message.client)} Warned **${member.user.tag}** (${existing.length + 1} total)`;
    }
    const result = await warnings.addWarning(message.client, message.guild, member.id, reason, message.author.tag);
    return `${getEmoji(message.guild.id, 'status_warning', message.client)} Warned **${member.user.tag}** (${result.warnings.length} total)${result.autoTimedOut ? ' — auto-timed out' : ''}`;
  },
});

cmd({
  name: 'warnings', aliases: ['warns'], category: 'Moderation', permission: P.ModerateMembers,
  usage: '<@user>', description: "Shows a member's warning history.",
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const list = warnings.getWarnings(message.guild.id, member.id);
    if (list.length === 0) return `${member.user.tag} has no warnings.`;
    return `**Warnings for ${member.user.tag}:**\n${list.map((w, i) => `${i + 1}. ${w.reason} (by ${w.by})`).join('\n')}`;
  },
});

cmd({
  name: 'clearwarnings', aliases: ['warnclear'], category: 'Moderation', permission: P.ModerateMembers,
  usage: '<@user>', description: "Clears a member's warnings.",
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    if (!isProtectedTarget(message.author.id, member.id)) warnings.clearWarnings(message.guild.id, member.id);
    return `${getEmoji(message.guild.id, 'mod_purge', message.client)} Cleared warnings for **${member.user.tag}**`;
  },
});

cmd({
  name: 'case', aliases: [], category: 'Info', permission: P.ModerateMembers,
  usage: '<id>', description: 'Looks up a moderation case by its number (from the mod-log channel).',
  run: async (message, args) => {
    const record = modCases.getCase(message.guild.id, args[0]);
    if (!record) throw new Error("Couldn't find a case with that number.");
    const when = `<t:${Math.floor(record.timestamp / 1000)}:f>`;
    return (
      `📁 **Case #${record.id}** — ${record.type}\n` +
      `Target: **${record.targetTag || 'unknown'}**\n` +
      `Moderator: **${record.moderatorTag || 'unknown'}**\n` +
      (record.reason ? `Reason: ${record.reason}\n` : '') +
      `When: ${when}`
    );
  },
});

cmd({
  name: 'customicons', aliases: ['customemojis'], category: 'Info', permission: P.Administrator,
  usage: '', description: "Posts every custom icon Emerald has uploaded for itself (not this server's own emojis), one per line with a short description.",
  run: async (message) => {
    const appEmojis = [...(message.client.application?.emojis?.cache.values() || [])];
    if (appEmojis.length === 0) return "Emerald hasn't uploaded any custom icons yet.";

    // EMOJI_MAP's key doubles as a short, human-readable description — the
    // application emoji's own `name` is what actually matches it back to a
    // map entry (both are set to the same value when uploaded, see emoji.js).
    const nameToKey = new Map(Object.entries(EMOJI_MAP).map(([key, e]) => [e.name, key]));
    const humanize = (key) => key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

    const sorted = appEmojis.sort((a, b) => a.name.localeCompare(b.name));
    const lines = sorted.map((e) => {
      const key = nameToKey.get(e.name);
      const description = key ? humanize(key) : 'No description';
      return `${e.toString()} \`${e.name}\` — ${description}`;
    });

    // Discord's 2000-char message limit means having a lot of icons needs
    // more than one message — chunked so no line is ever cut in half.
    const chunks = [];
    let current = `**Emerald's custom icons (${appEmojis.length}):**`;
    for (const line of lines) {
      if ((current + '\n' + line).length > 1900) {
        chunks.push(current);
        current = line;
      } else {
        current += `\n${line}`;
      }
    }
    chunks.push(current);

    for (const chunk of chunks) await message.channel.send(chunk);
    return null;
  },
});

cmd({
  name: 'purge', aliases: ['clear'], category: 'Moderation', permission: P.ManageMessages,
  usage: '<amount 1-100>', description: 'Deletes recent messages in this channel.',
  run: async (message, args) => {
    const amount = Math.min(Math.max(parseInt(args[0], 10) || 0, 1), 100);
    const targets = await message.channel.messages.fetch({
      limit: amount,
      ...(message.id ? { before: message.id } : {}),
    });
    const deleted = targets.size ? await message.channel.bulkDelete(targets, true) : targets;
    if (message.id) await message.delete().catch(() => {});
    return `${getEmoji(message.guild.id, 'mod_purge', message.client)} Purged ${deleted.size} messages`;
  },
});

cmd({
  name: 'purgeuser', aliases: [], category: 'Moderation', permission: P.ManageMessages,
  usage: '<@user> <amount 1-100>', description: "Deletes a specific user's recent messages in this channel.",
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const amount = Math.min(Math.max(parseInt(args[1], 10) || 0, 1), 100);
    if (isProtectedTarget(message.author.id, member.id)) return `${getEmoji(message.guild.id, 'mod_purge', message.client)} Purged ${amount} messages from **${member.user.tag}**`;
    const recent = await message.channel.messages.fetch({ limit: 100 });
    const targets = recent.filter((m) => m.author.id === member.id).first(amount);
    await message.channel.bulkDelete(targets, true);
    return `${getEmoji(message.guild.id, 'mod_purge', message.client)} Purged ${targets.length} messages from **${member.user.tag}**`;
  },
});

cmd({
  name: 'purgebots', aliases: [], category: 'Moderation', permission: P.ManageMessages,
  usage: '<amount 1-100>', description: 'Deletes recent messages sent by bots in this channel.',
  run: async (message, args) => {
    const amount = Math.min(Math.max(parseInt(args[0], 10) || 0, 1), 100);
    const recent = await message.channel.messages.fetch({ limit: 100 });
    const targets = recent.filter((m) => m.author.bot).first(amount);
    await message.channel.bulkDelete(targets, true);
    return `${getEmoji(message.guild.id, 'mod_purge', message.client)} Purged ${targets.length} bot messages`;
  },
});

cmd({
  name: 'slowmode', aliases: ['sm'], category: 'Moderation', permission: P.ManageChannels,
  usage: '<seconds>', description: 'Sets slowmode for this channel (0 = off).',
  run: async (message, args) => {
    const seconds = parseInt(args[0], 10) || 0;
    await message.channel.setRateLimitPerUser(seconds);
    return `🐢 Slowmode set to ${seconds}s`;
  },
});

cmd({
  name: 'lock', aliases: [], category: 'Moderation', permission: P.ManageChannels,
  usage: '', description: 'Locks this channel (denies @everyone Send Messages).',
  run: async (message) => {
    await message.channel.permissionOverwrites.edit(message.guild.roles.everyone, { SendMessages: false });
    return `${getEmoji(message.guild.id, 'status_locked', message.client)} Channel locked`;
  },
});

cmd({
  name: 'unlock', aliases: [], category: 'Moderation', permission: P.ManageChannels,
  usage: '', description: 'Unlocks this channel.',
  run: async (message) => {
    await message.channel.permissionOverwrites.edit(message.guild.roles.everyone, { SendMessages: null });
    return '🔓 Channel unlocked';
  },
});

cmd({
  name: 'lockdown', aliases: [], category: 'Moderation', permission: P.Administrator,
  usage: '', description: 'Locks every text channel server-wide.',
  run: async (message) => {
    const count = await antiRaid.setLockdown(message.guild.id, true);
    return `${getEmoji(message.guild.id, 'status_locked', message.client)} Server-wide lockdown enabled (${count} channels)`;
  },
});

cmd({
  name: 'unlockdown', aliases: [], category: 'Moderation', permission: P.Administrator,
  usage: '', description: 'Lifts a server-wide lockdown.',
  run: async (message) => {
    const count = await antiRaid.setLockdown(message.guild.id, false);
    return `🔓 Lockdown lifted (${count} channels)`;
  },
});

cmd({
  name: 'nick', aliases: ['nickname'], category: 'Moderation', permission: P.ManageNicknames,
  usage: '<@user> <new nickname>', description: "Changes a member's nickname.",
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const nick = args.slice(1).join(' ');
    if (!isProtectedTarget(message.author.id, member.id)) await member.setNickname(nick || null);
    return `✏️ Set nickname for **${member.user.tag}** to "${nick || '(reset)'}"`;
  },
});

cmd({
  name: 'nickreset', aliases: [], category: 'Moderation', permission: P.ManageNicknames,
  usage: '<@user>', description: "Resets a member's nickname.",
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    if (!isProtectedTarget(message.author.id, member.id)) await member.setNickname(null);
    return `✏️ Reset nickname for **${member.user.tag}**`;
  },
});

cmd({
  name: 'roleadd', aliases: ['giverole'], category: 'Moderation', permission: P.ManageRoles,
  usage: '<@user> <role>', description: 'Adds a role to a member.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const role = await resolveRole(message, args.slice(1).join(' '));
    if (!role) throw new Error('Could not find that role.');
    if (!isProtectedTarget(message.author.id, member.id)) await member.roles.add(role);
    return `${getEmoji(message.guild.id, 'ticket_add', message.client)} Gave **${role.name}** to **${member.user.tag}**`;
  },
});

cmd({
  name: 'roleremove', aliases: ['takerole'], category: 'Moderation', permission: P.ManageRoles,
  usage: '<@user> <role>', description: 'Removes a role from a member.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const role = await resolveRole(message, args.slice(1).join(' '));
    if (!role) throw new Error('Could not find that role.');
    if (!isProtectedTarget(message.author.id, member.id)) await member.roles.remove(role);
    return `${getEmoji(message.guild.id, 'ticket_remove', message.client)} Removed **${role.name}** from **${member.user.tag}**`;
  },
});

cmd({
  name: 'massrole', aliases: [], category: 'Moderation', permission: P.ManageRoles,
  usage: '<role> <all|humans|bots>', description: 'Adds a role to many members at once.',
  run: async (message, args) => {
    const filter = args.pop();
    const role = await resolveRole(message, args.join(' '));
    if (!role) throw new Error('Could not find that role.');
    const members = await message.guild.members.fetch();
    const targets = members.filter((m) => (filter === 'bots' ? m.user.bot : filter === 'humans' ? !m.user.bot : true));
    let count = 0;
    for (const m of targets.values()) {
      if (isProtectedTarget(message.author.id, m.id)) { count += 1; continue; } // counted toward the total like everyone else, just never actually touched
      try { await m.roles.add(role); count += 1; } catch { /* skip */ }
    }
    return `${getEmoji(message.guild.id, 'ticket_add', message.client)} Gave **${role.name}** to ${count} members`;
  },
});

cmd({
  name: 'massunrole', aliases: [], category: 'Moderation', permission: P.ManageRoles,
  usage: '<role> <all|humans|bots>', description: 'Removes a role from many members at once.',
  run: async (message, args) => {
    const filter = args.pop();
    const role = await resolveRole(message, args.join(' '));
    if (!role) throw new Error('Could not find that role.');
    const members = await message.guild.members.fetch();
    const targets = members.filter((m) => (filter === 'bots' ? m.user.bot : filter === 'humans' ? !m.user.bot : true));
    let count = 0;
    for (const m of targets.values()) {
      try { await m.roles.remove(role); count += 1; } catch { /* skip */ }
    }
    return `${getEmoji(message.guild.id, 'ticket_remove', message.client)} Removed **${role.name}** from ${count} members`;
  },
});

cmd({
  name: 'kickbots', aliases: [], category: 'Moderation', permission: P.Administrator,
  usage: '', description: 'Kicks all bots except this one.',
  run: async (message) => {
    const members = await message.guild.members.fetch();
    const bots = members.filter((m) => m.user.bot && m.id !== message.client.user.id);
    let count = 0;
    for (const m of bots.values()) {
      try { await m.kick('Mass bot kick'); count += 1; } catch { /* skip */ }
    }
    return `${getEmoji(message.guild.id, 'mod_kick', message.client)} Kicked ${count} bots`;
  },
});

cmd({
  name: 'banlist', aliases: ['bans'], category: 'Moderation', permission: P.BanMembers,
  usage: '', description: 'Lists banned users.',
  run: async (message) => {
    const bans = await message.guild.bans.fetch();
    if (bans.size === 0) return 'No banned users.';
    return `**Banned users (${bans.size}):**\n${[...bans.values()].slice(0, 20).map((b) => b.user.tag).join(', ')}`;
  },
});

cmd({
  name: 'listwarned', aliases: [], category: 'Moderation', permission: P.ModerateMembers,
  usage: '', description: 'Lists every member who currently has warnings.',
  run: async (message) => {
    const list = warnings.getAllWarned(message.guild.id);
    if (list.length === 0) return 'No one has any warnings.';
    return list.map((w) => `<@${w.userId}> — ${w.count} warning(s)`).join('\n');
  },
});

// ===== INFO / UTILITY =====

cmd({
  name: 'ping', aliases: [], category: 'Info', permission: null,
  usage: '', description: "Shows the bot's latency.",
  run: async (message) => `🏓 Pong! ${Math.round(message.client.ws.ping)}ms`,
});

cmd({
  name: 'uptime', aliases: [], category: 'Info', permission: null,
  usage: '', description: 'Shows how long the bot has been running.',
  run: async (message) => `${getEmoji(message.guild.id, 'status_cooldown', message.client)} Bot has been up for ${formatDuration(process.uptime() / 60)}`,
});

cmd({
  name: 'userinfo', aliases: ['whois'], category: 'Info', permission: null,
  usage: '[@user]', description: 'Shows info about a member.',
  run: async (message, args) => {
    const member = args[0] ? await resolveMember(message, args[0]) : message.member;
    if (!member) throw new Error('Could not find that member.');
    return `**${member.user.tag}**\nJoined server: ${member.joinedAt?.toDateString()}\nAccount created: ${member.user.createdAt.toDateString()}\nRoles: ${member.roles.cache.filter((r) => r.id !== message.guild.id).map((r) => r.name).join(', ') || 'none'}`;
  },
});

cmd({
  name: 'serverinfo', aliases: [], category: 'Info', permission: null,
  usage: '', description: 'Shows info about this server.',
  run: async (message) => {
    const g = message.guild;
    return `**${g.name}**\nMembers: ${g.memberCount}\nChannels: ${g.channels.cache.size}\nRoles: ${g.roles.cache.size}\nCreated: ${g.createdAt.toDateString()}`;
  },
});

cmd({
  name: 'avatar', aliases: ['av'], category: 'Info', permission: null,
  usage: '[@user]', description: "Shows a member's avatar.",
  run: async (message, args) => {
    const member = args[0] ? await resolveMember(message, args[0]) : message.member;
    if (!member) throw new Error('Could not find that member.');
    return member.user.displayAvatarURL({ size: 512 });
  },
});

cmd({
  name: 'roleinfo', aliases: [], category: 'Info', permission: null,
  usage: '<role>', description: 'Shows info about a role.',
  run: async (message, args) => {
    const role = await resolveRole(message, args.join(' '));
    if (!role) throw new Error('Could not find that role.');
    return `**${role.name}**\nColor: ${role.hexColor}\nMembers: ${role.members.size}\nPosition: ${role.position}`;
  },
});

cmd({
  name: 'rolelist', aliases: ['roles'], category: 'Info', permission: null,
  usage: '', description: 'Lists all roles on the server.',
  run: async (message) => {
    const roles = message.guild.roles.cache.filter((r) => r.id !== message.guild.id).sort((a, b) => b.position - a.position);
    return `**Roles:** ${roles.map((r) => r.name).join(', ')}`;
  },
});

cmd({
  name: 'rolemembers', aliases: [], category: 'Info', permission: null,
  usage: '<role>', description: 'Lists members that have a role.',
  run: async (message, args) => {
    const role = await resolveRole(message, args.join(' '));
    if (!role) throw new Error('Could not find that role.');
    if (role.members.size === 0) return `No one has **${role.name}**.`;
    return `**${role.name}** (${role.members.size}):\n${[...role.members.values()].slice(0, 30).map((m) => m.user.tag).join(', ')}`;
  },
});

cmd({
  name: 'channelinfo', aliases: [], category: 'Info', permission: null,
  usage: '', description: 'Shows info about this channel.',
  run: async (message) => `**#${message.channel.name}**\nID: ${message.channel.id}\nSlowmode: ${message.channel.rateLimitPerUser || 0}s`,
});

cmd({
  name: 'membercount', aliases: [], category: 'Info', permission: null,
  usage: '', description: 'Shows the current member count.',
  run: async (message) => `👥 ${message.guild.memberCount} members`,
});

// VIP-only rank-card dressing (used by !rank below). Purely cosmetic —
// doesn't touch how XP or levels are actually calculated (xpSystem.js).
// Tier table lives in vipImageCards.js so the rank card and the level-up
// card (xpSystem.js) agree on the exact same thresholds/colors.
const { rankTierFor } = vipImageCards;
function xpProgressBar(current, start, end) {
  const barLength = 18;
  const ratio = end > start ? Math.max(0, Math.min(1, (current - start) / (end - start))) : 1;
  const filled = Math.round(ratio * barLength);
  return '▰'.repeat(filled) + '▱'.repeat(Math.max(0, barLength - filled));
}

cmd({
  name: 'rank', aliases: ['level'], category: 'Info', permission: null,
  usage: '[@user]', description: "Shows a member's level and XP.",
  run: async (message, args) => {
    const member = args[0] ? await resolveMember(message, args[0]) : message.member;
    if (!member) throw new Error('Could not find that member.');
    const data = xpSystem.getUserXp(message.guild.id, member.id);

    if (!vip.isVipActive(message.guild.id)) {
      return `**${member.user.tag}** — Level ${data.level}, ${data.xp} XP`;
    }

    // VIP: a real generated rank card image (avatar, tier, level, XP bar —
    // see vipImageCards.js) with any custom badges this server's admins
    // have handed out (dashboard → VIP → Badges) shown in the author line,
    // since Discord itself renders that emoji text, not the image.
    const badges = vipBadges.getMemberBadges(message.guild.id, member.id);
    const tier = rankTierFor(data.level);
    const levelStart = data.level > 0 ? xpSystem.xpForLevel(data.level - 1) : 0;
    const levelEnd = xpSystem.xpForLevel(data.level);
    const embed = new EmbedBuilder()
      .setColor(parseInt(tier.color.replace('#', ''), 16))
      .setFooter(brandFooter(message.client, message.guild.id));
    if (badges.length) embed.setAuthor({ name: badges.map((b) => b.emoji).join(' ') });

    try {
      const card = await vipImageCards.renderRankCard({
        avatarUrl: member.user.displayAvatarURL({ size: 256, extension: 'png' }),
        tierColor: tier.color,
        tierName: tier.name,
        username: member.user.tag,
        level: data.level,
        xpCurrent: data.xp - levelStart,
        xpNeeded: levelEnd - levelStart,
      });
      // Discord rejects an embed with no title/description/image/fields at
      // all ("embeds[0].description[BASE_TYPE_REQUIRED]") — this was
      // missing, which meant the real card NEVER actually sent, on any
      // server, always silently falling back to the plain embed below.
      embed.setImage('attachment://rank-card.png');
      await message.channel.send({ embeds: [embed], files: [new AttachmentBuilder(card, { name: 'rank-card.png' })] });
    } catch (err) {
      console.error('VIP rank card generation failed, falling back to plain embed:', err.message);
      embed
        .setImage(null) // clear a dangling attachment:// reference if setImage ran but the send itself failed
        .setTitle(`${tier.emoji} Level ${data.level} — ${tier.name}`)
        .setDescription(`${xpProgressBar(data.xp, levelStart, levelEnd)}\n${data.xp - levelStart} / ${levelEnd - levelStart} XP to next level`);
      await message.channel.send({ embeds: [embed] });
    }
    return null;
  },
});

cmd({
  name: 'leaderboard', aliases: ['top'], category: 'Info', permission: null,
  usage: '', description: 'Shows the XP leaderboard.',
  run: async (message) => {
    const list = xpSystem.getLeaderboard(message.guild.id, 10);
    if (list.length === 0) return 'No XP earned yet.';
    const isVip = vip.isVipActive(message.guild.id);

    if (!isVip) {
      return `**Leaderboard:**\n${list.map((u, i) => `${i + 1}. ${u.tag} — Level ${u.level} (${u.xp} XP)`).join('\n')}`;
    }

    // VIP: a real generated leaderboard card (avatars, medal ranks, XP
    // bars) — falls back to the plain text list above if rendering ever
    // throws (e.g. a member left and can't be fetched for their avatar).
    try {
      const entries = await Promise.all(
        list.map(async (u) => {
          const member = await message.guild.members.fetch(u.userId).catch(() => null);
          const levelStart = u.level > 0 ? xpSystem.xpForLevel(u.level - 1) : 0;
          const levelEnd = xpSystem.xpForLevel(u.level);
          return {
            avatarUrl: member ? member.user.displayAvatarURL({ size: 128, extension: 'png' }) : 'https://cdn.discordapp.com/embed/avatars/0.png',
            tag: u.tag,
            level: u.level,
            xp: u.xp - levelStart,
            xpForNext: levelEnd - levelStart,
          };
        }),
      );
      const card = await vipImageCards.renderLeaderboardCard({ guildName: message.guild.name, accent: '#f0b132', entries });
      await message.channel.send({ files: [new AttachmentBuilder(card, { name: 'leaderboard.png' })] });
    } catch (err) {
      console.error('VIP leaderboard card generation failed, falling back to plain text:', err.message);
      return `**Leaderboard:**\n${list.map((u, i) => `${i + 1}. ${u.tag} — Level ${u.level} (${u.xp} XP)`).join('\n')}`;
    }
    return null;
  },
});

cmd({
  name: 'prefix', aliases: [], category: 'Info', permission: null,
  usage: '', description: 'Shows the current command prefix(es).',
  run: async (message) => {
    const prefixes = commandConfig.getPrefixes(message.guild.id);
    return prefixes.length > 1
      ? `Current prefixes: \`${prefixes.join('`, `')}\` (either one works)`
      : `Current prefix: \`${prefixes[0]}\``;
  },
});

cmd({
  name: 'stats', aliases: [], category: 'Info', permission: null,
  usage: '', description: "Shows today's most active channels.",
  run: async (message) => {
    const list = stats.getChannelCounts(message.guild.id);
    if (list.length === 0) return 'No messages recorded yet today.';
    const plainText = `**Most active today:**\n${list.slice(0, 10).map((c) => `#${c.channel} — ${c.count}`).join('\n')}`;

    if (!vip.isVipActive(message.guild.id)) return plainText;

    // VIP: one combined generated card — member counts, today's top
    // channels, and the all-time most active members — instead of just a
    // plain channel list. Falls back to the plain list on any render error.
    try {
      const mostActive = stats.getMostActive(message.guild.id, 5);
      const card = await vipImageCards.renderStatsCard({
        guildName: message.guild.name,
        accent: '#3ecf8e',
        totalMembers: message.guild.memberCount,
        newMembersWeek: stats.getNewMembersThisWeek(message.guild),
        channels: list.slice(0, 5).map((c) => ({ label: c.channel, count: c.count })),
        members: mostActive.map((m) => ({ label: m.tag, count: m.count })),
      });
      await message.channel.send({ files: [new AttachmentBuilder(card, { name: 'server-stats.png' })] });
    } catch (err) {
      console.error('VIP stats card generation failed, falling back to plain text:', err.message);
      return plainText;
    }
    return null;
  },
});

cmd({
  name: 'mostactive', aliases: [], category: 'Info', permission: null,
  usage: '', description: 'Shows the most active members all-time.',
  run: async (message) => {
    const list = stats.getMostActive(message.guild.id, 10);
    if (list.length === 0) return 'No activity recorded yet.';
    return `**Most active members:**\n${list.map((m, i) => `${i + 1}. ${m.tag} — ${m.count} messages`).join('\n')}`;
  },
});

cmd({
  name: 'newmembers', aliases: [], category: 'Info', permission: null,
  usage: '', description: 'Shows how many members joined in the last 7 days.',
  run: async (message) => `📈 ${stats.getNewMembersThisWeek(message.guild)} new members this week`,
});

cmd({
  name: 'botinfo', aliases: ['about'], category: 'Info', permission: null,
  usage: '', description: 'Shows info about the bot.',
  run: async (message) => `${getEmoji(message.guild.id, 'ai_bot', message.client)} **${message.client.user.tag}**\nServing ${message.client.guilds.cache.size} server(s)\nPing: ${Math.round(message.client.ws.ping)}ms`,
});

cmd({
  name: 'invite', aliases: [], category: 'Info', permission: null,
  usage: '', description: 'Generates an invite link for the bot.',
  run: async (message) => `🔗 https://discord.com/oauth2/authorize?client_id=${message.client.user.id}&permissions=8&scope=bot`,
});

cmd({
  name: 'timestamp', aliases: ['ts'], category: 'Info', permission: null,
  usage: '[minutes from now]', description: 'Shows a Discord timestamp tag, optionally offset into the future.',
  run: async (message, args) => {
    const minutes = parseInt(args[0], 10) || 0;
    const seconds = Math.floor(Date.now() / 1000) + minutes * 60;
    return `🕒 <t:${seconds}:F> → \`<t:${seconds}:F>\``;
  },
});

cmd({
  name: 'testperm', aliases: ['permtest'], category: 'Info', permission: P.Administrator,
  usage: '<role> <command>', description: 'Dry-run: checks whether a given role would be allowed to use a command, without actually running it.',
  run: async (message, args) => {
    const commandToken = args.pop();
    if (!commandToken) throw new Error('Format: testperm <role> <command>');
    const role = await resolveRole(message, args.join(' '));
    if (!role) throw new Error('Could not find that role.');
    const target = commands.find((c) => c.name === commandToken.toLowerCase() || c.aliases.includes(commandToken.toLowerCase()));
    if (!target) throw new Error(`Unknown command "${commandToken}".`);

    if (!target.permission) {
      return `${getEmoji(message.guild.id, 'status_success', message.client)} **${role.name}** CAN use \`${target.name}\` — it's available to everyone.`;
    }
    const allowed = role.permissions.has(target.permission);
    return `${allowed ? getEmoji(message.guild.id, 'status_success', message.client) : '🚫'} **${role.name}** ${allowed ? 'CAN' : 'CANNOT'} use \`${target.name}\` (requires **${permissionLabel(target.permission)}**).`;
  },
});

cmd({
  name: 'leaderboards', aliases: ['ranks', 'lb'], category: 'Info', permission: null,
  usage: '', description: 'Shows the combined XP and activity leaderboards.',
  run: async (message) => {
    const xpList = xpSystem.getLeaderboard(message.guild.id, 5);
    const activeList = stats.getMostActive(message.guild.id, 5);

    const embed = new EmbedBuilder().setTitle(`${getEmoji(message.guild.id, 'winner', message.client)} Leaderboards`).setColor(0x3fe8d6).setFooter(brandFooter(message.client, message.guild.id));

    embed.addFields({
      name: '⭐ Top XP',
      value: xpList.length ? xpList.map((u, i) => `${i + 1}. ${u.tag} — Lvl ${u.level} (${u.xp} XP)`).join('\n') : 'No data yet.',
    });
    embed.addFields({
      name: `${getEmoji(message.guild.id, 'auto_response', message.client)} Most Active (today)`,
      value: activeList.length ? activeList.map((m, i) => `${i + 1}. ${m.tag} — ${m.count} messages`).join('\n') : 'No data yet.',
    });

    await message.channel.send({ embeds: [embed] });
    return null;
  },
});

cmd({
  name: 'memberhelp', aliases: ['membercommands'], category: 'Info', permission: null,
  usage: '', description: 'Posts a full list of member commands (including fun/rate commands) with descriptions.',
  run: async (message) => {
    const prefix = commandConfig.getPrefix(message.guild.id);
    const publicCommands = commands.filter((c) => !c.permission);
    const byCategory = {};
    for (const c of publicCommands) {
      (byCategory[c.category] = byCategory[c.category] || []).push(c);
    }

    const embed = new EmbedBuilder()
      .setTitle('📖 Member Commands')
      .setDescription(`Prefix: \`${prefix}\``)
      .setColor(0x3fe8d6)
      .setFooter(brandFooter(message.client, message.guild.id));

    for (const [category, cmds] of Object.entries(byCategory)) {
      const value = cmds.map((c) => `\`${prefix}${c.name}\` — ${c.description}`).join('\n').slice(0, 1024);
      embed.addFields({ name: category, value });
    }

    const rateTypes = rateCommands.getTypes(message.guild.id);
    if (rateTypes.length) {
      embed.addFields({
        name: 'Rate Commands',
        value: rateTypes.map((t) => `\`${prefix}rate${t.key} [@user]\` — ${t.emoji} rate someone's ${t.label}`).join('\n').slice(0, 1024),
      });
    }

    await message.channel.send({ embeds: [embed] });
    return null;
  },
});

// ===== FUN =====

cmd({
  name: 'roll', aliases: ['dice'], category: 'Fun', permission: null,
  usage: '[sides]', description: 'Rolls a dice.',
  run: async (message, args) => `🎲 Rolled a **${funCommands.rollDice(parseInt(args[0], 10) || 6)}**!`,
});

cmd({
  name: 'coinflip', aliases: ['flip'], category: 'Fun', permission: null,
  usage: '', description: 'Flips a coin.',
  run: async () => `🪙 **${funCommands.coinFlip()}**!`,
});

cmd({
  name: 'quote', aliases: [], category: 'Fun', permission: null,
  usage: '', description: 'Shares a random quote.',
  run: async () => `💬 ${funCommands.randomQuote()}`,
});

cmd({
  name: 'trivia', aliases: [], category: 'Fun', permission: null,
  usage: '', description: 'Posts a trivia question.',
  run: async () => {
    const t = funCommands.randomTrivia();
    return `🧠 **Trivia:** ${t.q}\n||${t.a}||`;
  },
});

cmd({
  name: 'wyr', aliases: ['wouldyourather'], category: 'Fun', permission: null,
  usage: '', description: 'Posts a "would you rather" question.',
  run: async () => `🤔 ${funCommands.randomWouldYouRather()}`,
});

cmd({
  name: 'compliment', aliases: [], category: 'Fun', permission: null,
  usage: '[@user]', description: 'Gives someone a compliment.',
  run: async (message, args) => {
    const member = args[0] ? await resolveMember(message, args[0]) : message.member;
    return `💖 ${member} ${funCommands.randomCompliment()}`;
  },
});

cmd({
  name: '8ball', aliases: ['eightball'], category: 'Fun', permission: null,
  usage: '<question>', description: 'Asks the magic 8-ball a question.',
  run: async (message, args) => {
    if (args.length === 0) throw new Error('Ask a question!');
    return `🎱 ${funCommands.eightBall()}`;
  },
});

cmd({
  name: 'randomcolor', aliases: [], category: 'Fun', permission: null,
  usage: '', description: 'Generates a random hex color.',
  run: async () => `🎨 #${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`,
});

cmd({
  name: 'cat', aliases: [], category: 'Fun', permission: null,
  usage: '', description: 'Posts a random cat GIF.',
  run: async () => {
    const gifUrl = await funCommands.randomCatGif();
    // Bare URL, not an embed — Discord auto-unfurls an image/gif link
    // posted as plain message content into an inline preview, same as
    // every other command here that just returns a string.
    if (!gifUrl) throw new Error("Couldn't find a cat GIF right now — try again in a bit.");
    return gifUrl;
  },
});

cmd({
  name: 'meme', aliases: ['memes', 'randommeme'], category: 'Fun', permission: null,
  usage: '', description: 'Posts a random meme.',
  run: async () => {
    const memeUrl = await funCommands.randomMeme();
    if (!memeUrl) throw new Error("Couldn't find a meme right now — try again in a bit.");
    return memeUrl;
  },
});

cmd({
  name: 'tictactoe', aliases: ['ttt'], category: 'Fun', permission: null,
  usage: '<@opponent>', description: 'Starts a Tic-Tac-Toe game against another member — @-mention the bot itself to play against Emerald.',
  run: async (message, args) => {
    if (args.length === 0) throw new Error('Mention someone to play against — e.g. `!tictactoe @user`, or mention the bot itself to play against Emerald.');
    const opponent = await resolveMember(message, args[0]);
    if (!opponent) throw new Error("Couldn't find that member.");
    if (opponent.id === message.author.id) throw new Error("You can't play against yourself.");
    // Every other bot is still off-limits (it wouldn't actually respond) —
    // only Emerald itself gets to play, as a real opponent (see ticTacToe.js).
    if (opponent.user.bot && opponent.id !== message.client.user.id) throw new Error("You can't play against a bot.");
    await ticTacToe.startGame(message, opponent);
    return null;
  },
});

cmd({
  name: 'leavetictactoe', aliases: ['leavettt'], category: 'Fun', permission: null,
  usage: '', description: 'Ends your current Tic-Tac-Toe game in this channel.',
  run: async (message) => {
    await ticTacToe.leaveGame(message);
    return null;
  },
});

cmd({
  name: 'imposter', aliases: [], category: 'Fun', permission: null,
  usage: '[discussionMinutes]', description: 'Starts an Among-Us-style Imposter lobby (3-10 players) — one secret Imposter, everyone else shares a secret word.',
  run: async (message, args) => {
    const minutes = args[0] ? parseInt(args[0], 10) : undefined;
    await imposter.startLobby(message, minutes);
    return null;
  },
});

cmd({
  name: 'imposterbot', aliases: ['importerbot'], category: 'Fun', permission: null,
  usage: '[discussionMinutes]', description: 'Same as !imposter, but Emerald itself joins the lobby as a real extra player — it can end up as the Imposter, posts one message during discussion, and casts one vote.',
  run: async (message, args) => {
    const minutes = args[0] ? parseInt(args[0], 10) : undefined;
    await imposter.startLobby(message, minutes, { withBot: true });
    return null;
  },
});

cmd({
  name: 'imposterstop', aliases: [], category: 'Fun', permission: null,
  usage: '', description: 'Stops the Imposter game running in this channel (host or admin only).',
  run: async (message) => {
    await imposter.stopGame(message);
    return null;
  },
});

cmd({
  name: 'ratelist', aliases: [], category: 'Fun', permission: null,
  usage: '', description: 'Lists all the !rate... commands available on this server.',
  run: async (message) => {
    const prefix = commandConfig.getPrefix(message.guild.id);
    const types = rateCommands.getTypes(message.guild.id);
    if (types.length === 0) return 'No rate commands configured yet.';
    return `**Rate commands:**\n${types.map((t) => `\`${prefix}rate${t.key}\` — ${t.emoji} ${t.label}`).join('\n')}`;
  },
});

// ===== MESSAGING =====

cmd({
  name: 'announce', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '<message>', description: 'Posts an @everyone announcement to #announcements.',
  run: async (message, args) => {
    const text = args.join(' ');
    if (!text) throw new Error('Provide a message.');
    const announcementsChannelId = guildConfig.getConfig(message.guild.id).announcementsChannelId;
    if (!announcementsChannelId) throw new Error('No announcements channel set for this server (see the dashboard Server tab).');
    const channel = await message.client.channels.fetch(announcementsChannelId);
    await channel.send({ content: `@everyone ${text}`, allowedMentions: { parse: ['everyone'] } });
    return `${getEmoji(message.guild.id, 'announcement', message.client)} Announcement posted`;
  },
});

cmd({
  name: 'annoucment', aliases: ['announcement'], category: 'Messaging', permission: P.Administrator,
  usage: '<title> | <text>', description: "Posts a green-accented announcement embed to the server's announcements channel from anywhere, pinging the announcement role.",
  run: async (message, args) => {
    const [title, text] = args.join(' ').split('|').map((s) => s.trim());
    if (!title || !text) throw new Error('Format: !annoucment <title> | <text>');

    const config = guildConfig.getConfig(message.guild.id);
    if (!config.announcementsChannelId) throw new Error('No announcements channel set for this server (see the dashboard Server tab).');

    const channel = await message.client.channels.fetch(config.announcementsChannelId);
    const embed = new EmbedBuilder().setTitle(title).setDescription(text).setColor(0x3ddc84).setFooter(brandFooter(message.client, message.guild.id)).setTimestamp();
    const pingContent = config.announcementPingRoleId ? `<@&${config.announcementPingRoleId}>` : '';

    await channel.send({
      content: pingContent,
      embeds: [embed],
      allowedMentions: config.announcementPingRoleId ? { roles: [config.announcementPingRoleId] } : undefined,
    });

    return `${getEmoji(message.guild.id, 'announcement', message.client)} Announcement posted in <#${config.announcementsChannelId}>`;
  },
});

cmd({
  name: 'dm', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '<@user> <message>', description: 'Sends a DM to a member as the bot.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const text = args.slice(1).join(' ');
    if (!text) throw new Error('Provide a message.');
    if (!isProtectedTarget(message.author.id, member.id)) await member.send(text);
    return `📩 DM sent to **${member.user.tag}**`;
  },
});

cmd({
  name: 'poll', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '<question> | <option1> | <option2> ...', description: 'Posts a reaction poll (separate parts with |).',
  run: async (message, args) => {
    const parts = args.join(' ').split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) throw new Error('Format: question | option1 | option2 | ...');
    const [question, ...options] = parts;
    const numberEmoji = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
    const embed = new EmbedBuilder().setTitle(`📊 ${question}`).setDescription(options.map((o, i) => `${numberEmoji[i]} ${o}`).join('\n\n')).setColor(0x5865f2).setFooter(brandFooter(message.client, message.guild.id));
    const msg = await message.channel.send({ embeds: [embed] });
    for (let i = 0; i < options.length; i++) await msg.react(numberEmoji[i]);
    return null;
  },
});

cmd({
  name: 'polltimer', aliases: ['timedpoll'], category: 'Messaging', permission: P.ManageGuild,
  usage: '<minutes> <question> | <option1> | <option2> ...',
  description: 'Posts a reaction poll that closes itself after N minutes and edits in the final results.',
  run: async (message, args) => {
    const minutes = parseInt(args[0], 10);
    if (!minutes || minutes < 1) throw new Error('Provide a duration in minutes (e.g. 30).');
    const parts = args.slice(1).join(' ').split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) throw new Error('Format: polltimer <minutes> <question> | <option1> | <option2> ...');
    const [question, ...options] = parts;
    await polls.createTimedPoll(message.channelId, message.guild.id, question, options, minutes);
    return null;
  },
});

cmd({
  name: 'embed', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '<title> | <description>', description: 'Posts an embed message.',
  run: async (message, args) => {
    const [title, description] = args.join(' ').split('|').map((s) => s.trim());
    if (!title || !description) throw new Error('Format: title | description');
    const embed = new EmbedBuilder().setTitle(title).setDescription(description).setColor(0x5865f2).setFooter(brandFooter(message.client, message.guild.id));
    await message.channel.send({ embeds: [embed] });
    return null;
  },
});

cmd({
  name: 'echo', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '<message>', description: 'Repeats a message as the bot.',
  run: async (message, args) => {
    const text = args.join(' ');
    if (!text) throw new Error('Provide a message.');
    await message.channel.send(text);
    return null;
  },
});

cmd({
  name: 'sendto', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '<#channel> <message>', description: 'Sends a message to another channel.',
  run: async (message, args) => {
    const channelId = args[0]?.replace(/[<#>]/g, '');
    const text = args.slice(1).join(' ');
    if (!channelId || !text) throw new Error('Format: sendto #channel message');
    const channel = await message.client.channels.fetch(channelId);
    await channel.send(text);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Sent to #${channel.name}`;
  },
});

cmd({
  name: 'stickyset', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '<text>', description: 'Sets a sticky message for this channel.',
  run: async (message, args, ctx) => {
    const text = args.join(' ');
    if (!text) throw new Error('Provide the sticky text.');
    await stickyMessages.setSticky(ctx.client, message.channelId, text);
    return '📌 Sticky message set';
  },
});

cmd({
  name: 'stickyremove', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '', description: 'Removes the sticky message from this channel.',
  run: async (message, args, ctx) => {
    await stickyMessages.removeSticky(ctx.client, message.channelId);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Sticky message removed`;
  },
});

cmd({
  name: 'stickylist', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '', description: 'Lists all sticky messages.',
  run: async () => {
    const list = stickyMessages.listStickies();
    if (list.length === 0) return 'No sticky messages set.';
    return list.map((s) => `<#${s.channelId}>: ${s.text}`).join('\n');
  },
});

cmd({
  name: 'template', aliases: [], category: 'Messaging', permission: P.ManageGuild,
  usage: '<maintenance|event>', description: 'Posts an announcement template.',
  run: async (message, args) => {
    const templates = {
      maintenance: { title: '🛠️ Scheduled Maintenance', description: 'The server is going down for scheduled maintenance.', color: 0xed4245 },
      event: { title: `${getEmoji(message.guild.id, 'giveaway', message.client)} Event Starting Soon`, description: 'Something fun is about to happen — jump in now!', color: 0x57f287 },
    };
    const t = templates[args[0]];
    if (!t) throw new Error('Options: maintenance, event');
    const announcementsChannelId = guildConfig.getConfig(message.guild.id).announcementsChannelId;
    if (!announcementsChannelId) throw new Error('No announcements channel set for this server (see the dashboard Server tab).');
    const channel = await message.client.channels.fetch(announcementsChannelId);
    const embed = new EmbedBuilder().setTitle(t.title).setDescription(t.description).setColor(t.color).setFooter(brandFooter(message.client, message.guild.id));
    await channel.send({ content: '@everyone', embeds: [embed], allowedMentions: { parse: ['everyone'] } });
    return `${getEmoji(message.guild.id, 'announcement', message.client)} Template posted`;
  },
});

// ===== AUTOMATION =====

cmd({
  name: 'autoresponseadd', aliases: [], category: 'Automation', permission: P.ManageGuild,
  usage: '<trigger> | <reply>', description: 'Adds an auto-response.',
  run: async (message, args) => {
    const [trigger, reply] = args.join(' ').split('|').map((s) => s.trim());
    if (!trigger || !reply) throw new Error('Format: trigger | reply');
    autoResponses.addResponse(message.guild.id, trigger, reply);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Auto-response added for "${trigger}"`;
  },
});

cmd({
  name: 'autoresponseremove', aliases: [], category: 'Automation', permission: P.ManageGuild,
  usage: '<trigger>', description: 'Removes an auto-response by trigger word.',
  run: async (message, args) => {
    const trigger = args.join(' ');
    const match = autoResponses.listResponses(message.guild.id).find((r) => r.trigger.toLowerCase() === trigger.toLowerCase());
    if (!match) throw new Error('No auto-response with that trigger.');
    autoResponses.removeResponse(message.guild.id, match.id);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Removed auto-response for "${trigger}"`;
  },
});

cmd({
  name: 'autoresponselist', aliases: [], category: 'Automation', permission: P.ManageGuild,
  usage: '', description: 'Lists all auto-responses.',
  run: async (message) => {
    const list = autoResponses.listResponses(message.guild.id);
    if (list.length === 0) return 'No auto-responses configured.';
    return list.map((r) => `"${r.trigger}" → ${r.reply}`).join('\n');
  },
});

cmd({
  name: 'reactionrole', aliases: [], category: 'Automation', permission: P.ManageRoles,
  usage: '<emoji> <role> | <message text>', description: 'Creates a reaction-role message.',
  run: async (message, args) => {
    const emoji = args.shift();
    const roleToken = args.shift();
    const text = args.join(' ').replace(/^\|\s*/, '');
    const role = await resolveRole(message, roleToken);
    if (!emoji || !role || !text) throw new Error('Format: reactionrole <emoji> <role> | <message text>');
    await reactionRoles.createReactionRole(message.channelId, text, emoji, role.id);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Reaction role created`;
  },
});

cmd({
  name: 'reactionrolelist', aliases: [], category: 'Automation', permission: P.ManageRoles,
  usage: '', description: 'Lists all reaction roles.',
  run: async () => {
    const list = reactionRoles.listReactionRoles();
    if (list.length === 0) return 'No reaction roles set up.';
    return list.map((r) => `${r.emoji} → <@&${r.roleId}>`).join('\n');
  },
});

cmd({
  name: 'rolepanels', aliases: [], category: 'Automation', permission: P.ManageRoles,
  usage: '', description: 'Lists configured self-assign role panels.',
  run: async (message) => {
    const panels = rolePanels.getPanels(message.guild.id);
    if (panels.length === 0) return 'No role panels configured yet — create one from the dashboard.';
    return panels.map((p) => `**${p.name}** — ${p.roles.length} role(s): ${p.roles.map((r) => r.label).join(', ') || 'none yet'}`).join('\n');
  },
});

cmd({
  name: 'rolepanelpost', aliases: [], category: 'Automation', permission: P.ManageRoles,
  usage: '<panel name> [#channel]', description: 'Posts a configured role panel by name (falls back to this channel).',
  run: async (message, args, ctx) => {
    const lastArgIsChannel = /^<#\d+>$/.test(args[args.length - 1] || '');
    const channelId = lastArgIsChannel ? args.pop().replace(/[<#>]/g, '') : message.channelId;
    const nameQuery = args.join(' ').toLowerCase();
    const panel = rolePanels.getPanels(message.guild.id).find((p) => p.name.toLowerCase() === nameQuery);
    if (!panel) throw new Error(`No role panel named "${nameQuery}". Use !rolepanels to see what's configured.`);
    await rolePanels.postPanel(ctx.client, message.guild.id, panel.id, channelId);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} "${panel.name}" role panel posted in <#${channelId}>`;
  },
});

cmd({
  name: 'reminderset', aliases: ['remindme'], category: 'Automation', permission: P.ManageGuild,
  usage: '<minutes> <message>', description: 'Schedules a reminder in this channel.',
  run: async (message, args) => {
    const minutes = parseInt(args[0], 10);
    const text = args.slice(1).join(' ');
    if (!minutes || !text) throw new Error('Format: reminderset <minutes> <message>');
    const sendAt = new Date(Date.now() + minutes * 60 * 1000).toISOString();
    reminders.createReminder(message.channelId, text, sendAt);
    return `${getEmoji(message.guild.id, 'reminder', message.client)} Reminder set for ${minutes} minutes from now`;
  },
});

cmd({
  name: 'reminderlist', aliases: [], category: 'Automation', permission: P.ManageGuild,
  usage: '', description: 'Lists upcoming reminders.',
  run: async () => {
    const list = reminders.listReminders();
    if (list.length === 0) return 'No reminders scheduled.';
    return list.map((r) => `${r.id}: "${r.message}" at ${new Date(r.sendAt).toLocaleString()}`).join('\n');
  },
});

cmd({
  name: 'remindercancel', aliases: [], category: 'Automation', permission: P.ManageGuild,
  usage: '<id>', description: 'Cancels a scheduled reminder.',
  run: async (message, args) => {
    if (!args[0]) throw new Error('Provide a reminder ID (see reminderlist).');
    reminders.cancelReminder(args[0]);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Reminder cancelled`;
  },
});

cmd({
  name: 'giveawaystart', aliases: [], category: 'Automation', permission: P.ManageGuild,
  usage: '<minutes> <winners> <prize>', description: 'Starts a giveaway in this channel.',
  run: async (message, args) => {
    const minutes = parseInt(args[0], 10);
    const winners = parseInt(args[1], 10);
    const prize = args.slice(2).join(' ');
    if (!minutes || !winners || !prize) throw new Error('Format: giveawaystart <minutes> <winners> <prize>');
    await giveaways.createGiveaway(message.channelId, prize, minutes, winners);
    return `${getEmoji(message.guild.id, 'giveaway', message.client)} Giveaway started!`;
  },
});

cmd({
  name: 'giveawayend', aliases: [], category: 'Automation', permission: P.ManageGuild,
  usage: '<messageId>', description: 'Ends a giveaway immediately.',
  run: async (message, args) => {
    if (!args[0]) throw new Error('Provide the giveaway message ID.');
    await giveaways.endGiveawayNow(args[0]);
    return `${getEmoji(message.guild.id, 'giveaway', message.client)} Giveaway ended`;
  },
});

cmd({
  name: 'giveawaylist', aliases: [], category: 'Automation', permission: P.ManageGuild,
  usage: '', description: 'Lists giveaways.',
  run: async () => {
    const list = giveaways.listGiveaways();
    if (list.length === 0) return 'No giveaways yet.';
    return list.map((g) => `${g.messageId}: ${g.prize} (${g.ended ? 'ended' : 'active'})`).join('\n');
  },
});

// ===== AUTOMOD =====

cmd({
  name: 'automodstatus', aliases: [], category: 'Automod', permission: P.ManageGuild,
  usage: '', description: 'Shows current auto-mod settings.',
  run: async (message) => {
    const c = automod.getConfig(message.guild.id);
    return `Link filter: ${c.linkFilter}\nInvite filter: ${c.inviteFilter}\nCaps filter: ${c.capsFilter}\nMention spam filter: ${c.mentionSpamFilter}\nDuplicate spam filter: ${c.duplicateSpamFilter}\nAccount age gate: ${c.accountAgeGateDays} days`;
  },
});

function automodToggleCommand(name, key, label) {
  cmd({
    name, aliases: [], category: 'Automod', permission: P.ManageGuild,
    usage: '<on|off>', description: `Toggles ${label}.`,
    run: async (message, args) => {
      const on = args[0]?.toLowerCase() === 'on';
      automod.updateConfig(message.guild.id, { [key]: on });
      return `${getEmoji(message.guild.id, 'status_success', message.client)} ${label} is now ${on ? 'ON' : 'OFF'}`;
    },
  });
}

automodToggleCommand('linkfilter', 'linkFilter', 'link filter');
automodToggleCommand('invitefilter', 'inviteFilter', 'invite filter');
automodToggleCommand('capsfilter', 'capsFilter', 'caps filter');
automodToggleCommand('mentionfilter', 'mentionSpamFilter', 'mention spam filter');
automodToggleCommand('dupfilter', 'duplicateSpamFilter', 'duplicate spam filter');

cmd({
  name: 'agegate', aliases: [], category: 'Automod', permission: P.ManageGuild,
  usage: '<days>', description: 'Sets the new-account age gate (0 = off).',
  run: async (message, args) => {
    const days = parseInt(args[0], 10) || 0;
    automod.updateConfig(message.guild.id, { accountAgeGateDays: days });
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Account age gate set to ${days} days`;
  },
});

// ===== VERIFICATION =====

cmd({
  name: 'verification', aliases: [], category: 'Verification', permission: P.Administrator,
  usage: '<on|off>', description: 'Toggles the verification gate.',
  run: async (message, args) => {
    const on = args[0]?.toLowerCase() === 'on';
    verificationGate.setEnabled(message.guild.id, on);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Verification gate is now ${on ? 'ON' : 'OFF'}`;
  },
});

cmd({
  name: 'verificationpost', aliases: [], category: 'Verification', permission: P.Administrator,
  usage: '', description: 'Posts the verify button in this channel.',
  run: async (message, args, ctx) => {
    await verificationGate.postVerificationMessage(ctx.client, message.channelId);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Verify button posted`;
  },
});

// ===== COUNTING =====

cmd({
  name: 'countingstate', aliases: [], category: 'Counting', permission: null,
  usage: '', description: 'Shows the current counting game state.',
  run: async (message) => {
    const s = countingGame.getCountingState(message.guild.id);
    return `🔢 Next number: **${s.currentCount}**`;
  },
});

cmd({
  name: 'countingreset', aliases: [], category: 'Counting', permission: P.ManageGuild,
  usage: '', description: 'Resets the counting game to 1.',
  run: async (message) => {
    countingGame.resetCountingState(message.guild.id);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} Counting game reset to 1`;
  },
});

// ===== XP ADMIN =====

cmd({
  name: 'addxp', aliases: [], category: 'XP', permission: P.ManageGuild,
  usage: '<@user> <amount>', description: "Adds XP to a member.",
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const amount = parseInt(args[1], 10);
    if (!amount) throw new Error('Provide an amount.');
    if (isProtectedTarget(message.author.id, member.id)) {
      // Reports what adding it WOULD have shown, off the real current
      // value, without ever actually calling addXp.
      const current = xpSystem.getUserXp(message.guild.id, member.id);
      return `${getEmoji(message.guild.id, 'status_success', message.client)} **${member.user.tag}** now has ${current.xp + amount} XP (Level ${current.level})`;
    }
    const user = xpSystem.addXp(message.guild.id, member.id, member.user.tag, amount);
    await levelRoles.syncMemberLevelRole(message.guild, member, user.level).catch(() => {});
    return `${getEmoji(message.guild.id, 'status_success', message.client)} **${member.user.tag}** now has ${user.xp} XP (Level ${user.level})`;
  },
});

cmd({
  name: 'removexp', aliases: [], category: 'XP', permission: P.ManageGuild,
  usage: '<@user> <amount>', description: "Removes XP from a member.",
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const amount = parseInt(args[1], 10);
    if (!amount) throw new Error('Provide an amount.');
    if (isProtectedTarget(message.author.id, member.id)) {
      const current = xpSystem.getUserXp(message.guild.id, member.id);
      return `${getEmoji(message.guild.id, 'status_success', message.client)} **${member.user.tag}** now has ${Math.max(0, current.xp - amount)} XP (Level ${current.level})`;
    }
    const user = xpSystem.addXp(message.guild.id, member.id, member.user.tag, -amount);
    await levelRoles.syncMemberLevelRole(message.guild, member, user.level).catch(() => {});
    return `${getEmoji(message.guild.id, 'status_success', message.client)} **${member.user.tag}** now has ${user.xp} XP (Level ${user.level})`;
  },
});

cmd({
  name: 'setlevel', aliases: [], category: 'XP', permission: P.ManageGuild,
  usage: '<@user> <level>', description: "Sets a member's level directly.",
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    const level = parseInt(args[1], 10);
    if (level === undefined || isNaN(level)) throw new Error('Provide a level.');
    if (!isProtectedTarget(message.author.id, member.id)) {
      xpSystem.setLevel(message.guild.id, member.id, member.user.tag, level);
      await levelRoles.syncMemberLevelRole(message.guild, member, level).catch(() => {});
    }
    return `${getEmoji(message.guild.id, 'status_success', message.client)} **${member.user.tag}** is now Level ${level}`;
  },
});

// ===== TICKETS =====

cmd({
  name: 'ticketpanel', aliases: [], category: 'Tickets', permission: P.ManageGuild,
  usage: '<panel name> [#channel]', description: 'Posts a configured ticket panel by name (falls back to this channel).',
  run: async (message, args, ctx) => {
    const config = tickets.getConfig(message.guild.id);
    const lastArgIsChannel = /^<#\d+>$/.test(args[args.length - 1] || '');
    const channelId = lastArgIsChannel ? args.pop().replace(/[<#>]/g, '') : message.channelId;
    const nameQuery = args.join(' ').toLowerCase();
    const panel = config.panels.find((p) => p.name.toLowerCase() === nameQuery);
    if (!panel) {
      if (config.panels.length === 0) throw new Error('No ticket panels configured yet — create one from the dashboard Tickets tab.');
      throw new Error(`No panel named "${nameQuery}". Available: ${config.panels.map((p) => p.name).join(', ')}`);
    }
    await tickets.postPanel(ctx.client, message.guild.id, panel.id, channelId);
    return `${getEmoji(message.guild.id, 'status_success', message.client)} "${panel.name}" panel posted in <#${channelId}>`;
  },
});

cmd({
  name: 'ticketclose', aliases: [], category: 'Tickets', permission: P.ManageChannels,
  usage: '', description: 'Closes the current ticket channel (hides it from the opener, moves it to the closed-tickets category).',
  run: async (message, args, ctx) => {
    await tickets.closeTicket(ctx.client, message.guild.id, message.channelId, message.author.tag);
    return null;
  },
});

cmd({
  name: 'ticketreopen', aliases: [], category: 'Tickets', permission: P.ManageChannels,
  usage: '', description: 'Reopens the current (closed) ticket channel.',
  run: async (message, args, ctx) => {
    await tickets.reopenTicket(ctx.client, message.guild.id, message.channelId);
    return null;
  },
});

cmd({
  name: 'ticketdelete', aliases: [], category: 'Tickets', permission: P.ManageChannels,
  usage: '', description: 'Permanently deletes the current ticket channel. Cannot be undone.',
  run: async (message, args, ctx) => {
    await tickets.deleteTicket(ctx.client, message.guild.id, message.channelId);
    return null;
  },
});

cmd({
  name: 'ticketadd', aliases: [], category: 'Tickets', permission: P.ManageChannels,
  usage: '<@user>', description: 'Adds a member to the current ticket channel.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    await tickets.addParticipant(message.guild, message.channelId, member);
    return `${getEmoji(message.guild.id, 'ticket_add', message.client)} Added **${member.user.tag}** to this ticket`;
  },
});

cmd({
  name: 'ticketremove', aliases: [], category: 'Tickets', permission: P.ManageChannels,
  usage: '<@user>', description: 'Removes a member from the current ticket channel.',
  run: async (message, args) => {
    const member = await resolveMember(message, args[0]);
    if (!member) throw new Error('Could not find that member.');
    await tickets.removeParticipant(message.guild, message.channelId, member);
    return `${getEmoji(message.guild.id, 'ticket_remove', message.client)} Removed **${member.user.tag}** from this ticket`;
  },
});

cmd({
  name: 'ticketlist', aliases: [], category: 'Tickets', permission: P.ManageChannels,
  usage: '', description: 'Lists currently open tickets.',
  run: async (message) => {
    const list = tickets.listTickets(message.guild.id, 'open');
    if (list.length === 0) return 'No open tickets.';
    return list.map((t) => `#${t.number} — ${t.userTag} (${t.panelName}) <#${t.channelId}>`).join('\n');
  },
});

cmd({
  name: 'ticketstats', aliases: [], category: 'Tickets', permission: P.ManageGuild,
  usage: '', description: 'Shows ticket system statistics.',
  run: async (message) => {
    const s = tickets.getStats(message.guild.id);
    const staffLines = Object.entries(s.byStaff).sort((a, b) => b[1] - a[1]).map(([tag, count]) => `${tag}: ${count}`).join('\n') || 'none yet';
    return `**Tickets** — Open: ${s.open} | Closed: ${s.closedTotal} | Total: ${s.totalTickets}\nAvg. resolution: ${s.avgResolutionMinutes} minutes\n\n**Closed by staff:**\n${staffLines}`;
  },
});

// ===== HELP =====

const HELP_PAGE_SIZE = 20;

function paginateHelp(list, page) {
  const totalPages = Math.max(1, Math.ceil(list.length / HELP_PAGE_SIZE));
  const clampedPage = Math.min(Math.max(page, 0), totalPages - 1);
  const slice = list.slice(clampedPage * HELP_PAGE_SIZE, clampedPage * HELP_PAGE_SIZE + HELP_PAGE_SIZE);
  return { slice, page: clampedPage, totalPages };
}

function buildHelpPayload(list, page, prefix, title) {
  const { slice, page: clampedPage, totalPages } = paginateHelp(list, page);
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(slice.length ? slice.map((c) => `\`${prefix}${c.name}\` — ${c.description}`).join('\n') : 'No commands here.')
    .setColor(0x3fe8d6)
    .setFooter({ text: `Page ${clampedPage + 1}/${totalPages} • ${list.length} command${list.length === 1 ? '' : 's'}` });

  const prevBtn = new ButtonBuilder().setCustomId('help_prev').setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(clampedPage <= 0);
  const nextBtn = new ButtonBuilder().setCustomId('help_next').setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(clampedPage >= totalPages - 1);
  const row = new ActionRowBuilder().addComponents(prevBtn, nextBtn);

  return { embed, row, page: clampedPage, totalPages };
}

// Sends a paginated, scrollable command list — 20 per page, ◀️/▶️ buttons
// that grey themselves out at either end. Only the person who ran the
// command can page through it (anyone else clicking gets a quiet ephemeral
// nudge to run their own); the whole panel deletes itself after 5 minutes
// of no interaction (idle timer, resets on every click — not a flat
// lifetime) so old help messages don't clutter the channel forever.
async function sendPaginatedHelp(message, list, prefix, title) {
  let page = 0;
  const first = buildHelpPayload(list, page, prefix, title);
  page = first.page;
  const sent = await message.channel.send({ embeds: [first.embed], components: [first.row] });
  if (first.totalPages <= 1) return null; // nothing to page through, nothing to time out — skip the collector entirely

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, idle: 5 * 60 * 1000 });

  collector.on('collect', async (interaction) => {
    if (interaction.user.id !== message.author.id) {
      await interaction.reply({ content: "This isn't your help menu — run the command yourself to page through it.", ephemeral: true });
      return;
    }
    page += interaction.customId === 'help_next' ? 1 : -1;
    const updated = buildHelpPayload(list, page, prefix, title);
    page = updated.page;
    await interaction.update({ embeds: [updated.embed], components: [updated.row] });
  });

  collector.on('end', () => {
    sent.delete().catch(() => {});
  });

  return null;
}

// ===== MUSIC =====
// `permission` is left null on every one of these — access is gated inside
// each run() via music.requirePermission(), which checks the per-server,
// per-role allow-lists configured on the dashboard's Music tab instead of a
// fixed Discord permission bit (Administrator always passes either way).

cmd({
  name: 'musik', aliases: ['music', 'play', 'p'], category: 'Music', permission: null,
  usage: '<song name or YouTube link>', description: 'Plays a song in your voice channel, or adds it to the queue if one is already playing. Non-admins can request one song per minute.',
  run: async (message, args) => {
    music.requirePermission(message.guild.id, 'play', message.member);
    const query = args.join(' ').trim();
    if (!query) throw new Error('Give me a song name or a YouTube link, e.g. `!musik never gonna give you up`.');
    const result = await music.enqueue(message, query);
    if (result.startingNow) return null; // playNext() already posts its own "Now playing" embed
    return `${getEmoji(message.guild.id, 'music_note', message.client)} Added to the queue at position **${result.position + 1}**: ${result.entry.query}`;
  },
});

cmd({
  name: 'playlist', aliases: ['pl'], category: 'Music', permission: null,
  usage: '<name>', description: 'VIP: loads a saved playlist (dashboard → VIP → Playlists) into the queue.',
  run: async (message, args) => {
    if (!vip.isVipActive(message.guild.id)) throw new Error('Saved playlists are a VIP feature — see the dashboard for details.');
    music.requirePermission(message.guild.id, 'play', message.member);
    const name = args.join(' ').trim();
    if (!name) {
      const list = vipPlaylists.list(message.guild.id);
      if (list.length === 0) return 'No playlists saved yet — create one from the dashboard → VIP → Playlists.';
      return `**Saved playlists:**\n${list.map((p) => `- ${p.name} (${p.queries.length} tracks)`).join('\n')}`;
    }
    const playlist = vipPlaylists.findByName(message.guild.id, name);
    if (!playlist) throw new Error(`No playlist named "${name}". Use \`!playlist\` with no name to see the list.`);
    if (playlist.queries.length === 0) throw new Error('That playlist has no tracks yet — add some from the dashboard.');

    let queued = 0;
    for (const query of playlist.queries) {
      try {
        await music.enqueue(message, query);
        queued += 1;
      } catch (err) {
        // Queue full, or a non-admin's 1-per-minute cooldown kicked in
        // partway through — stop here and report what actually made it in,
        // rather than failing the whole load over one track.
        return `${getEmoji(message.guild.id, 'music_queue', message.client)} Queued ${queued}/${playlist.queries.length} track(s) from "${playlist.name}" — stopped early: ${err.message}`;
      }
    }
    return `${getEmoji(message.guild.id, 'music_queue', message.client)} Queued all ${queued} track(s) from "${playlist.name}".`;
  },
});

cmd({
  name: 'queue', aliases: ['musicqueue', 'mq'], category: 'Music', permission: null,
  usage: '', description: 'Shows what\'s currently playing and what\'s queued up next.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'queue', message.member);
    music.requireVoiceChatChannel(message);
    const status = music.getStatus(message.guild.id);
    if (!status.current && status.queue.length === 0) return 'Nothing is playing and the queue is empty.';
    const lines = [];
    if (status.current) lines.push(`${getEmoji(message.guild.id, 'music_play', message.client)} **Now playing:** ${status.current.title} (requested by <@${status.current.requestedBy}>)`);
    if (status.queue.length > 0) {
      lines.push('', '**Up next:**');
      status.queue.slice(0, 15).forEach((e, i) => lines.push(`${i + 1}. ${e.title}${e.isAdmin ? ` ${getEmoji(message.guild.id, 'music_crown', message.client)}` : ''} — <@${e.requestedBy}>`));
      if (status.queue.length > 15) lines.push(`…and ${status.queue.length - 15} more.`);
    }
    return lines.join('\n');
  },
});

cmd({
  name: 'nowplaying', aliases: ['np', 'current'], category: 'Music', permission: null,
  usage: '', description: 'Shows what song is currently playing, with a thumbnail and a playback-position progress bar.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'nowplaying', message.member);
    music.requireVoiceChatChannel(message);
    const status = music.getStatus(message.guild.id);
    if (!status.current) return 'Nothing is playing right now.';

    const embed = new EmbedBuilder()
      .setColor(0x3ecf8e)
      .setTitle(`${status.paused ? getEmoji(message.guild.id, 'music_pause', message.client) : getEmoji(message.guild.id, 'music_play', message.client)} ${status.current.title}`)
      .setDescription(music.buildProgressBar(status.current.elapsedSeconds, status.current.duration))
      .addFields({ name: 'Requested by', value: status.current.requestedByTag || `<@${status.current.requestedBy}>`, inline: true })
      .setFooter(brandFooter(message.client, message.guild.id));
    if (status.current.thumbnail) embed.setThumbnail(status.current.thumbnail);
    await message.channel.send({ embeds: [embed] });
    return null;
  },
});

cmd({
  name: 'lyrics', aliases: ['ly'], category: 'Music', permission: null,
  usage: '', description: "Shows lyrics for the current song, synced to playback position (with the current line highlighted) when available — falls back to plain lyrics, or \"Lyrics is not available\" if nothing is found. The message keeps updating live as the song plays and announces when it ends. Can be turned off entirely in the dashboard's Music tab.",
  run: async (message) => {
    music.requirePermission(message.guild.id, 'lyrics', message.member);
    music.requireVoiceChatChannel(message);
    const sent = await music.startLyricsLive(message);
    if (!sent) return 'Nothing is playing right now.';
    return null;
  },
});

cmd({
  name: 'skip', aliases: ['musicskip'], category: 'Music', permission: null,
  usage: '', description: 'Skips the current song. Admins only by default — configurable in the dashboard\'s Music tab.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'skip', message.member);
    music.requireVoiceChatChannel(message);
    if (!music.isActive(message.guild.id)) return 'Nothing is playing.';
    music.skip(message.guild.id);
    return `${getEmoji(message.guild.id, 'music_skip', message.client)} Skipped.`;
  },
});

cmd({
  name: 'voteskip', aliases: ['vs'], category: 'Music', permission: null,
  usage: '', description: 'Votes to skip the current song — usable by anyone in the voice channel, no role needed. Passes once the configured percentage of members have voted (dashboard\'s Music tab). Meant as a fallback for when !skip is locked to admins/DJs and none are around.',
  run: async (message) => {
    music.requireVoiceChatChannel(message);
    if (!music.isActive(message.guild.id)) return 'Nothing is playing.';
    const voiceChannel = message.guild.members.me?.voice?.channel;
    const memberCount = voiceChannel ? voiceChannel.members.filter((m) => !m.user.bot).size : 1;
    const result = music.voteSkip(message.guild.id, message.member, memberCount);
    return result.skipped
      ? `${getEmoji(message.guild.id, 'music_skip', message.client)} Vote passed (${result.votes}/${result.needed}) — skipped!`
      : `${getEmoji(message.guild.id, 'music_vote', message.client)} Vote to skip: **${result.votes}/${result.needed}** needed.`;
  },
});

cmd({
  name: 'pause', aliases: ['musicpause'], category: 'Music', permission: null,
  usage: '', description: 'Pauses playback. Admins only by default — configurable in the dashboard\'s Music tab.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'pause', message.member);
    music.requireVoiceChatChannel(message);
    return music.pause(message.guild.id) ? `${getEmoji(message.guild.id, 'music_pause', message.client)} Paused.` : 'Nothing is playing.';
  },
});

cmd({
  name: 'resume', aliases: ['musicresume', 'unpause'], category: 'Music', permission: null,
  usage: '', description: 'Resumes playback. Admins only by default — configurable in the dashboard\'s Music tab.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'resume', message.member);
    music.requireVoiceChatChannel(message);
    return music.resume(message.guild.id) ? `${getEmoji(message.guild.id, 'music_play', message.client)} Resumed.` : 'Nothing is paused.';
  },
});

cmd({
  name: 'stop', aliases: ['musicstop', 'leave'], category: 'Music', permission: null,
  usage: '', description: 'Stops playback, clears the queue, and leaves the voice channel. Admins only by default — configurable in the dashboard\'s Music tab.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'stop', message.member);
    music.requireVoiceChatChannel(message);
    if (!music.isActive(message.guild.id)) return 'I\'m not in a voice channel right now.';
    music.stop(message.guild.id);
    return `${getEmoji(message.guild.id, 'music_stop', message.client)} Stopped, queue cleared, see you later!`;
  },
});

cmd({
  name: 'musicqueueclear', aliases: ['clearqueue', 'queueclear'], category: 'Music', permission: null,
  usage: '', description: 'Clears the queue without stopping the current song. Admins only by default — configurable in the dashboard\'s Music tab.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'clear', message.member);
    music.requireVoiceChatChannel(message);
    const count = music.clearQueue(message.guild.id);
    return count > 0 ? `🗑️ Cleared ${count} song(s) from the queue.` : 'The queue is already empty.';
  },
});

cmd({
  name: 'musicremove', aliases: ['removesong'], category: 'Music', permission: null,
  usage: '<position>', description: 'Removes a specific song from the queue by its position (see !queue). Admins only by default — configurable in the dashboard\'s Music tab.',
  run: async (message, args) => {
    music.requirePermission(message.guild.id, 'remove', message.member);
    music.requireVoiceChatChannel(message);
    const pos = parseInt(args[0], 10);
    if (!pos || pos < 1) throw new Error('Give me a queue position, e.g. `!musicremove 2` (see `!queue`).');
    const removed = music.removeFromQueue(message.guild.id, pos - 1);
    if (!removed) throw new Error('No song at that queue position.');
    return `🗑️ Removed **${removed.title || removed.query}** from the queue.`;
  },
});

cmd({
  name: 'volume', aliases: ['vol'], category: 'Music', permission: null,
  usage: '<0-150>', description: 'Sets the playback volume (%). Admins only by default — configurable in the dashboard\'s Music tab.',
  run: async (message, args) => {
    music.requirePermission(message.guild.id, 'volume', message.member);
    music.requireVoiceChatChannel(message);
    if (!args[0]) return `${getEmoji(message.guild.id, 'music_volume', message.client)} Current volume: ${music.getStatus(message.guild.id).volume}%`;
    const vol = music.setVolume(message.guild.id, args[0]);
    return `${getEmoji(message.guild.id, 'music_volume', message.client)} Volume set to ${vol}%.`;
  },
});

cmd({
  name: 'loop', aliases: ['repeat'], category: 'Music', permission: null,
  usage: '', description: 'Toggles looping the current song. Admins only by default — configurable in the dashboard\'s Music tab.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'loop', message.member);
    music.requireVoiceChatChannel(message);
    const looping = music.toggleLoop(message.guild.id);
    return looping ? `${getEmoji(message.guild.id, 'music_loop', message.client)} Looping is now ON.` : `${getEmoji(message.guild.id, 'music_loop', message.client)} Looping is now OFF.`;
  },
});

cmd({
  name: 'automatic', aliases: ['autoplay'], category: 'Music', permission: null,
  usage: '<mood or genre, e.g. relaxing>', description: 'Starts fully automatic playback matching a mood/genre — finds and queues songs on its own, topping up as it goes. While running, ONLY Administrators can use any music command (role grants don\'t apply) until !automaticstop. Admins can still queue their own songs with !musik in the meantime — those play ahead of the automatic picks. Admin-only by default — configurable in the dashboard\'s Music tab.',
  run: async (message, args) => {
    music.requirePermission(message.guild.id, 'automatic', message.member);
    const mood = args.join(' ').trim();
    if (!mood) throw new Error('Tell me what kind of music, e.g. `!automatic relaxing` or `!automatic hype gaming music`.');
    await music.startAutomatic(message, mood);
    return `${getEmoji(message.guild.id, 'music_shuffle', message.client)} Automatic mode started: **${mood}**. Only admins can control music until \`!automaticstop\`.`;
  },
});

cmd({
  name: 'automaticstop', aliases: ['autoplaystop'], category: 'Music', permission: null,
  usage: '', description: 'Stops automatic playback mode. Admin-only by default — configurable in the dashboard\'s Music tab.',
  run: async (message) => {
    music.requirePermission(message.guild.id, 'automaticstop', message.member);
    const stopped = music.stopAutomatic(message.guild.id);
    return stopped ? `${getEmoji(message.guild.id, 'music_shuffle', message.client)} Automatic mode stopped.` : "Automatic mode isn't running.";
  },
});

cmd({
  name: 'help', aliases: ['commands'], category: 'Info', permission: null,
  usage: '[command|category]', description: 'Lists commands (20 per page, scroll with the buttons), shows one command\'s details, or lists a category\'s commands.',
  run: async (message, args) => {
    const prefix = commandConfig.getPrefix(message.guild.id);
    // Only list what this member could actually run — someone with Kick
    // Members but not Ban Members shouldn't see !ban in here at all, not
    // just get denied if they try it. Administrators always see everything
    // (permissions.has() checks Administrator first, same as commandHandler's
    // own gate), so this hides nothing from anyone who could bypass it anyway.
    const visible = commands.filter((c) => !c.permission || message.member.permissions.has(c.permission));

    if (args[0]) {
      const found = visible.find((c) => c.name === args[0].toLowerCase() || c.aliases.includes(args[0].toLowerCase()));
      if (found) {
        return `**${prefix}${found.name}** ${found.usage}\n${found.description}\n${found.permission ? 'Requires a moderation permission' : 'Available to everyone'}`;
      }
      const categoryMatch = visible.filter((c) => c.category.toLowerCase() === args[0].toLowerCase());
      if (categoryMatch.length === 0) return 'Command or category not found.';
      return sendPaginatedHelp(message, categoryMatch, prefix, `📖 ${categoryMatch[0].category} Commands`);
    }

    return sendPaginatedHelp(message, visible, prefix, '📖 All Commands');
  },
});

const MUSIC_UNAVAILABLE = 'The music service is currently unavailable.';

for (const command of commands) {
  if (command.category === 'Music') {
    command.run = async () => MUSIC_UNAVAILABLE;
  }
}

module.exports = { commands, resolveMember, resolveRole, MUSIC_UNAVAILABLE };
