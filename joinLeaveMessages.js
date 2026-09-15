// Per-server join/leave announcement messages. Each one is independently
// enabled/disabled, posts to its own channel, and can optionally carry an
// image (a fixed URL/upload — not a per-user generated card). The member's
// own avatar (the small thumbnail, top-right of the embed) has its own
// separate on/off switch. Supports a few placeholders so the same message
// adapts to whoever triggered it.
const { EmbedBuilder, AttachmentBuilder } = require('discord.js');
const { makeGuildStore, safeAssign } = require('./guildStore');
const { brandFooter } = require('./brand');
const vip = require('./vip');
const vipImageCards = require('./vipImageCards');

const DEFAULT_MESSAGE = () => ({
  enabled: false,
  channelId: null,
  title: '',
  description: '',
  imageUrl: '',
  avatarEnabled: true, // the joining/leaving member's own avatar thumbnail — separate from the custom image above
  color: '#3ecf8e',
});

const store = makeGuildStore('join-leave-config.json', () => ({
  join: { ...DEFAULT_MESSAGE(), description: 'Welcome {user} to **{server}**! We now have {membercount} members.' },
  leave: { ...DEFAULT_MESSAGE(), color: '#f0655f', description: '{username} has left **{server}**. We now have {membercount} members.' },
}));

// Backfills any field added after a server's config was first saved — same
// pattern as automod.js/customCommands.js: an existing record predates the
// field entirely (missing, not just falsy), so reading it directly would be
// undefined and silently change behavior (here: the avatar would stop
// showing, since `undefined` is falsy) rather than defaulting sensibly.
function normalize(message) {
  let changed = false;
  if (message.avatarEnabled === undefined) {
    message.avatarEnabled = true;
    changed = true;
  }
  return changed;
}

function getConfig(guildId) {
  const config = store.get(guildId);
  const changed = normalize(config.join) | normalize(config.leave);
  if (changed) store.save();
  return config;
}

function fillPlaceholders(text, member) {
  return (text || '')
    .replaceAll('{user}', `${member}`)
    .replaceAll('{username}', member.user?.tag || member.user?.username || 'Unknown')
    .replaceAll('{server}', member.guild.name)
    .replaceAll('{membercount}', String(member.guild.memberCount));
}

function colorToInt(hex) {
  return parseInt((hex || '#3ecf8e').replace('#', ''), 16) || 0x3ecf8e;
}

async function sendMessage(client, member, config, { isJoin } = {}) {
  if (!config.enabled || !config.channelId) return;
  try {
    const channel = await client.channels.fetch(config.channelId);
    if (!channel || !channel.isTextBased()) return;

    const isVip = vip.isVipActive(member.guild.id);
    // VIP: every 100th member gets a bigger, celebratory-styled banner
    // instead of the regular message — same config, just dressed up.
    const milestone = isVip && isJoin && member.guild.memberCount > 0 && member.guild.memberCount % 100 === 0;
    const accentHex = milestone ? '#f0b132' : (config.color || '#3ecf8e');

    const embed = new EmbedBuilder()
      .setColor(milestone ? 0xf0b132 : colorToInt(config.color))
      .setFooter(brandFooter(client, member.guild.id))
      .setTimestamp();

    if (milestone) embed.setTitle(`🎉 Member #${member.guild.memberCount}!`);
    else if (config.title) embed.setTitle(fillPlaceholders(config.title, member));
    if (config.description) embed.setDescription(fillPlaceholders(config.description, member));

    let files;
    if (config.imageUrl) {
      embed.setImage(config.imageUrl);
    } else if (isVip) {
      // VIP without a custom image configured: a real generated banner card
      // (avatar, title, member count, milestone ribbon) instead of just the
      // small thumbnail — see vipImageCards.js. Falls back to the plain
      // avatar-thumbnail-only look below if rendering ever throws (e.g. a
      // transient font/canvas issue), so a card failure never blocks the
      // actual join/leave message from going out.
      try {
        const banner = await vipImageCards.renderWelcomeBanner({
          avatarUrl: member.user.displayAvatarURL({ size: 256, extension: 'png' }),
          accent: accentHex,
          title: milestone ? 'Welcome to the server' : isJoin ? (config.title ? fillPlaceholders(config.title, member) : 'Welcome to the server') : (config.title ? fillPlaceholders(config.title, member) : 'Left the server'),
          username: member.user.tag,
          subtitle: milestone ? `Member #${member.guild.memberCount}` : isJoin ? `Member #${member.guild.memberCount}` : `We now have ${member.guild.memberCount} members`,
          milestone,
        });
        files = [new AttachmentBuilder(banner, { name: 'welcome-card.png' })];
        embed.setImage('attachment://welcome-card.png');
      } catch (err) {
        console.error('VIP welcome banner generation failed, falling back to plain embed:', err.message);
      }
    }

    if (config.avatarEnabled && !files) embed.setThumbnail(member.user.displayAvatarURL({ size: 128 }));

    await channel.send({ embeds: [embed], files });
  } catch (err) {
    console.error('Join/leave message failed:', err.message);
  }
}

function setupJoinLeaveMessages(client) {
  client.on('guildMemberAdd', (member) => {
    const config = getConfig(member.guild.id).join;
    sendMessage(client, member, config, { isJoin: true });
  });

  client.on('guildMemberRemove', (member) => {
    const config = getConfig(member.guild.id).leave;
    sendMessage(client, member, config, { isJoin: false });
  });

  console.log('Join/leave messages active (per-server, optional image).');
}

function updateConfig(guildId, patch) {
  const config = getConfig(guildId);
  if (patch.join) safeAssign(config.join, patch.join);
  if (patch.leave) safeAssign(config.leave, patch.leave);
  store.save();
  return config;
}

module.exports = { setupJoinLeaveMessages, getConfig, updateConfig };
