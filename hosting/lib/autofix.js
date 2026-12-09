'use strict';
// Rule-based "auto-fix" (no AI). It only proposes changes that it has verified:
// every fixed file is re-checked with `node --check` / `python3 -m py_compile` / JSON.parse before it is offered.
// Nothing here runs user code: both checkers only parse.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { builtinModules } = require('module');

const BUILTIN = new Set(builtinModules.map((m) => m.replace(/^node:/, '').split('/')[0]));
const PY_MAP = { cv2: 'opencv-python-headless', PIL: 'pillow', yaml: 'pyyaml', discord: 'discord.py', dotenv: 'python-dotenv', bs4: 'beautifulsoup4', sklearn: 'scikit-learn', dateutil: 'python-dateutil', nacl: 'pynacl', aiohttp: 'aiohttp', requests: 'requests', numpy: 'numpy', pandas: 'pandas' };
const PY_STD = new Set(['os', 'sys', 'json', 're', 'time', 'datetime', 'asyncio', 'random', 'math', 'logging', 'typing', 'collections', 'itertools', 'functools', 'pathlib', 'subprocess', 'threading', 'urllib', 'http', 'sqlite3', 'csv', 'io', 'base64', 'hashlib', 'uuid', 'traceback', 'string', 'textwrap', 'dataclasses', 'enum', 'copy', 'shutil', 'tempfile', 'signal', 'socket', 'ssl', 'struct', 'html', 'inspect', 'operator', 'platform', 'secrets', 'statistics', 'unittest', 'zipfile', 'contextlib', 'abc', 'argparse', 'decimal', 'fractions', 'heapq', 'bisect', 'queue', 'weakref', 'warnings', 'zoneinfo']);

function exec(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: 6000, env: { PATH: process.env.PATH, HOME: cwd, LANG: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1' }, maxBuffer: 200000 }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stderr || '') + String(stdout || ''), missing: !!(err && err.code === 'ENOENT') }));
  });
}

async function withDir(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afx-'));
  try {
    for (const [p, c] of files) {
      const full = path.join(dir, p);
      if (!full.startsWith(dir + path.sep)) continue;
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, c);
    }
    return await fn(dir);
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}

function lineOf(out) { const m = /\.(?:js|mjs|cjs|py):(\d+)/.exec(out) || /line (\d+)/.exec(out); return m ? Number(m[1]) : 0; }

