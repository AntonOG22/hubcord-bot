'use strict';
// Content moderation for hosted bots: a rule-based scan of the project files and package lists.
// "block" rules are high-confidence abuse (the bot cannot start); "warn" rules are only logged for admins.
// Pure function, no I/O, no code is executed.

const BLOCK = [
  ['Crypto mining', /stratum\+(?:tcp|ssl)|\bxmrig\b|coin-?hive|cryptonight|\brandomx\b|nicehash|minexmr|nanopool\.org|supportxmr|2miners|f2pool|ethermine|moneroocean|\bminerd\b|cpuminer/i],
  ['Network attack / flooding (DDoS tool)', /\bslowloris\b|\bhping3?\b|\bbooter\b|\bstresser\b|udp[\s_-]*flood|syn[\s_-]*flood|http[\s_-]*flood|\bddos\b|\bloic\b|\bhoic\b|dos[\s_-]*attack/i],
  ['Port scanning / exploitation tools', /\bnmap\b|\bmasscan\b|\bzmap\b|\bsqlmap\b|metasploit|\bnikto\b|hydra\s+-[lLpP]|\bbrute[\s_-]*forc(?:e|ing)\b/i],
  ['Reverse shell / remote access', /\/dev\/tcp\/|\bnc\s+(?:-e|-c)\b|bash\s+-i\s*>&|sh\s+-i\s*<&|\bsocat\b.*exec|reverse[\s_-]*shell|pty\.spawn\s*\(\s*['"]\/bin\/(?:ba)?sh/i],
  ['Token / password stealing', /Local Storage[\\/]+leveldb|\\Discord\\(?:Local Storage|Cookies)|discord(?:ptb|canary)?[\\/]+Local Storage|Login Data|Web Data\b.*(?:chrome|brave|opera|edge)|\bgrab(?:ber)?\b.*\btokens?\b|token[\s_-]*(?:grabber|stealer|logger)|\bstealer\b|\bkeylogger\b|\bcookie[\s_-]*stealer\b/i],
  ['Discord nuke / raid tool', /(?<!anti[\s_-]?)\bnuk(?:e|ing)\s+(?:the\s+|this\s+|a\s+|every\s+)?(?:server|guild|channels?)\b|(?<!anti[\s_-]?)\bserver[\s_-]*nuk(?:e|er|ing)\b|(?<!anti[\s_-]?)\braid(?:ing)?\s+(?:the\s+|this\s+|a\s+)?(?:server|guild)\b|mass[\s_-]*(?:ban|kick)all|channels\.cache\.forEach\([^)]*\.delete\(|guild\.channels\.cache\.map\([^)]*\.delete\(/i],
  ['Self-bot / user-token automation', /selfbot|self-bot|discord\.js-selfbot|discord-selfbot|discord\.py-self|user[\s_-]*token[\s_-]*login|bot\s*:\s*false.*login/i],
  ['Download-and-run payloads', /(?:curl|wget)\s+[^\n|;]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|powershell\s+-(?:enc|e|w\s+hidden)|Invoke-Expression|IEX\s*\(/i],
  ['Proxy / VPN / tunnel service', /\bngrok\b|\bcloudflared\b|\bfrp[cs]\b|\bshadowsocks\b|\bv2ray\b|\bopenvpn\b|\bwireguard\b|\btailscale\b|\btor\s+(?:relay|node|bridge)\b|\bsocks5?\s+(?:proxy\s+)?server\b/i],
  ['Obfuscated or hidden code', /eval\s*\(\s*(?:atob|Buffer\.from|unescape|decodeURIComponent)\s*\(|new\s+Function\s*\(\s*(?:atob|Buffer\.from)|eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k|(?:exec|eval)\s*\(\s*(?:base64\.b64decode|codecs\.decode|zlib\.decompress|marshal\.loads|bytes\.fromhex)|marshal\.loads\s*\(\s*base64|(?:_0x[0-9a-f]{4,6}\b.*){6,}|(?:\\x[0-9a-f]{2}){24,}|(?:\\u[0-9a-f]{4}){24,}|\bpyarmor\b|javascript-obfuscator|obfuscator\.io/i],
  ['File sharing / torrent', /\bwebtorrent\b|\btransmission-daemon\b|\bqbittorrent\b|\baria2c?\b|\blibtorrent\b|\bbittorrent\b/i],
];
const WARN = [
  ['Very long encoded string', /['"`][A-Za-z0-9+\/=]{600,}['"`]/],
  ['Phishing / scam page', /free[\s_-]*nitro|nitro[\s_-]*gift.*(?:claim|http)|discord[\s_-]*gift.*(?:claim|http)|steam[\s_-]*(?:gift|giveaway).*login|verify[\s_-]*your[\s_-]*account.*(?:password|token)/i],
  ['Mass DM / spam pattern', /members\.(?:cache\.)?forEach\([^)]*\.send\(|for\s*\([^)]*member[^)]*\)\s*\{?[^}]{0,80}\.send\(|dm[\s_-]*all|mass[\s_-]*dm|(?<!anti[\s_-]?)\bspam(?:mer|bot)\b|(?<!anti[\s_-]?)\bspam[\s_-]+(?:the\s+)?(?:everyone|channels?|dms?)\b/i],
  ['Sends data to an unknown webhook', /discord(?:app)?\.com\/api\/webhooks\/\d{15,}\/[\w-]{30,}/],
  ['Reads the host environment or files outside the project', /process\.env\b[^;\n]{0,40}(?:JSON\.stringify|Object\.(?:keys|entries))|\/proc\/\d*\/?(?:environ|self)|\/etc\/(?:passwd|shadow)|\/var\/hosting|\.\.\/\.\.\/\.\./],
  ['Spawns shell commands', /child_process|\bos\.system\s*\(|subprocess\.(?:Popen|run|call|check_output)\s*\(|\bexecSync\s*\(/],
];
const BAD_PACKAGES = /^(?:discord\.js-selfbot(?:-v\d+)?|discord-selfbot(?:-v\d+)?|discord\.py-self|xmrig(?:-.*)?|node-xmrig|coinhive(?:-.*)?|cryptonight(?:-.*)?|webtorrent(?:-.*)?|ngrok|localtunnel|socks-proxy-server|node-nmap|shodan|ddos(?:-.*)?|nuker(?:-.*)?|token-?grabber.*)$/i;

function scan(files) {
  const blocks = [], warns = [];
  for (const f of files || []) {
    const p = String(f.path || ''), text = String(f.content || '');
    if (!text || (/\.(md|txt|lock)$/i.test(p) && !/requirements/i.test(p))) continue;
    if (/^package-lock\.json$/i.test(p) || /(^|\/)\.git/.test(p)) continue;
    // dependency lists
    if (/(^|\/)package\.json$/i.test(p)) {
      try { const pj = JSON.parse(text); for (const sec of ['dependencies', 'devDependencies', 'optionalDependencies']) for (const n of Object.keys(pj[sec] || {})) if (BAD_PACKAGES.test(n)) blocks.push({ rule: 'Forbidden package', file: p, line: 0, sample: n }); const sc = pj.scripts || {}; for (const k of ['preinstall', 'install', 'postinstall']) if (sc[k]) warns.push({ rule: 'Install script (disabled on this platform)', file: p, line: 0, sample: `${k}: ${String(sc[k]).slice(0, 80)}` }); } catch {}
      continue;
    }
    if (/requirements.*\.txt$/i.test(p)) { for (const l of text.split('\n')) { const n = l.trim().split(/[=<>~!\[; ]/)[0]; if (n && BAD_PACKAGES.test(n)) blocks.push({ rule: 'Forbidden package', file: p, line: 0, sample: n }); } continue; }
    if (!/\.(js|mjs|cjs|ts|py|json|sh|html)$/i.test(p)) continue;
    const lines = text.length > 400000 ? [] : text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]; if (l.length > 2000) continue;
      for (const [rule, re] of BLOCK) if (re.test(l)) blocks.push({ rule, file: p, line: i + 1, sample: l.trim().slice(0, 100) });
      for (const [rule, re] of WARN) if (re.test(l)) warns.push({ rule, file: p, line: i + 1, sample: l.trim().slice(0, 100) });
      if (blocks.length > 20) break;
    }
    // multi-line: mass actions on all channels/members (nuker shape)
    if (/\.(js|mjs|cjs|ts)$/i.test(p) && /channels\.cache[\s\S]{0,120}\.delete\(\)/.test(text) && /guild\.members\.cache[\s\S]{0,160}\.ban\(/.test(text)) blocks.push({ rule: 'Discord nuke / raid tool', file: p, line: 0, sample: 'deletes all channels and bans members' });
  }
  const uniq = (a) => { const s = new Set(); return a.filter((x) => { const k = x.rule + x.file; if (s.has(k)) return false; s.add(k); return true; }); };
  return { blocks: uniq(blocks).slice(0, 8), warns: uniq(warns).slice(0, 8) };
}

const summary = (b) => b.map((x) => `${x.rule} (${x.file}${x.line ? ':' + x.line : ''})`).join('; ');

module.exports = { scan, summary };
