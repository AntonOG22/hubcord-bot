// Full per-server ticket system, built around named "panels" — each panel is its own
// embed + button, posted wherever you like, and creates tickets in its own category
// (e.g. a "Bug Reports" panel posting to #bug-reports and filing tickets under the
// BUG REPORTS category, completely separate from a "Support" panel/category).
//
// Closing a ticket does NOT delete it or post anywhere externally: it hides the
// channel from whoever opened it and moves it into a configurable "closed tickets"
// category, where staff can permanently delete it, pull a transcript, or reopen it.
const {
  ButtonBuilder, ButtonStyle, ActionRowBuilder, EmbedBuilder, ChannelType, PermissionFlagsBits,
  StringSelectMenuBuilder,
} = require('discord.js');
const { makeGuildStore, safeAssign } = require('./guildStore');
const { t } = require('./i18n');
const { brandFooter } = require('./brand');
const { stripColorCodes, applyLinkMasking } = require('./textFormatting');
const vip = require('./vip');

const MAX_SUPPORT_ROLES = 3;
// A panel with menuOptions set posts a dropdown (like Discord's own "select
// a ticket type" pattern) instead of a single button — each option is its
// own mini ticket type (own emoji/label/description, optionally its own
// category), letting one panel offer e.g. "Support" vs "Bug Report" without
// needing a separate panel/channel for each.
const MAX_MENU_OPTIONS = 5;

const configStore = makeGuildStore('ticket-config.json', () => ({
  supportRoleIds: [], // up to MAX_SUPPORT_ROLES roles, all pinged + given access on a new ticket
  closedCategoryChannelId: null,
  ticketNameFormat: 'ticket-{username}',
  welcomeMessage: "Thanks for reaching out, {user}! Support will be with you shortly.\nDescribe your issue below and a staff member will help soon.",
  maxOpenPerUser: 1,
  autoCloseHours: 0, // 0 = disabled
  aiSummaryEnabled: false, // opt-in: post a short AI-written summary when a ticket closes (see summarizeAndPost)
  panels: [],
}));

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
// Same cheap/reliable model aiAutomod.js and aiAgent.js's default use — a
// ticket summary is a small, non-interactive request, no reason to reach
// for anything bigger.
const SUMMARY_MODEL = 'openai/gpt-oss-20b';
const SUMMARY_TIMEOUT_MS = 20_000;

const stateStore = makeGuildStore('tickets-state.json', () => ({ nextNumber: 1, tickets: [] }));

let clientRef = null;

// ---------- Helpers ----------

function sanitizeChannelName(name) {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').slice(0, 90) || 'ticket';
}

function colorToInt(hex) {
  return parseInt((hex || '#3fe8d6').replace('#', ''), 16) || 0x3fe8d6;
}

function buildTicketName(config, member, number) {
  return sanitizeChannelName(
    config.ticketNameFormat.replace('{username}', member.user.username).replace('{count}', String(number))
  );
}

function buildPanelEmbed(panel, client, guildId) {
  // Always an embed, so "label"(url) masked links work here — see
  // textFormatting.js. §colors never render in embeds, so any typed in by
  // mistake are stripped rather than shown as literal §red text.
  return new EmbedBuilder()
    .setTitle(applyLinkMasking(stripColorCodes(panel.panelTitle)))
    .setDescription(applyLinkMasking(stripColorCodes(panel.panelDescription)))
    .setColor(colorToInt(panel.panelColor))
    .setFooter(brandFooter(client, guildId));
}

