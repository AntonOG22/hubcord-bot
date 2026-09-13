// Ban appeal system. When a member is banned (from the dashboard or a chat
// command), and this is turned on for the server, they get a DM with a
// "Appeal this ban" link. That link takes them to a small standalone page
// (public/appeal.html) which makes them log in with Discord first — proving
// the person appealing is actually the banned account, not someone else
// guessing at a URL — then lets them write their case. The appeal gets
// posted into a staff channel (read-only notice) and shows up in the
// dashboard, where staff Accept (auto-unbans + DMs them) or Deny it.
//
// Three stores:
//  - configStore: per-guild settings (enabled, which channel gets notified,
//    the message shown on the appeal page, a cooldown so one person can't
//    generate a fresh appeal link every time they get re-banned).
//  - stateStore: per-guild list of appeal records — the actual data.
//  - tokenIndexStore: a single global token -> guildId map, so the public
//    /appeal/:token route (which has no guild context) can find the right
//    guild's record without scanning every server the bot is in.
const crypto = require('crypto');
const { makeGuildStore, safeAssign } = require('./guildStore');

const configStore = makeGuildStore('appeals-config.json', () => ({
  enabled: false,
  notifyChannelId: null,
  customMessage: "If you believe this ban was a mistake, explain why below. Our team will review it.",
  cooldownHours: 24,
}));

const stateStore = makeGuildStore('appeals-state.json', () => ({ list: [] }));

// Keyed under a single constant "global" id — this store isn't really
// per-guild, it's just piggybacking on makeGuildStore for the free
// Supabase-backed persistence rather than writing a whole separate
// storage layer for one flat map.
const tokenIndexStore = makeGuildStore('appeal-tokens.json', () => ({}));

function getBaseUrl() {
  return process.env.PUBLIC_URL || null;
}

function getConfig(guildId) {
  return configStore.get(guildId);
}

function updateConfig(guildId, patch) {
  const config = safeAssign(configStore.get(guildId), patch);
  configStore.save();
  return config;
}

// Called right before a ban DM goes out. Returns null (silently — this is
// opt-in, most servers will never have it on) if appeals aren't enabled,
// PUBLIC_URL isn't configured, or this user already has a live appeal
// invite for this guild within the cooldown window.
function maybeCreateAppealInvite(guild, targetUser, reason) {
  const config = configStore.get(guild.id);
  if (!config.enabled) return null;
  const baseUrl = getBaseUrl();
  if (!baseUrl) {
    console.error('Ban appeals are enabled but PUBLIC_URL is not set — cannot build an appeal link.');
    return null;
  }

  const state = stateStore.get(guild.id);
  const cutoff = Date.now() - (config.cooldownHours || 24) * 60 * 60 * 1000;
  const recent = state.list.find((r) => r.userId === targetUser.id && new Date(r.createdAt).getTime() > cutoff);
  if (recent) {
    return { url: `${baseUrl}/appeal/${recent.token}`, label: 'Appeal this ban' };
  }

  const token = crypto.randomBytes(20).toString('hex');
  state.list.unshift({
    token,
    userId: targetUser.id,
    userTag: targetUser.tag,
    guildId: guild.id,
    reason: reason || null,
    status: 'pending', // pending -> submitted -> accepted | denied
    message: null,
    createdAt: new Date().toISOString(),
    submittedAt: null,
    decidedAt: null,
    decidedBy: null,
  });
  stateStore.save();

  const tokenIndex = tokenIndexStore.get('global');
  tokenIndex[token] = guild.id;
  tokenIndexStore.save();

  return { url: `${baseUrl}/appeal/${token}`, label: 'Appeal this ban' };
}

function getAppealByToken(token) {
  const guildId = tokenIndexStore.get('global')[token];
  if (!guildId) return null;
  const record = stateStore.get(guildId).list.find((r) => r.token === token);
  return record ? { ...record, guildId } : null;
}

// `userId` must be the session's logged-in Discord user — checked by the
// caller before this runs, but re-checked here too since this is the
// function that actually writes the appeal.
function submitAppeal(token, userId, message) {
  const record = getAppealByToken(token);
  if (!record) throw new Error('This appeal link is invalid or has expired.');
  if (record.userId !== userId) throw new Error("This appeal link isn't for your account.");
  if (record.status !== 'pending') throw new Error('This appeal has already been submitted.');

  const state = stateStore.get(record.guildId);
  const stored = state.list.find((r) => r.token === token);
  stored.status = 'submitted';
  stored.message = message;
  stored.submittedAt = new Date().toISOString();
  stateStore.save();
  return { ...stored, guildId: record.guildId };
}

function listAppeals(guildId) {
  return stateStore.get(guildId).list.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function decideAppeal(guildId, token, decision, decidedBy) {
  const state = stateStore.get(guildId);
  const record = state.list.find((r) => r.token === token);
  if (!record) throw new Error('Appeal not found.');
  if (record.status !== 'submitted' && record.status !== 'pending') {
    throw new Error('This appeal has already been decided.');
  }
  record.status = decision === 'accept' ? 'accepted' : 'denied';
  record.decidedAt = new Date().toISOString();
  record.decidedBy = decidedBy;
  stateStore.save();
  return record;
}

module.exports = {
  getConfig,
  updateConfig,
  maybeCreateAppealInvite,
  getAppealByToken,
  submitAppeal,
  listAppeals,
  decideAppeal,
};
