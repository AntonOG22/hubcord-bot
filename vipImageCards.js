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

function drawCardBackground(ctx, accent) {
  roundRect(ctx, 0, 0, W, H, 32);
  ctx.save();
  ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#15171d');
  bg.addColorStop(1, '#1b1f27');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = rgba(accent, 0.2);
  ctx.beginPath();
  ctx.arc(W - 60, -60, 240, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = rgba(accent, 0.1);
  ctx.beginPath();
  ctx.arc(90, H + 80, 200, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.globalAlpha = 0.06;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(W * 0.62, 0);
  ctx.lineTo(W * 0.72, 0);
  ctx.lineTo(W * 0.5, H);
  ctx.lineTo(W * 0.4, H);
  ctx.fill();
  ctx.restore();
  ctx.restore();

  roundRect(ctx, 1.5, 1.5, W - 3, H - 3, 32);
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

module.exports = { renderWelcomeBanner, renderRankCard };