function buildPanelComponents(panel) {
  if (panel.menuOptions && panel.menuOptions.length > 0) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(`ticket-menu:${panel.id}`)
      .setPlaceholder('Select!')
      .addOptions(
        panel.menuOptions.map((o) => ({
          value: o.id,
          label: o.label.slice(0, 100),
          description: o.description ? o.description.slice(0, 100) : undefined,
          emoji: o.emoji || undefined,
        }))
      );
    return [new ActionRowBuilder().addComponents(menu)];
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ticket-open:${panel.id}`).setLabel(panel.buttonLabel).setEmoji(panel.buttonEmoji || '🎫').setStyle(ButtonStyle.Primary)
  );
  return [row];
}

function openControlsRow(guildId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket-close').setLabel(t(guildId, 'ticket.btnClose')).setEmoji('🔒').setStyle(ButtonStyle.Danger)
  );
}

function closeConfirmRow(guildId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket-close-confirm').setLabel(t(guildId, 'ticket.btnConfirmClose')).setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('ticket-close-cancel').setLabel(t(guildId, 'ticket.btnCancel')).setStyle(ButtonStyle.Secondary)
  );
}

function closedControlsRow(guildId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket-reopen').setLabel(t(guildId, 'ticket.btnReopen')).setEmoji('🔓').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('ticket-transcript').setLabel(t(guildId, 'ticket.btnTranscript')).setEmoji('📄').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('ticket-delete').setLabel(t(guildId, 'ticket.btnDelete')).setEmoji('🗑️').setStyle(ButtonStyle.Danger)
  );
}

function deleteConfirmRow(guildId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket-delete-confirm').setLabel(t(guildId, 'ticket.btnPermanentlyDelete')).setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('ticket-delete-cancel').setLabel(t(guildId, 'ticket.btnCancel')).setStyle(ButtonStyle.Secondary)
  );
}

function findOpenTicket(guildId, channelId) {
  return stateStore.get(guildId).tickets.find((t) => t.channelId === channelId && t.status === 'open');
}

function findClosedTicket(guildId, channelId) {
  return stateStore.get(guildId).tickets.find((t) => t.channelId === channelId && t.status === 'closed');
}

async function generateTranscript(channel) {
  let messages = [];
  let before;
  for (let i = 0; i < 5; i++) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) break;
    messages.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  messages.reverse();
  const lines = messages.map((m) => `[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content || '(no text / embed / attachment)'}`);
  return lines.join('\n') || '(no messages)';
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// VIP feature: a standalone, styled HTML transcript (vs. the plain-text one
// every server already gets from the "Transcript" button) — self-contained
// (all CSS inline, no external requests) so it opens correctly straight
// from a downloaded Discord attachment, no server involved.
async function generateHtmlTranscript(channel, guildName, ticketNumber) {
  let messages = [];
  let before;
  for (let i = 0; i < 5; i++) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) break;
    messages.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  messages.reverse();

  const rows = messages
    .map((m) => {
      const attachments = [...m.attachments.values()]
        .map((a) => `<div class="attachment">📎 <a href="${escapeHtml(a.url)}">${escapeHtml(a.name)}</a></div>`)
        .join('');
      const embeds = m.embeds
        .map((e) => `<div class="embed">${e.title ? `<strong>${escapeHtml(e.title)}</strong><br/>` : ''}${escapeHtml(e.description || '')}</div>`)
        .join('');
      return `
        <div class="msg">
          <div class="msg-head"><span class="author">${escapeHtml(m.author.tag)}</span><span class="time">${m.createdAt.toLocaleString()}</span></div>
          <div class="content">${escapeHtml(m.content || '').replaceAll('\n', '<br/>')}</div>
          ${attachments}${embeds}
        </div>`;
    })
    .join('') || '<p class="empty">No messages.</p>';

  return `<!doctype html>
<html><head><meta charset="UTF-8" />
<title>Ticket #${ticketNumber} Transcript — ${escapeHtml(guildName)}</title>
<style>
  body { background:#1a1c22; color:#e6e6e6; font-family: system-ui, sans-serif; padding: 24px; max-width: 800px; margin: 0 auto; }
  h1 { color:#3ecf8e; font-size: 18px; }
  .msg { border-bottom: 1px solid #2c2f38; padding: 10px 0; }
  .msg-head { display:flex; justify-content:space-between; margin-bottom: 4px; }
  .author { font-weight: 600; color:#3ecf8e; }
  .time { color:#888; font-size: 12px; }
  .content { white-space: pre-wrap; word-break: break-word; }
  .attachment, .embed { margin-top: 6px; padding: 8px; background:#22252e; border-radius: 6px; font-size: 13px; }
  .attachment a { color:#3ecf8e; }
  .empty { color:#888; }
</style></head>
<body>
  <h1>👑 VIP Transcript — Ticket #${ticketNumber} — ${escapeHtml(guildName)}</h1>
  ${rows}
</body></html>`;
}

function ratingRow(ticketId) {
  return new ActionRowBuilder().addComponents(
    [1, 2, 3, 4, 5].map((n) =>
      new ButtonBuilder().setCustomId(`ticket-rate:${ticketId}:${n}`).setLabel('⭐'.repeat(n)).setStyle(ButtonStyle.Secondary)
    )
  );
}

// Fire-and-forget: called after a ticket closes, never awaited by the close
// flow itself — a slow or failed AI call must never delay or break the
// actual close action. Reuses the same transcript generateTranscript()
// already builds for the manual "Transcript" button.
async function summarizeAndPost(channel, guildId) {
  if (!process.env.GROQ_API_KEY) return;
  const transcript = await generateTranscript(channel).catch(() => null);
  if (!transcript || transcript === '(no messages)') return;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SUMMARY_TIMEOUT_MS);
  try {
    const res = await fetch(GROQ_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: SUMMARY_MODEL,
        messages: [
          {
            role: 'system',
            content: 'Summarize this support ticket transcript in 2-4 short sentences: what the user needed, and how it was resolved (or say it looks unresolved, if the transcript ends without one). Plain text, no markdown headers or bullet points.',
          },
          { role: 'user', content: transcript.slice(0, 8000) },
        ],
        temperature: 0.3,
        reasoning_effort: 'low',
        reasoning_format: 'hidden',
      }),
    });
    if (!res.ok) return;
    const data = await res.json();
    const summary = data.choices?.[0]?.message?.content?.trim();
    if (!summary) return;

    const embed = new EmbedBuilder()
      .setColor(0x8e6fff)
      .setTitle('🧠 AI Summary')
      .setDescription(summary.slice(0, 1500))
      .setFooter(brandFooter(clientRef, guildId));
    await channel.send({ embeds: [embed] }).catch(() => {});
  } catch (err) {
    console.error('Ticket AI summary failed:', err.message);
  } finally {
    clearTimeout(timeout);
  }
}

// ---------- Ticket lifecycle ----------

// Guards against duplicate tickets from a single click: a slow-ish channel
// create (guild.channels.create is a real API round-trip) left a window
// where a double-click, a laggy client resending the interaction, or the
// menu-select equivalent could both read the same "not over the limit yet"
// state and both go on to create a channel before either had finished —
// two tickets for one click. Keyed per guild+member, held for the entire
// create (not just the check), so a second attempt while one is still in
// flight is rejected outright instead of racing it.
const openingLocks = new Set();

async function openTicket(interaction, panelId, optionId) {
  const guild = interaction.guild;
  const member = interaction.member;
  const lockKey = `${guild.id}:${member.id}`;
  if (openingLocks.has(lockKey)) {
    return interaction.reply({ content: t(guild.id, 'ticket.alreadyOpening'), ephemeral: true });
  }
  openingLocks.add(lockKey);

  try {
    const config = configStore.get(guild.id);
    const state = stateStore.get(guild.id);

    const panel = config.panels.find((p) => p.id === panelId);
    if (!panel) {
      return interaction.reply({ content: t(guild.id, 'ticket.panelGone'), ephemeral: true });
    }

    // A menu-style panel — the selected option can override which category the
    // ticket channel lands in; everything else (support roles, welcome
    // message, close/reopen flow) is shared with every other ticket on this
    // panel, same as a button-style panel.
    const option = optionId ? panel.menuOptions?.find((o) => o.id === optionId) : null;
    if (optionId && !option) {
      return interaction.reply({ content: t(guild.id, 'ticket.panelGone'), ephemeral: true });
    }
    const displayName = option ? `${panel.name} — ${option.label}` : panel.name;
    const categoryChannelId = option?.categoryChannelId || panel.categoryChannelId || null;

    const openCount = state.tickets.filter((tk) => tk.userId === member.id && tk.status === 'open').length;
    if (openCount >= config.maxOpenPerUser) {
      return interaction.reply({ content: t(guild.id, 'ticket.maxOpen', { count: openCount, max: config.maxOpenPerUser }), ephemeral: true });
    }

    const number = state.nextNumber;
    const name = buildTicketName(config, member, number);

    const overwrites = [
      { id: guild.roles.everyone, deny: [PermissionFlagsBits.ViewChannel] },
      { id: member.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
      { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels] },
    ];
    for (const roleId of config.supportRoleIds || []) {
      overwrites.push({ id: roleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] });
    }

    let channel;
    try {
      channel = await guild.channels.create({
        name,
        type: ChannelType.GuildText,
        parent: categoryChannelId || undefined,
        permissionOverwrites: overwrites,
        topic: `Ticket for ${member.user.tag} — ${displayName}`,
      });
    } catch (err) {
      return interaction.reply({ content: t(guild.id, 'ticket.createFailed', { error: err.message }), ephemeral: true });
    }

    // state.nextNumber is only incremented here, after the channel actually
    // exists, and the whole function holds the lock the entire time — so no
    // other call for this same member can be in this section concurrently.
    const ticket = {
      id: `${guild.id}-${number}`,
      number,
      channelId: channel.id,
      userId: member.id,
      userTag: member.user.tag,
      panelId: panel.id,
      panelName: displayName,
      optionId: option?.id || null,
      originalCategoryId: categoryChannelId,
      status: 'open',
      createdAt: new Date().toISOString(),
      closedAt: null,
      closedBy: null,
      lastActivity: new Date().toISOString(),
      rating: null, // VIP only: 1-5, set from the DM sent after close — see performClose
      ratedAt: null,
    };
    state.tickets.push(ticket);
    state.nextNumber += 1;
    stateStore.save();

    const embed = new EmbedBuilder()
      .setTitle(t(guild.id, 'ticket.embedTitle', { number, panel: displayName }))
      .setDescription(applyLinkMasking(stripColorCodes((option?.description ? `${option.description}\n\n` : '') + config.welcomeMessage.replace('{user}', `${member}`))))
      .setColor(colorToInt(panel.panelColor))
      .setFooter(brandFooter(interaction.client, guild.id, t(guild.id, 'ticket.footerOpenedBy', { tag: member.user.tag })))
      .setTimestamp();

    await channel.send({
      content: `${(config.supportRoleIds || []).map((id) => `<@&${id}>`).join(' ')} ${member}`.trim(),
      embeds: [embed],
      components: [openControlsRow(guild.id)],
    });

    await interaction.reply({ content: t(guild.id, 'ticket.created', { channel: channel.toString() }), ephemeral: true });
  } finally {
    openingLocks.delete(lockKey);
  }
}

// Hides the channel from whoever opened it and moves it into the closed-tickets
// category, instead of deleting it or posting a transcript anywhere.
async function performClose(guild, ticket, closedByTag) {
  const config = configStore.get(guild.id);
  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (!channel) throw new Error('Ticket channel no longer exists.');

  ticket.status = 'closed';
  ticket.closedAt = new Date().toISOString();
  ticket.closedBy = closedByTag;
  stateStore.save();

  await channel.permissionOverwrites.delete(ticket.userId).catch(() => {});
  if (config.closedCategoryChannelId) {
    await channel.setParent(config.closedCategoryChannelId, { lockPermissions: false }).catch((err) => {
      console.error('Could not move ticket to closed category:', err.message);
    });
  }
  if (!channel.name.startsWith('closed-')) {
    await channel.setName(sanitizeChannelName(`closed-${channel.name}`)).catch(() => {});
  }

  const embed = new EmbedBuilder()
    .setTitle(t(guild.id, 'ticket.closedTitle', { number: ticket.number }))
    .setDescription(t(guild.id, 'ticket.closedDesc', { by: closedByTag, user: ticket.userTag }))
    .setColor(0xff5c4d)
    .setFooter(brandFooter(guild.client, guild.id))
    .setTimestamp();

  await channel.send({ embeds: [embed], components: [closedControlsRow(guild.id)] }).catch(() => {});

  if (config.aiSummaryEnabled) {
    summarizeAndPost(channel, guild.id); // not awaited — see its own comment
  }

  if (vip.isVipActive(guild.id)) {
    // Best-effort, never blocks the actual close — a failed transcript/DM
    // shouldn't stop the ticket from closing.
    generateHtmlTranscript(channel, guild.name, ticket.number)
      .then((html) => channel.send({
        content: '👑 VIP styled transcript:',
        files: [{ attachment: Buffer.from(html, 'utf8'), name: `ticket-${ticket.number}-transcript.html` }],
      }))
      .catch((err) => console.error('VIP HTML transcript failed:', err.message));

    guild.members.fetch(ticket.userId)
      .then((member) => member.send({
        content: `How was your support experience in **${guild.name}** (Ticket #${ticket.number})? Tap a rating below:`,
        components: [ratingRow(ticket.id)],
      }))
      .catch(() => {}); // DMs closed, or they left the server — not worth logging
  }
}

async function performReopen(guild, ticket) {
  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (!channel) throw new Error('Ticket channel no longer exists.');

  ticket.status = 'open';
  ticket.closedAt = null;
  ticket.closedBy = null;
  ticket.lastActivity = new Date().toISOString();
  stateStore.save();

  await channel.permissionOverwrites.edit(ticket.userId, {
    ViewChannel: true,
    SendMessages: true,
    ReadMessageHistory: true,
  }).catch(() => {});
  if (ticket.originalCategoryId) {
    await channel.setParent(ticket.originalCategoryId, { lockPermissions: false }).catch(() => {});
  }
  if (channel.name.startsWith('closed-')) {
    await channel.setName(channel.name.replace(/^closed-/, '')).catch(() => {});
  }

  const embed = new EmbedBuilder()
    .setTitle(t(guild.id, 'ticket.reopenedTitle', { number: ticket.number }))
    .setDescription(t(guild.id, 'ticket.reopenedDesc', { userMention: `<@${ticket.userId}>` }))
    .setColor(0x3ddc84)
    .setFooter(brandFooter(guild.client, guild.id))
    .setTimestamp();

  await channel.send({ content: `<@${ticket.userId}>`, embeds: [embed], components: [openControlsRow(guild.id)] }).catch(() => {});
}

async function addParticipant(guild, channelId, member) {
  const channel = await guild.channels.fetch(channelId);
  await channel.permissionOverwrites.edit(member.id, {
    ViewChannel: true,
    SendMessages: true,
    ReadMessageHistory: true,
  });
}

async function removeParticipant(guild, channelId, member) {
  const channel = await guild.channels.fetch(channelId);
  await channel.permissionOverwrites.delete(member.id);
}

// Convenience wrapper used by chat commands (!ticketclose etc.), which don't go
// through the button-confirmation flow.
async function closeTicket(client, guildId, channelId, closedByTag) {
  const guild = await client.guilds.fetch(guildId);
  const ticket = findOpenTicket(guildId, channelId);
  if (!ticket) throw new Error('This channel is not an open ticket.');
  await performClose(guild, ticket, closedByTag);
  return ticket;
}

async function reopenTicket(client, guildId, channelId) {
  const guild = await client.guilds.fetch(guildId);
  const ticket = findClosedTicket(guildId, channelId);
  if (!ticket) throw new Error('This channel is not a closed ticket.');
  await performReopen(guild, ticket);
  return ticket;
}

async function deleteTicket(client, guildId, channelId) {
  const state = stateStore.get(guildId);
  const ticket = state.tickets.find((t) => t.channelId === channelId);
  if (!ticket) throw new Error('No ticket record for this channel.');
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (channel) await channel.delete().catch(() => {});
  state.tickets = state.tickets.filter((t) => t.channelId !== channelId);
  stateStore.save();
  return ticket;
}

// ---------- Setup ----------

// One-time sweep on startup: a ticket whose channel was deleted while the
// bot was offline (so the channelDelete listener below never saw it) would
// otherwise stay listed forever, looking exactly like the "ticket doesn't
// exist, but it's right there" bug this whole cleanup is for.
function reconcileOrphanedTickets(client) {
  for (const guild of client.guilds.cache.values()) {
    const state = stateStore.get(guild.id);
    const before = state.tickets.length;
    state.tickets = state.tickets.filter((t) => guild.channels.cache.has(t.channelId));
    if (state.tickets.length !== before) {
      stateStore.save();
      console.log(`Startup cleanup: removed ${before - state.tickets.length} orphaned ticket record(s) in guild ${guild.id}.`);
    }
  }
}

function setupTickets(client) {
  clientRef = client;
  reconcileOrphanedTickets(client);

  client.on('interactionCreate', async (interaction) => {
    // Rating buttons are sent in a DM (see performClose), so this one has to
    // be handled before the guild check below — interaction.guild is null there.
    if (interaction.isButton() && interaction.customId.startsWith('ticket-rate:')) {
      const [, ticketId, starsStr] = interaction.customId.split(':');
      const stars = parseInt(starsStr, 10);
      const guildId = ticketId.split('-')[0];
      const ticket = stateStore.get(guildId).tickets.find((tk) => tk.id === ticketId);
      if (!ticket) return interaction.update({ content: 'This ticket no longer exists.', components: [] }).catch(() => {});
      if (ticket.userId !== interaction.user.id) return interaction.reply({ content: "This rating isn't for you.", ephemeral: true }).catch(() => {});
      if (ticket.rating != null) return interaction.update({ content: `You already rated this ticket ${'⭐'.repeat(ticket.rating)}.`, components: [] }).catch(() => {});
      ticket.rating = stars;
      ticket.ratedAt = new Date().toISOString();
      stateStore.save();
      await interaction.update({ content: `Thanks for the feedback! You rated this ticket ${'⭐'.repeat(stars)}`, components: [] }).catch(() => {});
      return;
    }

    if (!interaction.guild || (!interaction.isButton() && !interaction.isStringSelectMenu())) return;
    const guild = interaction.guild;

    if (interaction.isStringSelectMenu()) {
      if (!interaction.customId.startsWith('ticket-menu:')) return;
      const panelId = interaction.customId.split(':')[1];
      try {
        const optionId = interaction.values[0];
        await openTicket(interaction, panelId, optionId);
      } catch (err) {
        console.error('Ticket menu interaction failed:', err.message);
        await interaction.reply({ content: t(guild.id, 'ticket.error', { message: err.message }), ephemeral: true }).catch(() => {});
      }
      // openTicket() only ever sends a separate ephemeral reply — it never
      // touches this select menu's own message, so left alone Discord keeps
      // showing whatever option was just picked as if nothing happened,
      // looking stuck/unresponsive. That's a real trap: someone assuming
      // their click didn't register picks again, filing a second real
      // ticket. Reset the menu back to its placeholder right after every
      // use, success or failure, so it's visibly ready for the next pick.
      const panelForReset = configStore.get(guild.id).panels.find((p) => p.id === panelId);
      if (panelForReset) {
        await interaction.message.edit({ components: buildPanelComponents(panelForReset) }).catch(() => {});
      }
      return;
    }

    try {
      if (interaction.customId.startsWith('ticket-open:')) {
        await openTicket(interaction, interaction.customId.split(':')[1]);
        return;
      }

      if (interaction.customId === 'ticket-close') {
        const ticket = findOpenTicket(guild.id, interaction.channelId);
        if (!ticket) return interaction.reply({ content: t(guild.id, 'ticket.notOpen'), ephemeral: true });
        await interaction.reply({ content: t(guild.id, 'ticket.confirmClose'), components: [closeConfirmRow(guild.id)] });
        return;
      }

      if (interaction.customId === 'ticket-close-cancel') {
        await interaction.message.delete().catch(() => {});
        return;
      }

      if (interaction.customId === 'ticket-close-confirm') {
        const ticket = findOpenTicket(guild.id, interaction.channelId);
        if (!ticket) return interaction.reply({ content: t(guild.id, 'ticket.notOpen'), ephemeral: true });
        await interaction.message.delete().catch(() => {});
        await performClose(guild, ticket, interaction.user.tag);
        return;
      }

      if (interaction.customId === 'ticket-reopen') {
        const ticket = findClosedTicket(guild.id, interaction.channelId);
        if (!ticket) return interaction.reply({ content: t(guild.id, 'ticket.notClosed'), ephemeral: true });
        await interaction.deferUpdate();
        await performReopen(guild, ticket);
        return;
      }

      if (interaction.customId === 'ticket-transcript') {
        const ticket = findClosedTicket(guild.id, interaction.channelId) || findOpenTicket(guild.id, interaction.channelId);
        if (!ticket) return interaction.reply({ content: t(guild.id, 'ticket.noRecord'), ephemeral: true });
        await interaction.deferReply();
        const transcript = await generateTranscript(interaction.channel);
        await interaction.editReply({
          content: t(guild.id, 'ticket.transcriptTitle', { number: ticket.number }),
          files: [{ attachment: Buffer.from(transcript, 'utf8'), name: `ticket-${ticket.number}-transcript.txt` }],
        });
        return;
      }

      if (interaction.customId === 'ticket-delete') {
        await interaction.reply({ content: t(guild.id, 'ticket.confirmDelete'), components: [deleteConfirmRow(guild.id)] });
        return;
      }

      if (interaction.customId === 'ticket-delete-cancel') {
        await interaction.message.delete().catch(() => {});
        return;
      }

      if (interaction.customId === 'ticket-delete-confirm') {
        await interaction.deferReply();
        await deleteTicket(client, guild.id, interaction.channelId);
        // channel is gone at this point, nothing left to reply into
        return;
      }
    } catch (err) {
      const reply = { content: t(guild.id, 'ticket.error', { message: err.message }), ephemeral: true };
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(reply).catch(() => {});
      } else {
        await interaction.reply(reply).catch(() => {});
      }
    }
  });

  // Track last-activity per ticket so inactivity auto-close knows what's actually quiet
  client.on('messageCreate', (message) => {
    if (!message.guild || message.author.bot) return;
    const ticket = findOpenTicket(message.guild.id, message.channelId);
    if (ticket) {
      ticket.lastActivity = new Date().toISOString();
      stateStore.save();
    }
  });

  // Auto-close tickets that have been quiet longer than the configured threshold
  setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      const config = configStore.get(guild.id);
      if (!config.autoCloseHours) continue;
      const state = stateStore.get(guild.id);
      const cutoff = Date.now() - config.autoCloseHours * 60 * 60 * 1000;
      for (const ticket of state.tickets.filter((t) => t.status === 'open')) {
        if (new Date(ticket.lastActivity).getTime() < cutoff) {
          try {
            await performClose(guild, ticket, 'Auto-close (inactivity)');
          } catch (err) {
            console.error('Auto-close ticket failed:', err.message);
          }
        }
      }
    }
  }, 15 * 60 * 1000);

  // A ticket channel deleted any way OTHER than the bot's own close/delete
  // flow (manually in Discord, by another bot/mod, audit-log cleanup, etc.)
  // used to leave its ticket record behind forever — every other feature
  // that looks tickets up by channel (transcripts, the VIP rating DM,
  // reopen, "Manage") kept finding a record whose channel genuinely
  // doesn't exist anymore, and correctly refusing to act on it, which
  // looked like a bug ("it says the ticket doesn't exist, but it's right
  // there in the list"). This clears any ticket (open or closed) whose
  // channel just got deleted, so the record disappears from the dashboard
  // and command lists the moment the channel actually does.
  client.on('channelDelete', (channel) => {
    if (!channel.guild) return;
    const state = stateStore.get(channel.guild.id);
    const before = state.tickets.length;
    state.tickets = state.tickets.filter((t) => t.channelId !== channel.id);
    if (state.tickets.length !== before) {
      stateStore.save();
      console.log(`Removed orphaned ticket record(s) for deleted channel ${channel.id} in guild ${channel.guild.id}.`);
    }
  });

  console.log('Ticket system active (per-server, fully configurable).');
}

// ---------- Config & info (used by the dashboard and by chat commands) ----------

function getConfig(guildId) {
  const config = configStore.get(guildId);
  // One-time migration from the old single supportRoleId field to the new
  // up-to-3 supportRoleIds array — existing servers keep their configured
  // role instead of silently losing it the first time this runs.
  if (!config.supportRoleIds) {
    config.supportRoleIds = config.supportRoleId ? [config.supportRoleId] : [];
    delete config.supportRoleId;
    configStore.save();
  }
  return config;
}

function updateConfig(guildId, patch) {
  const config = safeAssign(configStore.get(guildId), patch);
  configStore.save();
  return config;
}

// Server-side clamp/sanitize regardless of what the dashboard already
// validates client-side — never trust the request body alone for something
// that gets rendered straight into a Discord select menu (label/description
// length limits, a hard cap on how many options exist).
function sanitizeMenuOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return [];
  return rawOptions
    .filter((o) => o && typeof o.label === 'string' && o.label.trim())
    .slice(0, MAX_MENU_OPTIONS)
    .map((o, i) => ({
      id: o.id || `${Date.now().toString(36)}-${i}`,
      emoji: (o.emoji || '').slice(0, 8) || null,
      label: o.label.trim().slice(0, 100),
      description: (o.description || '').trim().slice(0, 100) || null,
      categoryChannelId: o.categoryChannelId || null,
    }));
}