// ----- candidate transforms: each returns new content or null when it does not apply -----
const esc = (s) => s.replace(/(?<!\\)`/g, '\\`');
const JS_CANDIDATES = [
  { note: 'Escaped backticks and ${…} that sit inside another template string (so the browser, not the server, fills them in)', f: (c, ln) => { const L = c.split('\n'); if (!ln || !L[ln - 1] || !/`/.test(L[ln - 1])) return null; L[ln - 1] = esc(L[ln - 1]).replace(/(?<!\\)\$\{/g, '\\${'); return L.join('\n'); } },
  { note: 'Replaced curly quotes with normal quotes', f: (c) => { const n = c.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"); return n === c ? null : n; } },
  { note: 'Added the missing closing brackets at the end of the file', f: (c) => closeBrackets(c) },
  { note: 'Removed a stray closing bracket', f: (c, ln) => { const L = c.split('\n'); if (!ln || !L[ln - 1]) return null; const t = L[ln - 1]; if (!/^\s*[})\]]+[;,]?\s*$/.test(t)) return null; L.splice(ln - 1, 1); return L.join('\n'); } },
];
const PY_CANDIDATES = [
  { note: 'Replaced tabs with spaces', f: (c) => (c.includes('\t') ? c.replace(/^(\t+)/gm, (m) => '    '.repeat(m.length)).replace(/\t/g, '    ') : null) },
  { note: 'Added a missing colon', f: (c, ln) => { const L = c.split('\n'); const t = L[ln - 1]; if (!t || !/^\s*(if|elif|else|for|while|def|class|try|except|finally|with|async def|async for|async with)\b[^#]*?\s*(#.*)?$/.test(t) || /:\s*(#.*)?$/.test(t)) return null; L[ln - 1] = t.replace(/\s*(#.*)?$/, (m, cm) => ':' + (cm ? '  ' + cm : '')); return L.join('\n'); } },
  { note: 'Turned a print statement into print(...)', f: (c, ln) => { const L = c.split('\n'); const m = /^(\s*)print\s+(?!\()(.+)$/.exec(L[ln - 1] || ''); if (!m) return null; L[ln - 1] = `${m[1]}print(${m[2].trim()})`; return L.join('\n'); } },
  { note: 'Replaced curly quotes with normal quotes', f: (c) => { const n = c.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"); return n === c ? null : n; } },
];

// naive bracket balancer (skips strings, comments and template text); returns the file with closers appended, or null
function closeBrackets(c) {
  const stack = []; const pairs = { '(': ')', '[': ']', '{': '}' };
  for (let i = 0; i < c.length; i++) {
    const ch = c[i], nx = c[i + 1];
    if (ch === '/' && nx === '/') { while (i < c.length && c[i] !== '\n') i++; continue; }
    if (ch === '/' && nx === '*') { i = c.indexOf('*/', i + 2); if (i < 0) return null; i++; continue; }
    if (ch === '"' || ch === "'") { for (i++; i < c.length && c[i] !== ch && c[i] !== '\n'; i++) if (c[i] === '\\') i++; continue; }
    if (ch === '`') { for (i++; i < c.length && c[i] !== '`'; i++) if (c[i] === '\\') i++; continue; }
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === ')' || ch === ']' || ch === '}') { if (stack.pop() !== ch) return null; }
  }
  return stack.length && stack.length < 8 ? c.replace(/\s*$/, '\n') + stack.reverse().join('\n') + '\n' : null;
}

async function checkJs(files, p) { return withDir(files, (dir) => exec(process.execPath, ['--check', p], dir)); }
async function checkPy(files, p) { return withDir(files, (dir) => exec('python3', ['-m', 'py_compile', p], dir)); }

// try to repair one source file; returns { content, notes } or null
async function repair(files, p, kind) {
  const check = kind === 'js' ? checkJs : checkPy, cands = kind === 'js' ? JS_CANDIDATES : PY_CANDIDATES;
  let cur = files.get(p), notes = [];
  let res = await check(files, p);
  if (res.ok || res.missing) return null;
  for (let round = 0; round < 6 && !res.ok; round++) {
    const ln = lineOf(res.out); let progressed = false;
    for (const c of cands) {
      const next = c.f(cur, ln);
      if (next == null || next === cur) continue;
      const trial = new Map(files); trial.set(p, next);
      const r = await check(trial, p);
      if (r.ok || (lineOf(r.out) !== ln || r.out.split('\n')[0] !== res.out.split('\n')[0])) {
        // accept when it fixed the file, or the error moved on (so the next round can continue)
        if (r.ok || lineOf(r.out) > ln || kind === 'py' || c.note.startsWith('Added the missing')) { cur = next; files = trial; res = r; notes.push(c.note + (ln ? ` (line ${ln})` : '')); progressed = true; break; }
      }
    }
    if (!progressed) break;
  }
  return res.ok ? { content: cur, notes: [...new Set(notes)] } : null;
}

function pkgName(spec) { if (spec.startsWith('@')) return spec.split('/').slice(0, 2).join('/'); return spec.split('/')[0]; }

async function autofix(filesArr, runtime, logText) {
  const files = new Map(filesArr.map((f) => [f.path, f.content]));
  const fixes = new Map(); const notes = []; const log = String(logText || '');
  const put = (p, content, note) => { const f = fixes.get(p) || { path: p, notes: [] }; f.content = content; f.notes.push(...[].concat(note)); fixes.set(p, f); files.set(p, content); };

  // 1) broken package.json / JSON files
  for (const [p, c] of [...files]) {
    if (!/\.json$/i.test(p)) continue;
    try { JSON.parse(c); } catch {
      const n = c.replace(/,\s*([}\]])/g, '$1').replace(/[“”]/g, '"');
      try { JSON.parse(n); put(p, n, 'Fixed JSON (trailing commas / curly quotes)'); } catch { notes.push(`${p} is not valid JSON and I could not repair it automatically.`); }
    }
  }

  // 2) syntax errors
  for (const [p] of [...files]) {
    const kind = /\.(js|mjs|cjs)$/i.test(p) ? 'js' : /\.py$/i.test(p) ? 'py' : null;
    if (!kind || /(^|\/)(node_modules|\.libs)\//.test(p)) continue;
    const before = files.get(p);
    if (before.length > 400000) continue;
    const r = await repair(files, p, kind);
    if (r) put(p, r.content, r.notes);
    else {
      const chk = await (kind === 'js' ? checkJs : checkPy)(files, p);
      if (!chk.ok && !chk.missing) {
        if (kind === 'js' && /Cannot use import statement|Unexpected token 'export'/.test(chk.out) && files.has('package.json')) {
          try { const pj = JSON.parse(files.get('package.json')); if (pj.type !== 'module') { pj.type = 'module'; put('package.json', JSON.stringify(pj, null, 2) + '\n', 'Set "type": "module" in package.json because the code uses import/export'); continue; } } catch {}
        }
        notes.push(`${p}: ${chk.out.split('\n').find((l) => /Error/.test(l)) || 'syntax error'} (line ${lineOf(chk.out) || '?'}). I could not fix this one safely by rule; fix it by hand or ask the AI helper.`);
      }
    }
  }

  // 3) missing packages (from the log, plus a scan of the code)
  if (runtime === 'node') {
    const need = new Set();
    for (const m of log.matchAll(/Cannot find (?:package|module) '([^'\n]+)'/g)) if (!/^[./]/.test(m[1])) need.add(pkgName(m[1].replace(/^node:/, '')));
    for (const [p, c] of files) {
      if (!/\.(js|mjs|cjs)$/i.test(p) || /node_modules\//.test(p)) continue;
      for (const m of c.matchAll(/(?:require\(\s*|from\s+|import\s+|import\(\s*)['"]([^'"\n]+)['"]/g)) if (!/^[./]/.test(m[1]) && !m[1].startsWith('node:')) need.add(pkgName(m[1]));
    }
    const pjText = files.get('package.json');
    let pj = null; try { pj = pjText ? JSON.parse(pjText) : null; } catch {}
    const add = [...need].filter((n) => /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(n) && !BUILTIN.has(n) && !(pj && ((pj.dependencies || {})[n] || (pj.devDependencies || {})[n])));
    // only for names that really are missing locally (files in the project are not packages)
    const local = new Set([...files.keys()].map((k) => k.split('/')[0].replace(/\.(js|mjs|cjs|json)$/i, '')));
    const add2 = add.filter((n) => !local.has(n));
    if (add2.length && (pj || !pjText)) {
      pj = pj || { name: 'my-bot', version: '1.0.0', main: files.has('index.js') ? 'index.js' : undefined, private: true };
      pj.dependencies = pj.dependencies || {};
      for (const n of add2) pj.dependencies[n] = 'latest';
      put('package.json', JSON.stringify(pj, null, 2) + '\n', `Added missing package${add2.length > 1 ? 's' : ''} to package.json: ${add2.join(', ')}`);
    }
  } else {
    const need = new Set();
    for (const m of log.matchAll(/No module named '([\w.]+)'/g)) need.add(m[1].split('.')[0]);
    for (const [p, c] of files) {
      if (!/\.py$/i.test(p)) continue;
      for (const m of c.matchAll(/^\s*(?:import|from)\s+([A-Za-z_]\w*)/gm)) need.add(m[1]);
    }
    const local = new Set([...files.keys()].map((k) => k.split('/')[0].replace(/\.py$/i, '')));
    const req = files.get('requirements.txt') || '';
    const have = new Set(req.split('\n').map((l) => l.trim().toLowerCase().split(/[=<>~!\[; ]/)[0].replace(/_/g, '-')).filter(Boolean));
    const add = [];
    for (const n of need) {
      if (PY_STD.has(n) || local.has(n) || n.startsWith('_')) continue;
      const pkg = PY_MAP[n] || (log.includes(`No module named '${n}`) ? n : null);
      if (pkg && !have.has(pkg.toLowerCase().replace(/_/g, '-'))) add.push(pkg);
    }
    if (add.length) put('requirements.txt', (req && !req.endsWith('\n') ? req + '\n' : req) + add.join('\n') + '\n', `Added missing package${add.length > 1 ? 's' : ''} to requirements.txt: ${[...new Set(add)].join(', ')}`);
  }

  // 4) knowledge-based notes for errors that code cannot fix
  const KNOW = [[/Used disallowed intents|disallowed intents/i, 'Discord says the bot uses an intent that is not switched on. Open the Developer Portal → Bot → turn on the Privileged Gateway Intents you use (Message Content, Server Members, Presence).'], [/TOKEN_INVALID|Improper token|An invalid token/i, 'The token is wrong. Environment tab: DISCORD_TOKEN must be the Bot token (Developer Portal → Bot → Reset Token), not the client secret.'], [/Missing Permissions|Missing Access/i, 'The bot lacks a permission in that server or channel. Give its role the permission or re-invite it with the right permissions.'], [/EADDRINUSE|address already in use/i, 'Your code opens a port that is taken. Use process.env.PORT for a web server.']];
  for (const [re, t] of KNOW) if (re.test(log)) notes.push(t);

  return { fixes: [...fixes.values()], notes };
}

module.exports = { autofix };
