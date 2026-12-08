// Moderation bot: /kick /ban /timeout /purge. Only people with the matching Discord permission can use a command
// (Discord enforces that through setDefaultMemberPermissions, and we check again before acting).
// Invite the bot with the "Moderator" preset from the Environment tab so that it has the permissions it needs.
const { Client, GatewayIntentBits, Events, SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const commands = [
  new SlashCommandBuilder().setName('kick').setDescription('Kick a member')
    .addUserOption((o) => o.setName('user').setDescription('Who to kick').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Why').setMaxLength(200))
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers).setDMPermission(false),
  new SlashCommandBuilder().setName('ban').setDescription('Ban a member')
    .addUserOption((o) => o.setName('user').setDescription('Who to ban').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Why').setMaxLength(200))
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers).setDMPermission(false),
  new SlashCommandBuilder().setName('timeout').setDescription('Mute a member for some minutes')
    .addUserOption((o) => o.setName('user').setDescription('Who to mute').setRequired(true))
    .addIntegerOption((o) => o.setName('minutes').setDescription('1 to 10080 (one week)').setRequired(true).setMinValue(1).setMaxValue(10080))
    .addStringOption((o) => o.setName('reason').setDescription('Why').setMaxLength(200))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).setDMPermission(false),
  new SlashCommandBuilder().setName('purge').setDescription('Delete the latest messages in this channel')
    .addIntegerOption((o) => o.setName('amount').setDescription('1 to 100').setRequired(true).setMinValue(1).setMaxValue(100))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages).setDMPermission(false),
].map((c) => c.toJSON());

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  await c.application.commands.set(commands);
});

const say = (i, text) => i.reply({ content: text, flags: MessageFlags.Ephemeral });

client.on(Events.InteractionCreate, async (i) => {
  if (!i.isChatInputCommand() || !i.inGuild()) return;
  try {
    if (i.commandName === 'purge') {
      if (!i.memberPermissions.has(PermissionFlagsBits.ManageMessages)) return say(i, 'You need the Manage Messages permission.');
      const deleted = await i.channel.bulkDelete(i.options.getInteger('amount'), true); // messages older than 14 days cannot be deleted
      return say(i, `Deleted ${deleted.size} message(s).`);
    }

    const target = i.options.getUser('user');
    const reason = i.options.getString('reason') || 'No reason given';
    const member = await i.guild.members.fetch(target.id).catch(() => null);
    const me = i.guild.members.me;

    if (target.id === i.user.id) return say(i, 'You cannot do that to yourself.');
    if (target.id === client.user.id) return say(i, 'Nice try.');
    if (member) {
      if (member.roles.highest.position >= i.member.roles.highest.position && i.guild.ownerId !== i.user.id) return say(i, 'That person has a role equal to or higher than yours.');
      if (member.roles.highest.position >= me.roles.highest.position) return say(i, 'That person has a role equal to or higher than mine. Move my role higher in Server Settings, Roles.');
    }

    if (i.commandName === 'kick') {
      if (!i.memberPermissions.has(PermissionFlagsBits.KickMembers)) return say(i, 'You need the Kick Members permission.');
      if (!member || !member.kickable) return say(i, 'I cannot kick that person.');
      await member.kick(`${i.user.tag}: ${reason}`);
      return i.reply(`Kicked **${target.tag}**. Reason: ${reason}`);
    }
    if (i.commandName === 'ban') {
      if (!i.memberPermissions.has(PermissionFlagsBits.BanMembers)) return say(i, 'You need the Ban Members permission.');
      if (member && !member.bannable) return say(i, 'I cannot ban that person.');
      await i.guild.members.ban(target.id, { reason: `${i.user.tag}: ${reason}` });
      return i.reply(`Banned **${target.tag}**. Reason: ${reason}`);
    }
    if (i.commandName === 'timeout') {
      if (!i.memberPermissions.has(PermissionFlagsBits.ModerateMembers)) return say(i, 'You need the Timeout Members permission.');
      if (!member || !member.moderatable) return say(i, 'I cannot time out that person.');
      const minutes = i.options.getInteger('minutes');
      await member.timeout(minutes * 60 * 1000, `${i.user.tag}: ${reason}`);
      return i.reply(`Timed out **${target.tag}** for ${minutes} minute(s). Reason: ${reason}`);
    }
  } catch (err) {
    console.error('Command failed:', err);
    if (!i.replied && !i.deferred) say(i, 'Something went wrong. Check that I have the needed permissions.').catch(() => {});
  }
});

client.login(process.env.DISCORD_TOKEN);
