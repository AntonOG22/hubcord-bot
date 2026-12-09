'use strict';
// Strict image validation. Only PNG, JPEG, GIF and WebP are accepted (never SVG: it can carry scripts).
// The file must be structurally complete (no data appended after the image end, which is how
// polyglot files hide scripts or archives), dimensions are read from the header, and obvious script/markup
// signatures anywhere in the bytes are rejected.
const MAX_BYTES = 1000000;
const MAX_SIDE = 6000;
const MARKUP = /<\s*(?:script|html|iframe|svg|object|embed|\?php)|javascript:|<%|#!\/|PK\x03\x04|MZ\x90\x00|\x7fELF/i;

function png(b) {
  if (b.length < 45 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  if (b.toString('latin1', 12, 16) !== 'IHDR') return null;
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  // walk the chunks and require IEND as the very last 12 bytes
  let off = 8, sawIend = false;
  while (off + 12 <= b.length) {
    const len = b.readUInt32BE(off), type = b.toString('latin1', off + 4, off + 8);
    if (len > b.length) return null;
    off += 12 + len;
    if (type === 'IEND') { sawIend = true; break; }
  }
  if (!sawIend || off !== b.length) return null;
  return { mime: 'image/png', ext: 'png', w, h };
}
function jpeg(b) {
  if (b.length < 125 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  if (b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return null;
  let off = 2;
  while (off + 9 < b.length) {
    if (b[off] !== 0xff) { off++; continue; }
    const m = b[off + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { off += m === 0xff ? 1 : 2; continue; }
    const len = b.readUInt16BE(off + 2);
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) return { mime: 'image/jpeg', ext: 'jpg', h: b.readUInt16BE(off + 5), w: b.readUInt16BE(off + 7) };
    if (m === 0xda) break;
    off += 2 + len;
  }
  return null;
}
function gif(b) {
  const sig = b.toString('latin1', 0, 6);
  if (b.length < 20 || (sig !== 'GIF87a' && sig !== 'GIF89a') || b[b.length - 1] !== 0x3b) return null;
  return { mime: 'image/gif', ext: 'gif', w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
}
function webp(b) {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  if (b.readUInt32LE(4) + 8 !== b.length && b.readUInt32LE(4) + 9 !== b.length) return null;
  const t = b.toString('latin1', 12, 16);
  let w = 0, h = 0;
  if (t === 'VP8X') { w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16)); h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16)); }
  else if (t === 'VP8 ') { w = b.readUInt16LE(26) & 0x3fff; h = b.readUInt16LE(28) & 0x3fff; }
  else if (t === 'VP8L') { const v = b.readUInt32LE(21); w = (v & 0x3fff) + 1; h = ((v >> 14) & 0x3fff) + 1; }
  else return null;
  return { mime: 'image/webp', ext: 'webp', w, h };
}

function validate(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 30) return { error: 'That file is empty or too small.' };
  if (buf.length > MAX_BYTES) return { error: 'Images can be at most 1 MB.' };
  const info = png(buf) || jpeg(buf) || gif(buf) || webp(buf);
  if (!info) return { error: 'Only complete PNG, JPG, GIF and WebP images are allowed (no SVG).' };
  if (!(info.w > 0 && info.h > 0) || info.w > MAX_SIDE || info.h > MAX_SIDE) return { error: `Images can be at most ${MAX_SIDE} px wide or tall.` };
  if (MARKUP.test(buf.toString('latin1'))) return { error: 'This file contains hidden code or an archive and was rejected.' };
  return info;
}

const safeName = (n) => String(n || 'image').normalize('NFKC').replace(/[^\w .-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 50) || 'image';

module.exports = { validate, safeName, MAX_BYTES };