function addPanel(guildId, panel) {
  const config = configStore.get(guildId);
  const id = Date.now().toString(36);
  config.panels.push({
    id,
    name: panel.name,
    buttonLabel: panel.buttonLabel || panel.name,
    buttonEmoji: panel.buttonEmoji || '🎫',
    panelTitle: panel.panelTitle || panel.name,
    panelDescription: panel.panelDescription || 'Click the button below to open a private ticket with our staff.',
    panelColor: panel.panelColor || '#3fe8d6',
    categoryChannelId: panel.categoryChannelId || null,
    menuOptions: sanitizeMenuOptions(panel.menuOptions),
  });
  configStore.save();
  return config.panels;
}

function updatePanel(guildId, panelId, patch) {
  const config = configStore.get(guildId);
  const panel = config.panels.find((p) => p.id === panelId);
  if (!panel) throw new Error('Panel not found.');
  if (patch.menuOptions !== undefined) patch = { ...patch, menuOptions: sanitizeMenuOptions(patch.menuOptions) };
  safeAssign(panel, patch);
  configStore.save();
  return config.panels;
}

function removePanel(guildId, panelId) {
  const config = configStore.get(guildId);
  config.panels = config.panels.filter((p) => p.id !== panelId);
  configStore.save();
  return config.panels;
}

