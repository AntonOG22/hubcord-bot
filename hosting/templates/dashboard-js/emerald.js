// Reads the logged-in Discord user from the headers that Emerald Hosting adds to every
// dashboard request. DO NOT remove the secret check: without it, other bots running on the
// same machine could pretend to be any user.
const crypto = require('crypto');

function sameSecret(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

// Returns { id, name, avatar, isOwner, guilds: [{id, name, icon, owner}] } or null.
// guilds = the servers where this person can manage the server (Manage Server / Administrator / owner).
function getUser(req) {
  if (!sameSecret(req.headers['x-emerald-secret'] || '', process.env.EMERALD_SECRET || '')) return null;
  const id = req.headers['x-emerald-user-id'];
  if (!id) return null;
  let guilds = [];
  try { guilds = JSON.parse(req.headers['x-emerald-guilds'] || '[]'); } catch {}
  return {
    id,
    name: decodeURIComponent(req.headers['x-emerald-username'] || ''),
    avatar: req.headers['x-emerald-avatar'] || null,
    isOwner: req.headers['x-emerald-is-owner'] === '1', // the person who hosts this bot
    guilds,
  };
}

// Express style middleware, if you use express: app.use(requireUser)
function requireUser(req, res, next) {
  const u = getUser(req);
  if (!u) return res.status(401).send('Login required');
  req.user = u;
  next();
}

module.exports = { getUser, requireUser };
