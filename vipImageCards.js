// VIP feature: real generated image cards (welcome/leave banners, rank
// cards) via @napi-rs/canvas — prebuilt native binaries for every common
// platform (linux-x64-gnu/musl, arm64, macOS, Windows), so like
// ffmpeg-static/opusscript elsewhere in this project, `npm install` alone
// is enough on Render/Railway with no node-gyp/C++ toolchain needed.
//
// Text is drawn with a bundled font (@fontsource/inter), registered once
// below, instead of relying on whatever fonts happen to be installed on
// the host OS — a bare Railway/Render container often has no TrueType
// fonts at all, which would otherwise silently render every card as blank
// boxes. Icons (crown, star) are hand-drawn vector shapes for the same
// reason: an arbitrary emoji glyph needs a color-emoji font that's even
// less likely to be present, so nothing baked into the image itself
// depends on emoji rendering — Discord's own client still renders real
// emoji fine anywhere else (embed text, custom badge labels, etc.), since
// that's rendered client-side, not drawn into a bitmap here.
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

let fontsRegistered = false;
function ensureFonts() {
  if (fontsRegistered) return;
  fontsRegistered = true;
  try {
    GlobalFonts.registerFromPath(require.resolve('@fontsource/inter/files/inter-latin-800-normal.woff2'), 'Inter ExtraBold');
    GlobalFonts.registerFromPath(require.resolve('@fontsource/inter/files/inter-latin-700-normal.woff2'), 'Inter Bold');
    GlobalFonts.registerFromPath(require.resolve('@fontsource/inter/files/inter-latin-500-normal.woff2'), 'Inter Medium');
  } catch (err) {
    console.error('VIP image cards: could not register bundled fonts, falling back to system default:', err.message);
  }
}

