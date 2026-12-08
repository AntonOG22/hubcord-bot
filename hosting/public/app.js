(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return [].slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var RESERVED = ['', 'dashboard', 'new', 'activity', 'admin', 'account', 'help'];
  var LANG = { node: 'Node.js', python: 'Python' };
  var ST = { running: ['on', 'Online'], stopped: ['off', 'Offline'], queued: ['q', 'Queued'], starting: ['bld', 'Starting'], installing: ['bld', 'Installing'], crashed: ['bad', 'Stopped'], error: ['bad', 'Error'] };
  var me = null, bots = [], timers = [];

  function toast(m) { var t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(function () { t.classList.remove('show'); }, 2600); }
  function clearTimers() { timers.forEach(clearInterval); timers = []; }
  function every(fn, ms) { timers.push(setInterval(fn, ms)); }

  async function api(method, path, body, raw) {
    var opts = { method: method, headers: {}, credentials: 'same-origin' };
    if (raw) { opts.headers['content-type'] = 'application/zip'; opts.body = raw; }
    else if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    var r = await fetch(path, opts), j = null;
    try { j = await r.json(); } catch (e) {}
    if (r.status === 401 && path !== '/api/me') { me = null; go('/'); throw new Error('Please log in again.'); }
    if (!r.ok) throw new Error((j && j.error) || 'Something went wrong.');
    return j;
  }

  // ---------- routing ----------
  function go(path, replace) { history[replace ? 'replaceState' : 'pushState'](null, '', path); route(); }
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[data-nav]');
    if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); $('#side').classList.remove('open'); go(a.getAttribute('href')); }
  });
  window.addEventListener('popstate', route);
  $('#menu').onclick = function () { $('#side').classList.toggle('open'); };

  function show(id) { ['landing', 'app'].forEach(function (x) { $('#' + x).classList.toggle('hidden', x !== id); }); $('#boot').classList.add('hidden'); window.scrollTo(0, 0); }

  async function route() {
    clearTimers();
    var seg = location.pathname.replace(/^\/+|\/+$/g, '');
    if (!me) { try { me = await api('GET', '/api/me'); } catch (e) { me = null; } }
    if (seg === '') return landing();
    if (!me) { location.href = '/auth/login'; return; }
    show('app');
    $('#me').innerHTML = '<span class="av">' + (me.avatar ? '<img src="' + esc(me.avatar) + '" alt="" width="30" height="30" style="border-radius:50%;display:block">' : esc((me.username || '?')[0].toUpperCase())) + '</span>' + esc(me.username);
    $('#me').onclick = function () { go('/account'); };
    if (me.admin) $('#navAdmin').classList.remove('hidden');
    try { bots = await api('GET', '/api/bots'); } catch (e) { bots = []; }
    sidebar();
    var page = { dashboard: pgDash, new: pgNew, activity: pgActivity, admin: pgAdmin, account: pgAccount, help: pgHelp }[seg];
    $$('.nv[data-r]').forEach(function (n) { n.classList.toggle('on', n.dataset.r === seg || (!page && n.dataset.r === 'dashboard')); });
    if (page) { $('#crumb').innerHTML = '<b>' + esc({ dashboard: 'My bots', new: 'New bot', activity: 'Activity', admin: 'Admin', account: 'Account', help: 'Help and rules' }[seg]) + '</b>'; return page(); }
    var bot = bots.filter(function (b) { return b.slug === seg; })[0];
    if (!bot) return notFound();
    $('#crumb').innerHTML = '<a href="/dashboard" data-nav style="color:var(--dim)">My bots</a> / <b>' + esc(bot.name) + '</b>';
    pgBot(bot, location.hash.slice(1));
  }
  function sidebar() { $('#ncnt').textContent = bots.length; $('#uB').textContent = bots.length + ' / 3'; $('#uBb').style.width = (bots.length / 3 * 100) + '%'; }
  function notFound() { $('#view').innerHTML = '<div class="empty">This page does not exist, or it is not your bot.<br /><br /><a class="btn btn-g sm" href="/dashboard" data-nav>Back to my bots</a></div>'; $('#crumb').innerHTML = '<b>Not found</b>'; }

  // ---------- landing ----------
  function landing() {
    show('landing');
    if (me) $$('.js-login').forEach(function (a) { a.textContent = 'Dashboard'; a.setAttribute('href', '/dashboard'); a.setAttribute('data-nav', ''); });
    var q = new URLSearchParams(location.search).get('auth'), b = $('#authmsg');
    if (q) { b.textContent = q === 'banned' ? 'This account is suspended.' : 'Login failed. Please try again.'; b.classList.remove('hidden'); }
  }

  // ---------- dashboard ----------
  function pill(b) { var s = ST[b.status] || ST.stopped; return '<span class="st ' + s[0] + '"><i></i>' + s[1] + '</span>'; }
  function pgDash() {
    var on = bots.filter(function (b) { return b.status === 'running'; }).length;
    var h = '<div class="vh"><div><h1>My bots</h1><p>' + bots.length + ' of 3 bots used.</p></div><div class="sp"><a class="btn btn-p" href="/new" data-nav>+ New bot</a></div></div>';
    h += '<div class="kpis"><div class="kpi"><span>Online</span><b>' + on + ' / ' + bots.length + '</b><em>bots running</em></div><div class="kpi"><span>Free slots</span><b>' + (3 - bots.length) + '</b><em>of 3 bots</em></div><div class="kpi"><span>Memory limit</span><b>' + esc(me.limits.memoryMb) + ' MB</b><em>per bot</em></div></div>';
    h += '<div class="bots">' + bots.map(function (b, i) {
      return '<a class="bot" href="/' + esc(b.slug) + '" data-nav style="text-decoration:none"><div class="bt"><div class="bav" style="background:' + ['#7af0c0', '#7ab8ff', '#ffd166'][i % 3] + '">' + esc(b.name[0].toUpperCase()) + '</div><div><h3>' + esc(b.name) + '</h3><small>' + LANG[b.runtime] + ' · /' + esc(b.slug) + '</small></div>' + pill(b) + '</div>' + (b.last_exit && b.status !== 'running' ? '<small style="color:var(--mut)">' + esc(b.last_exit) + '</small>' : '') + '</a>';
    }).join('') + (bots.length < 3 ? '<a class="bot new" href="/new" data-nav style="text-decoration:none"><div class="plus">+</div><b>Host a new bot</b><small>' + (3 - bots.length) + ' free slot' + (3 - bots.length > 1 ? 's' : '') + ' left</small></a>' : '') + '</div>';
    if (!bots.length) h += '<div class="panel" style="margin-top:14px"><h3>Welcome. Here is how to start</h3><ol class="steps"><li><b>Create a bot</b><span>Press New bot and pick a starter. It already works.</span></li><li><b>Add your Discord token</b><span>Environment tab, variable DISCORD_TOKEN.</span></li><li><b>Press Start</b><span>Watch the Console tab.</span></li></ol><a class="btn btn-p sm" href="/new" data-nav>Create my first bot</a> <a class="btn btn-g sm" href="/help" data-nav>Read the full tutorial</a></div>';
    $('#view').innerHTML = h;
    every(async function () { try { bots = await api('GET', '/api/bots'); sidebar(); if (location.pathname === '/dashboard') pgDashQuiet(); } catch (e) {} }, 6000);
  }
  function pgDashQuiet() { $$('.bot[href]').forEach(function (el) { var b = bots.filter(function (x) { return '/' + x.slug === el.getAttribute('href'); })[0]; var p = $('.st', el); if (b && p) p.outerHTML = pill(b); }); }

  // ---------- new bot ----------
  function slugify(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30); }
  function pgNew() {
    if (bots.length >= 3) { $('#view').innerHTML = '<div class="vh"><div><h1>New bot</h1></div></div><div class="panel"><h3>You reached the free limit</h3><p>Every account can host up to 3 bots. Delete a bot to free a slot.</p><a class="btn btn-p sm" href="/dashboard" data-nav>Back to my bots</a></div>'; return; }
    var src = 'tjs';
    $('#view').innerHTML = '<div class="vh"><div><h1>New bot</h1><p>Set up your bot in a minute.</p></div></div><div class="panel"><div class="fg">' +
      '<div><label class="l">Bot name</label><input class="in" id="nName" maxlength="40" placeholder="My music bot" /></div>' +
      '<div><label class="l">Panel address</label><div class="slugrow"><span>' + esc(location.host) + '/</span><input class="in mono" id="nSlug" maxlength="30" placeholder="my-music-bot" /></div></div>' +
      '<div><label class="l">Language</label><select class="in" id="nLang"><option value="node">Node.js</option><option value="python">Python</option></select></div>' +
      '<div><label class="l">Start command</label><input class="in mono" id="nStart" value="npm start" /></div></div>' +
      '<label class="l" style="margin-top:18px">Where is your code?</label><div class="opts" id="nSrc">' +
      '<button class="opt on" data-s="tjs"><h4>Discord.js starter</h4><p>Ready-made bot with a /ping command. Best for beginners.</p></button><button class="opt" data-s="tpy"><h4>discord.py starter</h4><p>The same, in Python.</p></button><button class="opt" data-s="tdj"><h4>Bot + web dashboard (Node.js)</h4><p>Includes a dashboard with Discord login.</p></button><button class="opt" data-s="tdp"><h4>Bot + web dashboard (Python)</h4><p>Same, in Python.</p></button><button class="opt" data-s="empty"><h4>Start empty</h4><p>Write your code in the browser.</p></button><button class="opt" data-s="github"><h4>GitHub repository</h4><p>Import a public repo.</p></button><button class="opt" data-s="upload"><h4>Upload a zip</h4><p>Text files only, up to 4 MB.</p></button></div>' +
      '<div id="nExtra" style="margin-top:14px"></div><div class="err" id="nErr"></div><div style="margin-top:12px"><button class="btn btn-p" id="nGo">Create bot</button></div>' +
      '<p class="note">Next step after creating: open the Environment tab and add <b>DISCORD_TOKEN</b> (from the Discord Developer Portal, Bot page). The tutorial in Help explains every click.</p></div>';
    var slugEdited = false;
    $('#nName').oninput = function () { if (!slugEdited) $('#nSlug').value = slugify(this.value); };
    $('#nSlug').oninput = function () { slugEdited = true; this.value = this.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); };
    function defStart() { if (src === 'tjs' || src === 'tdj') $('#nLang').value = 'node'; if (src === 'tpy' || src === 'tdp') $('#nLang').value = 'python'; var l = $('#nLang').value; $('#nStart').value = l === 'python' ? 'python main.py' : (src === 'empty' ? 'node index.js' : 'npm start'); }
    $('#nLang').onchange = defStart;
    function extra() { $('#nExtra').innerHTML = src === 'github' ? '<label class="l">Repository</label><input class="in mono" id="nRepo" placeholder="owner/name" />' : src === 'upload' ? '<label class="l">Zip file</label><input class="in" id="nFile" type="file" accept=".zip" />' : ''; }
    $$('#nSrc .opt').forEach(function (o) { o.onclick = function () { src = o.dataset.s; $$('#nSrc .opt').forEach(function (x) { x.classList.toggle('on', x === o); }); extra(); defStart(); }; });
    $('#nGo').onclick = async function () {
      var btn = this, err = $('#nErr'); err.textContent = '';
      var name = $('#nName').value.trim(), slug = $('#nSlug').value || slugify(name);
      if (!name) { err.textContent = 'Give your bot a name.'; return; }
      if (RESERVED.indexOf(slug) > -1) { err.textContent = 'That address is reserved.'; return; }
      var file = src === 'upload' ? $('#nFile').files[0] : null;
      if (src === 'upload' && !file) { err.textContent = 'Choose a zip file.'; return; }
      if (file && file.size > 8 * 1024 * 1024) { err.textContent = 'The zip is larger than 8 MB.'; return; }
      btn.disabled = true; btn.textContent = 'Creating…';
      try {
        var tpl = { tjs: 'discordjs', tpy: 'discordpy', tdj: 'dashjs', tdp: 'dashpy' }[src]; var b = await api('POST', '/api/bots', { name: name, slug: slug, runtime: $('#nLang').value, start_cmd: $('#nStart').value, source: tpl ? 'empty' : src, template: tpl, repo: src === 'github' ? $('#nRepo').value : undefined });
        if (file) await api('POST', '/api/bots/' + b.id + '/upload', undefined, await file.arrayBuffer());
        toast('Bot created'); go('/' + b.slug + '#env');
      } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = 'Create bot'; }
    };
  }

  // ---------- bot panel ----------
  function pgBot(bot, tab) {
    var tabs = ['console', 'files', 'env', 'dash', 'ai', 'settings']; if (tabs.indexOf(tab) < 0) tab = 'console';
    var url = location.origin + '/' + bot.slug;
    $('#view').innerHTML = '<div class="vh"><div><h1>' + esc(bot.name) + ' <span id="bst" style="vertical-align:middle;margin-left:8px">' + pill(bot) + '</span></h1><p>' + LANG[bot.runtime] + ' · <span class="url">' + esc(url) + '</span></p></div>' +
      '<div class="sp pwr"><button class="btn btn-g sm" id="pStart">Start</button><button class="btn btn-g sm" id="pRestart">Restart</button><button class="btn btn-d sm" id="pStop">Stop</button>' + (bot.source === 'github' ? '<button class="btn btn-p sm" id="pDeploy">Deploy from GitHub</button>' : '') + '</div></div>' +
      '<div class="tabs">' + tabs.map(function (t) { return '<button data-t="' + t + '" class="' + (t === tab ? 'on' : '') + '">' + { console: 'Console', files: 'Files', env: 'Environment', dash: 'Dashboard', ai: 'AI helper', settings: 'Settings' }[t] + '</button>'; }).join('') + '</div><div id="tab"></div>';
    $$('.tabs button').forEach(function (b) { b.onclick = function () { history.replaceState(null, '', '/' + bot.slug + '#' + b.dataset.t); clearTimers(); pgBot(bot, b.dataset.t); }; });
    async function power(action, path) { try { var r = await api('POST', '/api/bots/' + bot.id + (path || '/power'), path ? undefined : { action: action }); bot.status = r.status; bot.desired = r.desired; $('#bst').innerHTML = pill(bot); toast(action === 'stop' ? 'Stopping…' : 'Starting…'); } catch (e) { toast(e.message); } }
    $('#pStart').onclick = function () { power('start'); }; $('#pRestart').onclick = function () { power('restart'); }; $('#pStop').onclick = function () { power('stop'); };
    var d = $('#pDeploy'); if (d) d.onclick = function () { d.disabled = true; d.textContent = 'Downloading…'; power('deploy', '/deploy').then(function () { d.disabled = false; d.textContent = 'Deploy from GitHub'; }); };
    ({ console: tabConsole, files: tabFiles, env: tabEnv, dash: tabDash, ai: tabAi, settings: tabSettings })[tab](bot);
  }
  function fmtUp(s) { var d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60; return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm ' + (s % 60) + 's'; }
  function tabConsole(bot) {
    $('#tab').innerHTML = '<div class="gs"><div class="g"><span>State</span><b id="gS">–</b></div><div class="g"><span>Memory</span><b id="gM">–</b></div><div class="g"><span>CPU · Uptime</span><b id="gC">–</b></div></div><div class="term" id="term"><div class="ln"><span class="t">Waiting for output…</span></div></div><div class="note">Showing the latest output. The log is kept in memory and is cleared when the bot is deployed again.</div>';
    var after = 0, lines = [], term = $('#term');
    var HINTS = [[/Cannot find module|ModuleNotFoundError|No module named/i, 'A package is missing. Node: add it to package.json under dependencies. Python: add it to requirements.txt. Then press Restart.'], [/TOKEN_INVALID|invalid token|Improper token|An invalid token/i, 'Discord rejected your token. Open the Environment tab, check that DISCORD_TOKEN is the Bot token (not the client secret), save, then Restart.'], [/Used disallowed intents|PrivilegedIntents|disallowed intents/i, 'Your bot asks for an intent that is switched off. In the Discord Developer Portal open your app, Bot page, and enable the Message Content / Server Members intent, or remove it from your code.'], [/EADDRINUSE|address already in use/i, 'Your bot tries to open a web port that is already used. Discord bots do not need a web server, remove it.'], [/out of memory|heap out of memory|MemoryError|Memory limit/i, 'Your bot uses more memory than allowed. Cache less data, or remove unused libraries.'], [/SyntaxError|IndentationError/i, 'There is a typo in your code. The line above shows the file and line number. Fix it in the Files tab and press Restart.'], [/KeyError|undefined.*DISCORD_TOKEN|environ/i, 'A variable is missing. Add it in the Environment tab, then Restart.'], [/ENOENT|can.t open file|no such file/i, 'A file was not found. Check the start command in Settings and the file name in the Files tab.']];
    function hintFor(text) { for (var i = 0; i < HINTS.length; i++) if (HINTS[i][0].test(text)) return HINTS[i][1]; return null; }
    async function poll() {
      try {
        var r = await api('GET', '/api/bots/' + bot.id + '/logs?after=' + after);
        if (r.lines.length) { lines = lines.concat(r.lines).slice(-300); after = r.next; var atEnd = term.scrollTop + term.clientHeight >= term.scrollHeight - 30; term.innerHTML = lines.map(function (l) { return '<div class="ln"><span class="t">' + new Date(l.t).toLocaleTimeString('en-GB') + '</span> <span class="' + (l.s === 'err' ? 'e' : l.s === 'sys' ? 'b' : '') + '">' + esc(l.m) + '</span></div>'; }).join(''); if (atEnd) term.scrollTop = term.scrollHeight; }
        else if (r.next < after) { after = 0; lines = []; }
        var s = ST[r.state] || ST.stopped; $('#gS').textContent = s[1]; bot.status = r.state; $('#bst').innerHTML = pill(bot);
        $('#gM').textContent = r.stats ? r.stats.rss + ' / ' + r.stats.memLimit + ' MB' : '–'; $('#gC').textContent = r.stats ? r.stats.cpu + '% · ' + (r.stats.uptime ? fmtUp(r.stats.uptime) : '–') : '–';
      } catch (e) { $('#gS').textContent = 'Runner unavailable'; }
    }
    function drawHint() { var el = $('#hint'); if (!el) return; var tail = lines.slice(-40).map(function (l) { return l.m; }).join('\n'), h = (bot.status === 'crashed' || bot.status === 'error' || /Error|Traceback/.test(tail)) ? hintFor(tail) : null; el.innerHTML = h ? '<b>What this probably means:</b> ' + esc(h) + ' <a href="/' + esc(bot.slug) + '#ai" data-nav>Ask the AI helper</a>' : ''; el.classList.toggle('hidden', !h); }
    var tm = $('#term'); if (tm) tm.insertAdjacentHTML('beforebegin', '<div class="hint hidden" id="hint"></div>');
    poll().then(drawHint); every(function () { poll().then(drawHint); }, 2000);
  }
  async function tabFiles(bot) {
    var list = [], cur = null;
    async function load() { list = await api('GET', '/api/bots/' + bot.id + '/files'); draw(); }
    function draw() {
      $('#tab').innerHTML = '<div class="files"><div class="panel tree"><div class="d">▾ ' + esc(bot.slug) + '</div>' + (list.length ? list.map(function (f) { return '<button data-f="' + esc(f.path) + '" class="' + (f.path === cur ? 'on' : '') + '">' + esc(f.path) + '</button>'; }).join('') : '<div class="d">No files yet</div>') + '<div class="rowb" style="margin-top:10px;flex-wrap:wrap"><button class="btn btn-g sm" id="fNew">New file</button><label class="btn btn-g sm" style="cursor:pointer">Upload zip<input type="file" id="fZip" accept=".zip" hidden></label></div></div>' +
        '<div class="ed"><div class="eh"><span>' + (cur ? esc(cur) : 'Select a file') + '</span>' + (cur ? '<button class="btn btn-d sm" id="fDel" style="margin-left:auto">Delete</button><button class="btn btn-p sm" id="fSave">Save</button>' : '') + '</div><textarea id="ft" spellcheck="false" ' + (cur ? '' : 'disabled') + '></textarea><div class="err" id="fErr"></div><div class="note">Changes apply the next time the bot starts. Press Restart after saving.</div></div></div>';
      $$('.tree button[data-f]').forEach(function (b) { b.onclick = async function () { try { var f = await api('GET', '/api/bots/' + bot.id + '/files?path=' + encodeURIComponent(b.dataset.f)); cur = f.path; draw(); $('#ft').value = f.content; } catch (e) { toast(e.message); } }; });
      $('#fNew').onclick = function () { var n = prompt('File name (for example config.json or src/utils.js)'); if (!n) return; api('PUT', '/api/bots/' + bot.id + '/files', { path: n.trim(), content: '' }).then(function () { cur = n.trim(); return load().then(function () { $('#ft').value = ''; }); }).catch(function (e) { toast(e.message); }); };
      $('#fZip').onchange = async function () { var f = this.files[0]; if (!f) return; if (!confirm('This replaces all files of this bot with the zip contents. Continue?')) return; try { var r = await api('POST', '/api/bots/' + bot.id + '/upload', undefined, await f.arrayBuffer()); toast(r.count + ' files uploaded' + (r.skipped ? ', ' + r.skipped + ' skipped' : '')); cur = null; load(); } catch (e) { toast(e.message); } };
      var sv = $('#fSave'); if (sv) sv.onclick = async function () { try { await api('PUT', '/api/bots/' + bot.id + '/files', { path: cur, content: $('#ft').value }); toast('Saved'); } catch (e) { $('#fErr').textContent = e.message; } };
      var dl = $('#fDel'); if (dl) dl.onclick = async function () { if (!confirm('Delete ' + cur + '?')) return; try { await api('DELETE', '/api/bots/' + bot.id + '/files?path=' + encodeURIComponent(cur)); cur = null; load(); } catch (e) { toast(e.message); } };
    }
    try { await load(); } catch (e) { $('#tab').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }
  async function tabEnv(bot) {
    var rows = [];
    try { rows = (await api('GET', '/api/bots/' + bot.id + '/env')).map(function (e) { return { key: e.key, saved: true }; }); } catch (e) {}
    function draw() {
      $('#tab').innerHTML = '<div class="panel"><h3>Environment variables</h3><p>Your bot reads these like normal environment variables, for example <span class="url">process.env.TOKEN</span> or <span class="url">os.environ["TOKEN"]</span>. They are encrypted and can never be shown again. Leave a saved value empty to keep it.</p><div id="rows">' + rows.map(function (r, i) { return '<div class="kv"><input class="in mono" data-k="' + i + '" value="' + esc(r.key) + '" placeholder="NAME" ' + (r.saved ? 'readonly' : '') + ' /><input class="in mono" type="password" data-v="' + i + '" autocomplete="new-password" placeholder="' + (r.saved ? '•••••••• saved' : 'value') + '" /><span></span><button class="ib" data-d="' + i + '" title="Remove">✕</button></div>'; }).join('') + '</div><div class="err" id="eErr"></div><div class="rowb" style="margin-top:12px"><button class="btn btn-g sm" id="eAdd">+ Add variable</button><button class="btn btn-p sm" id="eSave">Save</button></div><p class="note">Press Restart after saving so the bot picks up the new values.</p></div>';
      $$('[data-d]').forEach(function (b) { b.onclick = function () { sync(); rows.splice(+b.dataset.d, 1); draw(); }; });
      $('#eAdd').onclick = function () { sync(); rows.push({ key: '', saved: false }); draw(); };
      $('#eSave').onclick = async function () { sync(); var items = rows.filter(function (r) { return r.key; }).map(function (r) { return { key: r.key, value: r.value ? r.value : (r.saved ? null : '') }; }); try { await api('PUT', '/api/bots/' + bot.id + '/env', { items: items }); rows = items.map(function (i) { return { key: i.key, saved: true }; }); toast('Saved'); draw(); } catch (e) { $('#eErr').textContent = e.message; } };
    }
    function sync() { $$('[data-k]').forEach(function (i) { rows[+i.dataset.k].key = i.value.trim(); }); $$('[data-v]').forEach(function (i) { rows[+i.dataset.v].value = i.value; }); }
    draw();
  }
  function copyText(t) { if (navigator.clipboard) return navigator.clipboard.writeText(t).then(function () { toast('Copied'); }).catch(function () { toast('Could not copy'); }); toast('Copy is not available here'); }
  async function tabAi(bot) {
    var st; try { st = await api('GET', '/api/ai/settings'); } catch (e) { $('#tab').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; return; }
    var hist = [];
    function cfg() {
      var provs = Object.keys(st.providers);
      return '<div class="panel"><h3>1. Connect an AI</h3><p>The helper uses <b>your own</b> AI account, so it stays free for everyone. Get an API key from a provider (Groq and Mistral have free tiers). Your key is stored encrypted and is never shown again.</p><div class="fg"><div><label class="l">Provider</label><select class="in" id="aP">' + provs.map(function (p) { return '<option value="' + p + '"' + (p === st.provider ? ' selected' : '') + '>' + esc(st.providers[p].label) + '</option>'; }).join('') + '</select></div><div><label class="l">Model</label><select class="in" id="aM"></select></div><div style="grid-column:1/-1"><label class="l">API key</label><input class="in mono" id="aK" type="password" autocomplete="off" placeholder="' + (st.hasKey ? 'A key is saved. Paste a new one to replace it.' : 'Paste your API key') + '" /></div></div><div class="err" id="aErr"></div><div class="rowb" style="margin-top:12px"><button class="btn btn-p sm" id="aSave">Save</button>' + (st.hasKey ? '<button class="btn btn-d sm" id="aDel">Remove key</button>' : '') + '</div></div>';
    }
    function chat() {
      return '<div class="panel" style="margin-top:14px"><h3>2. Talk to it</h3><p>Describe what you want, for example <i>"make a /hello command"</i> or <i>"why does my bot crash?"</i>. The helper can read and change this bot\'s files, read the console and restart the bot. It cannot see your environment values.</p><div class="chatlog" id="cl"></div><div class="chatin"><textarea class="in" id="cI" rows="2" maxlength="4000" placeholder="What should your bot do?"></textarea><button class="btn btn-p sm" id="cS">Send</button></div></div>' +
        '<div class="panel" style="margin-top:14px"><h3>Using ChatGPT, Claude or another AI instead?</h3><p>Copy the guide below and paste it into your AI chat. It explains this platform so the AI writes code that works here. Your AI can also control the bot through the API with an API token (Account page).</p><div class="rowb"><button class="btn btn-g sm" id="gCopy">Copy guide for my AI</button><a class="btn btn-g sm" href="/ai-guide.md" target="_blank" rel="noopener">Open guide</a></div></div>';
    }
    function fillModels() { var p = $('#aP').value; $('#aM').innerHTML = st.providers[p].models.map(function (m) { return '<option' + (m === st.model ? ' selected' : '') + '>' + esc(m) + '</option>'; }).join(''); }
    function renderLog() {
      var cl = $('#cl'); if (!cl) return;
      cl.innerHTML = hist.length ? hist.map(function (m) { return '<div class="msg ' + m.role + '"><b>' + (m.role === 'user' ? 'You' : 'AI helper') + '</b><div>' + esc(m.content).replace(/\n/g, '<br>') + '</div>' + (m.steps && m.steps.length ? '<small>' + m.steps.map(function (x) { return (x.ok ? '✓ ' : '✗ ') + esc(String(x.tool).replace(/_/g, ' ') + (x.args && x.args.path ? ' ' + x.args.path : '')); }).join(' · ') + '</small>' : '') + '</div>'; }).join('') : '<div class="empty" style="padding:18px">No messages yet.</div>';
      cl.scrollTop = cl.scrollHeight;
    }
    function draw() {
      $('#tab').innerHTML = cfg() + (st.hasKey ? chat() : '');
      fillModels(); $('#aP').onchange = function () { st.model = null; fillModels(); };
      $('#aSave').onclick = async function () { try { await api('PUT', '/api/ai/settings', { provider: $('#aP').value, model: $('#aM').value, key: $('#aK').value || undefined }); st = await api('GET', '/api/ai/settings'); toast('Saved'); draw(); } catch (e) { $('#aErr').textContent = e.message; } };
      var d = $('#aDel'); if (d) d.onclick = async function () { await api('DELETE', '/api/ai/settings'); st = await api('GET', '/api/ai/settings'); hist = []; draw(); };
      if (!st.hasKey) return;
      renderLog();
      $('#gCopy').onclick = async function () { try { var r = await fetch('/ai-guide.md'); copyText(await r.text()); } catch (e) { toast('Could not load the guide'); } };
      async function send() {
        var t = $('#cI').value.trim(); if (!t) return; $('#cI').value = ''; hist.push({ role: 'user', content: t }); renderLog(); var btn = $('#cS'); btn.disabled = true; btn.textContent = 'Thinking…';
        try { var r = await api('POST', '/api/bots/' + bot.id + '/ai', { messages: hist.map(function (m) { return { role: m.role, content: m.content }; }) }); hist.push({ role: 'assistant', content: r.reply || '(no answer)', steps: r.steps }); }
        catch (e) { hist.push({ role: 'assistant', content: 'Error: ' + e.message }); }
        btn.disabled = false; btn.textContent = 'Send'; renderLog();
      }
      $('#cS').onclick = send; $('#cI').onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
    }
    draw();
  }
  function tabDash(bot) {
    var url = location.origin + '/d/' + bot.slug + '/';
    var modes = [['login', 'Anyone with a Discord login', 'People must log in with Discord. Your dashboard decides what each person may see, for example only the servers they manage.'], ['allow', 'Only people on my list', 'Only the Discord users you list below (and you) can open it.'], ['owner', 'Only me', 'Only you can open it. Good while you are building.'], ['public', 'Everyone, no login', 'A public website. Visitors are anonymous unless they log in.']];
    $('#tab').innerHTML = '<div class="panel"><h3>Web dashboard</h3><p>Give your bot its own website, for example a control panel for your Discord servers. Your bot runs a small web server, and Emerald Hosting puts it online with <b>Log in with Discord</b> and access rules already built in.</p>' +
      '<label class="chk" style="margin:14px 0"><input type="checkbox" id="dOn"' + (bot.dash_enabled ? ' checked' : '') + ' /> Dashboard is on</label>' +
      (bot.dash_admin_off ? '<div class="hint">The platform admin switched this dashboard off.</div>' : '') +
      '<label class="l">Address</label><div class="rowb" style="margin-bottom:14px"><input class="in mono" readonly value="' + esc(url) + '" /><button class="btn btn-g sm" id="dCopy">Copy</button><a class="btn btn-g sm" href="' + esc(url) + '" target="_blank" rel="noopener">Open</a></div>' +
      '<label class="l">Who may open it?</label><div class="opts" id="dMode">' + modes.map(function (m) { return '<button class="opt' + (bot.dash_access === m[0] ? ' on' : '') + '" data-m="' + m[0] + '"><h4>' + m[1] + '</h4><p>' + m[2] + '</p></button>'; }).join('') + '</div>' +
      '<div id="dAllowBox" style="margin-top:14px' + (bot.dash_access === 'allow' ? '' : ';display:none') + '"><label class="l">Allowed Discord user IDs</label><textarea class="in mono" id="dAllow" rows="3" placeholder="One ID per line or separated by commas">' + esc((bot.dash_allow || []).join('\n')) + '</textarea><p class="note">To get an ID: Discord Settings, Advanced, turn on Developer Mode, then right-click a person and choose Copy User ID.</p></div>' +
      '<div class="err" id="dErr"></div><div style="margin-top:12px"><button class="btn btn-p sm" id="dSave">Save</button></div></div>' +
      '<div class="panel" style="margin-top:14px"><h3>How to build it</h3><ol class="steps"><li><b>Easiest: use a starter</b><span>Create a new bot and pick <i>Bot + web dashboard</i>. It already contains a working dashboard with a settings page per server.</span></li><li><b>Or ask the AI helper</b><span>Open the AI helper tab and describe the page you want, for example "a dashboard where server admins set a welcome message".</span></li><li><b>Your own code</b><span>Your bot starts a web server on the port in <span class="url">process.env.PORT</span>. Emerald Hosting forwards visitors to it and sends the logged-in person in headers. Read the guide for details.</span></li></ol>' +
      '<div class="rowb"><button class="btn btn-g sm" id="dGuide">Copy guide for my AI</button><a class="btn btn-g sm" href="/ai-guide.md" target="_blank" rel="noopener">Open guide</a></div>' +
      '<p class="note">The bot must be running for the dashboard to be online. Dashboards run in a protective sandbox: they cannot use cookies, and WebSockets are not available (use normal requests or server-sent events). Never put secrets in the page itself.</p></div>';
    var mode = bot.dash_access;
    $$('#dMode .opt').forEach(function (o) { o.onclick = function () { mode = o.dataset.m; $$('#dMode .opt').forEach(function (x) { x.classList.toggle('on', x === o); }); $('#dAllowBox').style.display = mode === 'allow' ? '' : 'none'; }; });
    $('#dCopy').onclick = function () { copyText(url); };
    $('#dGuide').onclick = async function () { try { var r = await fetch('/ai-guide.md'); copyText(await r.text()); } catch (e) { toast('Could not load the guide'); } };
    $('#dSave').onclick = async function () { try { var r = await api('PATCH', '/api/bots/' + bot.id, { dash_enabled: $('#dOn').checked, dash_access: mode, dash_allow: $('#dAllow').value }); bot.dash_enabled = r.dash_enabled; bot.dash_access = r.dash_access; bot.dash_allow = r.dash_allow; toast('Saved'); } catch (e) { $('#dErr').textContent = e.message; } };
  }
  function tabSettings(bot) {
    $('#tab').innerHTML = '<div class="panel"><h3>General</h3><p>Name, language and how your bot is started.</p><div class="fg"><div><label class="l">Bot name</label><input class="in" id="sName" maxlength="40" value="' + esc(bot.name) + '" /></div><div><label class="l">Language</label><select class="in" id="sLang"><option value="node"' + (bot.runtime === 'node' ? ' selected' : '') + '>Node.js</option><option value="python"' + (bot.runtime === 'python' ? ' selected' : '') + '>Python</option></select></div><div style="grid-column:1/-1"><label class="l">Start command</label><input class="in mono" id="sStart" value="' + esc(bot.start_cmd) + '" /><p class="note">Allowed: <span class="url">npm start</span>, <span class="url">npm run script</span>, <span class="url">node file.js</span> or <span class="url">python file.py</span>.</p></div></div><div style="grid-column:1/-1"><label class="chk"><input type="checkbox" id="sAuto"' + (bot.auto_restart !== false ? ' checked' : '') + ' /> Restart my bot automatically if it crashes</label><p class="note">If off, the bot stays stopped after a crash so you can read the logs first.</p></div><div style="grid-column:1/-1"><label class="l">Crash alert (optional)</label><input class="in mono" id="sHook" placeholder="' + (bot.has_webhook ? 'A webhook is saved. Paste a new one to replace it, or type - to remove it.' : 'https://discord.com/api/webhooks/…') + '" autocomplete="off" /><p class="note">Create a webhook in a Discord channel (Channel settings, Integrations, Webhooks). We post a message there when your bot stops unexpectedly.</p></div></div><div class="err" id="sErr"></div><div style="margin-top:12px"><button class="btn btn-p sm" id="sSave">Save changes</button></div></div>' +
      '<div class="panel" style="margin-top:14px"><h3>Backup</h3><p>Download all files of this bot as a zip. Environment variables are never included.</p><a class="btn btn-g sm" href="/api/bots/' + esc(bot.id) + '/export">Download zip</a></div>' +
      '<div class="panel" style="margin-top:14px;border-color:rgba(240,101,95,.3)"><h3 style="color:var(--red)">Danger zone</h3><p>Deleting a bot removes its files and variables permanently.</p><button class="btn btn-d sm" id="sDel">Delete this bot</button></div>';
    $('#sSave').onclick = async function () { try { var body = { name: $('#sName').value, runtime: $('#sLang').value, start_cmd: $('#sStart').value, auto_restart: $('#sAuto').checked }; var hk = $('#sHook').value.trim(); if (hk) body.webhook = hk === '-' ? '' : hk; var r = await api('PATCH', '/api/bots/' + bot.id, body); bot.has_webhook = r.has_webhook; bot.auto_restart = r.auto_restart; bot.name = r.name; bot.runtime = r.runtime; bot.start_cmd = r.start_cmd; toast('Saved. Restart the bot to apply.'); } catch (e) { $('#sErr').textContent = e.message; } };
    $('#sDel').onclick = async function () { if (prompt('Type the address "' + bot.slug + '" to delete this bot permanently.') !== bot.slug) return; try { await api('DELETE', '/api/bots/' + bot.id); toast('Bot deleted'); go('/dashboard'); } catch (e) { toast(e.message); } };
  }

  // ---------- other pages ----------
  async function pgActivity() {
    $('#view').innerHTML = '<div class="vh"><div><h1>Activity</h1><p>Your recent actions.</p></div></div><div class="panel act" id="actl"><div class="empty">Loading…</div></div>';
    try { var a = await api('GET', '/api/activity'); $('#actl').innerHTML = a.length ? a.map(function (x) { return '<div><i style="background:#3ecf8e"></i>' + esc(x.action.replace(/_/g, ' ')) + (x.bot ? ' · ' + esc(x.bot) : '') + (x.detail ? ' <small style="color:var(--mut)">' + esc(x.detail) + '</small>' : '') + '<span>' + new Date(x.at).toLocaleString('en-GB') + '</span></div>'; }).join('') : '<div class="empty">Nothing yet.</div>'; } catch (e) { $('#actl').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }
  function pgAccount() {
    $('#view').innerHTML = '<div class="vh"><div><h1>Account</h1></div></div><div class="two"><div class="panel"><h3>Profile</h3><p>From your Discord account.</p><div class="bt"><span class="av" style="width:54px;height:54px">' + (me.avatar ? '<img src="' + esc(me.avatar) + '" alt="" width="54" height="54" style="border-radius:50%">' : esc((me.username || '?')[0].toUpperCase())) + '</span><div><h3 style="margin:0">' + esc(me.username) + '</h3><small style="color:var(--mut)">Discord ID ' + esc(me.id) + '</small></div></div></div><div class="panel"><h3>Free plan</h3><p>The same limits apply to everyone.</p><ul class="ul"><li>3 bots</li><li>' + esc(me.limits.memoryMb) + ' MB memory per bot</li><li>150 MB disk per bot</li></ul></div></div><div class="panel" style="margin-top:14px"><h3>API tokens</h3><p>Let your own scripts or an outside AI tool manage your bots. A token can do everything you can do with your bots, so treat it like a password. Max 5.</p><div id="tk"></div><div class="rowb" style="margin-top:10px"><input class="in" id="tkN" maxlength="40" placeholder="Token name, e.g. my AI" style="max-width:260px" /><button class="btn btn-g sm" id="tkA">Create token</button></div><p class="note">API documentation: <a href="/ai-guide.md" target="_blank" rel="noopener" style="color:var(--ac2)">/ai-guide.md</a></p></div><div class="panel" style="margin-top:14px"><h3>Log out</h3><p>You will need to log in with Discord again.</p><button class="btn btn-d sm" id="lo">Log out</button></div>';
    async function loadTk() { try { var l = await api('GET', '/api/tokens'); $('#tk').innerHTML = l.length ? l.map(function (t) { return '<div class="bk"><div><b>' + esc(t.name) + '</b><small>created ' + esc(new Date(t.created_at).toLocaleDateString()) + '</small></div><button class="btn btn-d sm" data-td="' + esc(t.id) + '">Delete</button></div>'; }).join('') : '<small style="color:var(--mut)">No tokens yet.</small>'; $$('[data-td]').forEach(function (b) { b.onclick = async function () { await api('DELETE', '/api/tokens/' + b.dataset.td); loadTk(); }; }); } catch (e) { $('#tk').textContent = e.message; } }
    loadTk();
    $('#tkA').onclick = async function () { try { var r = await api('POST', '/api/tokens', { name: $('#tkN').value }); $('#tkN').value = ''; $('#tk').insertAdjacentHTML('afterbegin', '<div class="tokshow"><b>Copy your token now. It is shown only once.</b><code>' + esc(r.token) + '</code><button class="btn btn-g sm" id="tkC">Copy</button></div>'); $('#tkC').onclick = function () { copyText(r.token); }; setTimeout(loadTk, 100); } catch (e) { toast(e.message); } };
    $('#lo').onclick = async function () { await api('POST', '/auth/logout', {}).catch(function () {}); me = null; location.href = '/'; };
  }
  function pgHelp() {
    var steps = [
      ['Create the Discord bot', 'Open discord.com/developers/applications, press New Application, then open the Bot page and press Reset Token. Copy the token. Never share it with anyone.'],
      ['Create the bot here', 'Press New bot, pick the Discord.js or discord.py starter and a name. It already contains a working /ping command.'],
      ['Add your token', 'Open the Environment tab, add a variable called DISCORD_TOKEN, paste the token as value and press Save.'],
      ['Press Start', 'The Console tab shows "Logged in as ..." when it works. If something is wrong, a hint appears above the console.'],
      ['Invite the bot', 'In the Developer Portal open OAuth2, URL Generator, tick bot and applications.commands, open the link and pick your server.'],
      ['Change it', 'Edit index.js (or main.py) in the Files tab, press Save and then Restart. Or ask the AI helper tab to do it for you.']];
    var faq = [
      ['My bot says it is Offline', 'Press Start. If it stops again, read the console. The most common reason is a wrong or missing DISCORD_TOKEN.'],
      ['Where do I put my token?', 'Only in the Environment tab, never in your code. Values there are encrypted and cannot be read back, only replaced.'],
      ['How do I add a package?', 'Node: add it under dependencies in package.json. Python: add a line to requirements.txt. Then Restart. Packages are installed automatically.'],
      ['Why was my bot stopped?', 'Bots that use too much memory, CPU or disk, or crash over and over, are stopped to protect everyone. The console tells you which.'],
      ['Can I keep files between restarts?', 'Files you edit in the panel are kept. Files your bot creates while running (like a local database) may be lost on a restart, so use an external database for important data.'],
      ['Can my bot have a website?', 'Yes. Open the Dashboard tab of your bot. You get an address, Log in with Discord and access rules. The easiest start is the Bot + web dashboard starter.'],
      ['Why only 3 bots?', 'The service is free and runs on small hardware, so every account gets the same hard limit. The limit is also applied per network to stop duplicate accounts.']];
    $('#view').innerHTML = '<div class="vh"><div><h1>Help and rules</h1><p>New to this? Follow the six steps below.</p></div></div>' +
      '<div class="panel"><h3>Quick start</h3><ol class="steps">' + steps.map(function (x) { return '<li><b>' + x[0] + '</b><span>' + x[1] + '</span></li>'; }).join('') + '</ol></div>' +
      '<div class="panel" style="margin-top:14px"><h3>Working with an AI</h3><p>You can let an AI write your bot. Either use the <b>AI helper</b> tab of a bot (it edits your files directly), or copy this guide into ChatGPT, Claude or any other AI so it knows how this platform works.</p><div class="rowb"><button class="btn btn-p sm" id="hg">Copy guide for my AI</button><a class="btn btn-g sm" href="/ai-guide.md" target="_blank" rel="noopener">Open guide</a></div></div>' +
      '<h3 style="margin:22px 4px 10px">Questions</h3><div class="grid3">' + faq.map(function (x) { return '<div class="card"><h3>' + x[0] + '</h3><p>' + x[1] + '</p></div>'; }).join('') + '</div>' +
      '<h3 style="margin:22px 4px 10px">Limits and rules</h3><div class="grid3">' + [
        ['Limits', '3 bots per account. Each bot gets ' + me.limits.memoryMb + ' MB memory, 150 MB disk and a fair share of CPU. A bot that goes over a limit is stopped.'],
        ['Crashes', 'A crashed bot restarts with a growing delay (you can switch this off in Settings). After five crashes in ten minutes it stops.'],
        ['Rules', 'No mining, spam, selfbots, DDoS or scanning tools, proxies or anything against the Discord Terms. Violations are stopped and accounts can be suspended. Creating extra accounts to get more bots is not allowed.']].map(function (x) { return '<div class="card"><h3>' + x[0] + '</h3><p>' + x[1] + '</p></div>'; }).join('') + '</div>';
    $('#hg').onclick = async function () { try { var r = await fetch('/ai-guide.md'); copyText(await r.text()); } catch (e) { toast('Could not load the guide'); } };
  }
  async function pgAdmin() {
    if (!me.admin) return notFound();
    $('#view').innerHTML = '<div class="vh"><div><h1>Admin</h1><p>All bots on the platform.</p></div></div><div class="panel" id="adm"><div class="empty">Loading…</div></div>';
    try {
      var l = await api('GET', '/api/admin/bots');
      $('#adm').innerHTML = l.length ? l.map(function (b) { return '<div class="bk"><div><b>' + esc(b.name) + '</b> <small>/' + esc(b.slug) + ' · ' + esc(b.username) + (b.banned ? ' · BANNED' : '') + '</small><small>' + esc(b.status) + ' (wants ' + esc(b.desired) + ')</small></div><div class="rowb"><button class="btn btn-g sm" data-stop="' + esc(b.id) + '">Stop</button><button class="btn btn-g sm" data-doff="' + esc(b.id) + '">Dashboard off</button><button class="btn btn-d sm" data-ban="' + esc(b.owner) + '">Ban owner</button></div></div>'; }).join('') : '<div class="empty">No bots.</div>';
      $$('[data-stop]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/stop/' + b.dataset.stop, {}); toast('Stopped'); pgAdmin(); } catch (e) { toast(e.message); } }; });
      $$('[data-doff]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/dash/' + b.dataset.doff, { off: true }); toast('Dashboard switched off'); } catch (e) { toast(e.message); } }; });
      $$('[data-ban]').forEach(function (b) { b.onclick = async function () { if (!confirm('Ban this user and stop all their bots?')) return; try { await api('POST', '/api/admin/ban', { id: b.dataset.ban }); toast('Banned'); pgAdmin(); } catch (e) { toast(e.message); } }; });
      var ips = await api('GET', '/api/admin/ips');
      $('#view').insertAdjacentHTML('beforeend', '<div class="panel" style="margin-top:14px"><h3>Networks with several accounts</h3><p>Network ids are anonymous hashes. Allow a network (for example a school or family) so its users can use the full limit.</p><div id="ipl">' + (ips.length ? ips.map(function (r) { return '<div class="bk"><div><b class="mono">' + esc(String(r.ip_hash).slice(0, 10)) + '…</b> <small>' + r.accounts.map(function (u) { return esc(u.username) + ' (' + esc(u.bots) + ' bots' + (u.banned ? ', banned' : '') + ')'; }).join(', ') + (r.allowlisted ? ' · allowed' : '') + '</small></div><button class="btn btn-g sm" data-ia="' + esc(r.ip_hash) + '" data-al="' + (r.allowlisted ? '0' : '1') + '">' + (r.allowlisted ? 'Remove allow' : 'Allow') + '</button></div>'; }).join('') : '<small style="color:var(--mut)">Nothing to show.</small>') + '</div></div>');
      $$('[data-ia]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/ip-allow', { ip_hash: b.dataset.ia, allow: b.dataset.al === '1' }); pgAdmin(); } catch (e) { toast(e.message); } }; });
    } catch (e) { $('#adm').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }

  route();
})();
