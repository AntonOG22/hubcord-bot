// VIP status: a per-server flag that unlocks the dashboard's VIP section
// (see vipBadges.js, vipAliases.js, vipAnnouncements.js for what that
// section actually contains). Granted by the bot owner from the admin
// panel, either directly or via a one-time, 24-hour redemption link —
// never by anything a server admin can trigger themselves.
//
// Two stores, both piggybacking on makeGuildStore for free Supabase-backed
// persistence rather than a bespoke storage layer:
//  - vipStore: per-guild { active, activatedAt, activatedVia }.
//  - linkStore: a single global token -> { guildId, createdAt, expiresAt,
//    used, usedAt } map, so the public /vip/redeem/:token route (which has
//    no guild context yet) can resolve a token without scanning every guild.
const crypto = require('crypto');
const { makeGuildStore } = require('./guildStore');

const LINK_TTL_MS = 24 * 60 * 60 * 1000;

const vipStore = makeGuildStore('vip-state.json', () => ({
  active: false,
  activatedAt: null,
  activatedVia: null, // 'link' | 'owner'
}));

// Keyed under the constant 'global' id, same trick appeals.js uses for its
// token index — this isn't really per-guild data.
const linkStore = makeGuildStore('vip-links.json', () => ({}));

function isVipActive(guildId) {
  return !!vipStore.get(guildId).active;
}

function getVipState(guildId) {
  return vipStore.get(guildId);
}

// Directly grants or revokes VIP without a link — the owner-panel "toggle"
// path, for correcting a mistake or taking VIP back without needing a
// fresh link round-trip.
function setVipActive(guildId, active) {
  const state = vipStore.get(guildId);
  state.active = !!active;
  state.activatedAt = active ? new Date().toISOString() : state.activatedAt;
  state.activatedVia = active ? 'owner' : null;
  vipStore.save();
  return state;
}

// One unused, unexpired link per guild at a time — generating a new one
// invalidates whatever was pending before, so an old link handed to the
// wrong person (or just forgotten) can't still be redeemed later.
function generateLink(guildId) {
  const links = linkStore.get('global');
  for (const [token, link] of Object.entries(links)) {
    if (link.guildId === guildId && !link.used) delete links[token];
  }

  const token = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  links[token] = {
    guildId,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + LINK_TTL_MS).toISOString(),
    used: false,
    usedAt: null,
  };
  linkStore.save();
  return { token, expiresAt: links[token].expiresAt };
}

// Read-only lookup — used by the public confirmation page (GET) before the
// visitor actually clicks "Activate", so opening the link doesn't consume
// it on its own (e.g. a chat app's link-preview bot fetching it).
function getLinkStatus(token) {
  const link = linkStore.get('global')[token];
  if (!link) return { valid: false, reason: 'not_found' };
  if (link.used) return { valid: false, reason: 'used', guildId: link.guildId };
  if (Date.now() > new Date(link.expiresAt).getTime()) return { valid: false, reason: 'expired', guildId: link.guildId };
  return { valid: true, guildId: link.guildId, expiresAt: link.expiresAt };
}

// The actual state change — only ever reached via POST (see dashboard.js),
// never a plain GET, so a link-preview fetch or a stray reload can't burn
// a real link by itself.
function redeemLink(token) {
  const status = getLinkStatus(token);
  if (!status.valid) throw new Error(
    status.reason === 'used' ? 'This link has already been used.' :
    status.reason === 'expired' ? 'This link has expired.' :
    'This link is invalid.'
  );

  const links = linkStore.get('global');
  links[token].used = true;
  links[token].usedAt = new Date().toISOString();
  linkStore.save();

  setVipActive(status.guildId, true);
  vipStore.get(status.guildId).activatedVia = 'link';
  vipStore.save();

  return { guildId: status.guildId };
}

// For the admin panel's per-server list: is there a still-valid, unused
// link pending for this guild right now, and when does it expire?
function getPendingLink(guildId) {
  const links = linkStore.get('global');
  for (const link of Object.values(links)) {
    if (link.guildId === guildId && !link.used && Date.now() < new Date(link.expiresAt).getTime()) {
      return { expiresAt: link.expiresAt };
    }
  }
  return null;
}

module.exports = {
  isVipActive,
  getVipState,
  setVipActive,
  generateLink,
  getLinkStatus,
  redeemLink,
  getPendingLink,
};