async function postPanel(client, guildId, panelId, channelId) {
  const config = configStore.get(guildId);
  const panel = config.panels.find((p) => p.id === panelId);
  if (!panel) throw new Error('Panel not found.');
  const channel = await client.channels.fetch(channelId);
  await channel.send({ embeds: [buildPanelEmbed(panel, client, guildId)], components: buildPanelComponents(panel) });
}

function listTickets(guildId, status) {
  return stateStore
    .get(guildId)
    .tickets.filter((t) => !status || t.status === status)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function getStats(guildId) {
  const state = stateStore.get(guildId);
  const open = state.tickets.filter((t) => t.status === 'open').length;
  const closed = state.tickets.filter((t) => t.status === 'closed');
  const avgResolutionMinutes = closed.length
    ? Math.round(closed.reduce((sum, t) => sum + (new Date(t.closedAt) - new Date(t.createdAt)) / 60000, 0) / closed.length)
    : 0;
  const byStaff = {};
  for (const t of closed) {
    if (!t.closedBy) continue;
    byStaff[t.closedBy] = (byStaff[t.closedBy] || 0) + 1;
  }
  return { open, closedTotal: closed.length, totalTickets: state.tickets.length, avgResolutionMinutes, byStaff };
}

// VIP-only stat: average of every rating a ticket opener has submitted via
// the post-close DM (see performClose/ratingRow), plus the most recent ones.
function getRatingStats(guildId) {
  const rated = stateStore.get(guildId).tickets.filter((t) => t.rating != null);
  const average = rated.length ? rated.reduce((sum, t) => sum + t.rating, 0) / rated.length : null;
  const recent = rated
    .slice()
    .sort((a, b) => new Date(b.ratedAt) - new Date(a.ratedAt))
    .slice(0, 10)
    .map((t) => ({ number: t.number, userTag: t.userTag, rating: t.rating, ratedAt: t.ratedAt }));
  return { count: rated.length, average, recent };
}

module.exports = {
  MAX_SUPPORT_ROLES,
  MAX_MENU_OPTIONS,
  setupTickets,
  getConfig,
  updateConfig,
  addPanel,
  updatePanel,
  removePanel,
  postPanel,
  listTickets,
  getStats,
  getRatingStats,
  closeTicket,
  reopenTicket,
  deleteTicket,
  addParticipant,
  removeParticipant,
};
