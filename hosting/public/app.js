(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return [].slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var RESERVED = ['', 'images', 'dashboard', 'new', 'activity', 'admin', 'account', 'help'];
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
    if (!r.ok) { if (j && j.error === 'terms_required') { showTerms(); throw new Error('Please accept the terms first.'); } throw new Error((j && j.error) || 'Something went wrong.'); }
    return j;
  }

  // ---------- routing ----------
  function go(path, replace) { history[replace ? 'replaceState' : 'pushState'](null, '', path); route(); }
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[data-nav]');
    if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); $('#side').classList.remove('open'); go(a.getAttribute('href')); }
  });
  // in-page links on the landing page (How it works, Features, ...): scroll there, do not re-render the page
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href^="#"]');
    if (!a || a.getAttribute('href').length < 2 || a.hasAttribute('data-em') || $('#landing').classList.contains('hidden')) return;
    var t; try { t = document.querySelector(a.getAttribute('href')); } catch (x) { t = null; }
    if (!t) return;
    e.preventDefault(); t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    history.replaceState(null, '', a.getAttribute('href'));
  });
  $('#side').addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b) return;
    var act = b.dataset.act; $('#side').classList.remove('open');
    if (act === 'search') return palette();
    if (act === 'keys') return shortcuts();
    if (act === 'tour') return tour();
    if (act === 'tokens') return go('/account');
    if (act === 'ai') return go(bots.length ? '/' + bots[0].slug + '#ai' : '/new');
  });
  window.addEventListener('popstate', function () { if (!location.pathname.replace(/\/+$/, '') && !$('#landing').classList.contains('hidden')) return; route(); });
  $('#menu').onclick = function () { $('#side').classList.toggle('open'); };

  function show(id) { ['landing', 'app'].forEach(function (x) { $('#' + x).classList.toggle('hidden', x !== id); }); $('#boot').classList.add('hidden'); window.scrollTo(0, 0); }

  async function route() {
    clearTimers();
    var seg = location.pathname.replace(/^\/+|\/+$/g, '');
    if (!me) { try { me = await api('GET', '/api/me'); } catch (e) { me = null; } }
    if (seg === '') return landing();
    if (!me) { location.href = '/auth/login'; return; }
    show('app');
    if (me.terms_ok === false) showTerms();
    watchCrashes();
    try { if (!localStorage.getItem('tour') && !window.__toured) { window.__toured = true; setTimeout(tour, 600); } } catch (e) {}
    $('#me').innerHTML = '<span class="av">' + (me.avatar ? '<img src="' + esc(me.avatar) + '" alt="" width="30" height="30" style="border-radius:50%;display:block">' : esc((me.username || '?')[0].toUpperCase())) + '</span>' + esc(me.username);
    profileMenu();
    if (me.admin) $('#navAdmin').classList.remove('hidden');
    try { bots = await api('GET', '/api/bots'); } catch (e) { bots = []; }
    sidebar();
    var page = { dashboard: pgDash, new: pgNew, activity: pgActivity, admin: pgAdmin, account: pgAccount, help: pgHelp, images: pgImages }[seg];
    if (page) { $('#crumb').innerHTML = '<b>' + esc({ dashboard: 'My bots', new: 'New bot', activity: 'Activity', admin: 'Admin', account: 'Account', help: 'Help and rules', images: 'Images' }[seg]) + '</b>'; return page(); }
    var bot = bots.filter(function (b) { return b.slug === seg; })[0];
    if (!bot) return notFound();
    $('#crumb').innerHTML = '<a href="/dashboard" data-nav style="color:var(--dim)">My bots</a> / <b>' + esc(bot.name) + '</b>';
    pgBot(bot, location.hash.slice(1));
  }
  var DOT = { running: '#3ecf8e', starting: '#ffd166', installing: '#ffd166', queued: '#ffd166', crashed: '#ff6b6b', error: '#ff6b6b' };
  function sidebar() {
    var box = $('#sbBots');
    if (box) {
      box.innerHTML = bots.length ? bots.map(function (b) { return '<a class="nv sub" href="/' + esc(b.slug) + '" data-nav data-r="' + esc(b.slug) + '"><i class="sd" style="background:' + (DOT[b.status] || '#566159') + '"></i><span>' + esc(b.name) + '</span></a>'; }).join('') : '<p class="sbn">No bots yet.</p>';
      var seg = location.pathname.split('/')[1] || '';
      $$('.nv[data-r]').forEach(function (n) { n.classList.toggle('on', n.dataset.r === seg || (!seg && n.dataset.r === 'dashboard')); });
    }
    $('#ncnt').textContent = bots.length; $('#uB').textContent = bots.length + ' / 3'; $('#uBb').style.width = (bots.length / 3 * 100) + '%'; }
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
    h += '<div class="kpis"><div class="kpi"><span>Online</span><b>' + on + ' / ' + bots.length + '</b><em>bots running</em></div><div class="kpi"><span>Free slots</span><b>' + Math.max(0, me.limits.bots - bots.length) + '</b><em>of ' + me.limits.bots + ' bots</em></div><div class="kpi"><span>Memory</span><b>' + esc(me.limits.memoryMb) + ' MB</b><em>for all your bots together</em></div></div>';
    h += '<div class="bots">' + bots.map(function (b, i) {
      return '<a class="bot" href="/' + esc(b.slug) + '" data-nav style="text-decoration:none"><div class="bt"><div class="bav" style="background:' + ['#7af0c0', '#7ab8ff', '#ffd166'][i % 3] + '">' + esc(b.name[0].toUpperCase()) + '</div><div><h3>' + esc(b.name) + '</h3><small>' + LANG[b.runtime] + ' · /' + esc(b.slug) + '</small></div>' + pill(b) + '</div>' + (b.last_exit && b.status !== 'running' ? '<small style="color:var(--mut)">' + esc(b.last_exit) + '</small>' : '') + '</a>';
    }).join('') + (bots.length < 3 ? '<a class="bot new" href="/new" data-nav style="text-decoration:none"><div class="plus">+</div><b>Host a new bot</b><small>' + (3 - bots.length) + ' free slot' + (3 - bots.length > 1 ? 's' : '') + ' left</small></a>' : '') + '</div>';
    if (!bots.length) h += '<div class="panel" style="margin-top:14px"><h3>Welcome. Here is how to start</h3><ol class="steps"><li><b>Create a bot</b><span>Press New bot and pick a starter. It already works.</span></li><li><b>Add your Discord token</b><span>Environment tab, variable DISCORD_TOKEN.</span></li><li><b>Press Start</b><span>Watch the Console tab.</span></li></ol><a class="btn btn-p sm" href="/new" data-nav>Create my first bot</a> <a class="btn btn-g sm" href="/help" data-nav>Read the full tutorial</a></div>';
    $('#view').innerHTML = h;
    api('GET', '/api/platform').then(function (p) { if (!p.available || !$('#view')) return; $('#view').insertAdjacentHTML('beforeend', '<p class="note" style="margin-top:14px">Every account runs on its own server. ' + (p.servers ? p.freeServers + ' of ' + p.servers + ' servers are free right now.' : '') + ' Your bots share the memory of your account (' + esc(me.limits.memoryMb) + ' MB). If you start several bots at once, they may not all fit: the total of their memory settings can not be more than your account has.</p>'); }).catch(function () {});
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
      '<button class="opt on" data-s="tjs"><h4>Discord.js starter</h4><p>Ready-made bot with a /ping command. Best for beginners.</p></button><button class="opt" data-s="tpy"><h4>discord.py starter</h4><p>The same, in Python.</p></button><button class="opt" data-s="tmod"><h4>Moderation bot</h4><p>/kick /ban /timeout /purge with permission checks.</p></button><button class="opt" data-s="tfun"><h4>Fun and utility bot</h4><p>/8ball /dice /poll /avatar /serverinfo and more.</p></button><button class="opt" data-s="tdj"><h4>Bot + web dashboard (Node.js)</h4><p>Includes a dashboard with Discord login.</p></button><button class="opt" data-s="tdp"><h4>Bot + web dashboard (Python)</h4><p>Same, in Python.</p></button><button class="opt" data-s="empty"><h4>Start empty</h4><p>Write your code in the browser.</p></button><button class="opt" data-s="github"><h4>GitHub repository</h4><p>Import a public repo.</p></button><button class="opt" data-s="upload"><h4>Upload a zip</h4><p>Text files only, up to 4 MB.</p></button></div>' +
      '<div id="nExtra" style="margin-top:14px"></div><div class="err" id="nErr"></div><div style="margin-top:12px"><button class="btn btn-p" id="nGo">Create bot</button></div>' +
      '<p class="note">Next step after creating: open the Environment tab and add <b>DISCORD_TOKEN</b> (from the Discord Developer Portal, Bot page). The tutorial in Help explains every click.</p></div>';
    var slugEdited = false;
    $('#nName').oninput = function () { if (!slugEdited) $('#nSlug').value = slugify(this.value); };
    $('#nSlug').oninput = function () { slugEdited = true; this.value = this.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); };
    function defStart() { if (src === 'tjs' || src === 'tdj' || src === 'tmod' || src === 'tfun') $('#nLang').value = 'node'; if (src === 'tpy' || src === 'tdp') $('#nLang').value = 'python'; var l = $('#nLang').value; $('#nStart').value = l === 'python' ? 'python main.py' : (src === 'empty' ? 'node index.js' : 'npm start'); }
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
        var tpl = { tjs: 'discordjs', tpy: 'discordpy', tdj: 'dashjs', tdp: 'dashpy', tmod: 'modjs', tfun: 'funjs' }[src]; var b = await api('POST', '/api/bots', { name: name, slug: slug, runtime: $('#nLang').value, start_cmd: $('#nStart').value, source: tpl ? 'empty' : src, template: tpl, repo: src === 'github' ? $('#nRepo').value : undefined });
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
    async function power(action, path) { try { var r = await api('POST', '/api/bots/' + bot.id + (path || '/power'), path ? undefined : { action: action }); bot.status = r.status; bot.desired = r.desired; $('#bst').innerHTML = pill(bot); var gs = $('#gS'); if (gs) gs.textContent = (ST[r.status] || ST.stopped)[1]; bots.forEach(function (x) { if (x.id === bot.id) { x.status = r.status; x.desired = r.desired; } }); sidebar(); toast(action === 'stop' ? 'Stopping…' : 'Starting…'); } catch (e) { toast(e.message); } }
    $('#pStart').onclick = function () { power('start'); }; $('#pRestart').onclick = function () { power('restart'); }; $('#pStop').onclick = function () { power('stop'); };
    var d = $('#pDeploy'); if (d) d.onclick = function () { d.disabled = true; d.textContent = 'Downloading…'; power('deploy', '/deploy').then(function () { d.disabled = false; d.textContent = 'Deploy from GitHub'; }); };
    ({ console: tabConsole, files: tabFiles, env: tabEnv, dash: tabDash, ai: tabAi, settings: tabSettings })[tab](bot);
  }
  function fmtUp(s) { var d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60; return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm ' + (s % 60) + 's'; }
  function spark(arr, max, cls) {
    if (arr.length < 2) return '<svg class="spark ' + cls + '" viewBox="0 0 100 28" preserveAspectRatio="none"></svg>';
    var m = Math.max(max, 1), pts = arr.map(function (v, i) { return (i / (arr.length - 1) * 100).toFixed(1) + ',' + (27 - Math.min(v, m) / m * 25).toFixed(1); }).join(' ');
    return '<svg class="spark ' + cls + '" viewBox="0 0 100 28" preserveAspectRatio="none"><polygon points="0,28 ' + pts + ' 100,28" class="fill"/><polyline points="' + pts + '"/></svg>';
  }
  function tabConsole(bot) {
    $('#tab').innerHTML = '<div class="panel" id="todo" style="margin-bottom:14px;display:none"></div>' +
      '<div class="gs"><div class="g"><span>State</span><b id="gS">–</b></div><div class="g"><span>Memory</span><b id="gM">–</b><div id="sM"></div></div><div class="g"><span>CPU · Uptime</span><b id="gC">–</b><div id="sC"></div></div></div>' +
      '<div class="hint hidden" id="hint"></div>' +
      '<div class="ctools"><input class="in" id="cF" placeholder="Filter the output…" autocomplete="off" /><label class="chk sm"><input type="checkbox" id="cFol" checked /> Follow</label><button class="btn btn-p sm" id="cFix">Auto-fix</button><button class="btn btn-g sm" id="cCopy">Copy</button><button class="btn btn-g sm" id="cDl">Download</button><button class="btn btn-g sm" id="cClr">Clear view</button></div>' +
      '<div class="panel hidden" id="afx" style="margin-bottom:12px"></div>' +
      '<div class="term" id="term"><div class="ln"><span class="t">Waiting for output…</span></div></div>' +
      '<form class="cin" id="cForm"><span class="pr">&gt;</span><input class="in mono" id="cIn" maxlength="500" autocomplete="off" placeholder="Send a line to your bot\'s standard input (optional)" /><button class="btn btn-g sm" type="submit">Send</button></form>' +
      '<div class="note">The log is kept in memory and cleared when the bot is deployed again. Your bot only receives typed lines if it reads standard input.</div>';
    var after = 0, lines = [], term = $('#term'), hM = [], hC = [], dirty = true, filter = '', envNames = null;
    var HINTS = [[/Cannot find module|ModuleNotFoundError|No module named/i, 'A package is missing. Node: add it to package.json under dependencies. Python: add it to requirements.txt. Then press Restart.'], [/TOKEN_INVALID|invalid token|Improper token|An invalid token/i, 'Discord rejected your token. Open the Environment tab, check that DISCORD_TOKEN is the Bot token (not the client secret), save, then Restart.'], [/Used disallowed intents|PrivilegedIntents|disallowed intents/i, 'Your bot asks for an intent that is switched off. In the Discord Developer Portal open your app, Bot page, and enable the Message Content / Server Members intent, or remove it from your code.'], [/EADDRINUSE|address already in use/i, 'Your bot tries to open a web port that is already used. Use process.env.PORT, and only if you want a web dashboard.'], [/out of memory|heap out of memory|MemoryError|Memory limit/i, 'Your bot uses more memory than allowed. Cache less data, or remove unused libraries.'], [/SyntaxError|IndentationError/i, 'There is a typo in your code. The line above shows the file and line number. Fix it in the Files tab and press Restart.'], [/KeyError|undefined.*DISCORD_TOKEN|environ/i, 'A variable is missing. Add it in the Environment tab, then Restart.'], [/ENOENT|can.t open file|no such file/i, 'A file was not found. Check the start command in Settings and the file name in the Files tab.'], [/Missing Permissions|DiscordAPIError\[50013\]/i, 'The bot lacks a permission on that server. Re-invite it with more permissions (Environment tab has an invite link builder) or raise its role.'], [/Missing Access|DiscordAPIError\[50001\]/i, 'The bot cannot see that channel or server. Check the channel permissions for the bot role.']];
    $('#cFix').onclick = async function () {
      var b = this, box = $('#afx'); b.disabled = true; b.textContent = 'Checking…';
      function show(r, applied) {
        var h = '<h3>Auto-fix <span class="muted" style="font-weight:400;font-size:12px">· rules, no AI</span></h3>';
        if (r.fixes.length) h += '<ul class="todo">' + r.fixes.map(function (f) { return '<li class="ok"><i>✓</i><span><b class="mono">' + esc(f.path) + '</b><br>' + f.notes.map(esc).join('<br>') + '</span></li>'; }).join('') + '</ul>';
        if (r.notes.length) h += '<p class="note">' + r.notes.map(esc).join('<br>') + '</p>';
        if (!r.fixes.length && !r.notes.length) h += '<p class="note">I checked every JavaScript/Python file, package.json and the missing packages and found nothing to repair. If the bot still misbehaves, look at the console output or use the AI helper.</p>';
        if (r.fixes.length) h += applied ? '<p class="note">Applied. Restarting your bot…</p>' : '<button class="btn btn-p sm" id="afxGo">Apply these fixes and restart</button> <button class="btn btn-g sm" id="afxNo">Not now</button>';
        box.innerHTML = h; box.classList.remove('hidden');
        var go = $('#afxGo'); if (go) go.onclick = async function () { go.disabled = true; try { var r2 = await api('POST', '/api/bots/' + bot.id + '/autofix', { apply: true }); show(r2, true); await api('POST', '/api/bots/' + bot.id + '/power', { action: 'restart' }); toast('Fixes applied, bot restarting'); } catch (e) { toast(e.message || 'Could not apply'); go.disabled = false; } };
        var no = $('#afxNo'); if (no) no.onclick = function () { box.classList.add('hidden'); };
      }
      try { show(await api('POST', '/api/bots/' + bot.id + '/autofix', {}), false); } catch (e) { toast(e.message || 'Check failed'); }
      b.disabled = false; b.textContent = 'Auto-fix';
    };
    function hintFor(text) { for (var i = 0; i < HINTS.length; i++) if (HINTS[i][0].test(text)) return HINTS[i][1]; return null; }
    function draw() {
      if (!dirty) return; dirty = false;
      var f = filter.toLowerCase(), vis = f ? lines.filter(function (l) { return l.m.toLowerCase().indexOf(f) > -1; }) : lines;
      var atEnd = $('#cFol').checked;
      term.innerHTML = vis.length ? vis.map(function (l) { return '<div class="ln"><span class="t">' + new Date(l.t).toLocaleTimeString('en-GB') + '</span> <span class="' + (l.s === 'err' ? 'e' : l.s === 'sys' ? 'b' : '') + '">' + esc(l.m) + '</span></div>'; }).join('') : '<div class="ln"><span class="t">' + (lines.length ? 'No lines match the filter.' : 'Waiting for output…') + '</span></div>';
      if (atEnd) term.scrollTop = term.scrollHeight;
    }
    function drawHint() { var el = $('#hint'); if (!el) return; var tail = lines.slice(-40).map(function (l) { return l.m; }).join('\n'), h = (bot.status === 'crashed' || bot.status === 'error' || /Error|Traceback/.test(tail)) ? hintFor(tail) : null; el.innerHTML = h ? '<b>What this probably means:</b> ' + esc(h) + ' <button class="btn btn-g sm" id="hintAi" style="margin-left:8px">Fix with AI</button>' : ''; var hb = $('#hintAi'); if (hb) hb.onclick = function () { sessionStorage.setItem('aiPrefill', 'My bot shows this in the console. Please find the cause and fix it in my files:\n\n' + lines.slice(-25).map(function (l) { return l.m; }).join('\n').slice(-2500)); history.replaceState(null, '', '/' + bot.slug + '#ai'); clearTimers(); pgBot(bot, 'ai'); }; el.classList.toggle('hidden', !h); }
    function drawTodo() {
      var el = $('#todo'); if (!el || envNames === null) return;
      var hasTok = envNames.indexOf('DISCORD_TOKEN') > -1, run = bot.status === 'running';
      var items = [[true, 'Bot created', null], [hasTok, 'Add your bot token as DISCORD_TOKEN', '#env'], [run, 'Press Start and wait for "Logged in as …"', null], [run, 'Invite the bot to your server (invite link builder in the Environment tab)', '#env']];
      if (hasTok && run) { el.style.display = 'none'; return; }
      el.style.display = '';
      el.innerHTML = '<h3>Next steps</h3><ul class="todo">' + items.map(function (x) { return '<li class="' + (x[0] ? 'ok' : '') + '"><i>' + (x[0] ? '✓' : '') + '</i>' + (x[1] && x[2] && !x[0] ? '<a href="/' + esc(bot.slug) + x[2] + '" data-nav>' + esc(x[1]) + '</a>' : esc(x[1])) + '</li>'; }).join('') + '</ul>';
    }
    async function poll() {
      try {
        var r = await api('GET', '/api/bots/' + bot.id + '/logs?after=' + after);
        if (r.lines.length) { lines = lines.concat(r.lines).slice(-300); after = r.next; dirty = true; }
        else if (r.next < after) { after = 0; lines = []; dirty = true; }
        var s = ST[r.state] || ST.stopped; $('#gS').textContent = s[1]; bot.status = r.state; $('#bst').innerHTML = pill(bot);
        if (r.stats) { hM.push(r.stats.rss); hC.push(r.stats.cpu); if (hM.length > 60) { hM.shift(); hC.shift(); } }
        $('#gM').textContent = r.stats ? r.stats.rss + ' / ' + r.stats.memLimit + ' MB' : '–'; $('#gC').textContent = r.stats ? r.stats.cpu + '% · ' + (r.stats.uptime ? fmtUp(r.stats.uptime) : '–') : '–';
        $('#sM').innerHTML = spark(hM, r.stats ? r.stats.memLimit : 128, 'm'); $('#sC').innerHTML = spark(hC, 100, 'c');
      } catch (e) { $('#gS').textContent = 'Runner unavailable'; }
      draw(); drawHint(); drawTodo();
    }
    $('#cF').oninput = function () { filter = this.value; dirty = true; draw(); };
    $('#cCopy').onclick = function () { copyText(lines.map(function (l) { return l.m; }).join('\n')); };
    $('#cDl').onclick = function () { var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.map(function (l) { return new Date(l.t).toISOString() + ' ' + l.m; }).join('\n')], { type: 'text/plain' })); a.download = bot.slug + '-log.txt'; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000); };
    $('#cClr').onclick = function () { lines = []; dirty = true; draw(); };
    $('#cForm').onsubmit = async function (e) { e.preventDefault(); var v = $('#cIn').value; if (!v) return; try { await api('POST', '/api/bots/' + bot.id + '/stdin', { line: v }); $('#cIn').value = ''; poll(); } catch (er) { toast(er.message); } };
    api('GET', '/api/bots/' + bot.id + '/env').then(function (l) { envNames = l.map(function (x) { return x.key; }); drawTodo(); }).catch(function () { envNames = []; });
    poll(); every(poll, 2000);
  }
  var SNIPS = {
    js: [['Slash command with a reply', "const { SlashCommandBuilder } = require('discord.js');\n// 1) add this to the commands list you register:\n//    new SlashCommandBuilder().setName('hello').setDescription('Says hello').toJSON()\n// 2) handle it inside client.on(Events.InteractionCreate, ...):\nif (i.isChatInputCommand() && i.commandName === 'hello') {\n  await i.reply(`Hello ${i.user.username}!`);\n}\n"], ['Embed message', "const { EmbedBuilder } = require('discord.js');\nconst embed = new EmbedBuilder()\n  .setColor(0x3ecf8e)\n  .setTitle('Title')\n  .setDescription('Some text')\n  .setFooter({ text: 'Footer' });\nawait i.reply({ embeds: [embed] });\n"], ['Button with click handler', "const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');\nconst row = new ActionRowBuilder().addComponents(\n  new ButtonBuilder().setCustomId('click_me').setLabel('Click me').setStyle(ButtonStyle.Success));\nawait i.reply({ content: 'Press the button', components: [row] });\n// handle it in InteractionCreate:\n// if (i.isButton() && i.customId === 'click_me') await i.reply({ content: 'Clicked!', ephemeral: true });\n"], ['Fetch JSON from an API', "const res = await fetch('https://api.github.com/zen');\nif (!res.ok) throw new Error('Request failed: ' + res.status);\nconst text = await res.text();\nconsole.log(text);\n"], ['Read a secret from the environment', "const apiKey = process.env.API_KEY; // add API_KEY in the Environment tab\nif (!apiKey) console.error('API_KEY is missing');\n"]],
    py: [['Slash command with a reply', "@bot.tree.command(name=\"hello\", description=\"Says hello\")\nasync def hello(interaction: discord.Interaction):\n    await interaction.response.send_message(f\"Hello {interaction.user.name}!\")\n"], ['Embed message', "embed = discord.Embed(title=\"Title\", description=\"Some text\", color=0x3ecf8e)\nembed.set_footer(text=\"Footer\")\nawait interaction.response.send_message(embed=embed)\n"], ['Button with click handler', "class Clicker(discord.ui.View):\n    @discord.ui.button(label=\"Click me\", style=discord.ButtonStyle.success)\n    async def click(self, interaction: discord.Interaction, button: discord.ui.Button):\n        await interaction.response.send_message(\"Clicked!\", ephemeral=True)\n\n# in a command: await interaction.response.send_message(\"Press the button\", view=Clicker())\n"], ['Fetch JSON from an API', "import aiohttp\n\nasync with aiohttp.ClientSession() as session:\n    async with session.get(\"https://api.github.com/zen\") as r:\n        text = await r.text()\nprint(text, flush=True)\n"], ['Read a secret from the environment', "import os\napi_key = os.environ.get(\"API_KEY\")  # add API_KEY in the Environment tab\nif not api_key:\n    print(\"API_KEY is missing\", flush=True)\n"]]
  };
  async function tabFiles(bot) {
    var list = [], cur = null, saved = '', dirty = false, hits = null, jump = 0;
    var BADGE = { js: 'JS', mjs: 'JS', cjs: 'JS', ts: 'TS', py: 'PY', json: '{}', md: 'MD', txt: 'TXT', yml: 'YML', yaml: 'YML', html: 'HTM', css: 'CSS', env: 'ENV' };
    function badge(p) { var e = (p.split('.').pop() || '').toLowerCase(); return '<i class="fb fb-' + (BADGE[e] ? e : 'x') + '">' + (BADGE[e] || '·') + '</i>'; }
    async function load() { list = (await api('GET', '/api/bots/' + bot.id + '/files')).sort(function (a, b) { return a.path.localeCompare(b.path); }); draw(); }
    function lineNos(t) { var n = t.split('\n').length, o = ''; for (var i = 1; i <= n; i++) o += i + '\n'; return o; }
    function stat() { var t = $('#ft').value; $('#fStat').textContent = t.split('\n').length + ' lines · ' + t.length + ' characters'; $('#fGut').textContent = lineNos(t); $('#fDot').classList.toggle('on', t !== saved); dirty = t !== saved; }
    function draw() {
      var seenDirs = {};
      var tree = list.length ? list.map(function (f) {
        var parts = f.path.split('/'), out = '';
        for (var d = 0; d < parts.length - 1; d++) { var dp = parts.slice(0, d + 1).join('/'); if (!seenDirs[dp]) { seenDirs[dp] = 1; out += '<div class="dir" style="padding-left:' + (10 + d * 14) + 'px">▾ ' + esc(parts[d]) + '</div>'; } }
        return out + '<button data-f="' + esc(f.path) + '" class="' + (f.path === cur ? 'on' : '') + '" style="padding-left:' + (10 + (parts.length - 1) * 14) + 'px">' + badge(f.path) + esc(parts[parts.length - 1]) + '</button>';
      }).join('') : '<div class="d">No files yet</div>';
      $('#tab').innerHTML = '<div class="files"><div class="panel tree"><div class="d">' + esc(bot.slug) + '</div>' + tree + '<input class="in sm" id="fQ" placeholder="Search in files…" style="margin-top:10px" />' + (hits ? '<div class="hits">' + (hits.length ? hits.map(function (h, i) { return '<button data-h="' + i + '"><b>' + esc(h.path) + ':' + h.line + '</b> ' + esc(h.text) + '</button>'; }).join('') : '<small style="color:var(--mut);padding:6px 10px">No matches.</small>') + '</div>' : '') + '<div class="rowb" style="margin-top:10px;flex-wrap:wrap"><button class="btn btn-g sm" id="fNew">New file</button><label class="btn btn-g sm" style="cursor:pointer">Upload zip<input type="file" id="fZip" accept=".zip" hidden></label></div></div>' +
        '<div class="ed"><div class="eh"><span class="fname">' + (cur ? esc(cur) + '<b class="dot" id="fDot"></b>' : 'Select a file') + '</span>' + (cur ? '<span class="eact"><select class="in sm" id="fSnip" title="Insert a code example at the cursor"><option value="">Insert example…</option>' + (SNIPS[/\.py$/.test(cur) ? 'py' : 'js'] || []).map(function (x, i) { return '<option value="' + i + '">' + esc(x[0]) + '</option>'; }).join('') + '</select><button class="btn btn-g sm" id="fRen">Rename</button><button class="btn btn-d sm" id="fDel">Delete</button><button class="btn btn-p sm" id="fSave">Save</button></span>' : '') + '</div>' +
        '<div class="edbody"><pre class="gut" id="fGut" aria-hidden="true">1</pre><textarea id="ft" spellcheck="false" wrap="off" ' + (cur ? '' : 'disabled') + '></textarea></div>' +
        '<div class="estat"><span id="fStat">&nbsp;</span><span>Ctrl+S saves · Tab indents</span></div><div class="err" id="fErr"></div><div class="note">Changes apply the next time the bot starts. Press Restart after saving.</div></div></div>';
      $$('.tree button[data-f]').forEach(function (b) { b.onclick = async function () { if (dirty && !confirm('You have unsaved changes in ' + cur + '. Discard them?')) return; try { var f = await api('GET', '/api/bots/' + bot.id + '/files?path=' + encodeURIComponent(b.dataset.f)); cur = f.path; saved = f.content; draw(); $('#ft').value = f.content; stat(); } catch (e) { toast(e.message); } }; });
      var fq = $('#fQ'); if (fq) fq.onkeydown = async function (e) { if (e.key !== 'Enter') return; var q = this.value.trim(); if (q.length < 2) { hits = null; draw(); return; } try { hits = await api('GET', '/api/bots/' + bot.id + '/search?q=' + encodeURIComponent(q)); draw(); $('#fQ').value = q; } catch (er) { toast(er.message); } };
      $$('.hits [data-h]').forEach(function (b) { b.onclick = async function () { var h = hits[+b.dataset.h]; try { var f = await api('GET', '/api/bots/' + bot.id + '/files?path=' + encodeURIComponent(h.path)); cur = f.path; saved = f.content; jump = h.line; draw(); var t = $('#ft'); t.value = f.content; stat(); var pos = 0, ls = f.content.split('\n'); for (var k = 0; k < h.line - 1; k++) pos += ls[k].length + 1; t.focus(); t.setSelectionRange(pos, pos + (ls[h.line - 1] || '').length); t.scrollTop = Math.max(0, (h.line - 4) * 20.5); $('#fGut').scrollTop = t.scrollTop; } catch (e) { toast(e.message); } }; });
      var sn = $('#fSnip'); if (sn) sn.onchange = function () { var l = SNIPS[/\.py$/.test(cur) ? 'py' : 'js'], x = l[+this.value]; this.value = ''; if (!x) return; var t = $('#ft'), a = t.selectionStart; t.value = t.value.slice(0, a) + x[1] + t.value.slice(t.selectionEnd); t.focus(); t.selectionStart = t.selectionEnd = a + x[1].length; stat(); };
      $('#fNew').onclick = function () { var n = prompt('File name (for example config.json or src/utils.js)'); if (!n) return; n = n.trim(); api('PUT', '/api/bots/' + bot.id + '/files', { path: n, content: '' }).then(function () { cur = n; saved = ''; return load().then(function () { $('#ft').value = ''; stat(); }); }).catch(function (e) { toast(e.message); }); };
      $('#fZip').onchange = async function () { var f = this.files[0]; if (!f) return; if (!confirm('This replaces all files of this bot with the zip contents. Continue?')) return; try { var r = await api('POST', '/api/bots/' + bot.id + '/upload', undefined, await f.arrayBuffer()); toast(r.count + ' files uploaded' + (r.skipped ? ', ' + r.skipped + ' skipped' : '')); cur = null; dirty = false; load(); } catch (e) { toast(e.message); } };
      var ta = $('#ft');
      if (cur) {
        ta.oninput = stat; ta.onscroll = function () { $('#fGut').scrollTop = ta.scrollTop; };
        ta.onkeydown = function (e) {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
          else if (e.key === 'Tab') { e.preventDefault(); var s = ta.selectionStart, en = ta.selectionEnd; ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en); ta.selectionStart = ta.selectionEnd = s + 2; stat(); }
        };
      }
      async function save() { try { await api('PUT', '/api/bots/' + bot.id + '/files', { path: cur, content: ta.value }); saved = ta.value; stat(); toast('Saved'); $('#fErr').textContent = ''; } catch (e) { $('#fErr').textContent = e.message; } }
      var sv = $('#fSave'); if (sv) sv.onclick = save;
      var rn = $('#fRen'); if (rn) rn.onclick = async function () { var n = prompt('New name for ' + cur, cur); if (!n || n.trim() === cur) return; n = n.trim(); try { await api('PUT', '/api/bots/' + bot.id + '/files', { path: n, content: ta.value }); await api('DELETE', '/api/bots/' + bot.id + '/files?path=' + encodeURIComponent(cur)); cur = n; saved = ta.value; var keep = ta.value; await load(); $('#ft').value = keep; stat(); toast('Renamed'); } catch (e) { toast(e.message); } };
      var dl = $('#fDel'); if (dl) dl.onclick = async function () { if (!confirm('Delete ' + cur + '?')) return; try { await api('DELETE', '/api/bots/' + bot.id + '/files?path=' + encodeURIComponent(cur)); cur = null; dirty = false; load(); } catch (e) { toast(e.message); } };
    }
    try { await load(); } catch (e) { $('#tab').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }
  async function tabEnv(bot) {
    var rows = [], chk = null;
    try { rows = (await api('GET', '/api/bots/' + bot.id + '/env')).map(function (e) { return { key: e.key, saved: true }; }); } catch (e) {}
    var PRESETS = { basic: ['Basic', 'Read and send messages, embeds, reactions', 85056], mod: ['Moderator', 'Basic plus kick, ban, timeout and delete messages', 1099511721030], admin: ['Administrator', 'Everything. Only if you really need it', 8] };
    function inviteUrl(id, p) { return 'https://discord.com/oauth2/authorize?client_id=' + encodeURIComponent(id) + '&permissions=' + PRESETS[p][2] + '&scope=bot%20applications.commands'; }
    function checkBox() {
      if (!chk) return '<p>Make sure the token works and get an invite link for your server.</p><button class="btn btn-g sm" id="tChk">Check token and create invite link</button>';
      if (!chk.ok) return '<div class="err" style="display:block">' + ({ missing: 'There is no DISCORD_TOKEN saved yet. Add it above and press Save first.', invalid: 'Discord says this token is invalid. Reset it in the Developer Portal (Bot page, Reset Token) and save the new one.', unreadable: 'The saved token could not be read. Please save it again.', unavailable: 'Discord could not be reached. Try again in a minute.' }[chk.reason] || 'Check failed.') + '</div><button class="btn btn-g sm" id="tChk" style="margin-top:10px">Check again</button>';
      return '<div class="bt" style="margin-bottom:12px"><span class="av" style="width:44px;height:44px">' + (chk.avatar ? '<img src="' + esc(chk.avatar) + '" alt="" width="44" height="44" style="border-radius:50%">' : esc((chk.name || '?')[0].toUpperCase())) + '</span><div><b>' + esc(chk.name) + '</b><br><small style="color:var(--ac2)">✓ Token works</small></div></div>' +
        '<label class="l">Permissions for the invite</label><div class="opts" id="tPre">' + Object.keys(PRESETS).map(function (k, i) { return '<button class="opt' + (i === 0 ? ' on' : '') + '" data-p="' + k + '"><h4>' + PRESETS[k][0] + '</h4><p>' + PRESETS[k][1] + '</p></button>'; }).join('') + '</div>' +
        '<div class="rowb" style="margin-top:12px"><input class="in mono" id="tUrl" readonly value="' + esc(inviteUrl(chk.id, 'basic')) + '" /><button class="btn btn-g sm" id="tCopy">Copy</button><a class="btn btn-p sm" id="tOpen" target="_blank" rel="noopener" href="' + esc(inviteUrl(chk.id, 'basic')) + '">Invite</a></div><p class="note">Slash commands need the applications.commands scope, which is included.</p>';
    }
    function draw() {
      var chips = ['DISCORD_TOKEN', 'CLIENT_ID', 'DATABASE_URL', 'API_KEY'].filter(function (c) { return !rows.some(function (r) { return r.key === c; }); });
      $('#tab').innerHTML = '<div class="panel"><h3>Environment variables</h3><p>Your bot reads these like normal environment variables, for example <span class="url">process.env.DISCORD_TOKEN</span> or <span class="url">os.environ["DISCORD_TOKEN"]</span>. They are encrypted and can never be shown again. Leave a saved value empty to keep it.</p>' +
        (chips.length ? '<div class="chips">Quick add: ' + chips.map(function (c) { return '<button class="chip" data-c="' + c + '">+ ' + c + '</button>'; }).join('') + '</div>' : '') +
        '<div id="rows">' + rows.map(function (r, i) { return '<div class="kv"><input class="in mono" data-k="' + i + '" value="' + esc(r.key) + '" placeholder="NAME" ' + (r.saved ? 'readonly' : '') + ' /><input class="in mono" type="password" data-v="' + i + '" autocomplete="new-password" placeholder="' + (r.saved ? '•••••••• saved' : 'value') + '" /><span></span><button class="ib" data-d="' + i + '" title="Remove">✕</button></div>'; }).join('') + '</div><div class="err" id="eErr"></div><div class="rowb" style="margin-top:12px;flex-wrap:wrap"><button class="btn btn-g sm" id="eAdd">+ Add variable</button><button class="btn btn-g sm" id="ePaste">Paste a .env file</button><button class="btn btn-p sm" id="eSave">Save</button></div><p class="note">Press Restart after saving so the bot picks up the new values. Where do I find the token? Developer Portal, your app, Bot page, Reset Token.</p></div>' +
        '<div class="panel" style="margin-top:14px"><h3>Token check and invite link</h3><div id="tBox">' + checkBox() + '</div></div>';
      $$('[data-d]').forEach(function (b) { b.onclick = function () { sync(); rows.splice(+b.dataset.d, 1); draw(); }; });
      $$('[data-c]').forEach(function (b) { b.onclick = function () { sync(); rows.push({ key: b.dataset.c, saved: false }); draw(); var v = $$('[data-v]'); if (v.length) v[v.length - 1].focus(); }; });
      $('#eAdd').onclick = function () { sync(); rows.push({ key: '', saved: false }); draw(); };
      $('#ePaste').onclick = function () {
        var t = prompt('Paste the content of your .env file (lines like NAME=value):'); if (!t) return; sync(); var n = 0;
        t.split(/\r?\n/).forEach(function (ln) { var m = ln.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/); if (!m) return; var v = m[2].replace(/^(['"])(.*)\1$/, '$2'), ex = rows.filter(function (r) { return r.key === m[1]; })[0]; if (ex) ex.value = v; else rows.push({ key: m[1], saved: false, value: v }); n++; });
        toast(n + ' variable(s) added. Check them and press Save.'); draw(); $$('[data-v]').forEach(function (i) { var r = rows[+i.dataset.v]; if (r && r.value) i.value = r.value; });
      };
      $('#eSave').onclick = async function () { sync(); var items = rows.filter(function (r) { return r.key; }).map(function (r) { return { key: r.key, value: r.value ? r.value : (r.saved ? null : '') }; }); try { await api('PUT', '/api/bots/' + bot.id + '/env', { items: items }); rows = items.map(function (i) { return { key: i.key, saved: true }; }); chk = null; toast('Saved'); draw(); } catch (e) { $('#eErr').textContent = e.message; } };
      bindCheck();
    }
    function bindCheck() {
      var b = $('#tChk'); if (b) b.onclick = async function () { b.disabled = true; b.textContent = 'Checking…'; try { chk = await api('POST', '/api/bots/' + bot.id + '/token-check', {}); } catch (e) { chk = { ok: false, reason: 'unavailable' }; toast(e.message); } $('#tBox').innerHTML = checkBox(); bindCheck(); };
      $$('#tPre .opt').forEach(function (o) { o.onclick = function () { $$('#tPre .opt').forEach(function (x) { x.classList.toggle('on', x === o); }); var u = inviteUrl(chk.id, o.dataset.p); $('#tUrl').value = u; $('#tOpen').href = u; }; });
      var c = $('#tCopy'); if (c) c.onclick = function () { copyText($('#tUrl').value); };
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
      return '<div class="panel" style="margin-top:14px"><h3>2. Talk to it</h3><p>Describe what you want, for example <i>"make a /hello command"</i> or <i>"why does my bot crash?"</i>. The helper can read and change this bot\'s files, read the console and restart the bot. It cannot see your environment values.</p><div class="chips" id="cChips">Try: ' + ['Add a /hello command', 'Why does my bot crash?', 'Explain my code in simple words', 'Make the bot reply with a nice embed'].map(function (t) { return '<button class="chip" data-q="' + esc(t) + '">' + esc(t) + '</button>'; }).join('') + '</div><div class="chatlog" id="cl"></div><div class="chatin"><textarea class="in" id="cI" rows="2" maxlength="4000" placeholder="What should your bot do?"></textarea><button class="btn btn-p sm" id="cS">Send</button></div></div>' +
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
      $$('#cChips [data-q]').forEach(function (b) { b.onclick = function () { $('#cI').value = b.dataset.q; send(); }; });
      var pre = sessionStorage.getItem('aiPrefill'); if (pre) { sessionStorage.removeItem('aiPrefill'); $('#cI').value = pre; send(); }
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
    api('GET', '/api/bots/' + bot.id + '/dash-stats').then(function (st) { var el = document.createElement('div'); el.className = 'panel'; el.style.marginTop = '14px'; el.innerHTML = '<h3>Visits</h3><div class="kpis" style="grid-template-columns:repeat(4,1fr);margin-bottom:8px"><div class="kpi"><span>Requests</span><b>' + st.hits + '</b></div><div class="kpi"><span>Logged-in people</span><b>' + st.visitors + '</b></div><div class="kpi"><span>Logins</span><b>' + st.logins + '</b></div><div class="kpi"><span>Offline hits</span><b>' + st.offline + '</b></div></div><p class="note">Counted since ' + esc(new Date(st.since).toLocaleString()) + '. These numbers live in memory and reset when the platform restarts.</p>'; $('#tab').appendChild(el); }).catch(function () {});
    var mode = bot.dash_access;
    $$('#dMode .opt').forEach(function (o) { o.onclick = function () { mode = o.dataset.m; $$('#dMode .opt').forEach(function (x) { x.classList.toggle('on', x === o); }); $('#dAllowBox').style.display = mode === 'allow' ? '' : 'none'; }; });
    $('#dCopy').onclick = function () { copyText(url); };
    $('#dGuide').onclick = async function () { try { var r = await fetch('/ai-guide.md'); copyText(await r.text()); } catch (e) { toast('Could not load the guide'); } };
    $('#dSave').onclick = async function () { try { var r = await api('PATCH', '/api/bots/' + bot.id, { dash_enabled: $('#dOn').checked, dash_access: mode, dash_allow: $('#dAllow').value }); bot.dash_enabled = r.dash_enabled; bot.dash_access = r.dash_access; bot.dash_allow = r.dash_allow; toast('Saved'); } catch (e) { $('#dErr').textContent = e.message; } };
  }
  function tabSettings(bot) {
    $('#tab').innerHTML = '<div class="panel"><h3>General</h3><p>Name, language and how your bot is started.</p><div class="fg"><div><label class="l">Bot name</label><input class="in" id="sName" maxlength="40" value="' + esc(bot.name) + '" /></div><div><label class="l">Language</label><select class="in" id="sLang"><option value="node"' + (bot.runtime === 'node' ? ' selected' : '') + '>Node.js</option><option value="python"' + (bot.runtime === 'python' ? ' selected' : '') + '>Python</option></select></div><div style="grid-column:1/-1"><label class="l">Start command</label><input class="in mono" id="sStart" value="' + esc(bot.start_cmd) + '" /><p class="note">Allowed: <span class="url">npm start</span>, <span class="url">npm run script</span>, <span class="url">node file.js</span> or <span class="url">python file.py</span>.</p></div></div><div style="grid-column:1/-1"><label class="l">Memory for this bot (MB)</label><input class="in" id="sMem" type="number" min="64" max="' + me.limits.memoryMb + '" value="' + (bot.mem_mb || 300) + '" style="max-width:160px" /><p class="note" id="sMemN"></p></div><div style="grid-column:1/-1"><label class="chk"><input type="checkbox" id="sAuto"' + (bot.auto_restart !== false ? ' checked' : '') + ' /> Restart my bot automatically if it crashes</label><p class="note">If off, the bot stays stopped after a crash so you can read the logs first.</p></div><div style="grid-column:1/-1"><label class="l">Crash alert (optional)</label><input class="in mono" id="sHook" placeholder="' + (bot.has_webhook ? 'A webhook is saved. Paste a new one to replace it, or type - to remove it.' : 'https://discord.com/api/webhooks/…') + '" autocomplete="off" /><p class="note">Create a webhook in a Discord channel (Channel settings, Integrations, Webhooks). We post a message there when your bot stops unexpectedly.' + (bot.has_webhook ? ' <button class="btn btn-g sm" id="sHookT" type="button" style="margin-left:8px">Send test alert</button>' : '') + '</p></div><div style="grid-column:1/-1" id="sDmBox"></div></div><div class="err" id="sErr"></div><div style="margin-top:12px"><button class="btn btn-p sm" id="sSave">Save changes</button></div></div>' +
      '<div class="panel" style="margin-top:14px"><h3>Backup</h3><p>Download all files of this bot as a zip. Environment variables are never included.</p><a class="btn btn-g sm" href="/api/bots/' + esc(bot.id) + '/export">Download zip</a></div>' +
      '<div class="panel" style="margin-top:14px"><h3>Duplicate</h3><p>Make a copy of this bot\'s files as a new bot, for example to try changes safely. Variables like your token are not copied. It uses one of your 3 slots.</p><button class="btn btn-g sm" id="sClone">Duplicate this bot</button></div>' +
      '<div class="panel" style="margin-top:14px;border-color:rgba(240,101,95,.3)"><h3 style="color:var(--red)">Danger zone</h3><p>Deleting a bot removes its files and variables permanently.</p><button class="btn btn-d sm" id="sDel">Delete this bot</button></div>';
    (function () { var tot = me.limits.memoryMb, oth = bots.filter(function (x) { return x.id !== bot.id && x.desired === 'running'; }).reduce(function (a, x) { return a + (x.mem_mb || 300); }, 0); function note() { var v = Number($('#sMem').value) || 0; $('#sMemN').innerHTML = 'Your account has <b>' + tot + ' MB</b> for all bots together. Your other running bots use <b>' + oth + ' MB</b>' + (v + oth > tot ? '. <span style="color:var(--yel)">With this setting the bot can not start while they are running: not all of your bots fit at the same time.</span>' : ', so <b>' + Math.max(0, tot - oth - v) + ' MB</b> stay free.'); } $('#sMem').oninput = note; note(); })();
    $('#sSave').onclick = async function () { try { var body = { name: $('#sName').value, runtime: $('#sLang').value, start_cmd: $('#sStart').value, auto_restart: $('#sAuto').checked, mem_mb: Number($('#sMem').value) }; if ($('#sDm')) body.notify_dm = $('#sDm').checked; var hk = $('#sHook').value.trim(); if (hk) body.webhook = hk === '-' ? '' : hk; var r = await api('PATCH', '/api/bots/' + bot.id, body); bot.has_webhook = r.has_webhook; bot.auto_restart = r.auto_restart; bot.notify_dm = r.notify_dm; bot.name = r.name; bot.runtime = r.runtime; bot.start_cmd = r.start_cmd; bot.mem_mb = r.mem_mb; toast('Saved. Restart the bot to apply.'); } catch (e) { $('#sErr').textContent = e.message; } };
    api('GET', '/api/platform').then(function (p) { var bx = $('#sDmBox'); if (!bx || !p.dmAvailable) return; bx.innerHTML = '<label class="chk"><input type="checkbox" id="sDm"' + (bot.notify_dm ? ' checked' : '') + ' /> Send me a Discord direct message from the Emerald bot when my bot stops unexpectedly</label><p class="note">You get the reason and a link to the logs. Save the changes, then <button class="btn btn-g sm" id="sDmT" type="button">Send test message</button><br />Discord only delivers it if you allow direct messages from server members (User Settings, Content &amp; Social, Social Permissions).</p>'; $('#sDmT').onclick = async function () { var t = $('#sDmT'); t.disabled = true; try { await api('POST', '/api/bots/' + bot.id + '/dm-test', {}); toast('Test message sent. Check your Discord DMs.'); } catch (e) { toast(e.message); } t.disabled = false; }; }).catch(function () {});
    var ht = $('#sHookT'); if (ht) ht.onclick = async function () { ht.disabled = true; try { await api('POST', '/api/bots/' + bot.id + '/webhook-test', {}); toast('Test alert sent'); } catch (e) { toast(e.message); } ht.disabled = false; };
    $('#sClone').onclick = async function () { this.disabled = true; try { var r = await api('POST', '/api/bots/' + bot.id + '/clone', {}); toast('Copy created'); go('/' + r.slug + '#env'); } catch (e) { toast(e.message); this.disabled = false; } };
    $('#sDel').onclick = async function () { if (prompt('Type the address "' + bot.slug + '" to delete this bot permanently.') !== bot.slug) return; try { await api('DELETE', '/api/bots/' + bot.id); toast('Bot deleted'); go('/dashboard'); } catch (e) { toast(e.message); } };
  }

  // ---------- other pages ----------
  async function pgActivity() {
    $('#view').innerHTML = '<div class="vh"><div><h1>Activity</h1><p>Your recent actions.</p></div></div><div class="panel act" id="actl"><div class="empty">Loading…</div></div>';
    try { var a = await api('GET', '/api/activity'); $('#actl').innerHTML = a.length ? a.map(function (x) { return '<div><i style="background:#3ecf8e"></i>' + esc(x.action.replace(/_/g, ' ')) + (x.bot ? ' · ' + esc(x.bot) : '') + (x.detail ? ' <small style="color:var(--mut)">' + esc(x.detail) + '</small>' : '') + '<span>' + new Date(x.at).toLocaleString('en-GB') + '</span></div>'; }).join('') : '<div class="empty">Nothing yet.</div>'; } catch (e) { $('#actl').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }
  function pgAccount() {
    $('#view').innerHTML = '<div class="vh"><div><h1>Account</h1></div></div><div class="two"><div class="panel"><h3>Profile</h3><p>From your Discord account.</p><div class="bt"><span class="av" style="width:54px;height:54px">' + (me.avatar ? '<img src="' + esc(me.avatar) + '" alt="" width="54" height="54" style="border-radius:50%">' : esc((me.username || '?')[0].toUpperCase())) + '</span><div><h3 style="margin:0">' + esc(me.username) + '</h3><small style="color:var(--mut)">Discord ID ' + esc(me.id) + '</small></div></div></div><div class="panel"><h3>Free plan</h3><p>The same limits apply to everyone.</p><ul class="ul"><li>' + esc(me.limits.bots) + ' bots</li><li>' + esc(me.limits.memoryMb) + ' MB memory per bot</li><li>' + esc(me.limits.diskMb) + ' MB disk per bot</li><li>' + esc(me.limits.imgMb) + ' MB image storage</li></ul></div></div><div class="panel" style="margin-top:14px"><h3>API tokens</h3><p>Let your own scripts or an outside AI tool manage your bots. A token can do everything you can do with your bots, so treat it like a password. Max 5.</p><div id="tkShow"></div><div id="tk"></div><div class="rowb" style="margin-top:10px"><input class="in" id="tkN" maxlength="40" placeholder="Token name, e.g. my AI" style="max-width:260px" /><button class="btn btn-g sm" id="tkA">Create token</button></div><p class="note">API documentation: <a href="/ai-guide.md" target="_blank" rel="noopener" style="color:var(--ac2)">/ai-guide.md</a></p></div><div class="panel" style="margin-top:14px"><h3>Help</h3><div class="rowb"><button class="btn btn-g sm" id="aTour">Show the welcome tour again</button><button class="btn btn-g sm" id="aKeys">Keyboard shortcuts</button></div></div><div class="panel" style="margin-top:14px"><h3>Log out</h3><p>You will need to log in with Discord again.</p><button class="btn btn-d sm" id="lo">Log out</button></div>';
    async function loadTk() { try { var l = await api('GET', '/api/tokens'); $('#tk').innerHTML = l.length ? l.map(function (t) { return '<div class="bk"><div><b>' + esc(t.name) + '</b><small>created ' + esc(new Date(t.created_at).toLocaleDateString()) + '</small></div><button class="btn btn-d sm" data-td="' + esc(t.id) + '">Delete</button></div>'; }).join('') : '<small style="color:var(--mut)">No tokens yet.</small>'; $$('[data-td]').forEach(function (b) { b.onclick = async function () { await api('DELETE', '/api/tokens/' + b.dataset.td); loadTk(); }; }); } catch (e) { $('#tk').textContent = e.message; } }
    loadTk();
    $('#aTour').onclick = function () { tour(); };
    $('#aKeys').onclick = shortcuts;
    $('#tkA').onclick = async function () { try { var r = await api('POST', '/api/tokens', { name: $('#tkN').value }); $('#tkN').value = ''; $('#tkShow').innerHTML = '<div class="tokshow"><b>Copy your token now. It is shown only once and stays here until you close this box.</b><code id="tkV">' + esc(r.token) + '</code><div class="rowb"><button class="btn btn-p sm" id="tkC">Copy</button><button class="btn btn-g sm" id="tkX">I saved it, close</button></div></div>'; $('#tkC').onclick = function () { copyText(r.token); toast('Token copied'); }; $('#tkV').onclick = function () { var sel = window.getSelection(), rg = document.createRange(); rg.selectNodeContents(this); sel.removeAllRanges(); sel.addRange(rg); }; $('#tkX').onclick = function () { $('#tkShow').innerHTML = ''; }; setTimeout(loadTk, 100); } catch (e) { toast(e.message); } };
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
        ['Limits', me.limits.bots + ' bots per account. Your account has its own server with ' + me.limits.memoryMb + ' MB of memory for all bots together (you split it between your bots in each bot\'s Settings, at most ' + me.limits.memoryMb + ' MB for one bot), ' + me.limits.diskMb + ' MB disk and a fair share of CPU. A bot that goes over its limit is stopped. With 3 bots running at the same time, not all of them may fit.'],
        ['Crashes', 'A crashed bot restarts with a growing delay (you can switch this off in Settings). After five crashes in ten minutes it stops.'],
        ['Rules', 'No mining, spam, selfbots, DDoS or scanning tools, proxies or anything against the Discord Terms. Violations are stopped and accounts can be suspended. Creating extra accounts to get more bots is not allowed.']].map(function (x) { return '<div class="card"><h3>' + x[0] + '</h3><p>' + x[1] + '</p></div>'; }).join('') + '</div>';
    $('#hg').onclick = async function () { try { var r = await fetch('/ai-guide.md'); copyText(await r.text()); } catch (e) { toast('Could not load the guide'); } };
  }

  // ---------- terms gate ----------
  function showTerms() {
    if ($('#tm')) return;
    var d = document.createElement('div'); d.id = 'tm'; d.className = 'tm'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'tmT');
    d.innerHTML = '<div class="tmb"><h2 id="tmT">Before you continue</h2><p>Emerald Hosting is free and shared, so a few rules apply. Please read them once:</p><ul><li><a href="/terms" target="_blank" rel="noopener">Terms of Service</a></li><li><a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a></li><li><a href="/rules" target="_blank" rel="noopener">Acceptable Use Rules</a> (no mining, spam, selfbots, attacks, stealing, illegal or harmful images)</li></ul><label class="chk"><input type="checkbox" id="tmC" /> I have read and accept all three.</label><div class="rowb"><button class="btn btn-p" id="tmA" disabled>Accept and continue</button><button class="btn btn-g" id="tmL">Log out</button></div></div>';
    document.body.appendChild(d);
    var c = $('#tmC'), a = $('#tmA'); c.focus();
    c.onchange = function () { a.disabled = !c.checked; };
    $('#tmL').onclick = function () { fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).then(function () { location.href = '/'; }); };
    a.onclick = async function () { a.disabled = true; try { await api('POST', '/api/terms/accept', { v: me.terms_v }); me.terms_ok = true; d.remove(); toast('Thank you'); } catch (e) { toast(e.message); a.disabled = false; } };
  }

  // ---------- images ----------
  var EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
  async function pgImages() {
    $('#view').innerHTML = '<div class="vh"><div><h1>Images</h1><p>Upload PNG, JPG, GIF or WebP images and use the public link in your bot (for example in embeds).</p></div></div>' +
      '<div class="panel"><label class="drop" id="drop" for="imF"><b>Click or drop an image here</b><span>PNG, JPG, GIF, WebP · up to 1 MB each · limits are shown below</span><input type="file" id="imF" accept="image/png,image/jpeg,image/gif,image/webp" hidden /></label><div class="note" id="imN">Images get a public link. Anyone with the link can see them, so never upload anything private. Allowed content is described in the <a href="/rules" target="_blank" rel="noopener">rules</a>; images can be reported.</div></div>' +
      '<div class="panel" style="margin-top:14px"><h3>Your images <span class="muted" id="imQ" style="font-weight:400"></span></h3><div class="igrid" id="imG"><div class="empty">Loading…</div></div></div>';
    async function load() {
      var r = await api('GET', '/api/images'), tot = r.images.reduce(function (a, i) { return a + i.size; }, 0);
      $('#imQ').textContent = '· ' + r.images.length + ' of ' + r.limits.count + ' · ' + (tot / 1048576).toFixed(1) + ' of ' + (r.limits.bytes / 1048576) + ' MB';
      $('#imG').innerHTML = r.images.length ? r.images.map(function (i) {
        var u = location.origin + '/i/' + i.id + '.' + EXT[i.mime];
        return '<div class="ic2"><a href="' + esc(u) + '" target="_blank" rel="noopener" class="th"><img src="' + esc(u) + '" alt="" loading="lazy" width="160" height="120" /></a><b title="' + esc(i.name) + '">' + esc(i.name) + '</b><small>' + i.w + '×' + i.h + ' · ' + Math.round(i.size / 1024) + ' KB' + (i.hidden ? ' · <span style="color:#ff8a8a">hidden (reported)</span>' : '') + '</small><div class="rowb"><button class="btn btn-g sm" data-cp="' + esc(u) + '">Copy link</button><button class="btn btn-d sm" data-del="' + esc(i.id) + '">Delete</button></div></div>';
      }).join('') : '<div class="empty">No images yet.</div>';
      $$('[data-cp]').forEach(function (b) { b.onclick = function () { (navigator.clipboard ? navigator.clipboard.writeText(b.dataset.cp) : Promise.reject()).then(function () { toast('Link copied'); }, function () { toast(b.dataset.cp); }); }; });
      $$('[data-del]').forEach(function (b) { b.onclick = async function () { if (!confirm('Delete this image? Its link stops working.')) return; try { await api('DELETE', '/api/images/' + b.dataset.del); toast('Deleted'); load(); } catch (e) { toast(e.message); } }; });
    }
    async function up(file) {
      if (!file) return;
      if (!EXT[file.type]) return toast('Only PNG, JPG, GIF and WebP images.');
      if (file.size > 1000000) return toast('That image is larger than 1 MB.');
      $('#imN').textContent = 'Uploading…';
      try {
        var r = await fetch('/api/images', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': file.type, 'x-name': encodeURIComponent(file.name) }, body: file });
        var j = await r.json().catch(function () { return {}; });
        if (!r.ok) { if (j.error === 'terms_required') { showTerms(); } throw new Error(j.error || 'Upload failed.'); }
        $('#imN').innerHTML = 'Uploaded. Link: <span class="mono">' + esc(j.url) + '</span>'; toast('Uploaded'); load();
      } catch (e) { $('#imN').textContent = e.message; toast(e.message); }
    }
    var dz = $('#drop'); $('#imF').onchange = function () { up(this.files[0]); this.value = ''; };
    ['dragover', 'dragenter'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('on'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('on'); }); });
    dz.addEventListener('drop', function (e) { up(e.dataTransfer.files[0]); });
    try { await load(); } catch (e) { $('#imG').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }

  async function pgAdmin() {
    if (!me.admin) return notFound();
    if (!window.mountCluster) { await new Promise(function (ok) { var sc = document.createElement('script'); sc.src = '/cluster.js?v=5'; sc.onload = sc.onerror = ok; document.head.appendChild(sc); }); }
    var mapOn = sessionStorage.getItem('admMap') === '1';
    $('#view').innerHTML = '<div class="vh"><div><h1>Admin</h1><p>' + (mapOn ? 'Live map of the hosting cluster.' : 'All bots on the platform.') + '</p></div><div class="seg"><button data-am="0" class="' + (mapOn ? '' : 'on') + '">Overview</button><button data-am="1" class="' + (mapOn ? 'on' : '') + '">Cluster map</button></div></div>' + (mapOn ? '<div id="cmHost"></div>' : '<div class="panel" id="adm"><div class="empty">Loading…</div></div>');
    $$('[data-am]').forEach(function (b) { b.onclick = function () { sessionStorage.setItem('admMap', b.dataset.am); pgAdmin(); }; });
    if (mapOn) { if (window.mountCluster) window.mountCluster($('#cmHost'), api); return; }
    try {
      var l = await api('GET', '/api/admin/bots');
      $('#adm').innerHTML = l.length ? l.map(function (b) { return '<div class="bk"><div><b>' + esc(b.name) + '</b> <small>/' + esc(b.slug) + ' · ' + esc(b.username) + (b.banned ? ' · BANNED' : '') + '</small><small>' + esc(b.status) + ' (wants ' + esc(b.desired) + ')</small></div><div class="rowb"><button class="btn btn-g sm" data-stop="' + esc(b.id) + '">Stop</button><button class="btn btn-g sm" data-doff="' + esc(b.id) + '">Dashboard off</button><button class="btn btn-d sm" data-ban="' + esc(b.owner) + '">Ban owner</button></div></div>'; }).join('') : '<div class="empty">No bots.</div>';
      $$('[data-stop]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/stop/' + b.dataset.stop, {}); toast('Stopped'); pgAdmin(); } catch (e) { toast(e.message); } }; });
      $$('[data-doff]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/dash/' + b.dataset.doff, { off: true }); toast('Dashboard switched off'); } catch (e) { toast(e.message); } }; });
      $$('[data-ban]').forEach(function (b) { b.onclick = async function () { if (!confirm('Ban this user and stop all their bots?')) return; try { await api('POST', '/api/admin/ban', { id: b.dataset.ban }); toast('Banned'); pgAdmin(); } catch (e) { toast(e.message); } }; });
      var nd = await api('GET', '/api/admin/nodes').catch(function () { return []; });
      $('#view').insertAdjacentHTML('beforeend', '<div class="panel" style="margin-top:14px"><h3>Hosting nodes</h3><p>Bots are spread over these servers automatically. Users do not see this.</p>' + (nd.length ? nd.map(function (n) { return '<div class="bk"><div><b>' + esc(n.id === 'main' ? 'main (this site)' : n.id) + '</b> <small>' + (n.up ? 'online' : 'offline') + ' · ' + n.running + '/' + n.slots + ' bots · ' + n.freeMb + ' MB free · room for ' + n.moreFit + ' more' + (n.egress ? ' · firewall on' : '') + '</small></div></div>'; }).join('') : '<div class="empty">No nodes.</div>') + '</div>');
      var us = await api('GET', '/api/admin/users').catch(function () { return []; });
      $('#view').insertAdjacentHTML('beforeend', '<div class="panel" style="margin-top:14px"><h3>Accounts and limits</h3><p>Give an account more memory (MB for the whole account), disk (MB per bot), bots or image storage (MB). Empty fields keep the default (350 MB, 150 MB, 3 bots, 8 MB). Only you can change this, and the server enforces the numbers.</p>' + (us.length ? us.map(function (u) { var q = u.quota || {}; var f = function (k, ph, mx) { return '<input class="in" data-qk="' + k + '" type="number" min="' + ph + '" max="' + mx + '" placeholder="' + ph + '" value="' + (q[k] || '') + '" style="width:84px" title="' + k + '" />'; }; return '<div class="bk" data-uq="' + esc(u.id) + '"><div><b>' + esc(u.username) + '</b> <small>' + esc(u.id) + ' · ' + esc(u.bots) + ' bots' + (u.banned ? ' · BANNED' : '') + '</small></div><div class="rowb">' + f('mem', 350, 400) + f('disk', 150, 2000) + f('bots', 3, 20) + f('img', 8, 200) + '<button class="btn btn-g sm" data-qs="' + esc(u.id) + '">Save</button><button class="btn btn-g sm" data-qr="' + esc(u.id) + '">Reset</button></div></div>'; }).join('') : '<div class="empty">No accounts.</div>') + '<p class="note">Columns: memory MB · disk MB · bots · images MB. Memory is limited by what one server has free (about 400 MB at most).</p></div>');
      $$('[data-qs]').forEach(function (b) { b.onclick = async function () { var row = b.closest('[data-uq]'), body = { id: b.dataset.qs }; row.querySelectorAll('[data-qk]').forEach(function (i) { if (i.value !== '') body[i.dataset.qk] = Number(i.value); }); try { await api('POST', '/api/admin/quota', body); toast('Saved'); pgAdmin(); } catch (e) { toast(e.message); } }; });
      $$('[data-qr]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/quota', { id: b.dataset.qr, reset: true }); toast('Back to the default limits'); pgAdmin(); } catch (e) { toast(e.message); } }; });
      var ai = await api('GET', '/api/admin/images').catch(function () { return []; });
      $('#view').insertAdjacentHTML('beforeend', '<div class="panel" style="margin-top:14px"><h3>Images</h3><p>Most reported first. Reported images are hidden automatically after 3 reports.</p><div class="igrid">' + (ai.length ? ai.map(function (i) { return '<div class="ic2"><a class="th" href="/i/' + esc(i.id) + '.png" target="_blank" rel="noopener"><span class="muted">' + esc(i.id) + '</span></a><b>' + esc(i.name) + '</b><small>user ' + esc(i.owner) + ' · ' + Math.round(i.size / 1024) + ' KB · ' + i.reports + ' reports' + (i.hidden ? ' · hidden' : '') + '</small>' + (i.reasons.length ? '<small>' + i.reasons.map(esc).join(' | ') + '</small>' : '') + '<div class="rowb"><button class="btn btn-g sm" data-ih="' + esc(i.id) + '" data-hv="' + (i.hidden ? 'show' : 'hide') + '">' + (i.hidden ? 'Show' : 'Hide') + '</button><button class="btn btn-d sm" data-idel="' + esc(i.id) + '">Delete</button><button class="btn btn-d sm" data-ban="' + esc(i.owner) + '">Ban owner</button></div></div>'; }).join('') : '<div class="empty">No images.</div>') + '</div></div>');
      $$('[data-ih]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/images/' + b.dataset.ih, { action: b.dataset.hv }); pgAdmin(); } catch (e) { toast(e.message); } }; });
      $$('[data-idel]').forEach(function (b) { b.onclick = async function () { if (!confirm('Delete this image?')) return; try { await api('POST', '/api/admin/images/' + b.dataset.idel, { action: 'delete' }); pgAdmin(); } catch (e) { toast(e.message); } }; });
      var fl = await api('GET', '/api/admin/flags').catch(function () { return []; });
      $('#view').insertAdjacentHTML('beforeend', '<div class="panel" style="margin-top:14px"><h3>Moderation log</h3><p>Automatic scan before every start. “block” stops the bot, “warn” is only logged. Three blocks in 7 days suspend the account automatically.</p>' + (fl.length ? fl.slice(0, 40).map(function (f) { return '<div class="bk"><div><b>' + esc(f.action.replace('mod_', '')) + '</b> <small>' + esc(f.bot || '–') + ' · user ' + esc(f.actor) + ' · ' + new Date(f.at).toLocaleString('en-GB') + '</small><small>' + esc(f.detail) + '</small></div>' + (f.actor && /^[0-9]{5,30}$/.test(f.actor) ? '<button class="btn btn-d sm" data-ban="' + esc(f.actor) + '">Ban user</button>' : '') + '</div>'; }).join('') : '<div class="empty">Nothing flagged yet.</div>') + '</div>');
      $$('#view [data-ban]').forEach(function (b) { if (b.dataset.bound) return; b.dataset.bound = 1; b.onclick = async function () { if (!confirm('Ban this user and stop all their bots?')) return; try { await api('POST', '/api/admin/ban', { id: b.dataset.ban }); toast('Banned'); pgAdmin(); } catch (e) { toast(e.message); } }; });
      var ips = await api('GET', '/api/admin/ips');
      $('#view').insertAdjacentHTML('beforeend', '<div class="panel" style="margin-top:14px"><h3>Networks with several accounts</h3><p>Network ids are anonymous hashes. Allow a network (for example a school or family) so its users can use the full limit.</p><div id="ipl">' + (ips.length ? ips.map(function (r) { return '<div class="bk"><div><b class="mono">' + esc(String(r.ip_hash).slice(0, 10)) + '…</b> <small>' + r.accounts.map(function (u) { return esc(u.username) + ' (' + esc(u.bots) + ' bots' + (u.banned ? ', banned' : '') + ')'; }).join(', ') + (r.allowlisted ? ' · allowed' : '') + '</small></div><button class="btn btn-g sm" data-ia="' + esc(r.ip_hash) + '" data-al="' + (r.allowlisted ? '0' : '1') + '">' + (r.allowlisted ? 'Remove allow' : 'Allow') + '</button></div>'; }).join('') : '<small style="color:var(--mut)">Nothing to show.</small>') + '</div></div>');
      $$('[data-ia]').forEach(function (b) { b.onclick = async function () { try { await api('POST', '/api/admin/ip-allow', { ip_hash: b.dataset.ia, allow: b.dataset.al === '1' }); pgAdmin(); } catch (e) { toast(e.message); } }; });
    } catch (e) { $('#adm').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }


  // ---------- profile menu (top right) ----------
  var emUrl = null;
  function profileMenu() {
    var tb = $('.tb'), btn = $('#me'), old = $('#pm'); if (old) old.remove();
    btn.setAttribute('role', 'button'); btn.setAttribute('tabindex', '0'); btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-expanded', 'false');
    var pm = document.createElement('div'); pm.id = 'pm'; pm.className = 'pm'; pm.setAttribute('role', 'menu'); tb.appendChild(pm);
    function ico(d) { return '<svg class="ico" viewBox="0 0 24 24">' + d + '</svg>'; }
    function item(act, d, label, extra) { return '<button type="button" role="menuitem" class="pmi" data-act="' + act + '">' + ico(d) + '<span>' + label + '</span>' + (extra || '') + '</button>'; }
    function build() {
      pm.innerHTML = '<div class="pmh"><span class="av" style="width:44px;height:44px">' + (me.avatar ? '<img src="' + esc(me.avatar) + '" alt="" width="44" height="44" style="border-radius:50%;display:block">' : esc((me.username || '?')[0].toUpperCase())) + '</span><div><b>' + esc(me.username) + '</b><small>Discord ID ' + esc(me.id) + '</small></div></div>' +
        '<div class="pms">' +
        item('/dashboard', '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/>', 'My bots', '<em>' + bots.length + ' / 3</em>') +
        item('/new', '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>', 'New bot') +
        item('/activity', '<path d="M3 12h4l3-8 4 16 3-8h4"/>', 'Activity') +
        item('/account', '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>', 'Account and API tokens') +
        (me.admin ? item('/admin', '<path d="M12 3l7 3v6c0 5-3.5 7.5-7 9-3.5-1.5-7-4-7-9V6l7-3z"/>', 'Admin') : '') + '</div>' +
        '<div class="pms">' +
        item('keys', '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8"/>', 'Keyboard shortcuts', '<kbd>?</kbd>') +
        item('tour', '<path d="M5 4v16M5 5h11l-2 4 2 4H5"/>', 'Welcome tour') +
        item('/help', '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 114 2c-.8.6-1.5 1-1.5 2M12 17h.01"/>', 'Help and rules') + '</div>' +
        '<div class="pms">' +
        (emUrl ? item('ext:' + emUrl, '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/>', 'Emerald Bot') : '') +
        item('ext:https://discord.com/users/1496498092004868279', '<path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z"/>', 'Contact the developer') + '</div>' +
        '<div class="pms">' + item('logout', '<path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9"/>', 'Log out') + '</div>';
    }
    function open() { build(); pm.classList.add('open'); btn.setAttribute('aria-expanded', 'true'); var f = pm.querySelector('.pmi'); if (f) f.focus({ preventScroll: true }); }
    function close(focus) { pm.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); if (focus) btn.focus(); }
    btn.onclick = function (e) { e.stopPropagation(); if (pm.classList.contains('open')) close(); else open(); };
    btn.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); if (!pm.classList.contains('open')) open(); } };
    pm.onclick = async function (e) {
      e.stopPropagation();
      var b = e.target.closest('.pmi'); if (!b) return; var a = b.dataset.act;
      close();
      if (a.indexOf('ext:') === 0) { window.open(a.slice(4), '_blank', 'noopener'); return; }
      if (a === 'keys') return shortcuts();
      if (a === 'tour') return tour();
      if (a === 'logout') { await api('POST', '/auth/logout', {}).catch(function () {}); me = null; location.href = '/'; return; }
      go(a);
    };
    pm.onkeydown = function (e) {
      var items = [].slice.call(pm.querySelectorAll('.pmi')), i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
      else if (e.key === 'Tab') close();
    };
    if (!window.__pmBound) {
      window.__pmBound = true;
      document.addEventListener('click', function (e) { var m = $('#pm'); if (m && m.classList.contains('open') && !m.contains(e.target)) { m.classList.remove('open'); var b = $('#me'); if (b) b.setAttribute('aria-expanded', 'false'); } });
      document.addEventListener('keydown', function (e) { var m = $('#pm'); if (e.key === 'Escape' && m && m.classList.contains('open')) { m.classList.remove('open'); var b = $('#me'); if (b) { b.setAttribute('aria-expanded', 'false'); b.focus(); } } });
    }
    if (emUrl === null) api('GET', '/api/platform').then(function (p) { emUrl = /^https:\/\//.test(p.emeraldUrl || '') ? p.emeraldUrl : ''; }).catch(function () { emUrl = ''; });
  }
  // ---------- display preference, welcome tour, shortcuts, crash toasts ----------
  try { localStorage.removeItem('lite'); } catch (e) {}
  function modal(html) {
    var el = document.createElement('div'); el.className = 'pal'; el.innerHTML = '<div class="palbox mod" role="dialog">' + html + '</div>';
    document.body.appendChild(el); function close() { el.remove(); document.removeEventListener('keydown', esc2); }
    function esc2(e) { if (e.key === 'Escape') close(); } document.addEventListener('keydown', esc2);
    el.onclick = function (e) { if (e.target === el) close(); };
    return { el: el, close: close };
  }
  function tour() {
    var slides = [['Welcome to Emerald Hosting', 'Host your Discord bot for free. This quick tour shows the four things you need.'], ['1. Create a bot', 'Press New bot and pick a starter. Starters already work, you only add your token.'], ['2. Add your token', 'Open the Environment tab and add DISCORD_TOKEN. Use Check token to test it and to create the invite link.'], ['3. Start it', 'Press Start. The Console shows what your bot prints, and tells you what to do if something fails.'], ['4. Get help anytime', 'Press Ctrl+K to jump anywhere. The AI helper tab can write and fix code for you.']];
    var i = 0, m = modal('<div class="tourbody"></div>');
    function draw() { $('.tourbody', m.el).innerHTML = '<h3>' + slides[i][0] + '</h3><p>' + slides[i][1] + '</p><div class="dots">' + slides.map(function (x, k) { return '<i class="' + (k === i ? 'on' : '') + '"></i>'; }).join('') + '</div><div class="rowb" style="justify-content:flex-end"><button class="btn btn-g sm" id="tSkip">' + (i < slides.length - 1 ? 'Skip' : 'Close') + '</button>' + (i < slides.length - 1 ? '<button class="btn btn-p sm" id="tNext">Next</button>' : '') + '</div>'; $('#tSkip').onclick = function () { m.close(); try { localStorage.setItem('tour', '1'); } catch (e) {} }; var n = $('#tNext'); if (n) n.onclick = function () { i++; draw(); }; }
    draw();
  }
  function shortcuts() {
    var m = modal('<div class="tourbody"><h3>Keyboard shortcuts</h3><ul class="keys"><li><kbd>Ctrl</kbd> <kbd>K</kbd> or <kbd>/</kbd><span>Jump to any page, bot or tab</span></li><li><kbd>Ctrl</kbd> <kbd>S</kbd><span>Save the open file (in the editor)</span></li><li><kbd>Tab</kbd><span>Indent in the editor</span></li><li><kbd>?</kbd><span>Show this list</span></li><li><kbd>Esc</kbd><span>Close windows</span></li></ul><div class="rowb" style="justify-content:flex-end"><button class="btn btn-g sm" id="kClose">Close</button></div></div>');
    $('#kClose').onclick = m.close;
  }
  var lastSt = null, gT = 0;
  function watchCrashes() {
    if (gT) return;
    gT = setInterval(async function () {
      if (!me || document.hidden) return;
      try { var l = await api('GET', '/api/bots'); if (lastSt) l.forEach(function (b) { if (lastSt[b.id] === 'running' && (b.status === 'crashed' || b.status === 'error')) toast(b.name + ' stopped unexpectedly. Open its Console to see why.'); }); lastSt = {}; l.forEach(function (b) { lastSt[b.id] = b.status; }); } catch (e) {}
    }, 20000);
  }

  // ---------- command palette (Ctrl/Cmd+K or /) ----------
  function palette() {
    if ($('#pal')) return;
    var items = [['My bots', '/dashboard'], ['New bot', '/new'], ['Activity', '/activity'], ['Account and API tokens', '/account'], ['Help and rules', '/help']];
    bots.forEach(function (b) { [['console', 'Console'], ['files', 'Files'], ['env', 'Environment'], ['dash', 'Dashboard'], ['ai', 'AI helper'], ['settings', 'Settings']].forEach(function (t) { items.push([b.name + ' · ' + t[1], '/' + b.slug + '#' + t[0]]); }); });
    var el = document.createElement('div'); el.id = 'pal'; el.className = 'pal';
    el.innerHTML = '<div class="palbox" role="dialog" aria-label="Go to"><input id="palIn" autocomplete="off" placeholder="Go to a page or bot…" /><div id="palList"></div><div class="palhint">↑ ↓ to move · Enter to open · Esc to close</div></div>';
    document.body.appendChild(el);
    var sel = 0, shown = [];
    function render() { var q = $('#palIn').value.toLowerCase(); shown = items.filter(function (x) { return x[0].toLowerCase().indexOf(q) > -1; }).slice(0, 9); sel = Math.min(sel, Math.max(0, shown.length - 1)); $('#palList').innerHTML = shown.length ? shown.map(function (x, i) { return '<button class="palit' + (i === sel ? ' on' : '') + '" data-i="' + i + '">' + esc(x[0]) + '</button>'; }).join('') : '<div class="palit" style="opacity:.6">Nothing found</div>'; $$('.palit[data-i]').forEach(function (b) { b.onclick = function () { pick(+b.dataset.i); }; }); }
    function close() { el.remove(); }
    function pick(i) { var x = shown[i]; if (!x) return; close(); var p = x[1].split('#'); history.pushState(null, '', x[1]); route(); }
    el.onclick = function (e) { if (e.target === el) close(); };
    $('#palIn').oninput = function () { sel = 0; render(); };
    $('#palIn').onkeydown = function (e) { if (e.key === 'Escape') close(); else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); render(); } else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); render(); } else if (e.key === 'Enter') pick(sel); };
    render(); $('#palIn').focus();
  }
  document.addEventListener('keydown', function (e) {
    var tag = (e.target.tagName || '').toLowerCase(), typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (!typing && e.key === '?' && me) { e.preventDefault(); shortcuts(); return; }
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (!typing && e.key === '/' && me)) { if (!me) return; e.preventDefault(); palette(); }
  });
  var kb = document.getElementById('kbBtn'); if (kb) kb.onclick = palette;

  route();
})();
