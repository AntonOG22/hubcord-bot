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
    $('#view').innerHTML = h;
    every(async function () { try { bots = await api('GET', '/api/bots'); sidebar(); if (location.pathname === '/dashboard') pgDashQuiet(); } catch (e) {} }, 6000);
  }
  function pgDashQuiet() { $$('.bot[href]').forEach(function (el) { var b = bots.filter(function (x) { return '/' + x.slug === el.getAttribute('href'); })[0]; var p = $('.st', el); if (b && p) p.outerHTML = pill(b); }); }

  // ---------- new bot ----------
  function slugify(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30); }
  function pgNew() {
    if (bots.length >= 3) { $('#view').innerHTML = '<div class="vh"><div><h1>New bot</h1></div></div><div class="panel"><h3>You reached the free limit</h3><p>Every account can host up to 3 bots. Delete a bot to free a slot.</p><a class="btn btn-p sm" href="/dashboard" data-nav>Back to my bots</a></div>'; return; }
    var src = 'empty';
    $('#view').innerHTML = '<div class="vh"><div><h1>New bot</h1><p>Set up your bot in a minute.</p></div></div><div class="panel"><div class="fg">' +
      '<div><label class="l">Bot name</label><input class="in" id="nName" maxlength="40" placeholder="My music bot" /></div>' +
      '<div><label class="l">Panel address</label><div class="slugrow"><span>' + esc(location.host) + '/</span><input class="in mono" id="nSlug" maxlength="30" placeholder="my-music-bot" /></div></div>' +
      '<div><label class="l">Language</label><select class="in" id="nLang"><option value="node">Node.js</option><option value="python">Python</option></select></div>' +
      '<div><label class="l">Start command</label><input class="in mono" id="nStart" value="node index.js" /></div></div>' +
      '<label class="l" style="margin-top:18px">Where is your code?</label><div class="opts" id="nSrc">' +
      '<button class="opt on" data-s="empty"><h4>Start empty</h4><p>Write your code in the browser.</p></button><button class="opt" data-s="github"><h4>GitHub repository</h4><p>Import a public repo.</p></button><button class="opt" data-s="upload"><h4>Upload a zip</h4><p>Text files only, up to 4 MB.</p></button></div>' +
      '<div id="nExtra" style="margin-top:14px"></div><div class="err" id="nErr"></div><div style="margin-top:12px"><button class="btn btn-p" id="nGo">Create bot</button></div>' +
      '<p class="note">Your token goes into the Environment tab after the bot is created.</p></div>';
    var slugEdited = false;
    $('#nName').oninput = function () { if (!slugEdited) $('#nSlug').value = slugify(this.value); };
    $('#nSlug').oninput = function () { slugEdited = true; this.value = this.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); };
    function defStart() { var l = $('#nLang').value; $('#nStart').value = l === 'python' ? 'python main.py' : (src === 'empty' ? 'node index.js' : 'npm start'); }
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
        var b = await api('POST', '/api/bots', { name: name, slug: slug, runtime: $('#nLang').value, start_cmd: $('#nStart').value, source: src, repo: src === 'github' ? $('#nRepo').value : undefined });
        if (file) await api('POST', '/api/bots/' + b.id + '/upload', undefined, await file.arrayBuffer());
        toast('Bot created'); go('/' + b.slug + '#env');
      } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = 'Create bot'; }
    };
  }

  // ---------- bot panel ----------
  function pgBot(bot, tab) {
    var tabs = ['console', 'files', 'env', 'settings']; if (tabs.indexOf(tab) < 0) tab = 'console';
    var url = location.origin + '/' + bot.slug;
    $('#view').innerHTML = '<div class="vh"><div><h1>' + esc(bot.name) + ' <span id="bst" style="vertical-align:middle;margin-left:8px">' + pill(bot) + '</span></h1><p>' + LANG[bot.runtime] + ' · <span class="url">' + esc(url) + '</span></p></div>' +
      '<div class="sp pwr"><button class="btn btn-g sm" id="pStart">Start</button><button class="btn btn-g sm" id="pRestart">Restart</button><button class="btn btn-d sm" id="pStop">Stop</button>' + (bot.source === 'github' ? '<button class="btn btn-p sm" id="pDeploy">Deploy from GitHub</button>' : '') + '</div></div>' +
      '<div class="tabs">' + tabs.map(function (t) { return '<button data-t="' + t + '" class="' + (t === tab ? 'on' : '') + '">' + { console: 'Console', files: 'Files', env: 'Environment', settings: 'Settings' }[t] + '</button>'; }).join('') + '</div><div id="tab"></div>';
    $$('.tabs button').forEach(function (b) { b.onclick = function () { history.replaceState(null, '', '/' + bot.slug + '#' + b.dataset.t); clearTimers(); pgBot(bot, b.dataset.t); }; });
    async function power(action, path) { try { var r = await api('POST', '/api/bots/' + bot.id + (path || '/power'), path ? undefined : { action: action }); bot.status = r.status; bot.desired = r.desired; $('#bst').innerHTML = pill(bot); toast(action === 'stop' ? 'Stopping…' : 'Starting…'); } catch (e) { toast(e.message); } }
    $('#pStart').onclick = function () { power('start'); }; $('#pRestart').onclick = function () { power('restart'); }; $('#pStop').onclick = function () { power('stop'); };
    var d = $('#pDeploy'); if (d) d.onclick = function () { d.disabled = true; d.textContent = 'Downloading…'; power('deploy', '/deploy').then(function () { d.disabled = false; d.textContent = 'Deploy from GitHub'; }); };
    ({ console: tabConsole, files: tabFiles, env: tabEnv, settings: tabSettings })[tab](bot);
  }
  function fmtUp(s) { var d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60; return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm ' + (s % 60) + 's'; }
  function tabConsole(bot) {
    $('#tab').innerHTML = '<div class="gs"><div class="g"><span>State</span><b id="gS">–</b></div><div class="g"><span>Memory</span><b id="gM">–</b></div><div class="g"><span>CPU · Uptime</span><b id="gC">–</b></div></div><div class="term" id="term"><div class="ln"><span class="t">Waiting for output…</span></div></div><div class="note">Showing the latest output. The log is kept in memory and is cleared when the bot is deployed again.</div>';
    var after = 0, lines = [], term = $('#term');
    async function poll() {
      try {
        var r = await api('GET', '/api/bots/' + bot.id + '/logs?after=' + after);
        if (r.lines.length) { lines = lines.concat(r.lines).slice(-300); after = r.next; var atEnd = term.scrollTop + term.clientHeight >= term.scrollHeight - 30; term.innerHTML = lines.map(function (l) { return '<div class="ln"><span class="t">' + new Date(l.t).toLocaleTimeString('en-GB') + '</span> <span class="' + (l.s === 'err' ? 'e' : l.s === 'sys' ? 'b' : '') + '">' + esc(l.m) + '</span></div>'; }).join(''); if (atEnd) term.scrollTop = term.scrollHeight; }
        else if (r.next < after) { after = 0; lines = []; }
        var s = ST[r.state] || ST.stopped; $('#gS').textContent = s[1]; bot.status = r.state; $('#bst').innerHTML = pill(bot);
        $('#gM').textContent = r.stats ? r.stats.rss + ' / ' + r.stats.memLimit + ' MB' : '–'; $('#gC').textContent = r.stats ? r.stats.cpu + '% · ' + (r.stats.uptime ? fmtUp(r.stats.uptime) : '–') : '–';
      } catch (e) { $('#gS').textContent = 'Runner unavailable'; }
    }
    poll(); every(poll, 2000);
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
  function tabSettings(bot) {
    $('#tab').innerHTML = '<div class="panel"><h3>General</h3><p>Name, language and how your bot is started.</p><div class="fg"><div><label class="l">Bot name</label><input class="in" id="sName" maxlength="40" value="' + esc(bot.name) + '" /></div><div><label class="l">Language</label><select class="in" id="sLang"><option value="node"' + (bot.runtime === 'node' ? ' selected' : '') + '>Node.js</option><option value="python"' + (bot.runtime === 'python' ? ' selected' : '') + '>Python</option></select></div><div style="grid-column:1/-1"><label class="l">Start command</label><input class="in mono" id="sStart" value="' + esc(bot.start_cmd) + '" /><p class="note">Allowed: <span class="url">npm start</span>, <span class="url">npm run script</span>, <span class="url">node file.js</span> or <span class="url">python file.py</span>.</p></div></div><div class="err" id="sErr"></div><div style="margin-top:12px"><button class="btn btn-p sm" id="sSave">Save changes</button></div></div>' +
      '<div class="panel" style="margin-top:14px;border-color:rgba(240,101,95,.3)"><h3 style="color:var(--red)">Danger zone</h3><p>Deleting a bot removes its files and variables permanently.</p><button class="btn btn-d sm" id="sDel">Delete this bot</button></div>';
    $('#sSave').onclick = async function () { try { var r = await api('PATCH', '/api/bots/' + bot.id, { name: $('#sName').value, runtime: $('#sLang').value, start_cmd: $('#sStart').value }); bot.name = r.name; bot.runtime = r.runtime; bot.start_cmd = r.start_cmd; toast('Saved. Restart the bot to apply.'); } catch (e) { $('#sErr').textContent = e.message; } };
    $('#sDel').onclick = async function () { if (prompt('Type the address "' + bot.slug + '" to delete this bot permanently.') !== bot.slug) return; try { await api('DELETE', '/api/bots/' + bot.id); toast('Bot deleted'); go('/dashboard'); } catch (e) { toast(e.message); } };
  }

  // ---------- other pages ----------
  async function pgActivity() {
    $('#view').innerHTML = '<div class="vh"><div><h1>Activity</h1><p>Your recent actions.</p></div></div><div class="panel act" id="actl"><div class="empty">Loading…</div></div>';
    try { var a = await api('GET', '/api/activity'); $('#actl').innerHTML = a.length ? a.map(function (x) { return '<div><i style="background:#3ecf8e"></i>' + esc(x.action.replace(/_/g, ' ')) + (x.bot ? ' · ' + esc(x.bot) : '') + (x.detail ? ' <small style="color:var(--mut)">' + esc(x.detail) + '</small>' : '') + '<span>' + new Date(x.at).toLocaleString('en-GB') + '</span></div>'; }).join('') : '<div class="empty">Nothing yet.</div>'; } catch (e) { $('#actl').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }
  function pgAccount() {
    $('#view').innerHTML = '<div class="vh"><div><h1>Account</h1></div></div><div class="two"><div class="panel"><h3>Profile</h3><p>From your Discord account.</p><div class="bt"><span class="av" style="width:54px;height:54px">' + (me.avatar ? '<img src="' + esc(me.avatar) + '" alt="" width="54" height="54" style="border-radius:50%">' : esc((me.username || '?')[0].toUpperCase())) + '</span><div><h3 style="margin:0">' + esc(me.username) + '</h3><small style="color:var(--mut)">Discord ID ' + esc(me.id) + '</small></div></div></div><div class="panel"><h3>Free plan</h3><p>The same limits apply to everyone.</p><ul class="ul"><li>3 bots</li><li>' + esc(me.limits.memoryMb) + ' MB memory per bot</li><li>150 MB disk per bot</li></ul></div></div><div class="panel" style="margin-top:14px"><h3>Log out</h3><p>You will need to log in with Discord again.</p><button class="btn btn-d sm" id="lo">Log out</button></div>';
    $('#lo').onclick = async function () { await api('POST', '/auth/logout', {}).catch(function () {}); me = null; location.href = '/'; };
  }
  function pgHelp() {
    $('#view').innerHTML = '<div class="vh"><div><h1>Help and rules</h1></div></div><div class="grid3">' + [
      ['Getting started', 'Create a bot, add your token in Environment, then press Start. The Console tab shows what your bot prints.'],
      ['Node.js bots', 'We run npm install from your package.json (install scripts are disabled) and then your start command, for example npm start.'],
      ['Python bots', 'We install requirements.txt and run your file, for example python main.py. Use print(..., flush=True) for instant logs.'],
      ['Limits', '3 bots per account. Each bot gets ' + me.limits.memoryMb + ' MB memory, 150 MB disk and a fair share of CPU. A bot that goes over a limit is stopped.'],
      ['Crashes', 'A crashed bot restarts with a growing delay. After five crashes in ten minutes it stops. Fix the problem and press Start.'],
      ['Rules', 'No mining, spam, selfbots, DDoS or scanning tools, proxies or anything against the Discord Terms. Violations are stopped and accounts can be suspended.']].map(function (x) { return '<div class="card"><h3>' + x[0] + '</h3><p>' + x[1] + '</p></div>'; }).join('') + '</div>';
  }
  async function pgAdmin() {
    if (!me.admin) return notFound();
    $('#view').innerHTML = '<div class="vh"><div><h1>Admin</h1><p>All bots on the platform.</p></div></div><div class="panel" id="adm"><div class="empty">Loading…</div></div>';
    try {
      var l = await api('GET', '/api/admin/bots');
      $('#adm').innerHTML = l.length ? l.map(function (b) { return '<div class="bk"><div><b>' + esc(b.name) + '</b> <small>/' + esc(b.slug) + ' · ' + esc(b.username) + (b.banned ? ' · BANNED' : '') + '</small><small>' + esc(b.status) + ' (wants ' + esc(b.desired) + ')</small></div><div class="rowb"><button class="btn btn-g sm" data-stop="' + esc(b.id) + '">Stop</button><button class="btn btn-d sm" data-ban="' + esc(b.owner) + '">Ban owner</button></div></div>'; }).join('') : '<div class="empty">No bots.</div>';
      $$('[data-stop]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/stop/' + b.dataset.stop, {}); toast('Stopped'); pgAdmin(); } catch (e) { toast(e.message); } }; });
      $$('[data-ban]').forEach(function (b) { b.onclick = async function () { if (!confirm('Ban this user and stop all their bots?')) return; try { await api('POST', '/api/admin/ban', { id: b.dataset.ban }); toast('Banned'); pgAdmin(); } catch (e) { toast(e.message); } }; });
    } catch (e) { $('#adm').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }

  route();
})();
