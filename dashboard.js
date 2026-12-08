// The public multi-tenant dashboard. Anyone can visit it, but every action requires:
//   1. A real Discord login (OAuth2 Authorization Code flow) — no shared password.
//   2. Discord itself confirming, on every single request, that the logged-in user
//      currently has Manage Server (or Administrator, or is the owner) on the guild
//      they're trying to act on — re-checked live, never trusted from a stale cookie.
//   3. The bot actually being a member of that guild.
// A user who fails any of these gets a 401/403 — there is no path from "logged in"
// to "can touch guild X" that skips this chain. See requireGuildAccess() below.
const path = require('path');
const multer = require('multer');
const crypto = require('crypto');
const express = require('express');
const cookieSession = require('cookie-session');
const { ChannelType, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { getAuthorizeUrl, exchangeCode, fetchDiscordUser, fetchUserGuilds, hasManagePermission } = require('./auth');
const { getEvents } = require('./activity');
const auditLog = require('./auditLog');
const { getCountingState, resetCountingState } = require('./counting');
const warnings = require('./warnings');
const xpSystem = require('./xpSystem');
const stickyMessages = require('./stickyMessages');
const autoResponses = require('./autoResponses');
const giveaways = require('./giveaways');
const reminders = require('./reminders');
const automod = require('./automod');
const antiRaid = require('./antiRaid');
const funCommands = require('./funCommands');
const reactionRoles = require('./reactionRoles');
const stats = require('./stats');
const verificationGate = require('./verificationGate');
const commandConfig = require('./commandConfig');
const { commands: commandList } = require('./commandRegistry');
const guildConfig = require('./guildConfig');
const levelRoles = require('./levelRoles');
const tickets = require('./tickets');
const rateCommands = require('./rateCommands');
const rolePanels = require('./rolePanels');
const aiAgent = require('./aiAgent');
const customCommands = require('./customCommands');
const { brandFooter } = require('./brand');
const botSettings = require('./botSettings');
const features = require('./features');
const joinLeaveMessages = require('./joinLeaveMessages');
const imageUpload = require('./imageUpload');
const streamAlerts = require('./streamAlerts');
const music = require('./music');
const chatBridge = require('./bridge');
const aiAutomod = require('./aiAutomod');
const { sendModerationDm } = require('./moderationDm');
const appeals = require('./appeals');
const translate = require('./translate');
const vip = require('./vip');
const vipBadges = require('./vipBadges');
const vipAliases = require('./vipAliases');
const vipAnnouncements = require('./vipAnnouncements');
const vipPlaylists = require('./vipPlaylists');
const vipPersona = require('./vipPersona');
const { fillPlaceholders } = require('./placeholders');
const { applyColorCodes, stripColorCodes, applyLinkMasking } = require('./textFormatting');
const { getEmoji } = require('./emoji');
const helmet = require('helmet');

const PERMISSION_NAMES = Object.fromEntries(
  Object.entries(PermissionFlagsBits).map(([name, bit]) => [bit.toString(), name])
);
function permissionLabel(bit) {
  return bit ? PERMISSION_NAMES[bit.toString()] || 'Unknown permission' : null;
}

const ANNOUNCEMENT_TEMPLATES = {
  maintenance: {
    title: '🛠️ Scheduled Maintenance',
    description: 'The server is going down for scheduled maintenance. We will let you know when it is back.',
    color: 0xed4245,
  },
  event: {
    titleText: 'Event Starting Soon',
    titleEmojiKey: 'giveaway', // std 🎉, see emoji.js
    description: 'Something fun is about to happen — jump in now!',
    color: 0x57f287,
  },
};

const NUMBER_EMOJI = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

// Fixed template for official cross-server announcements sent from the owner
// admin panel. Deliberately NOT configurable through any input field (color,
// author name/icon, and footer text are hardcoded here, not accepted from
// the request body) — the only things an owner can vary are the title and
// message text. That's what makes these recognizable as genuinely official:
// no server admin can produce this exact look through anything the dashboard
// exposes to them, because the /api/admin/announcement route itself is
// behind requireOwner and this template is baked into server code, not data.
function buildOfficialAnnouncementEmbed(client, { title, message }) {
  const botAvatar = client.user?.displayAvatarURL({ size: 128 }) || null;
  return new EmbedBuilder()
    .setColor(0x2ecc71)
    .setAuthor({ name: 'Emerald — Official Announcement', iconURL: botAvatar || undefined })
    .setTitle(`📢 ${title}`)
    .setDescription(message)
    .setFooter({ text: '✅ Verified official message — sent directly by the Emerald team', iconURL: botAvatar || undefined })
    .setTimestamp();
}

// The single Discord user ID allowed into the owner/admin panel. This is a
// server-side constant, never read from anything the client sends — the
// browser has no way to influence this value. Access is decided purely by
// req.session.userId, which itself comes only from a completed Discord OAuth
// login and lives in a cookie signed with DASHBOARD_SESSION_SECRET. A client
// cannot forge or edit that cookie without the signing secret, so there is no
// request the browser can construct that passes this check while lying about
// who's logged in — this is a real server-side gate, not a UI toggle.
// Shared with ownerProtection.js so every module agrees on the same ID.
const { OWNER_DISCORD_ID } = require('./ownerProtection');

// Discord's user-guilds endpoint is rate-limited and doesn't change often — cache
// each user's guild list for a short window instead of re-fetching on every request.
const GUILD_CACHE_MS = 30 * 1000;
const guildListCache = new Map(); // userId -> { guilds, fetchedAt }

function startDashboard(client, { port, clientId, clientSecret, sessionSecret, publicUrl }) {
  const app = express();
  app.set('trust proxy', 1); // Render sits behind a proxy; needed for secure cookies
  app.disable('x-powered-by'); // don't hand an attacker a free "this is Express" fingerprint

  // Standard security headers (the set an audit like Mozilla Observatory
  // checks for): CSP, HSTS, frame-ancestors (replaces X-Frame-Options),
  // nosniff, a strict referrer policy, and same-origin resource policy.
  // Scoped tightly to what this dashboard actually loads — there are no
  // inline <script> tags anywhere (only the external app.js), so script-src
  // stays fully locked down with no 'unsafe-inline'/'unsafe-eval'. The
  // markup does have plain style="" attributes scattered around (small
  // margin tweaks), which need 'unsafe-inline' on style-src specifically —
  // CSS alone can't execute JS, a much lower bar than allowing it for
  // scripts, so this is a deliberate, narrow exception, not a blanket one.
  const supabaseOrigin = (() => {
    try {
      return process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).origin : null;
    } catch {
      return null;
    }
  })();
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'https://cdn.discordapp.com', 'https://media.discordapp.net', 'https://i.scdn.co', ...(supabaseOrigin ? [supabaseOrigin] : [])],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: [],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      // Deliberately more conservative than helmet's 2-year default while
      // this is still fresh — easy to raise later, hard to walk back once
      // browsers have cached a long max-age. Not submitting to the HSTS
      // preload list: this runs on a shared onrender.com hostname, not a
      // domain we independently control end-to-end.
      hsts: { maxAge: 15552000, includeSubDomains: true, preload: false },
    })
  );

  app.use(express.json());
  app.use(
    cookieSession({
      name: 'session',
      keys: [sessionSecret],
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      httpOnly: true,
    })
  );
  // no-cache (NOT no-store) means the browser still keeps a local copy but
  // must always revalidate it with the server first (a fast 304 if nothing
  // changed) instead of trusting a stale copy — otherwise a deploy that
  // changes app.js/style.css can silently keep serving the old versions to
  // anyone who already has them cached, with no visible sign anything's wrong.
  app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

  const startedAt = Date.now();

  function getRedirectUri(req) {
    return `${publicUrl || `${req.protocol}://${req.get('host')}`}/auth/callback`;
  }

  function audit(guildId, action, detail) {
    auditLog.record(guildId, action, detail);
  }

  async function getManageableGuilds(userId, accessToken) {
    const cached = guildListCache.get(userId);
    if (cached && Date.now() - cached.fetchedAt < GUILD_CACHE_MS) return cached.guilds;

    const raw = await fetchUserGuilds(accessToken);
    const manageable = raw.filter(hasManagePermission);
    guildListCache.set(userId, { guilds: manageable, fetchedAt: Date.now() });
    return manageable;
  }

  // ---------- Auth (Discord OAuth2) ----------

  function requireAuth(req, res, next) {
    if (!req.session?.userId) return res.status(401).json({ error: 'Not logged in' });
    // Re-checked on every request, not just at login — otherwise blocking
    // someone who already has a signed-in session (cookies last 30 days)
    // would have no effect until it happened to expire on its own.
    if (botSettings.isUserBlocked(req.session.userId)) {
      req.session = null;
      return res.status(403).json({ error: 'This account has been blocked from accessing the dashboard.' });
    }
    next();
  }

  // True only for a completed, real Discord login as the one hardcoded owner
  // ID above. Nothing about this can be influenced by request headers, query
  // params, or body — it reads exclusively from the signed session cookie.
  function isOwner(req) {
    return req.session?.userId === OWNER_DISCORD_ID;
  }

  // Gate for the owner-only admin panel. Every /api/admin/* route uses this —
  // anyone else gets a flat 403, logged in or not, no matter what they send.
  function requireOwner(req, res, next) {
    if (!req.session?.userId) return res.status(401).json({ error: 'Not logged in' });
    if (!isOwner(req)) return res.status(403).json({ error: 'Owner access only' });
    next();
  }

  // Re-verifies, on every single guild-scoped request, that the logged-in user
  // currently has Manage Server on the requested guild AND the bot is present there.
  // This is the entire authorization boundary for the whole dashboard — nothing
  // downstream trusts the client to only ask for guilds it's allowed to touch.
  // The one exception: the hardcoded owner account, who is allowed onto any
  // guild the bot is in — still re-verified server-side on every request, the
  // same way, just against OWNER_DISCORD_ID instead of a Discord permission bit.
  async function requireGuildAccess(req, res, next) {
    if (!req.session?.userId) return res.status(401).json({ error: 'Not logged in' });
    if (botSettings.isUserBlocked(req.session.userId)) {
      req.session = null;
      return res.status(403).json({ error: 'This account has been blocked from accessing the dashboard.' });
    }

    const guildId = req.header('x-guild-id');
    if (!guildId) return res.status(400).json({ error: 'x-guild-id header is required' });

    const botGuild = client.guilds.cache.get(guildId);
    if (!botGuild) return res.status(403).json({ error: 'The bot is not in that server' });

    if (isOwner(req)) {
      req.guildId = guildId;
      req.guild = botGuild;
      return next();
    }

    try {
      const manageable = await getManageableGuilds(req.session.userId, req.session.accessToken);
      const allowed = manageable.some((g) => g.id === guildId);
      if (!allowed) return res.status(403).json({ error: "You don't manage that server" });
    } catch (err) {
      return res.status(401).json({ error: 'Discord session expired, please log in again' });
    }

    req.guildId = guildId;
    req.guild = botGuild;
    next();
  }

  // Chained after requireGuildAccess on every VIP-only route — a server
  // that isn't VIP gets a flat 403 no matter what it sends, same as any
  // other authorization gate here. req.guildId is only trustworthy because
  // requireGuildAccess already ran and re-verified it above.
  function requireVip(req, res, next) {
    if (!vip.isVipActive(req.guildId)) return res.status(403).json({ error: 'This server does not have VIP.' });
    next();
  }

  // ---------- Login cooldown ----------
  // A failed login (bad/expired state, or Discord's token endpoint erroring —
  // including Discord's own global rate limit, which is exactly what repeated
  // rapid retries trip) puts that IP on a short, escalating cooldown. This
  // protects Discord's API from getting hammered by someone (or a bug)
  // retrying in a loop, which is what actually caused an outage once already.
  // Enforced here, server-side — /auth/login refuses to even start the
  // Discord round-trip while an IP is on cooldown, no matter what the client
  // does or doesn't send.
  const LOGIN_FAIL_THRESHOLD = 2;
  const LOGIN_LOCKOUT_MS = 3 * 60 * 1000;
  const loginAttempts = new Map(); // ip -> { fails, lockedUntil }

  function loginState(ip) {
    return loginAttempts.get(ip) || { fails: 0, lockedUntil: 0 };
  }
  function recordLoginFailure(ip) {
    const state = loginState(ip);
    state.fails += 1;
    if (state.fails >= LOGIN_FAIL_THRESHOLD) {
      state.lockedUntil = Date.now() + LOGIN_LOCKOUT_MS;
      state.fails = 0;
    }
    loginAttempts.set(ip, state);
  }
  function clearLoginFailures(ip) {
    loginAttempts.delete(ip);
  }

  // Simple per-user sliding-window rate limiter for endpoints that cost real
  // money or storage per call (Groq AI requests, image uploads) — without
  // this, any logged-in user could hammer these in a loop and run up costs
  // or fill storage, even though they're otherwise correctly auth-gated.
  // Keyed by session userId (falls back to IP pre-login, though both routes
  // already require a session via requireGuildAccess).
  function makeRateLimiter({ windowMs, max, exemptOwner }) {
    const hits = new Map(); // key -> array of timestamps
    return function rateLimit(req, res, next) {
      if (exemptOwner && isOwner(req)) return next(); // the one real owner account never gets throttled
      const key = req.session?.userId || req.ip;
      const now = Date.now();
      const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        const retryAfter = Math.ceil((windowMs - (now - recent[0])) / 1000);
        res.set('Retry-After', String(retryAfter));
        return res.status(429).json({ error: 'Too many requests, please slow down.', retryAfter });
      }
      recent.push(now);
      hits.set(key, recent);
      next();
    };
  }
  const aiChatRateLimit = makeRateLimiter({ windowMs: 60 * 1000, max: 12, exemptOwner: true }); // ~1 msg/5s sustained for everyone else, unlimited for the owner
  const uploadRateLimit = makeRateLimiter({ windowMs: 60 * 1000, max: 20 });

  app.get('/auth/login', (req, res) => {
    const state = loginState(req.ip);
    if (state.lockedUntil > Date.now()) {
      const retrySeconds = Math.ceil((state.lockedUntil - Date.now()) / 1000);
      return res.redirect(`/?auth_error=cooldown&retry=${retrySeconds}`);
    }

    // Only ever used to send someone back to the ban-appeal page they came
    // from — a fixed, narrow prefix check, not an open redirect to whatever
    // the query string says.
    const { returnTo } = req.query;
    if (typeof returnTo === 'string' && /^\/appeal\/[a-f0-9]{40}$/.test(returnTo)) {
      req.session.returnTo = returnTo;
    }

    const oauthState = crypto.randomBytes(16).toString('hex');
    req.session.oauthState = oauthState;
    res.redirect(getAuthorizeUrl({ clientId, redirectUri: getRedirectUri(req), state: oauthState }));
  });

  app.get('/auth/callback', async (req, res) => {
    const { code, state } = req.query;
    if (!code || !state || state !== req.session?.oauthState) {
      recordLoginFailure(req.ip);
      return res.redirect('/?auth_error=state');
    }
    req.session.oauthState = null;

    try {
      const token = await exchangeCode({ clientId, clientSecret, redirectUri: getRedirectUri(req), code });
      const user = await fetchDiscordUser(token.access_token);

      if (botSettings.isUserBlocked(user.id)) {
        recordLoginFailure(req.ip);
        return res.redirect('/?auth_error=blocked');
      }

      req.session.userId = user.id;
      req.session.username = `${user.username}${user.discriminator && user.discriminator !== '0' ? `#${user.discriminator}` : ''}`;
      req.session.avatar = user.avatar
        ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
        : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(user.id) >> 22n) % 6}.png`;
      req.session.accessToken = token.access_token;

      clearLoginFailures(req.ip);
      const dest = req.session.returnTo || '/dashboard';
      req.session.returnTo = null;
      res.redirect(dest);
    } catch (err) {
      console.error('OAuth callback failed:', err.message);
      recordLoginFailure(req.ip);
      res.redirect('/?auth_error=failed');
    }
  });

  // POST-only: SameSite=lax cookies still ride along on a plain top-level GET
  // navigation (an <img src> or a link on another site), so a GET route that
  // destroys the session would let any third-party page force-log-out a
  // visitor. POST isn't reachable that way cross-site.
  app.post('/auth/logout', (req, res) => {
    req.session = null;
    res.redirect('/');
  });

  // ---------- Ban appeals (public page + API) ----------
  // This page is deliberately its own tiny standalone frontend (not part of
  // the main dashboard SPA) — the person visiting it was just banned, they
  // are not a server manager, and the only thing they need is: log in as
  // themselves, see why they were banned, write their case. See appeals.js
  // for how the token is created and validated.

  app.get('/appeal/:token', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'appeal.html'));
  });

  app.get('/api/appeal/:token', (req, res) => {
    const record = appeals.getAppealByToken(req.params.token);
    if (!record) return res.status(404).json({ error: 'This appeal link is invalid or has expired.' });
    if (!req.session?.userId) return res.status(401).json({ error: 'login_required' });
    if (req.session.userId !== record.userId) {
      return res.status(403).json({ error: "This appeal link isn't for your account — please log in as the account that was banned." });
    }
    const guild = client.guilds.cache.get(record.guildId);
    const config = appeals.getConfig(record.guildId);
    res.json({
      status: record.status,
      reason: record.reason,
      guildName: guild?.name || 'the server',
      customMessage: config.customMessage,
      message: record.message,
      createdAt: record.createdAt,
    });
  });

  app.post('/api/appeal/:token', async (req, res) => {
    if (!req.session?.userId) return res.status(401).json({ error: 'login_required' });
    const { message } = req.body || {};
    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Please write a message explaining your appeal.' });
    }
    try {
      const record = appeals.submitAppeal(req.params.token, req.session.userId, message.trim().slice(0, 2000));
      const config = appeals.getConfig(record.guildId);
      if (config.notifyChannelId) {
        const channel = await client.channels.fetch(config.notifyChannelId).catch(() => null);
        if (channel) {
          const embed = new EmbedBuilder()
            .setColor(0xf0b132)
            .setTitle('📝 New Ban Appeal')
            .setDescription(
              `**User:** ${record.userTag} (${record.userId})\n**Original reason:** ${record.reason || 'No reason given'}\n\n**Their appeal:**\n${record.message.slice(0, 1000)}`
            )
            .setFooter(brandFooter(client, record.guildId, 'Review and decide from the dashboard'))
            .setTimestamp();
          await channel.send({ embeds: [embed] }).catch(() => {});
        }
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/appeals/config', requireGuildAccess, (req, res) => {
    res.json(appeals.getConfig(req.guildId));
  });

  app.post('/api/appeals/config', requireGuildAccess, (req, res) => {
    const patch = req.body || {};
    if (patch.notifyChannelId && !req.guild.channels.cache.has(patch.notifyChannelId)) {
      return res.status(400).json({ error: 'That channel is not in this server.' });
    }
    const config = appeals.updateConfig(req.guildId, patch);
    audit(req.guildId, 'Updated ban appeal settings', Object.keys(patch).join(', '));
    res.json(config);
  });

  app.get('/api/appeals', requireGuildAccess, (req, res) => {
    res.json(appeals.listAppeals(req.guildId));
  });

  app.post('/api/appeals/:token/decide', requireGuildAccess, async (req, res) => {
    const { decision } = req.body || {};
    if (decision !== 'accept' && decision !== 'deny') return res.status(400).json({ error: 'decision must be accept or deny' });
    try {
      const record = appeals.decideAppeal(req.guildId, req.params.token, decision, req.session.username);
      if (decision === 'accept') {
        await req.guild.bans.remove(record.userId, 'Ban appeal accepted').catch(() => {});
      }
      try {
        const user = await client.users.fetch(record.userId);
        const embed = new EmbedBuilder()
          .setColor(decision === 'accept' ? 0x57f287 : 0xed4245)
          .setTitle(decision === 'accept' ? '✅ Your ban appeal was accepted' : '❌ Your ban appeal was denied')
          .setDescription(
            decision === 'accept'
              ? `You've been unbanned from **${req.guild.name}**.`
              : `Your appeal for **${req.guild.name}** was reviewed and denied.`
          )
          .setFooter(brandFooter(client, req.guildId))
          .setTimestamp();
        await user.send({ embeds: [embed] }).catch(() => {});
      } catch {
        // best-effort — a closed DM or no shared server must never fail the decision itself
      }
      audit(req.guildId, 'Ban appeal decided', `${record.userTag} — ${decision}`);
      res.json({ ok: true, status: record.status });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ---------- Auto-translate ----------

  app.get('/api/translate/config', requireGuildAccess, (req, res) => {
    res.json(translate.getConfig(req.guildId));
  });

  app.post('/api/translate/config', requireGuildAccess, (req, res) => {
    const config = translate.updateConfig(req.guildId, req.body || {});
    audit(req.guildId, 'Updated auto-translate settings', config.enabled ? 'enabled' : 'disabled');
    res.json(config);
  });

  // Public, aggregate-only bot status for the landing page (no per-server data).
  app.get('/api/public/status', (req, res) => {
    res.set('Cache-Control', 'public, max-age=10');
    const ready = typeof client.isReady === 'function' ? client.isReady() : !!client.user;
    res.json({
      online: ready,
      ping: ready ? Math.round(client.ws.ping) : null,
      uptimeMs: Date.now() - startedAt,
      servers: ready ? client.guilds.cache.size : null,
      checkedAt: Date.now(),
    });
  });

  // Public developer-presence card for the landing page. The browser cannot call
  // Lanyard directly (CSP connect-src is 'self'), so it is proxied + cached here.
  // Requires the developer to be in the Lanyard Discord server (discord.gg/lanyard).
  const DEV_USER_ID = process.env.DEV_DISCORD_ID || '1496498092004868279';
  let devPresenceCache = { at: 0, body: null };
  app.get('/api/public/dev-presence', async (req, res) => {
    res.set('Cache-Control', 'public, max-age=10');
    if (devPresenceCache.body && Date.now() - devPresenceCache.at < 15000) return res.json(devPresenceCache.body);
    try {
      const r = await fetch(`https://api.lanyard.rest/v1/users/${DEV_USER_ID}`, { signal: AbortSignal.timeout(5000) });
      const j = await r.json();
      let body;
      if (!j.success) {
        body = { tracked: false };
      } else {
        const d = j.data;
        const u = d.discord_user || {};
        const act = (d.activities || []).filter((a) => a.type !== 4);
        const custom = (d.activities || []).find((a) => a.type === 4);
        body = {
          tracked: true,
          status: d.discord_status || 'offline',
          username: u.global_name || u.username || 'Developer',
          avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null,
          customStatus: custom ? { text: custom.state || '', emoji: custom.emoji ? custom.emoji.name : null } : null,
          activity: act[0] ? { name: act[0].name, details: act[0].details || null, state: act[0].state || null, type: act[0].type } : null,
          spotify: d.listening_to_spotify && d.spotify ? { song: d.spotify.song, artist: d.spotify.artist, album: d.spotify.album, art: d.spotify.album_art_url, start: d.spotify.timestamps && d.spotify.timestamps.start, end: d.spotify.timestamps && d.spotify.timestamps.end } : null,
          platform: d.active_on_discord_mobile ? 'mobile' : d.active_on_discord_desktop ? 'desktop' : d.active_on_discord_web ? 'web' : null,
          tag: u.primary_guild && u.primary_guild.tag ? u.primary_guild.tag : null,
          tagBadge: u.primary_guild && u.primary_guild.badge && u.primary_guild.identity_guild_id ? `https://cdn.discordapp.com/guild-tag-badges/${u.primary_guild.identity_guild_id}/${u.primary_guild.badge}.png?size=64` : null,
          handle: u.username || null,
          activities: act.slice(0, 3).map((a) => ({ name: a.name, details: a.details || null, state: a.state || null, type: a.type })),
        };
      }
      devPresenceCache = { at: Date.now(), body };
      res.json(body);
    } catch {
      res.json(devPresenceCache.body || { tracked: false });
    }
  });

  app.get('/api/me', requireAuth, (req, res) => {
    res.json({
      userId: req.session.userId,
      username: req.session.username,
      avatar: req.session.avatar,
      isOwner: isOwner(req),
    });
  });

  // Every server the logged-in user manages, split by whether the bot is already
  // there — the "not yet" list powers the one-click "Add to this server" flow.
  // The owner additionally sees every server the bot is in at all, managed or not.
  app.get('/api/guilds', requireAuth, async (req, res) => {
    try {
      const manageable = await getManageableGuilds(req.session.userId, req.session.accessToken);
      const withBot = [];
      const withoutBot = [];
      const seen = new Set();
      for (const g of manageable) {
        const botGuild = client.guilds.cache.get(g.id);
        const entry = {
          id: g.id,
          name: g.name,
          icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64` : null,
          memberCount: botGuild?.memberCount ?? null,
        };
        seen.add(g.id);
        (botGuild ? withBot : withoutBot).push(entry);
      }
      if (isOwner(req)) {
        for (const botGuild of client.guilds.cache.values()) {
          if (seen.has(botGuild.id)) continue;
          withBot.push({
            id: botGuild.id,
            name: botGuild.name,
            icon: botGuild.iconURL({ size: 64 }),
            memberCount: botGuild.memberCount,
          });
        }
      }
      withBot.sort((a, b) => a.name.localeCompare(b.name));
      withoutBot.sort((a, b) => a.name.localeCompare(b.name));
      res.json({ withBot, withoutBot });
    } catch (err) {
      res.status(401).json({ error: 'Discord session expired, please log in again' });
    }
  });

  // ---------- Owner-only admin panel ----------
  // Everything under here is gated by requireOwner: a flat 403 for anyone whose
  // session isn't OWNER_DISCORD_ID, checked fresh on every single request.

  app.get('/api/admin/overview', requireOwner, (req, res) => {
    const guilds = [...client.guilds.cache.values()]
      .map((g) => ({
        id: g.id,
        name: g.name,
        icon: g.iconURL({ size: 64 }),
        memberCount: g.memberCount,
        boostTier: g.premiumTier,
        watermarkDisabled: !!guildConfig.getConfig(g.id).watermarkDisabled,
      }))
      .sort((a, b) => b.memberCount - a.memberCount);

    res.json({
      botTag: client.user?.tag || null,
      botAvatar: client.user?.displayAvatarURL({ size: 128 }) || null,
      botPing: Math.round(client.ws.ping),
      botUptimeMs: Date.now() - startedAt,
      totalGuilds: guilds.length,
      totalMembers: guilds.reduce((sum, g) => sum + (g.memberCount || 0), 0),
      watermarkDisabled: botSettings.isWatermarkDisabled(),
      guilds,
    });
  });

  // Bot-wide, not per-server — turning this on removes the small "Emerald"
  // footer from every embed the bot sends, for every server, until turned
  // back off. Owner-only, same as everything else under /api/admin.
  app.post('/api/admin/watermark', requireOwner, (req, res) => {
    const { disabled } = req.body || {};
    const settings = botSettings.setWatermarkDisabled(!!disabled);
    audit('_global', 'Toggled bot watermark', settings.watermarkDisabled ? 'disabled' : 'enabled');
    res.json(settings);
  });

  // Per-server version of the switch above — hides the watermark only on
  // this one server's embeds (join/leave messages, tickets, role panels,
  // giveaways, custom commands, everything brand.js touches), regardless of
  // the bot-wide switch's state. Official announcements/broadcasts are never
  // affected by either switch — see buildOfficialAnnouncementEmbed, which
  // doesn't call brandFooter() at all.
  app.post('/api/admin/guilds/:guildId/watermark', requireOwner, (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Server not found' });
    const { disabled } = req.body || {};
    const config = guildConfig.updateConfig(req.params.guildId, { watermarkDisabled: !!disabled });
    audit(req.params.guildId, 'Toggled per-server watermark', config.watermarkDisabled ? 'disabled' : 'enabled');
    res.json({ watermarkDisabled: config.watermarkDisabled });
  });

  // ---------- Global feature kill-switch ----------
  // Sits above each server's own per-guild toggle (features.js) — flipping
  // one of these off here disables it everywhere immediately, regardless of
  // what any individual server has it set to. Meant for shutting something
  // off fast (cost spike, abuse, a bug) without visiting every server.
  app.get('/api/admin/global-features', requireOwner, (req, res) => {
    const disabled = new Set(botSettings.getGlobalDisabledFeatures());
    res.json(features.FEATURES.map((f) => ({ ...f, enabled: !disabled.has(f.key) })));
  });

  app.post('/api/admin/global-features/:key/toggle', requireOwner, (req, res) => {
    const { key } = req.params;
    if (!features.FEATURES.some((f) => f.key === key)) return res.status(404).json({ error: 'Unknown feature' });
    const { enabled } = req.body || {};
    botSettings.setGlobalFeatureEnabled(key, !!enabled);
    audit('_global', 'Toggled global feature kill-switch', `${key}: ${enabled ? 'enabled' : 'disabled everywhere'}`);
    const disabled = new Set(botSettings.getGlobalDisabledFeatures());
    res.json(features.FEATURES.map((f) => ({ ...f, enabled: !disabled.has(f.key) })));
  });

  // ---------- Leave a server ----------
  // Removes the bot from a server entirely — for abusive or inactive
  // servers the owner wants gone without needing Discord's own app UI.
  app.delete('/api/admin/guilds/:guildId', requireOwner, async (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Server not found' });
    const name = guild.name;
    try {
      await guild.leave();
      audit('_global', 'Bot left a server', `${name} (${req.params.guildId})`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to leave server' });
    }
  });

  // ---------- Login blocklist ----------
  // Checked in /auth/callback, before any session is created — a blocked
  // user is turned away at login, never even getting a read-only session.
  app.get('/api/admin/blocked-users', requireOwner, (req, res) => {
    res.json({ blockedUserIds: botSettings.listBlockedUsers() });
  });

  app.post('/api/admin/blocked-users', requireOwner, (req, res) => {
    const { userId } = req.body || {};
    if (!userId || !/^\d{15,25}$/.test(String(userId))) return res.status(400).json({ error: 'A valid Discord user ID is required' });
    if (String(userId) === OWNER_DISCORD_ID) return res.status(400).json({ error: "You can't block the owner account" });
    const settings = botSettings.blockUser(userId);
    audit('_global', 'Blocked a user from logging in', String(userId));
    res.json({ blockedUserIds: settings.blockedUserIds });
  });

  app.delete('/api/admin/blocked-users/:userId', requireOwner, (req, res) => {
    const settings = botSettings.unblockUser(req.params.userId);
    audit('_global', 'Unblocked a user', req.params.userId);
    res.json({ blockedUserIds: settings.blockedUserIds });
  });

  // ---------- VIP grants ----------
  // Owner-only: pick any server the bot is in and generate a one-time,
  // 24-hour redemption link. Whoever opens that link (see the public
  // /vip/redeem/:token routes further down) and confirms it flips that one
  // server's VIP flag on — nothing a server's own admins can trigger
  // themselves. See vip.js for the actual token/expiry logic.
  app.get('/api/admin/vip/guilds', requireOwner, (req, res) => {
    const guilds = [...client.guilds.cache.values()]
      .map((g) => ({
        id: g.id,
        name: g.name,
        icon: g.iconURL({ size: 64 }),
        memberCount: g.memberCount,
        vip: vip.getVipState(g.id),
        pendingLink: vip.getPendingLink(g.id),
      }))
      .sort((a, b) => b.memberCount - a.memberCount);
    res.json({ guilds });
  });

  app.post('/api/admin/vip/guilds/:guildId/link', requireOwner, (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Server not found' });
    const { token, expiresAt } = vip.generateLink(req.params.guildId);
    audit(req.params.guildId, 'Generated a VIP redemption link', `expires ${expiresAt}`);
    res.json({ url: `${publicUrl || `${req.protocol}://${req.get('host')}`}/vip/redeem/${token}`, expiresAt });
  });

  app.post('/api/admin/vip/guilds/:guildId/revoke', requireOwner, (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Server not found' });
    vip.setVipActive(req.params.guildId, false);
    audit(req.params.guildId, 'Revoked VIP', null);
    res.json(vip.getVipState(req.params.guildId));
  });

  // Public confirmation page — GET never consumes the link (a chat app's
  // link-preview bot fetching the URL shouldn't burn a real invite), only
  // the button click's POST below does.
  app.get('/vip/redeem/:token', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'vip-redeem.html'));
  });

  app.get('/api/vip/redeem/:token', (req, res) => {
    const status = vip.getLinkStatus(req.params.token);
    const guild = status.guildId ? client.guilds.cache.get(status.guildId) : null;
    res.json({ ...status, guildName: guild?.name || null });
  });

  app.post('/api/vip/redeem/:token', (req, res) => {
    try {
      const { guildId } = vip.redeemLink(req.params.token);
      const guild = client.guilds.cache.get(guildId);
      audit(guildId, 'VIP link redeemed', null);
      res.json({ ok: true, guildName: guild?.name || null });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Guild-scoped: lets the dashboard show/hide the VIP tab and its upsell
  // for whichever server is currently selected. Any server manager can see
  // whether their own server has VIP — this isn't owner-only.
  app.get('/api/vip/status', requireGuildAccess, (req, res) => {
    res.json(vip.getVipState(req.guildId));
  });

  // ---- VIP: custom member badges ----
  app.get('/api/vip/badges', requireGuildAccess, requireVip, (req, res) => {
    res.json({ badges: vipBadges.listBadges(req.guildId), assignments: vipBadges.listAssignments(req.guildId) });
  });

  app.post('/api/vip/badges', requireGuildAccess, requireVip, (req, res) => {
    try {
      const badge = vipBadges.createBadge(req.guildId, req.body || {});
      audit(req.guildId, 'Created a VIP badge', badge.label);
      res.json(badge);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch('/api/vip/badges/:badgeId', requireGuildAccess, requireVip, (req, res) => {
    try {
      res.json(vipBadges.updateBadge(req.guildId, req.params.badgeId, req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/vip/badges/:badgeId', requireGuildAccess, requireVip, (req, res) => {
    vipBadges.deleteBadge(req.guildId, req.params.badgeId);
    audit(req.guildId, 'Deleted a VIP badge', req.params.badgeId);
    res.json({ ok: true });
  });

  app.post('/api/vip/badges/:badgeId/assign', requireGuildAccess, requireVip, async (req, res) => {
    const { userId } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId is required.' });
    try {
      await req.guild.members.fetch(userId); // throws if they're not actually in this server
      vipBadges.assignBadge(req.guildId, userId, req.params.badgeId);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message.includes('Unknown Member') ? 'That member is not in this server.' : err.message });
    }
  });

  app.post('/api/vip/badges/:badgeId/unassign', requireGuildAccess, requireVip, (req, res) => {
    const { userId } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId is required.' });
    vipBadges.unassignBadge(req.guildId, userId, req.params.badgeId);
    res.json({ ok: true });
  });

  // ---- VIP: custom command aliases ----
  app.get('/api/vip/aliases', requireGuildAccess, requireVip, (req, res) => {
    res.json({
      aliases: vipAliases.listAliases(req.guildId),
      commands: commandList.map((c) => c.name).sort(),
    });
  });

  app.post('/api/vip/aliases', requireGuildAccess, requireVip, (req, res) => {
    const { alias, command } = req.body || {};
    const knownNames = commandList.flatMap((c) => [c.name, ...c.aliases]);
    try {
      const aliases = vipAliases.setAlias(req.guildId, alias, command, knownNames);
      audit(req.guildId, 'Set a VIP command alias', `${alias} -> ${command}`);
      res.json({ aliases });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/vip/aliases/:alias', requireGuildAccess, requireVip, (req, res) => {
    const aliases = vipAliases.removeAlias(req.guildId, req.params.alias);
    audit(req.guildId, 'Removed a VIP command alias', req.params.alias);
    res.json({ aliases });
  });

  // ---- VIP: scheduled / recurring announcements ----
  app.get('/api/vip/announcements', requireGuildAccess, requireVip, (req, res) => {
    res.json({ list: vipAnnouncements.list(req.guildId) });
  });

  app.post('/api/vip/announcements', requireGuildAccess, requireVip, (req, res) => {
    const body = req.body || {};
    if (body.channelId && !req.guild.channels.cache.has(body.channelId)) {
      return res.status(400).json({ error: 'That channel is not in this server.' });
    }
    try {
      const entry = vipAnnouncements.create(req.guildId, body);
      audit(req.guildId, 'Scheduled a VIP announcement', entry.title);
      res.json(entry);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/vip/announcements/:id', requireGuildAccess, requireVip, (req, res) => {
    vipAnnouncements.remove(req.guildId, req.params.id);
    audit(req.guildId, 'Deleted a VIP scheduled announcement', req.params.id);
    res.json({ ok: true });
  });

  // ---- VIP: saved music playlists ----
  app.get('/api/vip/playlists', requireGuildAccess, requireVip, (req, res) => {
    res.json({ list: vipPlaylists.list(req.guildId) });
  });

  app.post('/api/vip/playlists', requireGuildAccess, requireVip, (req, res) => {
    try {
      const playlist = vipPlaylists.create(req.guildId, (req.body || {}).name);
      audit(req.guildId, 'Created a VIP playlist', playlist.name);
      res.json(playlist);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/vip/playlists/:id', requireGuildAccess, requireVip, (req, res) => {
    vipPlaylists.remove(req.guildId, req.params.id);
    audit(req.guildId, 'Deleted a VIP playlist', req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/vip/playlists/:id/tracks', requireGuildAccess, requireVip, (req, res) => {
    try {
      res.json(vipPlaylists.addTrack(req.guildId, req.params.id, (req.body || {}).query));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/vip/playlists/:id/tracks/:index', requireGuildAccess, requireVip, (req, res) => {
    try {
      res.json(vipPlaylists.removeTrack(req.guildId, req.params.id, parseInt(req.params.index, 10)));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ---- VIP: 24/7 voice mode ----
  // Piggybacks on the existing music-settings endpoint/store (music.js
  // ignores vip247 for a non-VIP guild, see scheduleIdleDisconnect) — this
  // just gives VIP a dedicated, clearly-labeled toggle for it that doesn't
  // require touching the regular Music settings tab.
  app.post('/api/vip/music/247', requireGuildAccess, requireVip, (req, res) => {
    const settings = music.updateSettings(req.guildId, { vip247: !!(req.body || {}).enabled });
    audit(req.guildId, 'Toggled VIP 24/7 voice mode', settings.vip247 ? 'enabled' : 'disabled');
    res.json({ vip247: settings.vip247 });
  });

  // ---- VIP: custom AI assistant persona ----
  // Appended to the dashboard AI agent's own system prompt (see aiAgent.js)
  // for this server only — lets VIP admins give the assistant a custom
  // name/tone. It can only ever change how the assistant talks, never what
  // it's allowed to do: the actual tool/action allow-list and every
  // permission check in aiAgent.js and this file are completely unaffected
  // by this text.
  app.get('/api/vip/persona', requireGuildAccess, requireVip, (req, res) => {
    res.json(vipPersona.getPersona(req.guildId));
  });

  app.post('/api/vip/persona', requireGuildAccess, requireVip, (req, res) => {
    try {
      res.json(vipPersona.setPersona(req.guildId, (req.body || {}).instructions));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ---- VIP: ticket ratings + analytics export ----
  app.get('/api/vip/ticket-ratings', requireGuildAccess, requireVip, (req, res) => {
    res.json(tickets.getRatingStats(req.guildId));
  });

  // A simple CSV export of this server's activity/growth stats — VIP-only,
  // reuses the same numbers already shown in the free Insights tab (see
  // stats.js/activity.js), just as a downloadable file instead of on-screen.
  app.get('/api/vip/analytics/export.csv', requireGuildAccess, requireVip, (req, res) => {
    const mostActive = stats.getMostActive(req.guildId, 100);
    const channelCounts = stats.getChannelCounts(req.guildId);
    const leaderboard = xpSystem.getLeaderboard(req.guildId, 100);

    const lines = ['section,label,value'];
    for (const m of mostActive) lines.push(`most_active_member,"${(m.tag || '').replace(/"/g, '""')}",${m.count}`);
    for (const c of channelCounts) lines.push(`channel_activity_today,"${(c.channel || '').replace(/"/g, '""')}",${c.count}`);
    for (const u of leaderboard) lines.push(`xp_leaderboard,"${(u.tag || '').replace(/"/g, '""')}",${u.xp}`);

    audit(req.guildId, 'Exported VIP analytics CSV', null);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="analytics-${req.guildId}.csv"`);
    res.send(lines.join('\n'));
  });

  // Text channels of ANY guild the bot is in (not just ones the owner personally
  // manages) — needed so the owner can pick a target for an official announcement
  // regardless of their own permissions there.
  app.get('/api/admin/guilds/:guildId/channels', requireOwner, (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Server not found' });
    const channels = guild.channels.cache
      .filter((c) => c.type === ChannelType.GuildText && c.viewable)
      .map((c) => ({ id: c.id, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ channels });
  });

  // ---------- Server Preview (owner-only, read-only Discord-like browser view) ----------
  // Lets the owner browse any server the bot is in the same shape Discord
  // itself renders it (categories, channels, recent messages) without
  // needing to actually open Discord. Nothing here is hidden from that
  // server's own members or admins — it's the same owner-only admin panel
  // as everything else on this page, just a nicer way to look at servers
  // the owner isn't personally a member/admin of. Sending messages, moving
  // channels, and managing roles from this view reuse the exact same
  // guild-scoped routes every other admin already has (requireGuildAccess
  // already lets the owner act on any server the bot is in via the
  // x-guild-id header) — this section only adds the two things that don't
  // exist anywhere else yet: reading message history, and reordering channels.
  app.get('/api/admin/preview/:guildId/structure', requireOwner, (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Bot is not in that server' });

    const categories = guild.channels.cache
      .filter((c) => c.type === ChannelType.GuildCategory)
      .sort((a, b) => a.position - b.position)
      .map((c) => ({ id: c.id, name: c.name, position: c.position }));

    const channels = guild.channels.cache
      .filter((c) => c.type !== ChannelType.GuildCategory)
      .sort((a, b) => a.position - b.position)
      .map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        parentId: c.parentId,
        position: c.position,
        isText: typeof c.isTextBased === 'function' && c.isTextBased(),
      }));

    res.json({ guildName: guild.name, guildIcon: guild.iconURL({ size: 64 }), categories, channels });
  });

  // Turns raw <@id>/<@&id>/<#id> mention syntax into readable @Name/#name text
  // for display — best-effort: an ID that isn't cached (member left, role/
  // channel deleted) is left as the original raw mention rather than
  // guessed at.
  function resolveMentionsForDisplay(guild, content) {
    return (content || '')
      .replace(/<@!?(\d+)>/g, (raw, id) => {
        const member = guild.members.cache.get(id);
        return member ? `@${member.displayName}` : raw;
      })
      .replace(/<@&(\d+)>/g, (raw, id) => {
        const role = guild.roles.cache.get(id);
        return role ? `@${role.name}` : raw;
      })
      .replace(/<#(\d+)>/g, (raw, id) => {
        const channel = guild.channels.cache.get(id);
        return channel ? `#${channel.name}` : raw;
      });
  }

  // Discord's own "system message" types (pins, joins, boosts, thread
  // creation, calls, channel renames, ...) have no `content` at all — Discord
  // itself synthesizes the line you see from the message's `type`. {author}
  // is filled in with the message author's display name below.
  const SYSTEM_MESSAGE_LABELS = {
    1: '{author} added a recipient.',
    2: '{author} removed a recipient.',
    3: '{author} started a call.',
    4: '{author} changed the channel name.',
    5: '{author} changed the channel icon.',
    6: '📌 {author} pinned a message to this channel.',
    7: '👋 {author} joined the server.',
    8: '🚀 {author} just boosted the server!',
    9: '🚀 {author} just boosted the server! This server has achieved Level 1!',
    10: '🚀 {author} just boosted the server! This server has achieved Level 2!',
    11: '🚀 {author} just boosted the server! This server has achieved Level 3!',
    12: '{author} added a follower channel.',
    18: '🧵 {author} started a thread.',
    22: '{author} is enjoying the server so much they invited someone to join!',
    25: '{author} purchased a role subscription.',
    27: '🎙️ {author} started a stage.',
    28: '🎙️ {author} ended the stage.',
  };

  async function mapPreviewMessage(guild, channel, m) {
    let replyTo = null;
    if (m.reference?.messageId) {
      try {
        const original = await channel.messages.fetch(m.reference.messageId);
        replyTo = {
          authorTag: original.author.tag,
          content: resolveMentionsForDisplay(guild, original.content).slice(0, 150) || (original.embeds.length ? '(embed)' : '(no text content)'),
        };
      } catch {
        replyTo = { authorTag: null, content: null }; // original message deleted/unavailable — still note that this WAS a reply
      }
    }

    return {
      id: m.id,
      authorId: m.author.id,
      authorTag: m.author.tag,
      authorAvatar: m.author.displayAvatarURL({ size: 32 }),
      bot: m.author.bot,
      webhook: !!m.webhookId, // "APP"-style messages (custom-command webhooks, other integrations) — distinct from a real bot account
      system: m.system,
      systemText: m.system ? (SYSTEM_MESSAGE_LABELS[m.type] || `{author} triggered a system message (type ${m.type}).`).replace('{author}', m.member?.displayName || m.author.tag) : null,
      edited: !!m.editedTimestamp,
      pinned: !!m.pinned,
      replyTo,
      content: resolveMentionsForDisplay(guild, m.content),
      timestamp: m.createdAt,
      attachments: [...m.attachments.values()].map((a) => ({
        url: a.url,
        name: a.name,
        contentType: a.contentType,
        spoiler: a.spoiler,
        // Voice messages (the waveform bubble) carry these two extra fields;
        // absent on every normal attachment.
        isVoiceMessage: !!a.duration,
        duration: a.duration || null,
      })),
      embeds: m.embeds.map((e) => ({
        title: e.title || null,
        description: e.description ? resolveMentionsForDisplay(guild, e.description) : null,
        url: e.url || null,
        color: e.color != null ? `#${e.color.toString(16).padStart(6, '0')}` : null,
        author: e.author?.name || null,
        footer: e.footer?.text || null,
        image: e.image?.url || null,
        thumbnail: e.thumbnail?.url || null,
        video: e.video?.url || null,
        fields: (e.fields || []).map((f) => ({ name: f.name, value: f.value })),
      })),
      // Buttons/select menus attached under the message (ticket panels,
      // role panels, giveaways, polls, etc.) — shown for a faithful
      // preview, not wired to be clickable here.
      componentRows: (m.components || []).map((row) =>
        (row.components || []).map((c) => ({
          type: c.type, // 2 = button, 3-8 = various select menus
          label: c.label || null,
          style: c.style || null, // button style: 1 Primary, 2 Secondary, 3 Success, 4 Danger, 5 Link
          url: c.url || null,
          disabled: !!c.disabled,
          placeholder: c.placeholder || null,
          emoji: c.emoji ? (c.emoji.id ? `<:${c.emoji.name}:${c.emoji.id}>` : c.emoji.name) : null,
        }))
      ),
      stickers: [...m.stickers.values()].map((s) => ({ name: s.name, url: s.url })),
      poll: m.poll
        ? {
            question: m.poll.question?.text || '',
            answers: [...m.poll.answers.values()].map((a) => ({ text: a.text, emoji: a.emoji?.toString() || null, votes: a.voteCount ?? 0 })),
          }
        : null,
      reactions: [...m.reactions.cache.values()].map((r) => ({ emoji: r.emoji.toString(), count: r.count })),
    };
  }

  app.get('/api/admin/preview/:guildId/messages', requireOwner, async (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Bot is not in that server' });
    const channelId = req.query.channelId;
    const channelMeta = channelId && guild.channels.cache.get(channelId);
    if (!channelMeta) return res.status(400).json({ error: 'Invalid channel' });

    try {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isTextBased()) return res.status(400).json({ error: 'That channel has no messages' });
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
      // `before` (a message ID) pages further back in history — the "Load
      // older messages" button on the client passes the currently-oldest
      // loaded message's ID here.
      const fetchOptions = { limit };
      if (req.query.before) fetchOptions.before = req.query.before;
      const fetched = await channel.messages.fetch(fetchOptions);
      const ordered = [...fetched.values()].reverse(); // Discord.js returns newest-first; the UI wants oldest-first like a real chat log
      const messages = await Promise.all(ordered.map((m) => mapPreviewMessage(guild, channel, m)));
      res.json(messages);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/admin/preview/:guildId/channels/:channelId/messages/:messageId', requireOwner, async (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Bot is not in that server' });
    try {
      const channel = await client.channels.fetch(req.params.channelId);
      if (!channel?.isTextBased()) return res.status(400).json({ error: 'Invalid channel' });
      const message = await channel.messages.fetch(req.params.messageId);
      await message.delete();
      audit(guild.id, 'Deleted message (owner server preview)', `#${channel.name}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Swaps a channel's position with its immediate neighbor within the same
  // category (or top-level, if it has none) — a simple, safe "move up/down"
  // rather than freeform drag-and-drop, which would need a lot more client
  // logic for comparatively little real benefit here.
  app.post('/api/admin/preview/:guildId/channels/reorder', requireOwner, async (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Bot is not in that server' });
    const { channelId, direction } = req.body || {};
    const channel = guild.channels.cache.get(channelId);
    if (!channel) return res.status(400).json({ error: 'Invalid channel' });
    if (direction !== 'up' && direction !== 'down') return res.status(400).json({ error: 'direction must be "up" or "down"' });

    try {
      const siblings = [...guild.channels.cache
        .filter((c) => c.parentId === channel.parentId && c.type === channel.type)
        .values()]
        .sort((a, b) => a.position - b.position);
      const idx = siblings.findIndex((c) => c.id === channelId);
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= siblings.length) return res.json({ ok: true }); // already at that edge, nothing to do

      const other = siblings[swapIdx];
      await guild.channels.setPositions([
        { channel: channel.id, position: other.position },
        { channel: other.id, position: channel.position },
      ]);
      audit(guild.id, 'Reordered channel (owner server preview)', `${channel.name} moved ${direction}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/admin/announcement', requireOwner, async (req, res) => {
    const { guildId, channelId, title, message } = req.body || {};
    if (!guildId || !channelId || !title || !message) {
      return res.status(400).json({ error: 'guildId, channelId, title, and message are all required' });
    }
    if (String(title).length > 200) return res.status(400).json({ error: 'Title is too long (max 200 characters)' });
    if (String(message).length > 4000) return res.status(400).json({ error: 'Message is too long (max 4000 characters)' });

    const guild = client.guilds.cache.get(guildId);
    if (!guild) return res.status(404).json({ error: 'Server not found' });
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.type !== ChannelType.GuildText) return res.status(404).json({ error: 'Channel not found' });

    try {
      const embed = buildOfficialAnnouncementEmbed(client, { title: String(title), message: String(message) });
      await channel.send({ embeds: [embed] });
      audit(guildId, 'Sent official Emerald announcement', `#${channel.name}: ${title}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to send announcement' });
    }
  });

  // Picks where a broadcast lands on one server, with no per-guild input —
  // this only runs for /api/admin/broadcast, which by design has no per-guild
  // channel selection (that's the whole point of "send to every server at
  // once"). Priority: a channel that looks like it's meant for announcements,
  // then one that looks like the server's general chat, then whichever text
  // channel has seen the most activity today, then just the first available
  // text channel — always finds somewhere to land rather than skipping a
  // server outright.
  function pickBroadcastChannel(guild) {
    const textChannels = [...guild.channels.cache.values()].filter(
      (c) => c.type === ChannelType.GuildText && c.viewable && c.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.SendMessages)
    );
    if (textChannels.length === 0) return null;

    const byName = (re) => textChannels.find((c) => re.test(c.name));
    const announcements = byName(/announc|ank[uü]ndig|annonce/i);
    if (announcements) return announcements;

    const general = byName(/^general$|general-chat|allgemein|g[eé]n[eé]ral/i);
    if (general) return general;

    const counts = stats.getChannelCounts(guild.id); // [{channel: name, count}], most active first
    for (const { channel: name } of counts) {
      const match = textChannels.find((c) => c.name === name);
      if (match) return match;
    }

    return textChannels[0];
  }

  app.post('/api/admin/broadcast', requireOwner, async (req, res) => {
    const { title, message } = req.body || {};
    if (!title || !message) return res.status(400).json({ error: 'title and message are required' });
    if (String(title).length > 200) return res.status(400).json({ error: 'Title is too long (max 200 characters)' });
    if (String(message).length > 4000) return res.status(400).json({ error: 'Message is too long (max 4000 characters)' });

    const embed = buildOfficialAnnouncementEmbed(client, { title: String(title), message: String(message) });
    const results = [];

    for (const guild of client.guilds.cache.values()) {
      const channel = pickBroadcastChannel(guild);
      if (!channel) {
        results.push({ guildId: guild.id, guildName: guild.name, ok: false, error: 'No usable text channel' });
        continue;
      }
      try {
        await channel.send({ embeds: [embed] });
        audit(guild.id, 'Sent official Emerald broadcast', `#${channel.name}: ${title}`);
        results.push({ guildId: guild.id, guildName: guild.name, ok: true, channelName: channel.name });
      } catch (err) {
        results.push({ guildId: guild.id, guildName: guild.name, ok: false, error: err.message || 'Failed to send' });
      }
    }

    audit('_global', 'Sent official Emerald broadcast to all servers', `${results.filter((r) => r.ok).length}/${results.length} succeeded — ${title}`);
    res.json({ results });
  });

  app.get('/api/invite-url', requireAuth, (req, res) => {
    const guildId = req.query.guildId;
    const params = new URLSearchParams({
      client_id: clientId,
      scope: 'bot',
      permissions: '8', // Administrator — simplest default, matches the !invite command
    });
    if (guildId) params.set('guild_id', guildId);
    res.json({ url: `https://discord.com/oauth2/authorize?${params.toString()}` });
  });

  // ---------- Overview ----------

  app.get('/api/status', requireGuildAccess, (req, res) => {
    res.json({
      botTag: client.user?.tag || null,
      botAvatar: client.user?.displayAvatarURL({ size: 128 }) || null,
      botPing: Math.round(client.ws.ping),
      botUptimeMs: Date.now() - startedAt,
      guildName: req.guild.name,
      memberCount: req.guild.memberCount,
    });
  });

  app.get('/api/guild-info', requireGuildAccess, (req, res) => {
    const guild = req.guild;
    res.json({
      name: guild.name,
      icon: guild.iconURL({ size: 128 }) || null,
      memberCount: guild.memberCount,
      boostTier: guild.premiumTier,
      boostCount: guild.premiumSubscriptionCount || 0,
      createdAt: guild.createdAt,
      channelCount: guild.channels.cache.size,
      roleCount: guild.roles.cache.size,
    });
  });

  // Per-server display name only — Discord's own Change Nickname mechanism.
  // The bot's real username and avatar are unaffected, and this has no
  // effect on any other server the bot is in. Discord doesn't currently let
  // bots set a per-server profile picture at all (user accounts only), so
  // there's no equivalent avatar route here — see setNickname's own error
  // handling below for the one real failure mode (bot's own role too low).
  app.get('/api/bot-nickname', requireGuildAccess, (req, res) => {
    res.json({ nickname: req.guild.members.me?.nickname || null });
  });

  app.post('/api/bot-nickname', requireGuildAccess, async (req, res) => {
    const { nickname } = req.body || {};
    const clean = nickname == null ? null : String(nickname).trim().slice(0, 32) || null;
    try {
      await req.guild.members.me.setNickname(clean);
      audit(req.guildId, 'Changed bot nickname', clean || '(reset to default)');
      res.json({ nickname: clean });
    } catch (err) {
      res.status(400).json({ error: `Could not change nickname — the bot needs "Change Nickname" permission on this server. (${err.message})` });
    }
  });

  app.get('/api/channels', requireGuildAccess, (req, res) => {
    const channels = req.guild.channels.cache
      .filter((c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement)
      .map((c) => ({ id: c.id, name: c.name, parent: c.parent?.name || null }))
      .sort((a, b) => (a.parent || '').localeCompare(b.parent || ''));
    res.json(channels);
  });

  app.get('/api/voice-channels', requireGuildAccess, (req, res) => {
    const channels = req.guild.channels.cache
      .filter((c) => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice)
      .map((c) => ({ id: c.id, name: c.name, parent: c.parent?.name || null }))
      .sort((a, b) => (a.parent || '').localeCompare(b.parent || ''));
    res.json(channels);
  });

  app.get('/api/categories', requireGuildAccess, (req, res) => {
    // Every category is listed regardless of whether it has any channels in it
    // yet — a brand-new, empty category is a completely valid destination for
    // a ticket panel or a channel about to be created.
    const categories = req.guild.channels.cache
      .filter((c) => c.type === ChannelType.GuildCategory)
      .map((c) => ({ id: c.id, name: c.name, channelCount: c.children?.cache.size ?? 0 }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json(categories);
  });

  app.post('/api/categories', requireGuildAccess, async (req, res) => {
    const { name } = req.body || {};
    if (!name || !name.trim()) return res.status(400).json({ error: 'name is required' });
    try {
      const category = await req.guild.channels.create({ name: name.trim(), type: ChannelType.GuildCategory });
      audit(req.guildId, 'Created category', category.name);
      res.json({ id: category.id, name: category.name, channelCount: 0 });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/channels', requireGuildAccess, async (req, res) => {
    const { name, categoryId, type } = req.body || {};
    if (!name || !name.trim()) return res.status(400).json({ error: 'name is required' });
    if (categoryId && !req.guild.channels.cache.has(categoryId)) return res.status(400).json({ error: 'That category is not in this server' });
    try {
      const channel = await req.guild.channels.create({
        name: name.trim(),
        type: type === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText,
        parent: categoryId || undefined,
      });
      audit(req.guildId, 'Created channel', `#${channel.name}`);
      res.json({ id: channel.id, name: channel.name, parent: channel.parent?.name || null });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Builds out an entire category/channel structure in one request — the AI
  // agent's setup_full_server tool designs the plan, this just executes it.
  // Server-side 48h cooldown per guild (not just a UI nicety) so a chatty
  // conversation can't accidentally re-run this and pile up duplicate
  // categories/channels; also hard-caps counts so a runaway/malicious plan
  // can't spam a server anywhere near Discord's own 500-channel limit.
  const SERVER_SETUP_COOLDOWN_MS = 48 * 60 * 60 * 1000;
  const SERVER_SETUP_MAX_CATEGORIES = 10;
  const SERVER_SETUP_MAX_CHANNELS_PER_CATEGORY = 15;

  app.post('/api/server-setup', requireGuildAccess, async (req, res) => {
    const { categories } = req.body || {};
    if (!Array.isArray(categories) || categories.length === 0) {
      return res.status(400).json({ error: 'Provide at least one category with channels.' });
    }

    const config = guildConfig.getConfig(req.guildId);
    if (config.lastFullSetupAt && Date.now() - config.lastFullSetupAt < SERVER_SETUP_COOLDOWN_MS) {
      const hoursLeft = Math.ceil((SERVER_SETUP_COOLDOWN_MS - (Date.now() - config.lastFullSetupAt)) / (60 * 60 * 1000));
      return res.status(429).json({ error: `A full server setup already ran recently — try again in about ${hoursLeft}h.` });
    }

    const clean = categories
      .slice(0, SERVER_SETUP_MAX_CATEGORIES)
      .map((c) => ({
        name: String(c?.name || '').trim().slice(0, 90),
        channels: Array.isArray(c?.channels)
          ? c.channels
              .slice(0, SERVER_SETUP_MAX_CHANNELS_PER_CATEGORY)
              .map((ch) => ({ name: String(ch?.name || '').trim().slice(0, 90), type: ch?.type === 'voice' ? 'voice' : 'text', topic: ch?.topic ? String(ch.topic).slice(0, 1024) : null }))
              .filter((ch) => ch.name)
          : [],
      }))
      .filter((c) => c.name && c.channels.length > 0);

    if (clean.length === 0) return res.status(400).json({ error: 'No valid categories with channels were provided.' });

    // The cooldown is set BEFORE creating anything — a failure partway
    // through still leaves a real, visible partial structure behind, so it
    // shouldn't be immediately retryable into a duplicate mess either.
    guildConfig.updateConfig(req.guildId, { lastFullSetupAt: Date.now() });

    const created = { categories: 0, channels: 0 };
    // Every created channel's id/name/type/category goes back in the
    // response — the AI agent uses this to immediately follow up and wire
    // the new channels into the bot's own settings (mod-log, counting,
    // announcements, etc.) via update_guild_config and friends, instead of
    // this tool only ever building empty Discord structure with none of the
    // bot's own features actually pointed at it.
    const createdChannels = [];
    try {
      for (const cat of clean) {
        const category = await req.guild.channels.create({ name: cat.name, type: ChannelType.GuildCategory });
        created.categories++;
        for (const ch of cat.channels) {
          const opts = { name: ch.name, type: ch.type === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText, parent: category.id };
          if (opts.type === ChannelType.GuildText && ch.topic) opts.topic = ch.topic;
          const channel = await req.guild.channels.create(opts);
          created.channels++;
          createdChannels.push({ id: channel.id, name: channel.name, type: ch.type, categoryName: cat.name });
        }
      }
      audit(req.guildId, 'Full server setup (AI)', `${created.categories} categories, ${created.channels} channels`);
      res.json({ ok: true, ...created, createdChannels });
    } catch (err) {
      audit(req.guildId, 'Full server setup (AI) — partial failure', `${created.categories} categories, ${created.channels} channels before erroring`);
      res.status(500).json({ error: err.message, ...created, createdChannels });
    }
  });

  app.get('/api/activity', requireGuildAccess, (req, res) => {
    res.json(getEvents(req.guildId));
  });

  app.get('/api/audit', requireGuildAccess, (req, res) => {
    res.json(auditLog.getEntries(req.guildId));
  });

  // ---------- Messaging ----------

  app.post('/api/send', requireGuildAccess, async (req, res) => {
    const { channelId, message, title, color, imageUrl } = req.body || {};
    if (!channelId || !message) return res.status(400).json({ error: 'channelId and message are required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });

    try {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased()) return res.status(400).json({ error: 'Not a text channel' });

      // No specific member triggers this (an admin wrote it, not a member's
      // message), so only server/channel/date/time placeholders resolve —
      // user-specific ones like {user} are left untouched in the text. See
      // placeholders.js.
      const filledMessage = fillPlaceholders(message, { channel });
      const filledTitle = title ? fillPlaceholders(title, { channel }) : title;

      // §color and "label"(url) are each other's mirror image — one only
      // renders in plain content, the other only inside an embed. See
      // textFormatting.js.
      if (filledTitle || imageUrl) {
        const embed = new EmbedBuilder()
          .setDescription(applyLinkMasking(stripColorCodes(filledMessage)))
          .setColor(color ? parseInt(color.replace('#', ''), 16) : 0x3fe8d6)
          .setFooter(brandFooter(client, req.guildId))
          .setTimestamp();
        if (filledTitle) embed.setTitle(applyLinkMasking(stripColorCodes(filledTitle)));
        if (imageUrl) embed.setImage(imageUrl);
        await channel.send({ embeds: [embed] });
      } else {
        await channel.send({ content: applyColorCodes(filledMessage) });
      }

      audit(req.guildId, 'Sent message', `#${channel.name}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/announce-template', requireGuildAccess, async (req, res) => {
    const { type } = req.body || {};
    const template = ANNOUNCEMENT_TEMPLATES[type];
    if (!template) return res.status(400).json({ error: 'Unknown template' });
    const announcementsChannelId = guildConfig.getConfig(req.guildId).announcementsChannelId;
    if (!announcementsChannelId) return res.status(400).json({ error: 'No announcements channel set for this server (see the Server tab)' });

    try {
      const channel = await client.channels.fetch(announcementsChannelId);
      const title = template.titleEmojiKey ? `${getEmoji(req.guildId, template.titleEmojiKey, client)} ${template.titleText}` : template.title;
    const embed = new EmbedBuilder().setTitle(title).setDescription(template.description).setColor(template.color).setFooter(brandFooter(client, req.guildId)).setTimestamp();
      await channel.send({ content: '@everyone', embeds: [embed], allowedMentions: { parse: ['everyone'] } });
      audit(req.guildId, 'Sent announcement template', type);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/poll', requireGuildAccess, async (req, res) => {
    const { channelId, question, options } = req.body || {};
    if (!channelId || !question || !Array.isArray(options) || options.length < 2) {
      return res.status(400).json({ error: 'channelId, question, and at least 2 options are required' });
    }
    if (options.length > 10) return res.status(400).json({ error: 'Max 10 options' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });

    try {
      const channel = await client.channels.fetch(channelId);
      const description = options.map((opt, i) => `${NUMBER_EMOJI[i]} ${opt}`).join('\n\n');
      const embed = new EmbedBuilder().setTitle(`📊 ${question}`).setDescription(description).setColor(0x3fe8d6).setFooter(brandFooter(client, req.guildId)).setTimestamp();
      const msg = await channel.send({ embeds: [embed] });
      for (let i = 0; i < options.length; i++) await msg.react(NUMBER_EMOJI[i]);
      audit(req.guildId, 'Created poll', `"${question}" in #${channel.name}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/dm', requireGuildAccess, async (req, res) => {
    const { userId, message } = req.body || {};
    if (!userId || !message) return res.status(400).json({ error: 'userId and message are required' });
    // Only lets you DM someone who is actually a member of the server you manage —
    // otherwise this endpoint would let any dashboard user message an arbitrary
    // Discord user through the bot.
    try {
      const member = await req.guild.members.fetch(userId);
      await member.send(message);
      audit(req.guildId, 'Sent DM', member.user.tag);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: `Could not DM this member (${err.message})` });
    }
  });

  // ---------- Members & Moderation ----------

  app.get('/api/members', requireGuildAccess, async (req, res) => {
    const search = (req.query.search || '').toString().trim();
    try {
      const members = search
        ? await req.guild.members.fetch({ query: search, limit: 20 })
        : await req.guild.members.fetch({ limit: 25 });
      const list = [...members.values()].map((m) => ({
        id: m.id,
        tag: m.user.tag,
        avatar: m.user.displayAvatarURL({ size: 64 }),
        bot: m.user.bot,
        joinedAt: m.joinedAt,
        roles: m.roles.cache.filter((r) => r.id !== req.guild.id).map((r) => ({ id: r.id, name: r.name, color: r.hexColor })),
      }));
      res.json(list);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/moderation/kick', requireGuildAccess, async (req, res) => {
    const { userId, reason } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId is required' });
    try {
      const member = await req.guild.members.fetch(userId);
      const tag = member.user.tag;
      await member.kick(reason || 'No reason given');
      audit(req.guildId, 'Kicked member', `${tag} (${reason || 'no reason'})`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/moderation/ban', requireGuildAccess, async (req, res) => {
    const { userId, reason, deleteMessageDays } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId is required' });
    try {
      const user = await client.users.fetch(userId);
      const appealButton = appeals.maybeCreateAppealInvite(req.guild, user, reason);
      // Sent before the ban, not after — once banned, the bot and this user
      // very likely no longer share a server, and Discord won't reliably
      // deliver a DM at that point.
      await sendModerationDm(client, user, req.guild, { action: 'ban', reason, moderatorTag: req.session.username, appealButton });
      await req.guild.members.ban(userId, {
        reason: reason || 'No reason given',
        deleteMessageSeconds: (parseInt(deleteMessageDays, 10) || 0) * 86400,
      });
      audit(req.guildId, 'Banned member', `${user.tag} (${reason || 'no reason'})`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/moderation/unban', requireGuildAccess, async (req, res) => {
    const { userId } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId is required' });
    try {
      await req.guild.bans.remove(userId, 'Unbanned via dashboard');
      audit(req.guildId, 'Unbanned user', userId);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/moderation/bans', requireGuildAccess, async (req, res) => {
    try {
      const bans = await req.guild.bans.fetch();
      const list = [...bans.values()].map((b) => ({ id: b.user.id, tag: b.user.tag, avatar: b.user.displayAvatarURL({ size: 64 }), reason: b.reason || null }));
      res.json(list);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/moderation/timeout', requireGuildAccess, async (req, res) => {
    const { userId, minutes, reason } = req.body || {};
    if (!userId || !minutes) return res.status(400).json({ error: 'userId and minutes are required' });
    try {
      const member = await req.guild.members.fetch(userId);
      await member.timeout(parseInt(minutes, 10) * 60 * 1000, reason || 'No reason given');
      await sendModerationDm(client, member, req.guild, { action: 'timeout', reason, moderatorTag: req.session.username, durationText: `${minutes} minutes` });
      audit(req.guildId, 'Timed out member', `${member.user.tag} for ${minutes}m (${reason || 'no reason'})`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/roles', requireGuildAccess, (req, res) => {
    const roles = req.guild.roles.cache
      .filter((r) => r.id !== req.guild.id)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.hexColor === '#000000' ? '#99aab5' : r.hexColor, memberCount: r.members.size, position: r.position }));
    res.json(roles);
  });

  app.post('/api/roles/add', requireGuildAccess, async (req, res) => {
    const { userId, roleId } = req.body || {};
    if (!userId || !roleId) return res.status(400).json({ error: 'userId and roleId are required' });
    if (!req.guild.roles.cache.has(roleId)) return res.status(400).json({ error: 'That role is not in this server' });
    try {
      const member = await req.guild.members.fetch(userId);
      const role = req.guild.roles.cache.get(roleId);
      await member.roles.add(roleId);
      audit(req.guildId, 'Added role', `${role?.name || roleId} → ${member.user.tag}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/roles/remove', requireGuildAccess, async (req, res) => {
    const { userId, roleId } = req.body || {};
    if (!userId || !roleId) return res.status(400).json({ error: 'userId and roleId are required' });
    try {
      const member = await req.guild.members.fetch(userId);
      const role = req.guild.roles.cache.get(roleId);
      await member.roles.remove(roleId);
      audit(req.guildId, 'Removed role', `${role?.name || roleId} ← ${member.user.tag}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/purge', requireGuildAccess, async (req, res) => {
    const { channelId, amount } = req.body || {};
    const count = Math.min(Math.max(parseInt(amount, 10) || 0, 1), 100);
    if (!channelId) return res.status(400).json({ error: 'channelId is required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    try {
      const channel = await client.channels.fetch(channelId);
      const deleted = await channel.bulkDelete(count, true);
      audit(req.guildId, 'Purged messages', `${deleted.size} in #${channel.name}`);
      res.json({ ok: true, deleted: deleted.size });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/slowmode', requireGuildAccess, async (req, res) => {
    const { channelId, seconds } = req.body || {};
    if (!channelId) return res.status(400).json({ error: 'channelId is required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    try {
      const channel = await client.channels.fetch(channelId);
      await channel.setRateLimitPerUser(parseInt(seconds, 10) || 0);
      audit(req.guildId, 'Set slowmode', `${seconds || 0}s in #${channel.name}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- Counting game ----------

  app.get('/api/counting/state', requireGuildAccess, (req, res) => {
    res.json(getCountingState(req.guildId));
  });

  app.post('/api/counting/reset', requireGuildAccess, (req, res) => {
    const state = resetCountingState(req.guildId);
    audit(req.guildId, 'Reset counting game', 'back to 1');
    res.json(state);
  });

  // ---------- Warnings ----------

  app.get('/api/warnings', requireGuildAccess, (req, res) => {
    res.json(warnings.getAllWarned(req.guildId));
  });

  app.get('/api/warnings/:userId', requireGuildAccess, (req, res) => {
    res.json(warnings.getWarnings(req.guildId, req.params.userId));
  });

  app.post('/api/warnings', requireGuildAccess, async (req, res) => {
    const { userId, reason } = req.body || {};
    if (!userId || !reason) return res.status(400).json({ error: 'userId and reason are required' });
    try {
      const member = await req.guild.members.fetch(userId);
      const result = await warnings.addWarning(client, req.guild, userId, reason, req.session.username);
      audit(req.guildId, 'Warned member', `${member.user.tag} (${reason})${result.autoTimedOut ? ' — auto-timed out' : ''}`);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/warnings/:userId', requireGuildAccess, (req, res) => {
    warnings.clearWarnings(req.guildId, req.params.userId);
    audit(req.guildId, 'Cleared warnings', req.params.userId);
    res.json({ ok: true });
  });

  // ---------- Leveling ----------

  app.get('/api/leaderboard', requireGuildAccess, (req, res) => {
    res.json(xpSystem.getLeaderboard(req.guildId, 15));
  });

  // ---------- Sticky messages ----------

  app.get('/api/sticky', requireGuildAccess, (req, res) => {
    res.json(stickyMessages.listStickies().filter((s) => req.guild.channels.cache.has(s.channelId)));
  });

  app.post('/api/sticky', requireGuildAccess, async (req, res) => {
    const { channelId, text } = req.body || {};
    if (!channelId || !text) return res.status(400).json({ error: 'channelId and text are required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    try {
      await stickyMessages.setSticky(client, channelId, text);
      audit(req.guildId, 'Set sticky message', `#${channelId}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/sticky/:channelId', requireGuildAccess, async (req, res) => {
    if (!req.guild.channels.cache.has(req.params.channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    try {
      await stickyMessages.removeSticky(client, req.params.channelId);
      audit(req.guildId, 'Removed sticky message', `#${req.params.channelId}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- Auto-responses ----------

  app.get('/api/autoresponses', requireGuildAccess, (req, res) => {
    res.json(autoResponses.listResponses(req.guildId));
  });

  app.post('/api/autoresponses', requireGuildAccess, (req, res) => {
    const { trigger, reply } = req.body || {};
    if (!trigger || !reply) return res.status(400).json({ error: 'trigger and reply are required' });
    const entry = autoResponses.addResponse(req.guildId, trigger, reply);
    audit(req.guildId, 'Added auto-response', trigger);
    res.json(entry);
  });

  app.delete('/api/autoresponses/:id', requireGuildAccess, (req, res) => {
    autoResponses.removeResponse(req.guildId, req.params.id);
    audit(req.guildId, 'Removed auto-response', req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/autoresponses/preset-rules', requireGuildAccess, (req, res) => {
    const entry = autoResponses.addResponse(req.guildId, 'rules', 'Check out our rules in the rules channel! 📜');
    audit(req.guildId, 'Added preset auto-response', 'rules');
    res.json(entry);
  });

  // ---------- Giveaways ----------

  app.get('/api/giveaways', requireGuildAccess, (req, res) => {
    res.json(giveaways.listGiveaways().filter((g) => req.guild.channels.cache.has(g.channelId)));
  });

  app.post('/api/giveaways', requireGuildAccess, async (req, res) => {
    const { channelId, prize, durationMinutes, winnerCount } = req.body || {};
    if (!channelId || !prize || !durationMinutes || !winnerCount) {
      return res.status(400).json({ error: 'channelId, prize, durationMinutes, and winnerCount are required' });
    }
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    try {
      const messageId = await giveaways.createGiveaway(channelId, prize, parseInt(durationMinutes, 10), parseInt(winnerCount, 10));
      audit(req.guildId, 'Started giveaway', prize);
      res.json({ ok: true, messageId });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/giveaways/:messageId/end', requireGuildAccess, async (req, res) => {
    // giveaways.js stores everything in one flat messageId-keyed map, not
    // scoped by guild — without this check, any server's admin could end
    // any OTHER server's giveaway just by knowing/guessing its message ID.
    const giveaway = giveaways.listGiveaways().find((g) => g.messageId === req.params.messageId);
    if (giveaway && !req.guild.channels.cache.has(giveaway.channelId)) {
      return res.status(404).json({ error: 'Giveaway not found' });
    }
    try {
      await giveaways.endGiveawayNow(req.params.messageId);
      audit(req.guildId, 'Ended giveaway early', req.params.messageId);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- Reminders ----------

  app.get('/api/reminders', requireGuildAccess, (req, res) => {
    res.json(reminders.listReminders().filter((r) => req.guild.channels.cache.has(r.channelId)));
  });

  app.post('/api/reminders', requireGuildAccess, (req, res) => {
    const { channelId, message, sendAt, repeat } = req.body || {};
    if (!channelId || !message || !sendAt) return res.status(400).json({ error: 'channelId, message, and sendAt are required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    const entry = reminders.createReminder(channelId, message, sendAt, repeat || 'none');
    audit(req.guildId, 'Scheduled reminder', message);
    res.json(entry);
  });

  app.delete('/api/reminders/:id', requireGuildAccess, (req, res) => {
    // Same as giveaways above: reminders.js is one flat array shared by every
    // server, not keyed by guild — check the target reminder's channel is
    // actually in this guild before letting the cancel through.
    const reminder = reminders.listReminders().find((r) => r.id === req.params.id);
    if (reminder && !req.guild.channels.cache.has(reminder.channelId)) {
      return res.status(404).json({ error: 'Reminder not found' });
    }
    reminders.cancelReminder(req.params.id);
    audit(req.guildId, 'Cancelled reminder', req.params.id);
    res.json({ ok: true });
  });

  // ---------- Auto-moderation ----------

  app.get('/api/automod', requireGuildAccess, (req, res) => {
    res.json(automod.getConfig(req.guildId));
  });

  const PUNISHMENTS = ['delete', 'warn', 'timeout', 'kick', 'ban'];
  const MAX_LIST_ITEMS = 100; // bannedWords / linkBlacklist / attachmentBlocklist — generous but bounded

  app.post('/api/automod', requireGuildAccess, (req, res) => {
    const patch = req.body || {};

    if (patch.defaultPunishment !== undefined && !PUNISHMENTS.includes(patch.defaultPunishment)) {
      return res.status(400).json({ error: `defaultPunishment must be one of: ${PUNISHMENTS.join(', ')}` });
    }
    for (const key of ['bannedWords', 'linkBlacklist', 'attachmentBlocklist']) {
      if (patch[key] !== undefined && (!Array.isArray(patch[key]) || patch[key].length > MAX_LIST_ITEMS)) {
        return res.status(400).json({ error: `${key} must be a list of at most ${MAX_LIST_ITEMS} items` });
      }
    }
    for (const key of ['ignoreRoleIds']) {
      if (patch[key] !== undefined) {
        if (!Array.isArray(patch[key]) || patch[key].some((id) => !req.guild.roles.cache.has(id))) {
          return res.status(400).json({ error: 'ignoreRoleIds must only contain roles in this server' });
        }
      }
    }
    if (patch.ignoreChannelIds !== undefined) {
      if (!Array.isArray(patch.ignoreChannelIds) || patch.ignoreChannelIds.some((id) => !req.guild.channels.cache.has(id))) {
        return res.status(400).json({ error: 'ignoreChannelIds must only contain channels in this server' });
      }
    }

    const config = automod.updateConfig(req.guildId, patch);
    audit(req.guildId, 'Updated auto-mod settings', Object.keys(patch).join(', '));
    res.json(config);
  });

  // ---------- AI Automod (Groq-powered) ----------
  // The API key never leaves this server — the dashboard only ever sees
  // `configured: true/false` (whether GROQ_API_KEY is set on this
  // deployment), never the key itself.
  const AI_AUTOMOD_STRICTNESS = ['lenient', 'moderate', 'strict'];
  const AI_AUTOMOD_PROMPT_MAX = 2000;

  app.get('/api/ai-automod', requireGuildAccess, (req, res) => {
    res.json({ ...aiAutomod.getConfig(req.guildId), configured: aiAutomod.isConfigured() });
  });

  app.post('/api/ai-automod', requireGuildAccess, (req, res) => {
    const patch = req.body || {};
    if (patch.strictness !== undefined && !AI_AUTOMOD_STRICTNESS.includes(patch.strictness)) {
      return res.status(400).json({ error: `strictness must be one of: ${AI_AUTOMOD_STRICTNESS.join(', ')}` });
    }
    if (patch.systemPrompt !== undefined && String(patch.systemPrompt).length > AI_AUTOMOD_PROMPT_MAX) {
      return res.status(400).json({ error: `System prompt is too long (max ${AI_AUTOMOD_PROMPT_MAX} characters)` });
    }
    if (patch.enabled && !aiAutomod.isConfigured()) {
      return res.status(400).json({ error: 'AI automod is not configured on this bot yet (missing API key) — ask the bot owner to set it up.' });
    }
    const config = aiAutomod.updateConfig(req.guildId, patch);
    audit(req.guildId, 'Updated AI automod settings', Object.keys(patch).join(', '));
    res.json({ ...config, configured: aiAutomod.isConfigured() });
  });

  // ---------- Anti-raid / lockdown ----------

  app.post('/api/lockdown', requireGuildAccess, async (req, res) => {
    const { locked } = req.body || {};
    try {
      const count = await antiRaid.setLockdown(req.guildId, !!locked);
      audit(req.guildId, locked ? 'Enabled server lockdown' : 'Lifted server lockdown', `${count} channels`);
      res.json({ ok: true, channelsAffected: count });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- Fun commands ----------

  app.post('/api/fun/:type', requireGuildAccess, async (req, res) => {
    const { channelId, targetUserId } = req.body || {};
    if (!channelId) return res.status(400).json({ error: 'channelId is required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });

    try {
      const channel = await client.channels.fetch(channelId);
      let text;
      switch (req.params.type) {
        case 'dice': text = `🎲 Rolled a **${funCommands.rollDice(6)}**!`; break;
        case 'coinflip': text = `🪙 **${funCommands.coinFlip()}**!`; break;
        case 'quote': text = `💬 ${funCommands.randomQuote()}`; break;
        case 'trivia': { const t = funCommands.randomTrivia(); text = `🧠 **Trivia:** ${t.q}\n||${t.a}||`; break; }
        case 'wyr': text = `🤔 ${funCommands.randomWouldYouRather()}`; break;
        case 'compliment':
          text = targetUserId ? `💖 <@${targetUserId}> ${funCommands.randomCompliment()}` : `💖 Someone in this server ${funCommands.randomCompliment()}`;
          break;
        default: return res.status(400).json({ error: 'Unknown fun command type' });
      }
      await channel.send({ content: text, allowedMentions: { parse: ['users'] } });
      audit(req.guildId, 'Posted fun content', req.params.type);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- Reaction roles ----------

  app.get('/api/reaction-roles', requireGuildAccess, (req, res) => {
    res.json(reactionRoles.listReactionRoles().filter((r) => req.guild.channels.cache.has(r.channelId)));
  });

  app.post('/api/reaction-roles', requireGuildAccess, async (req, res) => {
    const { channelId, text, emoji, roleId } = req.body || {};
    if (!channelId || !text || !emoji || !roleId) return res.status(400).json({ error: 'channelId, text, emoji, and roleId are required' });
    if (!req.guild.channels.cache.has(channelId) || !req.guild.roles.cache.has(roleId)) {
      return res.status(400).json({ error: 'That channel or role is not in this server' });
    }
    try {
      const messageId = await reactionRoles.createReactionRole(channelId, text, emoji, roleId);
      audit(req.guildId, 'Created reaction role', `${emoji} in #${channelId}`);
      res.json({ ok: true, messageId });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/reaction-roles/:messageId', requireGuildAccess, (req, res) => {
    // Same pattern again: reactionRoles.js keeps one flat array for every
    // server. Without this check, any server's admin could remove any OTHER
    // server's reaction-role mapping just by knowing/guessing its message ID.
    const mapping = reactionRoles.listReactionRoles().find((m) => m.messageId === req.params.messageId);
    if (mapping && !req.guild.channels.cache.has(mapping.channelId)) {
      return res.status(404).json({ error: 'Reaction role not found' });
    }
    reactionRoles.removeReactionRole(req.params.messageId);
    audit(req.guildId, 'Removed reaction role', req.params.messageId);
    res.json({ ok: true });
  });

  // ---------- Stats ----------

  app.get('/api/stats/channels', requireGuildAccess, (req, res) => {
    res.json(stats.getChannelCounts(req.guildId));
  });

  app.get('/api/stats/growth', requireGuildAccess, (req, res) => {
    res.json(stats.getMemberHistory(req.guildId));
  });

  app.get('/api/stats/most-active', requireGuildAccess, (req, res) => {
    res.json(stats.getMostActive(req.guildId, 10));
  });

  app.get('/api/stats/summary', requireGuildAccess, (req, res) => {
    res.json({
      newMembersThisWeek: stats.getNewMembersThisWeek(req.guild),
      dashboardActionsTotal: auditLog.getEntries(req.guildId).length,
    });
  });

  // ---------- Verification gate ----------

  app.get('/api/verification', requireGuildAccess, (req, res) => {
    res.json({ enabled: verificationGate.isEnabled(req.guildId) });
  });

  app.post('/api/verification', requireGuildAccess, (req, res) => {
    const { enabled } = req.body || {};
    verificationGate.setEnabled(req.guildId, !!enabled);
    audit(req.guildId, 'Toggled verification gate', enabled ? 'enabled' : 'disabled');
    res.json({ enabled: !!enabled });
  });

  app.post('/api/verification/post', requireGuildAccess, async (req, res) => {
    const { channelId } = req.body || {};
    if (!channelId) return res.status(400).json({ error: 'channelId is required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    try {
      await verificationGate.postVerificationMessage(client, channelId);
      audit(req.guildId, 'Posted verification message', `#${channelId}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- Bulk role assign & member export ----------

  app.post('/api/members/bulk-role', requireGuildAccess, async (req, res) => {
    const { roleId, filter } = req.body || {};
    if (!roleId) return res.status(400).json({ error: 'roleId is required' });
    if (!req.guild.roles.cache.has(roleId)) return res.status(400).json({ error: 'That role is not in this server' });
    try {
      const members = await req.guild.members.fetch();
      const targets = members.filter((m) => (filter === 'bots' ? m.user.bot : filter === 'humans' ? !m.user.bot : true));
      let count = 0;
      for (const member of targets.values()) {
        try { await member.roles.add(roleId); count += 1; } catch { /* hierarchy or perms, skip */ }
      }
      audit(req.guildId, 'Bulk role assign', `role ${roleId} to ${count} members (${filter || 'all'})`);
      res.json({ ok: true, count });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/members/export', requireGuildAccess, async (req, res) => {
    try {
      const members = await req.guild.members.fetch();
      const list = [...members.values()].map((m) => ({
        id: m.id,
        tag: m.user.tag,
        joinedAt: m.joinedAt,
        roles: m.roles.cache.filter((r) => r.id !== req.guild.id).map((r) => r.name),
      }));
      audit(req.guildId, 'Exported member list', `${list.length} members`);
      res.json(list);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- Custom commands ----------

  app.get('/api/commands/config', requireGuildAccess, (req, res) => {
    res.json(commandConfig.getState(req.guildId));
  });

  app.post('/api/commands/prefix', requireGuildAccess, (req, res) => {
    const { prefix, secondaryPrefix } = req.body || {};
    if (!prefix || prefix.length > 3) return res.status(400).json({ error: 'Prefix must be 1-3 characters' });
    // secondaryPrefix is optional — empty/null/undefined clears it (single-prefix mode).
    const cleanSecondary = secondaryPrefix ? String(secondaryPrefix).trim() : '';
    if (cleanSecondary && cleanSecondary.length > 3) {
      return res.status(400).json({ error: 'Secondary prefix must be 1-3 characters' });
    }
    if (cleanSecondary && cleanSecondary === prefix) {
      return res.status(400).json({ error: 'Secondary prefix must be different from the primary prefix' });
    }
    commandConfig.setPrefix(req.guildId, prefix);
    commandConfig.setSecondaryPrefix(req.guildId, cleanSecondary || null);
    audit(req.guildId, 'Changed command prefix', cleanSecondary ? `${prefix}, ${cleanSecondary}` : prefix);
    res.json({ ok: true, prefix, secondaryPrefix: cleanSecondary || null });
  });

  app.get('/api/commands', requireGuildAccess, (req, res) => {
    const state = commandConfig.getState(req.guildId);
    // Music commands don't use the fixed Discord `permission` bit at all —
    // they're gated per-role from the dashboard's own Music tab (see
    // music.js), so `permission: null` here would otherwise misleadingly
    // read as "everyone" even for e.g. !stop, which defaults to admin-only.
    const musicDef = req.guildId ? Object.fromEntries(music.MUSIC_COMMANDS.map((c) => [c.label.replace(/^!/, ''), c])) : {};
    const list = commandList.map((c) => ({
      name: c.name,
      aliases: c.aliases,
      category: c.category,
      usage: c.usage,
      description: c.description,
      permission: c.category === 'Music'
        ? (c.name === 'voteskip'
          ? 'everyone in the voice channel (not role-gated — see the Music tab)'
          : `per-role permission set in the Music tab (default: ${musicDef[c.name] && musicDef[c.name].defaultOpen ? 'everyone' : 'Administrators'})`)
        : permissionLabel(c.permission),
      disabled: state.disabled.includes(c.name),
    }));
    res.json({ prefix: state.prefix, secondaryPrefix: state.secondaryPrefix || null, commands: list });
  });

  app.post('/api/commands/:name/toggle', requireGuildAccess, (req, res) => {
    const { disabled } = req.body || {};
    const exists = commandList.some((c) => c.name === req.params.name);
    if (!exists) return res.status(404).json({ error: 'Unknown command' });
    commandConfig.setDisabled(req.guildId, req.params.name, !!disabled);
    audit(req.guildId, disabled ? 'Disabled command' : 'Enabled command', req.params.name);
    res.json({ ok: true });
  });

  // ---------- Custom commands (per-server, admin/AI-defined) ----------

  app.get('/api/custom-commands', requireGuildAccess, (req, res) => {
    res.json(customCommands.list(req.guildId));
  });

  app.post('/api/custom-commands', requireGuildAccess, (req, res) => {
    const body = req.body || {};
    if (body.allowedRoleIds !== undefined) {
      if (!Array.isArray(body.allowedRoleIds) || body.allowedRoleIds.some((id) => !req.guild.roles.cache.has(id))) {
        return res.status(400).json({ error: 'allowedRoleIds must only contain roles in this server' });
      }
    }
    if (body.visibility !== undefined && !['public', 'private'].includes(body.visibility)) {
      return res.status(400).json({ error: 'visibility must be "public" or "private"' });
    }
    try {
      const list = customCommands.add(req.guildId, body);
      audit(req.guildId, 'Added custom command', body.name);
      res.json(list);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/custom-commands/:name', requireGuildAccess, (req, res) => {
    const list = customCommands.remove(req.guildId, req.params.name);
    audit(req.guildId, 'Removed custom command', req.params.name);
    res.json(list);
  });

  // ---------- Per-server settings ----------

  app.get('/api/guild-config', requireGuildAccess, (req, res) => {
    res.json(guildConfig.getConfig(req.guildId));
  });

  app.post('/api/guild-config', requireGuildAccess, (req, res) => {
    const patch = req.body || {};
    const config = guildConfig.updateConfig(req.guildId, patch);
    audit(req.guildId, 'Updated server settings', Object.keys(patch).join(', '));
    res.json(config);
  });

  // ---------- Optional level-tier roles ----------
  // Off by default. Enabling auto-creates one role per tier (Level 1-4, 5-24,
  // ...) and xpSystem.js keeps every member's tier role synced from then on.
  app.get('/api/level-roles', requireGuildAccess, (req, res) => {
    const config = guildConfig.getConfig(req.guildId);
    res.json({
      enabled: !!config.levelRolesEnabled,
      tiers: levelRoles.getTiers(req.guildId),
      roleMap: config.levelRoleMap || {},
    });
  });

  app.post('/api/level-roles', requireGuildAccess, async (req, res) => {
    try {
      const { enabled, tiers } = req.body || {};
      if (Array.isArray(tiers)) {
        const clean = tiers
          .map((t) => ({
            name: String(t.name || '').trim().slice(0, 90),
            minLevel: parseInt(t.minLevel, 10),
            maxLevel: t.maxLevel === null || t.maxLevel === '' || t.maxLevel === undefined ? null : parseInt(t.maxLevel, 10),
          }))
          .filter((t) => t.name && Number.isInteger(t.minLevel) && t.minLevel >= 0);
        if (clean.length) guildConfig.updateConfig(req.guildId, { levelRoleTiers: clean, levelRoleMap: {} });
      }
      await levelRoles.setEnabled(req.guild, !!enabled);
      audit(req.guildId, 'Updated level-role tiers', enabled ? 'enabled' : 'disabled');
      const config = guildConfig.getConfig(req.guildId);
      res.json({ enabled: !!config.levelRolesEnabled, tiers: levelRoles.getTiers(req.guildId), roleMap: config.levelRoleMap || {} });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not update level roles.' });
    }
  });

  // ---------- XP boosts: double-XP voice channel + role multipliers ----------
  app.get('/api/xp-boosts', requireGuildAccess, (req, res) => {
    const config = guildConfig.getConfig(req.guildId);
    res.json({
      doubleXpVoiceChannelId: config.doubleXpVoiceChannelId || null,
      multipliers: config.xpRoleMultipliers || [],
    });
  });

  app.post('/api/xp-boosts', requireGuildAccess, (req, res) => {
    const { doubleXpVoiceChannelId, multipliers } = req.body || {};
    const patch = {};

    if (doubleXpVoiceChannelId !== undefined) {
      patch.doubleXpVoiceChannelId = doubleXpVoiceChannelId || null;
    }

    if (Array.isArray(multipliers)) {
      const clean = multipliers
        .map((m) => ({ roleId: String(m.roleId || '').trim(), multiplier: Number(m.multiplier) }))
        .filter((m) => m.roleId && Number.isFinite(m.multiplier) && m.multiplier > 0 && m.multiplier <= 10)
        .slice(0, 10); // up to 10 role multipliers, matching the dashboard UI
      patch.xpRoleMultipliers = clean;
    }

    const config = guildConfig.updateConfig(req.guildId, patch);
    audit(req.guildId, 'Updated XP boosts', 'double-XP channel / role multipliers');
    res.json({ doubleXpVoiceChannelId: config.doubleXpVoiceChannelId || null, multipliers: config.xpRoleMultipliers || [] });
  });

  // ---------- Image uploads ----------
  // Used anywhere the dashboard takes an "image URL" (join/leave messages,
  // Send a Message, custom commands) as an alternative to pasting a link —
  // uploads go to a public Supabase Storage bucket and the resulting
  // permanent URL is used exactly like a pasted one everywhere else.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

  // multer's own errors (file too big, etc.) surface through its callback,
  // not the usual middleware chain — wrapped here so they come back as the
  // same JSON error shape as everything else instead of an HTML error page.
  function uploadSingleImage(req, res, next) {
    upload.single('image')(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.message || 'Upload failed' });
      next();
    });
  }

  app.post('/api/upload-image', requireGuildAccess, uploadRateLimit, uploadSingleImage, async (req, res) => {
    try {
      const url = await imageUpload.uploadImage(req.guildId, req.file);
      audit(req.guildId, 'Uploaded image', req.file?.originalname || 'image');
      res.json({ url });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ---------- Stream alerts (Twitch live / YouTube new video) ----------

  app.get('/api/stream-alerts', requireGuildAccess, (req, res) => {
    res.json({ tracked: streamAlerts.listTracked(req.guildId), twitchConfigured: !!(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET) });
  });

  app.post('/api/stream-alerts', requireGuildAccess, (req, res) => {
    const { platform, identifier, notifyChannelId, pingRoleId } = req.body || {};
    if (!['twitch', 'youtube'].includes(platform)) return res.status(400).json({ error: 'platform must be "twitch" or "youtube"' });
    if (!identifier || !String(identifier).trim()) return res.status(400).json({ error: 'identifier is required (Twitch username or YouTube channel ID)' });
    if (!notifyChannelId || !req.guild.channels.cache.has(notifyChannelId)) return res.status(400).json({ error: 'A valid notification channel in this server is required' });
    // "everyone" is a fixed sentinel, not a real role ID — @everyone/@here need
    // no role lookup, everything else must be an actual role in this server.
    if (pingRoleId && pingRoleId !== 'everyone' && !req.guild.roles.cache.has(pingRoleId)) {
      return res.status(400).json({ error: 'That role is not in this server' });
    }
    // Without a cap, one server could add unbounded entries — since Twitch
    // checks are batched across every server sharing this process, that would
    // degrade or break stream alerts for every OTHER server too, not just this
    // one (Twitch's Helix API also hard-caps a single request at 100 logins).
    if (streamAlerts.listTracked(req.guildId).length >= streamAlerts.MAX_TRACKED_PER_GUILD) {
      return res.status(400).json({ error: `This server is already tracking the maximum of ${streamAlerts.MAX_TRACKED_PER_GUILD} channels — remove one first.` });
    }

    const entry = streamAlerts.addTracked(req.guildId, { platform, identifier, notifyChannelId, pingRoleId: pingRoleId || null });
    audit(req.guildId, 'Added stream alert', `${platform}: ${identifier}`);
    res.json(entry);
  });

  app.delete('/api/stream-alerts/:id', requireGuildAccess, (req, res) => {
    streamAlerts.removeTracked(req.guildId, req.params.id);
    audit(req.guildId, 'Removed stream alert', req.params.id);
    res.json({ ok: true });
  });

  // ---------- Music ----------
  // Dashboard actions here bypass music.canUseMusicCommand() on purpose —
  // requireGuildAccess already means real, live-checked Manage Server (or
  // owner/Administrator), same as every other server-changing dashboard
  // route. The per-role allow-lists configured below only gate the in-chat
  // !commands, not this panel.

  app.get('/api/music/settings', requireGuildAccess, (req, res) => {
    res.json({ settings: music.getSettings(req.guildId), commands: music.MUSIC_COMMANDS });
  });

  app.post('/api/music/settings', requireGuildAccess, (req, res) => {
    const settings = music.updateSettings(req.guildId, req.body || {});
    audit(req.guildId, 'Updated music settings');
    res.json(settings);
  });

  app.get('/api/music/status', requireGuildAccess, (req, res) => {
    res.json(music.getStatus(req.guildId));
  });

  app.post('/api/music/skip', requireGuildAccess, (req, res) => {
    if (!music.isActive(req.guildId)) return res.status(400).json({ error: 'Nothing is playing.' });
    music.skip(req.guildId);
    audit(req.guildId, 'Skipped current song (dashboard)');
    res.json({ ok: true });
  });

  app.post('/api/music/pause', requireGuildAccess, (req, res) => {
    res.json({ ok: music.pause(req.guildId) });
  });

  app.post('/api/music/resume', requireGuildAccess, (req, res) => {
    res.json({ ok: music.resume(req.guildId) });
  });

  app.post('/api/music/stop', requireGuildAccess, (req, res) => {
    music.stop(req.guildId);
    audit(req.guildId, 'Stopped music (dashboard)');
    res.json({ ok: true });
  });

  app.post('/api/music/clear-queue', requireGuildAccess, (req, res) => {
    const count = music.clearQueue(req.guildId);
    audit(req.guildId, 'Cleared music queue (dashboard)', `${count} song(s)`);
    res.json({ ok: true, count });
  });

  app.delete('/api/music/queue/:id', requireGuildAccess, (req, res) => {
    const removed = music.removeFromQueue(req.guildId, req.params.id);
    res.json({ removed });
  });

  app.post('/api/music/volume', requireGuildAccess, (req, res) => {
    try {
      const volume = music.setVolume(req.guildId, req.body?.volume);
      res.json({ volume });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/music/history', requireGuildAccess, (req, res) => {
    res.json(music.getHistory(req.guildId));
  });

  // Queues a song straight from the dashboard, no chat command needed —
  // reuses music.enqueue() with a duck-typed "message" built from the real,
  // live-fetched Discord member (so it's still exactly the same permission,
  // cooldown, and voice-channel logic a real !musik in chat goes through;
  // this doesn't bypass any of it). Requires the dashboard user to actually
  // be connected to a voice channel right now — the dashboard can drive an
  // existing bot session, it can't join a channel on someone's behalf.
  app.post('/api/music/play', requireGuildAccess, async (req, res) => {
    const query = (req.body?.query || '').trim();
    if (!query) return res.status(400).json({ error: 'Give me a song name or a YouTube link.' });
    try {
      const member = await req.guild.members.fetch(req.session.userId);
      if (!member.voice?.channel) {
        return res.status(400).json({ error: "You need to be connected to a voice channel in Discord right now — the dashboard can control an existing session, but can't join one for you." });
      }
      const fakeMessage = {
        guild: req.guild,
        member,
        author: { id: member.id, tag: member.user.tag },
        channel: member.voice.channel, // music.js posts "Now playing" here, same as a real chat command would
      };
      const result = await music.enqueue(fakeMessage, query);
      audit(req.guildId, 'Queued a song (dashboard)', query);
      res.json({ position: result.position, startingNow: result.startingNow, title: result.entry.title || result.entry.query });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ---------- Twitch <-> Discord chat bridge ----------
  // Reuses requireGuildAccess (real, live-checked Manage Server permission)
  // for every route here — nothing about "link this channel to a Twitch
  // chat" is looser than any other server-changing action in this
  // dashboard. See bridge.js for the actual permission model between the
  // two bots (twitch->discord is implied by the bot already being
  // connected there; discord->twitch needs the broadcaster's own sign-off
  // on the Twitch bot's dashboard, this side can only request it).

  app.get('/api/bridges', requireGuildAccess, async (req, res) => {
    try {
      res.json(await chatBridge.listBridgesForGuild(req.guildId));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/bridges/link', requireGuildAccess, async (req, res) => {
    const { twitchLogin, channelId } = req.body || {};
    if (!twitchLogin || !String(twitchLogin).trim()) return res.status(400).json({ error: 'A Twitch username is required.' });
    if (!channelId || !req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'A valid channel in this server is required.' });
    try {
      const twitchChannel = await chatBridge.findTwitchChannel(String(twitchLogin).trim());
      if (!twitchChannel) return res.status(404).json({ error: 'Emerald is not connected to that Twitch channel yet — the streamer needs to connect it on the Twitch dashboard first.' });
      const bridge = await chatBridge.linkBridge({
        guildId: req.guildId,
        guildName: req.guild.name,
        channelId,
        twitchBroadcasterId: twitchChannel.broadcasterId,
        twitchLogin: twitchChannel.login,
        createdByUserId: req.session.userId,
      });
      audit(req.guildId, 'Linked Twitch chat bridge', twitchChannel.login);
      res.json(bridge);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/bridges/:broadcasterId/request-approval', requireGuildAccess, async (req, res) => {
    try {
      const url = await chatBridge.requestApproval(req.guildId, req.params.broadcasterId);
      audit(req.guildId, 'Requested Discord→Twitch bridge approval', req.params.broadcasterId);
      res.json({ url });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/bridges/:broadcasterId', requireGuildAccess, async (req, res) => {
    try {
      await chatBridge.unlinkBridge(req.guildId, req.params.broadcasterId);
      audit(req.guildId, 'Removed Twitch chat bridge', req.params.broadcasterId);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Internal relay target: the Twitch bot posts here when a message in a
  // bridged Twitch chat needs to appear in this bot's Discord channel.
  // Guarded by the same shared secret both bots hold — never trust a
  // browser-originated request here.
  app.post('/api/bridge/relay', (req, res) => {
    const expected = process.env.BRIDGE_SECRET;
    const got = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const expectedBuf = Buffer.from(expected || '');
    const gotBuf = Buffer.from(got);
    const secretOk = expected && got && expectedBuf.length === gotBuf.length && crypto.timingSafeEqual(expectedBuf, gotBuf);
    if (!secretOk) return res.status(401).json({ error: 'Unauthorized.' });

    const { guildId, channelId, author, text } = req.body || {};
    if (!channelId || !text) return res.status(400).json({ error: 'Missing fields.' });
    const channel = client.channels.cache.get(channelId);
    if (channel?.isTextBased()) {
      // text/author both come from a Twitch chat message — never let a
      // viewer's message trigger a real @everyone/@here/role/user ping by
      // just typing it (every other send() in this codebase restricts
      // allowedMentions the same way for exactly this reason).
      channel.send({
        content: `**[Twitch] ${String(author || '?').slice(0, 100)}:** ${String(text).slice(0, 1900)}`,
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
    res.json({ ok: true });
  });

  // ---------- Join / leave messages ----------

  app.get('/api/join-leave-config', requireGuildAccess, (req, res) => {
    res.json(joinLeaveMessages.getConfig(req.guildId));
  });

  app.post('/api/join-leave-config', requireGuildAccess, (req, res) => {
    const patch = req.body || {};
    const config = joinLeaveMessages.updateConfig(req.guildId, patch);
    audit(req.guildId, 'Updated join/leave messages', Object.keys(patch).join(', '));
    res.json(config);
  });

  // ---------- Feature toggles ----------
  // Master on/off switches for entire modules (XP, automod, anti-raid, etc.)
  // — separate from each module's own fine-grained settings. See features.js.

  app.get('/api/features', requireGuildAccess, (req, res) => {
    res.json(features.listWithState(req.guildId));
  });

  app.post('/api/features/:key/toggle', requireGuildAccess, (req, res) => {
    const { enabled } = req.body || {};
    const exists = features.FEATURES.some((f) => f.key === req.params.key);
    if (!exists) return res.status(404).json({ error: 'Unknown feature' });
    features.setEnabled(req.guildId, req.params.key, !!enabled);
    audit(req.guildId, enabled ? 'Enabled feature' : 'Disabled feature', req.params.key);
    res.json(features.listWithState(req.guildId));
  });

  // ---------- Tickets ----------

  app.get('/api/tickets/config', requireGuildAccess, (req, res) => {
    res.json(tickets.getConfig(req.guildId));
  });

  app.post('/api/tickets/config', requireGuildAccess, (req, res) => {
    const patch = req.body || {};
    if (patch.supportRoleIds !== undefined) {
      if (!Array.isArray(patch.supportRoleIds) || patch.supportRoleIds.length > tickets.MAX_SUPPORT_ROLES) {
        return res.status(400).json({ error: `You can set at most ${tickets.MAX_SUPPORT_ROLES} support roles.` });
      }
      if (patch.supportRoleIds.some((id) => !req.guild.roles.cache.has(id))) {
        return res.status(400).json({ error: 'One of those roles is not in this server.' });
      }
    }
    const config = tickets.updateConfig(req.guildId, patch);
    audit(req.guildId, 'Updated ticket settings', Object.keys(patch).join(', '));
    res.json(config);
  });

  // Shared by both panel routes below — tickets.js also clamps/sanitizes
  // server-side regardless, this just gives a clear error instead of
  // silently dropping a bad category reference.
  function validateMenuOptions(req, menuOptions) {
    if (menuOptions === undefined) return null;
    if (!Array.isArray(menuOptions)) return 'menuOptions must be a list';
    if (menuOptions.length > tickets.MAX_MENU_OPTIONS) return `You can set at most ${tickets.MAX_MENU_OPTIONS} menu options.`;
    for (const o of menuOptions) {
      if (!o || !String(o.label || '').trim()) return 'Every menu option needs a label.';
      if (o.categoryChannelId && !req.guild.channels.cache.has(o.categoryChannelId)) return 'One of the menu options has a category that\'s not in this server.';
    }
    return null;
  }

  app.post('/api/tickets/panels', requireGuildAccess, (req, res) => {
    const panel = req.body || {};
    if (!panel.name) return res.status(400).json({ error: 'name is required' });
    const menuError = validateMenuOptions(req, panel.menuOptions);
    if (menuError) return res.status(400).json({ error: menuError });
    const panels = tickets.addPanel(req.guildId, panel);
    audit(req.guildId, 'Added ticket panel', panel.name);
    res.json(panels);
  });

  // Free tier can only reorder/edit a panel's menu options here; renaming
  // it, changing its button/embed, or moving it to a different category
  // (i.e. anything else this route's patch could contain) is VIP-only —
  // see the dashboard's VIP tab for the full editor. Creating a NEW panel
  // (POST /api/tickets/panels above) already lets everyone set all of this
  // up front, same as always; this only gates changing it after the fact.
  app.post('/api/tickets/panels/:id', requireGuildAccess, (req, res) => {
    const patch = req.body || {};
    const menuError = validateMenuOptions(req, patch.menuOptions);
    if (menuError) return res.status(400).json({ error: menuError });

    if (!vip.isVipActive(req.guildId)) {
      const extraKeys = Object.keys(patch).filter((k) => k !== 'menuOptions');
      if (extraKeys.length) {
        return res.status(403).json({ error: "Editing a panel's name, button, embed, or category after it's created is a VIP feature — only menu options can be changed here." });
      }
    }

    try {
      const panels = tickets.updatePanel(req.guildId, req.params.id, patch);
      audit(req.guildId, 'Updated ticket panel', req.params.id);
      res.json(panels);
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  app.delete('/api/tickets/panels/:id', requireGuildAccess, (req, res) => {
    const panels = tickets.removePanel(req.guildId, req.params.id);
    audit(req.guildId, 'Removed ticket panel', req.params.id);
    res.json(panels);
  });

  app.post('/api/tickets/panels/:id/post', requireGuildAccess, async (req, res) => {
    const { channelId } = req.body || {};
    if (!channelId) return res.status(400).json({ error: 'channelId is required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    try {
      await tickets.postPanel(client, req.guildId, req.params.id, channelId);
      audit(req.guildId, 'Posted ticket panel', `#${channelId}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/tickets', requireGuildAccess, (req, res) => {
    res.json(tickets.listTickets(req.guildId, req.query.status));
  });

  app.get('/api/tickets/stats', requireGuildAccess, (req, res) => {
    res.json(tickets.getStats(req.guildId));
  });

  app.post('/api/tickets/:channelId/close', requireGuildAccess, async (req, res) => {
    try {
      const ticket = await tickets.closeTicket(client, req.guildId, req.params.channelId, req.session.username);
      audit(req.guildId, 'Closed ticket', `#${ticket.number}`);
      res.json({ ok: true, ticket });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/tickets/:channelId/reopen', requireGuildAccess, async (req, res) => {
    try {
      const ticket = await tickets.reopenTicket(client, req.guildId, req.params.channelId);
      audit(req.guildId, 'Reopened ticket', `#${ticket.number}`);
      res.json({ ok: true, ticket });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/tickets/:channelId', requireGuildAccess, async (req, res) => {
    try {
      const ticket = await tickets.deleteTicket(client, req.guildId, req.params.channelId);
      audit(req.guildId, 'Deleted ticket', `#${ticket.number}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ---------- Custom rate commands ----------

  app.get('/api/rate-commands', requireGuildAccess, (req, res) => {
    res.json(rateCommands.getTypes(req.guildId));
  });

  app.post('/api/rate-commands', requireGuildAccess, (req, res) => {
    const { label, emoji } = req.body || {};
    if (!label) return res.status(400).json({ error: 'label is required' });
    try {
      const types = rateCommands.addType(req.guildId, label, emoji);
      audit(req.guildId, 'Added rate command', label);
      res.json(types);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/rate-commands/:key', requireGuildAccess, (req, res) => {
    const types = rateCommands.removeType(req.guildId, req.params.key);
    audit(req.guildId, 'Removed rate command', req.params.key);
    res.json(types);
  });

  // ---------- Role panels ----------

  app.get('/api/role-panels', requireGuildAccess, (req, res) => {
    res.json(rolePanels.getPanels(req.guildId));
  });

  app.post('/api/role-panels', requireGuildAccess, (req, res) => {
    const { name, title, description, color } = req.body || {};
    if (!name) return res.status(400).json({ error: 'name is required' });
    const panels = rolePanels.addPanel(req.guildId, { name, title, description, color });
    audit(req.guildId, 'Added role panel', name);
    res.json(panels);
  });

  app.delete('/api/role-panels/:id', requireGuildAccess, (req, res) => {
    const panels = rolePanels.removePanel(req.guildId, req.params.id);
    audit(req.guildId, 'Removed role panel', req.params.id);
    res.json(panels);
  });

  app.post('/api/role-panels/:id/roles', requireGuildAccess, (req, res) => {
    const { roleId, label, emoji } = req.body || {};
    if (!roleId || !label) return res.status(400).json({ error: 'roleId and label are required' });
    if (!req.guild.roles.cache.has(roleId)) return res.status(400).json({ error: 'That role is not in this server' });
    try {
      const panels = rolePanels.addRole(req.guildId, req.params.id, { roleId, label, emoji });
      audit(req.guildId, 'Added role to panel', label);
      res.json(panels);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/role-panels/:id/roles/:roleId', requireGuildAccess, (req, res) => {
    try {
      const panels = rolePanels.removeRole(req.guildId, req.params.id, req.params.roleId);
      audit(req.guildId, 'Removed role from panel', req.params.roleId);
      res.json(panels);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/role-panels/:id/post', requireGuildAccess, async (req, res) => {
    const { channelId } = req.body || {};
    if (!channelId) return res.status(400).json({ error: 'channelId is required' });
    if (!req.guild.channels.cache.has(channelId)) return res.status(400).json({ error: 'That channel is not in this server' });
    try {
      await rolePanels.postPanel(client, req.guildId, req.params.id, channelId);
      audit(req.guildId, 'Posted role panel', `#${channelId}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- AI agent ----------
  // Gated by requireGuildAccess just like every other route here — the agent
  // can only be driven for a server the logged-in user actually manages (or
  // by the owner), and every action it takes is re-checked by that same
  // middleware a second time when the agent's tool calls loop back into this
  // server. See aiAgent.js for the full explanation of that design.

  const GROQ_API_KEY = process.env.GROQ_API_KEY;

  // Client-facing errors here are deliberately generic — the AI agent talks
  // to Groq's API and to this server's own routes, and neither of those
  // error messages is something a normal dashboard user should have to
  // parse. Full detail always goes to the server log via console.error;
  // the browser only ever gets a flat "failed, try again".
  app.post('/api/ai/chat', requireGuildAccess, aiChatRateLimit, async (req, res) => {
    if (!GROQ_API_KEY) {
      console.error('AI agent used without GROQ_API_KEY configured');
      return res.status(503).json({ failed: true });
    }
    const { message, history, model } = req.body || {};
    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ failed: true });
    }
    const safeHistory = Array.isArray(history)
      ? history
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-20)
      : [];
    // Only the owner can pick a different model — everyone else always gets
    // aiAgent.js's own default, regardless of what a request body claims.
    const modelOverride = isOwner(req) && aiAgent.ALLOWED_MODELS.includes(model) ? model : undefined;

    try {
      const result = await aiAgent.runAgentTurn({
        apiKey: GROQ_API_KEY,
        port,
        cookieHeader: req.headers.cookie,
        guildId: req.guildId,
        guildName: req.guild.name,
        history: safeHistory,
        userMessage: message.trim().slice(0, 2000),
        model: modelOverride,
        personaInstructions: vip.isVipActive(req.guildId) ? vipPersona.getPersona(req.guildId).instructions : null,
      });
      if (result.actions.length) {
        audit(req.guildId, 'AI agent', `"${message.trim().slice(0, 100)}" → ${result.actions.map((a) => a.tool).join(', ')}`);
      }
      res.json(result);
    } catch (err) {
      console.error('AI agent error:', err.message);
      // err.userFacing (e.g. a rate-limit notice) is safe to show as-is —
      // everything else stays a flat generic message, same as before.
      res.status(err.userFacing ? 429 : 500).json({ failed: true, message: err.userFacing ? err.message : undefined });
    }
  });

  // A sensitive tool call the agent proposed but did not execute — the user
  // approved it explicitly in the chat UI, so run it now, for real, through
  // the exact same guild-scoped path as everything else.
  app.post('/api/ai/confirm', requireGuildAccess, async (req, res) => {
    const { tool, args } = req.body || {};
    if (!tool || typeof tool !== 'string') return res.status(400).json({ failed: true });
    const toolDef = aiAgent.TOOLS.find((t) => t.name === tool);
    if (!toolDef || !toolDef.sensitive) return res.status(400).json({ failed: true });

    try {
      const result = await aiAgent.confirmAction({ port, cookieHeader: req.headers.cookie, guildId: req.guildId, tool, args });
      audit(req.guildId, 'AI agent (confirmed)', `${tool} — ${result.ok ? 'ok' : 'failed'}`);
      res.json(result);
    } catch (err) {
      console.error('AI agent confirm error:', err.message);
      res.status(500).json({ failed: true });
    }
  });

  // Client-side routing: any non-API, non-static GET falls back to index.html, which
  // shows the landing page or the dashboard shell depending on login state.
  app.get(/^\/(?!api|auth)(?!.*\.\w+$).*/, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  app.listen(port, () => {
    console.log(`Dashboard running on port ${port}`);
  });
}

module.exports = { startDashboard };