const W = 900;
const H = 300;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function hexToRgb(hex) {
  const h = (hex || '#3ecf8e').replace('#', '');
  return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0];
}
function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function drawCrown(ctx, x, y, size, color) {
  const w = size, h = size * 0.7;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(0, h * 0.35);
  ctx.lineTo(w * 0.2, h * 0.6);
  ctx.lineTo(w * 0.5, h * 0.05);
  ctx.lineTo(w * 0.8, h * 0.6);
  ctx.lineTo(w, h * 0.35);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawStar(ctx, cx, cy, r, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    ctx.lineTo(Math.cos((18 + i * 72) * Math.PI / 180) * r, -Math.sin((18 + i * 72) * Math.PI / 180) * r);
    ctx.lineTo(Math.cos((54 + i * 72) * Math.PI / 180) * r * 0.42, -Math.sin((54 + i * 72) * Math.PI / 180) * r * 0.42);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawArrow(ctx, x, y, w, h, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.28);
  ctx.lineTo(w * 0.55, h * 0.28);
  ctx.lineTo(w * 0.55, 0);
  ctx.lineTo(w, h * 0.5);
  ctx.lineTo(w * 0.55, h);
  ctx.lineTo(w * 0.55, h * 0.72);
  ctx.lineTo(0, h * 0.72);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// A tiny xorshift-ish PRNG seeded from card-specific data (not Math.random)
// so confetti placement on the level-up card is deterministic per level-up
// rather than different every time the same buffer might be re-rendered.
function seededRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

// Shared with commandRegistry.js's !rank command, so both the rank card and
// the level-up card agree on tier thresholds/colors from one place.
const XP_RANK_TIERS = [
  { min: 50, name: 'Mythic', emoji: '🌟', color: '#9b5de5' },
  { min: 35, name: 'Diamond', emoji: '💎', color: '#00d2ff' },
  { min: 20, name: 'Platinum', emoji: '🔷', color: '#5ac8fa' },
  { min: 10, name: 'Gold', emoji: '🥇', color: '#f0b132' },
  { min: 5, name: 'Silver', emoji: '🥈', color: '#c7ccd1' },
  { min: 0, name: 'Bronze', emoji: '🥉', color: '#cd7f32' },
];
function rankTierFor(level) {
  return XP_RANK_TIERS.find((t) => level >= t.min);
}

// Shrinks the font size (never the string itself) until it fits maxWidth,
// down to a floor — long Discord display names stay fully readable
// instead of getting truncated with an ellipsis.
function fitText(ctx, text, fontWeight, startSize, minSize, maxWidth) {
  let size = startSize;
  ctx.font = `${size}px ${fontWeight}`;
  while (size > minSize && ctx.measureText(text).width > maxWidth) {
    size -= 2;
    ctx.font = `${size}px ${fontWeight}`;
  }
  return size;
}

function drawCardBackground(ctx, accent, height = H) {
  roundRect(ctx, 0, 0, W, height, 32);
  ctx.save();
  ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, W, height);
  bg.addColorStop(0, '#15171d');
  bg.addColorStop(1, '#1b1f27');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, height);
  ctx.fillStyle = rgba(accent, 0.2);
  ctx.beginPath();
  ctx.arc(W - 60, -60, 240, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = rgba(accent, 0.1);
  ctx.beginPath();
  ctx.arc(90, height + 80, 200, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.globalAlpha = 0.06;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(W * 0.62, 0);
  ctx.lineTo(W * 0.72, 0);
  ctx.lineTo(W * 0.5, height);
  ctx.lineTo(W * 0.4, height);
  ctx.fill();
  ctx.restore();
  ctx.restore();

  roundRect(ctx, 1.5, 1.5, W - 3, height - 3, 32);
  ctx.strokeStyle = rgba(accent, 0.5);
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawAvatarCircle(ctx, avatarImg, cx, cy, r, accent) {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 7, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r + 7, 0, Math.PI * 2);
  ctx.strokeStyle = '#0f1115';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(avatarImg, cx - r, cy - r, r * 2, r * 2);
  ctx.restore();
}

function drawVipPill(ctx, accent) {
  const badgeText = 'VIP';
  ctx.font = '22px Inter Bold';
  const badgeTextW = ctx.measureText(badgeText).width;
  const iconSize = 22, pillPad = 16, gap = 8;
  const pillW = pillPad + iconSize + gap + badgeTextW + pillPad;
  const pillH = 40, pillX = W - 36 - pillW, pillY = 26;
  roundRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.fillStyle = rgba(accent, 0.15);
  ctx.fill();
  ctx.strokeStyle = rgba(accent, 0.6);
  ctx.lineWidth = 1.5;
  ctx.stroke();
  drawCrown(ctx, pillX + pillPad, pillY + 9, iconSize, accent);
  ctx.fillStyle = accent;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(badgeText, pillX + pillPad + iconSize + gap, pillY + 27);
}

// A tiny 1x1 solid-color PNG as the absolute last resort — used only if
// fetching the member's real Discord avatar itself fails (network hiccup,
// CDN error), so a card still renders instead of throwing.
async function fetchAvatarImage(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`avatar fetch ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    return await loadImage(buf);
  } catch (err) {
    console.error('VIP image card: could not load avatar, using a solid fallback:', err.message);
    const c = createCanvas(64, 64);
    const cctx = c.getContext('2d');
    cctx.fillStyle = '#3a3f4a';
    cctx.fillRect(0, 0, 64, 64);
    return loadImage(c.toBuffer('image/png'));
  }
}

// title/subtitle are plain strings — anything server-admin-controlled
// (join/leave message text) is drawn with fillText, never interpreted as
// markup, so there's no injection surface here.
async function renderWelcomeBanner({ avatarUrl, accent, title, username, subtitle, milestone }) {
  ensureFonts();
  const avatarImg = await fetchAvatarImage(avatarUrl);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  drawCardBackground(ctx, accent);
  const cx = 165, cy = H / 2, r = 82;
  drawAvatarCircle(ctx, avatarImg, cx, cy, r, accent);
  drawVipPill(ctx, accent);

  const tx = 300, maxTextWidth = W - tx - 60;
  ctx.textAlign = 'left';
  ctx.fillStyle = accent;
  ctx.font = '24px Inter Bold';
  ctx.fillText((title || '').toUpperCase().slice(0, 60), tx, cy - 38);

  ctx.fillStyle = '#ffffff';
  const nameSize = fitText(ctx, username, 'Inter ExtraBold', 52, 30, maxTextWidth);
  ctx.font = `${nameSize}px Inter ExtraBold`;
  ctx.fillText(username, tx, cy + 14);

  ctx.fillStyle = '#9aa3b0';
  ctx.font = '24px Inter Medium';
  ctx.fillText((subtitle || '').slice(0, 80), tx, cy + 52);

  if (milestone) {
    const label = 'MILESTONE';
    ctx.font = '20px Inter Bold';
    const labelW = ctx.measureText(label).width;
    const starGap = 8, padX = 14;
    const totalW = padX + 18 + starGap + labelW + padX;
    const by = cy + 62, bh = 34;
    roundRect(ctx, tx, by, totalW, bh, bh / 2);
    ctx.fillStyle = accent;
    ctx.fill();
    drawStar(ctx, tx + padX + 9, by + bh / 2, 9, '#0f1115');
    ctx.fillStyle = '#0f1115';
    ctx.fillText(label, tx + padX + 18 + starGap, by + bh / 2 + 7);
  }

  return canvas.toBuffer('image/png');
}

async function renderRankCard({ avatarUrl, tierColor, tierName, username, level, xpCurrent, xpNeeded }) {
  ensureFonts();
  const avatarImg = await fetchAvatarImage(avatarUrl);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  drawCardBackground(ctx, tierColor);
  const cx = 165, cy = H / 2, r = 82;
  drawAvatarCircle(ctx, avatarImg, cx, cy, r, tierColor);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx + r - 8, cy + r - 8, 22, 0, Math.PI * 2);
  ctx.fillStyle = '#0f1115';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx + r - 8, cy + r - 8, 22, 0, Math.PI * 2);
  ctx.strokeStyle = tierColor;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  drawStar(ctx, cx + r - 8, cy + r - 8, 11, tierColor);
  ctx.restore();

  drawVipPill(ctx, tierColor);

  const tx = 300, maxTextWidth = 420;
  ctx.textAlign = 'left';
  ctx.fillStyle = tierColor;
  ctx.font = '24px Inter Bold';
  ctx.fillText(`${tierName.toUpperCase()} TIER`, tx, cy - 52);

  ctx.fillStyle = '#ffffff';
  const nameSize = fitText(ctx, username, 'Inter ExtraBold', 46, 26, maxTextWidth);
  ctx.font = `${nameSize}px Inter ExtraBold`;
  ctx.fillText(username, tx, cy - 8);

  const lvlText = `LEVEL ${level}`;
  ctx.font = '22px Inter Bold';
  const lvlW = ctx.measureText(lvlText).width;
  const lvlPillPad = 14, lvlPillH = 34;
  roundRect(ctx, tx, cy + 10, lvlW + lvlPillPad * 2, lvlPillH, lvlPillH / 2);
  ctx.fillStyle = tierColor;
  ctx.fill();
  ctx.fillStyle = '#0f1115';
  ctx.fillText(lvlText, tx + lvlPillPad, cy + 34);

  const barX = tx, barY = cy + 58, barW = 520, barH = 18;
  roundRect(ctx, barX, barY, barW, barH, barH / 2);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fill();
  const ratio = xpNeeded > 0 ? Math.max(0, Math.min(1, xpCurrent / xpNeeded)) : 0;
  const fillW = Math.max(barH, barW * ratio);
  const barGrad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
  barGrad.addColorStop(0, tierColor);
  barGrad.addColorStop(1, '#ffffff');
  roundRect(ctx, barX, barY, fillW, barH, barH / 2);
  ctx.fillStyle = barGrad;
  ctx.fill();

  ctx.fillStyle = '#9aa3b0';
  ctx.font = '20px Inter Medium';
  ctx.fillText(`${xpCurrent} / ${xpNeeded} XP`, barX, barY + 42);

  return canvas.toBuffer('image/png');
}

// Level-up card: a bigger, more festive treatment than the rank card
// (radial burst rays + scattered confetti behind everything, a vector
// arrow between the old and new level) — this is the "moment" card, shown
// once per level gained, rather than an on-demand lookup like !rank/!level.
async function renderLevelUpCard({ avatarUrl, tierColor, tierName, username, oldLevel, newLevel }) {
  ensureFonts();
  const avatarImg = await fetchAvatarImage(avatarUrl);
  const H2 = 340;
  const canvas = createCanvas(W, H2);
  const ctx = canvas.getContext('2d');

  roundRect(ctx, 0, 0, W, H2, 32);
  ctx.save();
  ctx.clip();
  const bg = ctx.createRadialGradient(W / 2, H2 / 2, 20, W / 2, H2 / 2, 650);
  bg.addColorStop(0, '#22252d');
  bg.addColorStop(1, '#111318');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H2);

  ctx.save();
  ctx.translate(W / 2, H2 / 2);
  ctx.globalAlpha = 0.1;
  const rays = 28;
  for (let i = 0; i < rays; i++) {
    ctx.rotate((Math.PI * 2) / rays);
    ctx.fillStyle = i % 2 === 0 ? tierColor : '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 700, 0, (Math.PI * 2) / rays / 2);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  const rand = seededRandom(username.length * 97 + oldLevel + newLevel);
  const confettiColors = [tierColor, '#ffffff', '#ffd166'];
  for (let i = 0; i < 70; i++) {
    const x = rand() * W, y = rand() * H2, size = 4 + rand() * 6, rot = rand() * Math.PI;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.globalAlpha = 0.5 + rand() * 0.4;
    ctx.fillStyle = confettiColors[i % confettiColors.length];
    ctx.fillRect(-size / 2, -size / 4, size, size / 2);
    ctx.restore();
  }
  ctx.restore();

  roundRect(ctx, 1.5, 1.5, W - 3, H2 - 3, 32);
  ctx.strokeStyle = rgba(tierColor, 0.6);
  ctx.lineWidth = 2.5;
  ctx.stroke();

  const cx = 170, cy = H2 / 2 + 10, r = 92;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 12;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 14, 0, Math.PI * 2);
  ctx.fillStyle = rgba(tierColor, 0.35);
  ctx.fill();
  ctx.restore();
  drawAvatarCircle(ctx, avatarImg, cx, cy, r, tierColor);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx + r - 6, cy + r - 6, 15, 0, Math.PI * 2);
  ctx.fillStyle = '#0f1115';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx + r - 6, cy + r - 6, 15, 0, Math.PI * 2);
  ctx.strokeStyle = tierColor;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  drawStar(ctx, cx + r - 6, cy + r - 6, 8, tierColor);
  ctx.restore();

  const tx = 320, maxTextWidth = 480;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 46px Inter ExtraBold';
  ctx.fillText('LEVEL UP!', tx, cy - 70);

  ctx.fillStyle = tierColor;
  const nameSize = fitText(ctx, username.toUpperCase(), 'Inter Bold', 22, 16, maxTextWidth);
  ctx.font = `${nameSize}px Inter Bold`;
  ctx.fillText(username.toUpperCase(), tx, cy - 34);

  ctx.font = '64px Inter ExtraBold';
  ctx.fillStyle = '#ffffff';
  const oldText = String(oldLevel);
  ctx.fillText(oldText, tx, cy + 40);
  const oldW = ctx.measureText(oldText).width;
  drawArrow(ctx, tx + oldW + 18, cy + 6, 38, 30, rgba(tierColor, 0.9));
  ctx.font = '900 76px Inter ExtraBold';
  ctx.fillStyle = tierColor;
  ctx.fillText(String(newLevel), tx + oldW + 18 + 38 + 18, cy + 46);

  const pillText = `${tierName.toUpperCase()} TIER`;
  ctx.font = '20px Inter Bold';
  const pillW = ctx.measureText(pillText).width;
  const pillPad = 14, pillH = 32;
  roundRect(ctx, tx, cy + 66, pillW + pillPad * 2, pillH, pillH / 2);
  ctx.fillStyle = tierColor;
  ctx.fill();
  ctx.fillStyle = '#0f1115';
  ctx.fillText(pillText, tx + pillPad, cy + 66 + 22);

  return canvas.toBuffer('image/png');
}

// Leaderboard card: a vertical ranked list (up to 10 rows) with avatar,
// tag, level, and an XP bar per row — top 3 get a medal-colored rank
// number and ring instead of the plain accent one.
const MEDAL_COLORS = ['#ffd700', '#c0c0c0', '#cd7f32'];

async function renderLeaderboardCard({ guildName, accent, entries }) {
  ensureFonts();
  const rowH = 74, headerH = 90;
  const canvas = createCanvas(W, headerH + entries.length * rowH + 20);
  const ctx = canvas.getContext('2d');
  const cardH = canvas.height;

  roundRect(ctx, 0, 0, W, cardH, 28);
  ctx.save();
  ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, W, cardH);
  bg.addColorStop(0, '#15171d');
  bg.addColorStop(1, '#1b1f27');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, cardH);
  ctx.fillStyle = rgba(accent, 0.15);
  ctx.beginPath();
  ctx.arc(W - 40, -40, 180, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  roundRect(ctx, 1.5, 1.5, W - 3, cardH - 3, 28);
  ctx.strokeStyle = rgba(accent, 0.5);
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = 'left';
  drawCrown(ctx, 30, 12, 20, accent);
  ctx.fillStyle = accent;
  ctx.font = '20px Inter Bold';
  ctx.fillText('XP LEADERBOARD', 58, 30);
  ctx.fillStyle = '#ffffff';
  ctx.font = '26px Inter ExtraBold';
  ctx.fillText(guildName, 30, 68);

  const avatarImages = await Promise.all(entries.map((e) => fetchAvatarImage(e.avatarUrl)));

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const y = headerH + i * rowH;
    if (i % 2 === 0) {
      roundRect(ctx, 16, y, W - 32, rowH - 8, 14);
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      ctx.fill();
    }

    const medal = MEDAL_COLORS[i] || null;
    const cx = 60, cy = y + (rowH - 8) / 2, r = 26;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '22px Inter ExtraBold';
    ctx.fillStyle = medal || '#9aa3b0';
    ctx.fillText(`#${i + 1}`, 34, cy);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx + 20, cy, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.strokeStyle = medal || rgba(accent, 0.5);
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.clip();
    ctx.drawImage(avatarImages[i], cx + 20 - r, cy - r, r * 2, r * 2);
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '22px Inter Bold';
    ctx.fillStyle = '#ffffff';
    let name = e.tag;
    while (ctx.measureText(name).width > 280 && name.length > 3) name = name.slice(0, -2) + '…';
    ctx.fillText(name, cx + 60, cy + 2);
    ctx.font = '16px Inter Medium';
    ctx.fillStyle = '#9aa3b0';
    ctx.fillText(`Level ${e.level}`, cx + 60, cy + 22);

    const barX = W - 260, barY = cy - 9, barW = 200, barH = 18;
    roundRect(ctx, barX, barY, barW, barH, barH / 2);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fill();
    const ratio = e.xpForNext > 0 ? Math.min(1, e.xp / e.xpForNext) : 1;
    roundRect(ctx, barX, barY, Math.max(barH, barW * ratio), barH, barH / 2);
    const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    grad.addColorStop(0, accent);
    grad.addColorStop(1, '#ffffff');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.textAlign = 'right';
    ctx.font = '16px Inter Medium';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(`${e.xp} XP`, W - 40, cy + 5);
  }

  return canvas.toBuffer('image/png');
}

// Stats card: two headline tiles (members, new this week) plus two ranked
// mini bar-lists side by side (top channels today, most active members).
async function renderStatsCard({ guildName, accent, totalMembers, newMembersWeek, channels, members }) {
  ensureFonts();
  const H2 = 460;
  const canvas = createCanvas(W, H2);
  const ctx = canvas.getContext('2d');

  drawCardBackground(ctx, accent, H2);

  ctx.textAlign = 'left';
  ctx.fillStyle = accent;
  ctx.font = '20px Inter Bold';
  ctx.fillText('SERVER STATS', 30, 36);
  ctx.fillStyle = '#ffffff';
  ctx.font = '28px Inter ExtraBold';
  let name = guildName;
  while (ctx.measureText(name).width > W - 60 && name.length > 3) name = name.slice(0, -2) + '…';
  ctx.fillText(name, 30, 68);

  const tiles = [
    { label: 'MEMBERS', value: String(totalMembers) },
    { label: 'NEW THIS WEEK', value: `+${newMembersWeek}` },
  ];
  const tileW = 260, tileH = 80, tileY = 96, tileGap = 20;
  tiles.forEach((t, i) => {
    const x = 30 + i * (tileW + tileGap);
    roundRect(ctx, x, tileY, tileW, tileH, 16);
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    ctx.fill();
    ctx.strokeStyle = rgba(accent, 0.25);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#9aa3b0';
    ctx.font = '14px Inter Medium';
    ctx.fillText(t.label, x + 18, tileY + 28);
    ctx.fillStyle = '#ffffff';
    ctx.font = '34px Inter ExtraBold';
    ctx.fillText(t.value, x + 18, tileY + 64);
  });

  const colY = 210, colW = 400, colGap = 40;
  function drawList(x, title, items, maxVal) {
    ctx.fillStyle = accent;
    ctx.font = '18px Inter Bold';
    ctx.fillText(title, x, colY);
    items.forEach((it, i) => {
      const y = colY + 30 + i * 36;
      ctx.fillStyle = '#ffffff';
      ctx.font = '16px Inter Medium';
      let label = it.label;
      while (ctx.measureText(label).width > 150 && label.length > 3) label = label.slice(0, -2) + '…';
      ctx.fillText(label, x, y + 14);
      const barX = x + 160, barW = colW - 160 - 50, barH = 14;
      roundRect(ctx, barX, y, barW, barH, barH / 2);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fill();
      const ratio = maxVal > 0 ? it.count / maxVal : 0;
      roundRect(ctx, barX, y, Math.max(barH, barW * ratio), barH, barH / 2);
      const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
      grad.addColorStop(0, accent);
      grad.addColorStop(1, '#ffffff');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.textAlign = 'right';
      ctx.fillStyle = '#9aa3b0';
      ctx.font = '14px Inter Medium';
      ctx.fillText(String(it.count), x + colW, y + 13);
      ctx.textAlign = 'left';
    });
  }

  const maxChannel = Math.max(...channels.map((c) => c.count), 1);
  const maxMember = Math.max(...members.map((m) => m.count), 1);
  drawList(30, 'TOP CHANNELS TODAY', channels, maxChannel);
  drawList(30 + colW + colGap, 'MOST ACTIVE MEMBERS', members, maxMember);

  return canvas.toBuffer('image/png');
}

module.exports = {
  renderWelcomeBanner,
  renderRankCard,
  renderLevelUpCard,
  renderLeaderboardCard,
  renderStatsCard,
  XP_RANK_TIERS,
  rankTierFor,
};
