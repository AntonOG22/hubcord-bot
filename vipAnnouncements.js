// VIP feature: scheduled/recurring announcements. A VIP server's admins
// write an embed once (title, description, color, optional image) and pick
// a channel plus a schedule — send once at a specific time, or repeat daily
// or weekly from then on. Persisted so a pending or repeating announcement
// survives a bot restart, the same pattern reminders.js already uses.
const { EmbedBuilder } = require('discord.js');
const { makeGuildStore, safeAssign } = require('./guildStore');
const { brandFooter } = require('./brand');

const MAX_PER_GUILD = 25;
const REPEAT_MS = { none: 0, daily: 24 * 60 * 60 * 1000, weekly: 7 * 24 * 60 * 60 * 1000 };
const CHECK_INTERVAL_MS = 30 * 1000;

const store = makeGuildStore('vip-announcements.json', () => ({ list: [] }));

let clientRef = null;

function buildEmbed(client, guildId, entry) {
  const embed = new EmbedBuilder()
    .setTitle(entry.title)
    .setDescription(entry.description)
    .setColor(entry.color ? parseInt(entry.color.replace('#', ''), 16) : 0x3ecf8e)
    .setFooter(brandFooter(client, guildId))
    .setTimestamp();
  if (entry.imageUrl) embed.setImage(entry.imageUrl);
  return embed;
}

async function fireDue() {
  if (!clientRef) return;
  const now = Date.now();
  for (const guildId of store.allGuildIds()) {
    const data = store.get(guildId);
    let changed = false;
    for (const entry of data.list) {
      if (!entry.active || new Date(entry.sendAt).getTime() > now) continue;

      try {
        const channel = await clientRef.channels.fetch(entry.channelId);
        await channel.send({ embeds: [buildEmbed(clientRef, guildId, entry)] });
      } catch (err) {
        console.error(`VIP announcement "${entry.title}" failed to send in guild ${guildId}:`, err.message);
      }

      const repeatMs = REPEAT_MS[entry.repeat] || 0;
      if (repeatMs > 0) {
        entry.sendAt = new Date(new Date(entry.sendAt).getTime() + repeatMs).toISOString();
      } else {
        entry.active = false;
      }
      changed = true;
    }
    if (changed) store.save();
  }
}

function setup(client) {
  clientRef = client;
  setInterval(() => fireDue().catch((err) => console.error('VIP announcement scheduler tick failed:', err.message)), CHECK_INTERVAL_MS);
  console.log('VIP scheduled-announcement system active.');
}

function list(guildId) {
  return store.get(guildId).list.slice().sort((a, b) => new Date(a.sendAt) - new Date(b.sendAt));
}

function create(guildId, { channelId, title, description, color, imageUrl, sendAtISO, repeat }) {
  const data = store.get(guildId);
  if (data.list.filter((e) => e.active).length >= MAX_PER_GUILD) {
    throw new Error(`This server already has the maximum of ${MAX_PER_GUILD} active scheduled announcements.`);
  }
  if (!channelId) throw new Error('A channel is required.');
  if (!title || !title.trim()) throw new Error('A title is required.');
  if (!description || !description.trim()) throw new Error('A description is required.');
  const sendAt = new Date(sendAtISO);
  if (Number.isNaN(sendAt.getTime())) throw new Error('Invalid send time.');
  if (!(repeat in REPEAT_MS)) throw new Error('Invalid repeat option.');

  const entry = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    channelId,
    title: title.trim().slice(0, 256),
    description: description.trim().slice(0, 4000),
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#3ecf8e',
    imageUrl: imageUrl || null,
    sendAt: sendAt.toISOString(),
    repeat,
    active: true,
  };
  data.list.push(entry);
  store.save();
  return entry;
}

function update(guildId, id, patch) {
  const data = store.get(guildId);
  const entry = data.list.find((e) => e.id === id);
  if (!entry) throw new Error('Scheduled announcement not found.');
  safeAssign(entry, patch);
  store.save();
  return entry;
}

function remove(guildId, id) {
  const data = store.get(guildId);
  data.list = data.list.filter((e) => e.id !== id);
  store.save();
}

module.exports = { setup, list, create, update, remove };
