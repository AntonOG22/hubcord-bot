// VIP feature: custom member badges. A VIP server's admins define a small
// set of badges (an emoji + a short label) and hand them out to specific
// members — shown on that member's /rank card and next to their name on
// the XP leaderboard. Purely cosmetic recognition, no gameplay effect.
const { makeGuildStore, safeAssign } = require('./guildStore');

const MAX_BADGES_PER_GUILD = 25;
const MAX_LABEL_LEN = 24;

const store = makeGuildStore('vip-badges.json', () => ({
  badges: [], // [{ id, emoji, label, color }]
  assignments: {}, // userId -> [badgeId, ...]
}));

function listBadges(guildId) {
  return store.get(guildId).badges;
}

function createBadge(guildId, { emoji, label, color }) {
  const data = store.get(guildId);
  if (data.badges.length >= MAX_BADGES_PER_GUILD) {
    throw new Error(`This server already has the maximum of ${MAX_BADGES_PER_GUILD} badges.`);
  }
  if (!emoji || typeof emoji !== 'string') throw new Error('An emoji is required.');
  if (!label || typeof label !== 'string' || !label.trim()) throw new Error('A label is required.');

  const badge = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    emoji: emoji.trim().slice(0, 8),
    label: label.trim().slice(0, MAX_LABEL_LEN),
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#3ecf8e',
  };
  data.badges.push(badge);
  store.save();
  return badge;
}

function updateBadge(guildId, badgeId, patch) {
  const data = store.get(guildId);
  const badge = data.badges.find((b) => b.id === badgeId);
  if (!badge) throw new Error('Badge not found.');
  safeAssign(badge, {
    ...(patch.emoji ? { emoji: String(patch.emoji).trim().slice(0, 8) } : {}),
    ...(patch.label ? { label: String(patch.label).trim().slice(0, MAX_LABEL_LEN) } : {}),
    ...(patch.color && /^#[0-9a-f]{6}$/i.test(patch.color) ? { color: patch.color } : {}),
  });
  store.save();
  return badge;
}

function deleteBadge(guildId, badgeId) {
  const data = store.get(guildId);
  data.badges = data.badges.filter((b) => b.id !== badgeId);
  for (const userId of Object.keys(data.assignments)) {
    data.assignments[userId] = data.assignments[userId].filter((id) => id !== badgeId);
    if (data.assignments[userId].length === 0) delete data.assignments[userId];
  }
  store.save();
}

function assignBadge(guildId, userId, badgeId) {
  const data = store.get(guildId);
  if (!data.badges.some((b) => b.id === badgeId)) throw new Error('Badge not found.');
  const current = data.assignments[userId] || [];
  if (!current.includes(badgeId)) {
    data.assignments[userId] = [...current, badgeId];
    store.save();
  }
  return data.assignments[userId];
}

function unassignBadge(guildId, userId, badgeId) {
  const data = store.get(guildId);
  const current = data.assignments[userId] || [];
  data.assignments[userId] = current.filter((id) => id !== badgeId);
  if (data.assignments[userId].length === 0) delete data.assignments[userId];
  store.save();
}

// Returns the actual badge objects (not just ids) a member currently holds,
// silently dropping any id whose badge was since deleted.
function getMemberBadges(guildId, userId) {
  const data = store.get(guildId);
  const ids = data.assignments[userId] || [];
  return ids.map((id) => data.badges.find((b) => b.id === id)).filter(Boolean);
}

function listAssignments(guildId) {
  const data = store.get(guildId);
  return Object.entries(data.assignments).map(([userId, badgeIds]) => ({
    userId,
    badges: badgeIds.map((id) => data.badges.find((b) => b.id === id)).filter(Boolean),
  }));
}

module.exports = {
  listBadges,
  createBadge,
  updateBadge,
  deleteBadge,
  assignBadge,
  unassignBadge,
  getMemberBadges,
  listAssignments,
};
