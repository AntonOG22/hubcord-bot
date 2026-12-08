'use strict';
// Minimal, defensive ZIP reader (no dependencies). Only reads the central directory,
// never trusts declared sizes (inflate has a hard output cap) and never touches the disk.
const zlib = require('zlib');
const { validPath } = require('./common');

const MAX_ENTRIES = 2000, MAX_FILE = 500000, MAX_TOTAL = 4000000, MAX_FILES = 300;
const SKIP_DIR = /(^|\/)(node_modules|\.git|__pycache__|\.venv|venv|\.idea|\.vscode)(\/|$)/;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|mp3|mp4|wav|ogg|zip|gz|tar|7z|rar|exe|dll|so|dylib|bin|pdf|woff2?|ttf|otf|db|sqlite3?|pyc)$/i;

function parseZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('invalid_zip');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('invalid_zip');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new Error('zip_too_many_entries');
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('invalid_zip');
    const flags = buf.readUInt16LE(off + 8), method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28), elen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    entries.push({ name, method, csize, lho, encrypted: (flags & 1) === 1 });
    off += 46 + nlen + elen + clen;
  }
  return entries;
}

function zipToFiles(buf) {
  const entries = parseZip(buf);
  const live = entries.filter((e) => !e.name.endsWith('/'));
  // strip a single shared top-level folder (GitHub archives)
  const tops = new Set(live.map((e) => e.name.split('/')[0]));
  const strip = tops.size === 1 && live.every((e) => e.name.includes('/'));
  const files = [], skipped = [];
  let total = 0;
  for (const e of live) {
    let p = strip ? e.name.split('/').slice(1).join('/') : e.name;
    if (!p || SKIP_DIR.test(p) || /(^|\/)\.DS_Store$/.test(p)) continue;
    if (BINARY_EXT.test(p)) { skipped.push(p); continue; }
    if (!validPath(p) || e.encrypted || (e.method !== 0 && e.method !== 8)) { skipped.push(p); continue; }
    if (e.lho + 30 > buf.length || buf.readUInt32LE(e.lho) !== 0x04034b50) throw new Error('invalid_zip');
    const start = e.lho + 30 + buf.readUInt16LE(e.lho + 26) + buf.readUInt16LE(e.lho + 28);
    const raw = buf.subarray(start, start + e.csize);
    let data;
    try { data = e.method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: MAX_FILE + 1 }); } catch { skipped.push(p); continue; }
    if (data.length > MAX_FILE || data.includes(0)) { skipped.push(p); continue; }
    total += data.length;
    if (total > MAX_TOTAL) throw new Error('zip_too_large');
    files.push({ path: p, content: data.toString('utf8') });
    if (files.length > MAX_FILES) throw new Error('zip_too_many_files');
  }
  return { files, skipped: skipped.slice(0, 20), skippedCount: skipped.length };
}

module.exports = { zipToFiles };
