/* Emerald Hosting – admin cluster map: pannable / zoomable infrastructure canvas */
(function () {
  'use strict';
  var pad2 = function (id) { var n = Number(String(id).slice(1)); return (n < 10 ? '0' : '') + n; };
  var nameOf = function (id) { return 'Runner ' + pad2(id); };
  var codeOf = function (id) { return 'RN-' + pad2(id); };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var NS = 'http://www.w3.org/2000/svg';
  var MIN_Z = 0.15, MAX_Z = 2.6;

  window.mountCluster = function (host, apiFn) {
    host.innerHTML =
      '<div class="cm" id="cm"><div class="cm-bg" id="cmBg"></div>' +
      '<div class="cm-world" id="cmWorld"><svg class="cm-svg" id="cmSvg"></svg><div id="cmLbl"></div><div id="cmNodes"></div></div>' +
      '<div class="cm-top"><div class="cm-stats" id="cmStats"></div><div class="cm-tools">' +
      '<button class="cm-b" id="cmIn" title="Zoom in">+</button><button class="cm-b" id="cmOut" title="Zoom out">−</button>' +
      '<button class="cm-b cm-t" id="cmFit" title="Fit to screen">Fit</button></div></div>' +
      '<div class="cm-legend"><span><i class="cdot ok"></i>Online</span><span><i class="cdot warn"></i>Nearly full</span><span><i class="cdot bad"></i>Offline</span><span class="cm-hint">Drag to move · scroll to zoom · click a node</span></div>' +
      '<div class="cm-side" id="cmSide"></div></div>';
    var cm = host.querySelector('#cm'), bg = host.querySelector('#cmBg'), world = host.querySelector('#cmWorld'), svg = host.querySelector('#cmSvg'),
      lbl = host.querySelector('#cmLbl'), nodesEl = host.querySelector('#cmNodes'), side = host.querySelector('#cmSide'), stats = host.querySelector('#cmStats');
    var view = { x: 0, y: 0, z: 0.6 }, data = null, sel = null, layout = {}, built = '', fitted = false, els = {}, linkEls = {};

    function apply(anim) {
      world.classList.toggle('anim', !!anim); bg.classList.toggle('anim', !!anim);
      world.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')';
      var s = 28 * view.z; bg.style.backgroundSize = s + 'px ' + s + 'px'; bg.style.backgroundPosition = view.x + 'px ' + view.y + 'px';
      cm.classList.toggle('far', view.z < 0.36);
    }
    function zoomAt(cx, cy, f, anim) {
      var z = Math.min(MAX_Z, Math.max(MIN_Z, view.z * f)); f = z / view.z;
      view.x = cx - (cx - view.x) * f; view.y = cy - (cy - view.y) * f; view.z = z; apply(anim);
    }
    function fit(anim) {
      var ids = Object.keys(layout); if (!ids.length) return;
      var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      ids.forEach(function (k) { var p = layout[k]; x0 = Math.min(x0, p.x - p.w / 2); x1 = Math.max(x1, p.x + p.w / 2); y0 = Math.min(y0, p.y - p.h / 2); y1 = Math.max(y1, p.y + p.h / 2); });
      var W = cm.clientWidth, H = cm.clientHeight, pad = 70;
      var z = Math.min(1.1, Math.max(MIN_Z, Math.min((W - pad * 2) / (x1 - x0), (H - pad * 2) / (y1 - y0))));
      view.z = z; view.x = W / 2 - ((x0 + x1) / 2) * z; view.y = H / 2 - ((y0 + y1) / 2) * z; apply(anim);
    }
    function focusOn(id) {
      var p = layout[id]; if (!p) return;
      var W = cm.clientWidth, H = cm.clientHeight, z = Math.max(view.z, 0.9);
      view.z = z; view.x = (W - (sel ? 300 : 0)) / 2 - p.x * z; view.y = H / 2 - p.y * z; apply(true);
    }

    /* ---- layout ---- */
    function buildLayout(ids) {
      layout = { db: { x: -760, y: -40, w: 400, h: 290 }, main: { x: 0, y: 0, w: 360, h: 250 } };
      var seed = 11; function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
      var placed = [layout.db, layout.main], W = 290, H = 196;
      ids.forEach(function (id) {
        var best = null;
        for (var t = 0; t < 4000 && !best; t++) {
          var a = rnd() * Math.PI * 2, r = 480 + t * 0.35 + rnd() * 260, x = Math.round(Math.cos(a) * r * 1.55), y = Math.round(Math.sin(a) * r);
          if (x < -250 && Math.abs(y) < 330) continue; // keep the corridor between control plane and database free
          var ok = true;
          for (var i = 0; i < placed.length; i++) { var q = placed[i]; if (Math.abs(x - q.x) < (W + q.w) / 2 + 60 && Math.abs(y - q.y) < (H + q.h) / 2 + 50) { ok = false; break; } }
          if (ok) best = { x: x, y: y };
        }
        if (!best) best = { x: 0, y: 900 + placed.length * 40 };
        layout[id] = { x: best.x, y: best.y, w: W, h: H }; placed.push(layout[id]);
      });
    }

    /* ---- build static structure (cards + links) when the set of nodes changes ---- */
    function build(ids) {
      buildLayout(ids); nodesEl.innerHTML = ''; lbl.innerHTML = ''; svg.innerHTML = ''; els = {}; linkEls = {};
      var defs = document.createElementNS(NS, 'defs'); svg.appendChild(defs);
      function card(id, cls, html) {
        var d = document.createElement('div'); d.className = 'cn ' + cls; d.dataset.id = id;
        d.style.left = layout[id].x + 'px'; d.style.top = layout[id].y + 'px'; d.style.width = layout[id].w + 'px'; d.innerHTML = html; nodesEl.appendChild(d); els[id] = d; return d;
      }
      function link(a, b, id) {
        var A = layout[a], B = layout[b];
        var d = 'M' + A.x + ' ' + A.y + ' L' + B.x + ' ' + B.y, r = 'M' + B.x + ' ' + B.y + ' L' + A.x + ' ' + A.y;
        var g = document.createElementNS(NS, 'g'); g.setAttribute('class', 'lk'); g.dataset.id = id;
        g.innerHTML = '<path class="lk-base" d="' + d + '"/><path class="lk-flow" d="' + d + '"/>' +
          '<circle class="lk-p" r="3.4"><animateMotion dur="' + (2.2 + (id.length % 3) * 0.5) + 's" repeatCount="indefinite" path="' + d + '"/></circle>' +
          '<circle class="lk-p q" r="3"><animateMotion dur="' + (2.8 + (id.length % 4) * 0.4) + 's" repeatCount="indefinite" path="' + r + '"/></circle>';
        svg.appendChild(g); linkEls[id] = g;
        var l = document.createElement('div'); l.className = 'lk-l'; l.dataset.id = id; l.style.left = (A.x + B.x) / 2 + 'px'; l.style.top = (A.y + B.y) / 2 + 'px'; lbl.appendChild(l);
        linkEls[id + ':l'] = l;
      }
      var bar = function (f) { return '<div class="cn-bar"><u data-f="' + f + '"></u></div>'; };
      var k = function (l, f) { return '<div class="cn-k"><span>' + l + '</span><b data-f="' + f + '">–</b></div>'; };
      var g = function (l, f) { return '<span>' + l + '<b data-f="' + f + '">–</b></span>'; };
      card('db', 'db', '<div class="cn-h"><i class="cdot"></i><b>Primary Database</b></div><div class="cn-s">Vault · Ireland (eu-west-1) · PostgreSQL 17 · Supabase</div>' +
        k('Disk', 'dbsize') + bar('dbbar') + k('Connections', 'dbconn') + bar('dbbar2') + k('Cache hit rate', 'dbcache') + bar('dbbar3') +
        '<div class="cn-g2">' + g('Accounts', 'dbu') + g('Bots', 'dbb') + g('Latency', 'dbms') + '</div><div class="cn-g2">' + g('Tables', 'dbt') + g('Images', 'dbi') + g('Uptime', 'dbup') + '</div>');
      card('main', 'core', '<div class="cn-h"><i class="cdot"></i><b>Control Plane</b><span class="cn-id">CP-01</span></div><div class="cn-s">Nexus · panel, API, scheduler, local runner</div>' +
        k('Bot RAM', 'ram') + bar('bar') + k('Slots', 'bots') + bar('bar2') + k('Panel memory', 'rss') + bar('bar3') +
        '<div class="cn-g2">' + g('Fleet', 'fleet') + g('Uptime', 'pup') + g('Egress', 'eg') + '</div>');
      ids.forEach(function (id) {
        card(id, 'w', '<div class="cn-h"><i class="cdot"></i><b>' + esc(nameOf(id)) + '</b><span class="cn-id">' + esc(codeOf(id)) + '</span></div><div class="cn-s" data-f="sub">Runner · Render Free</div>' +
          k('Bot RAM', 'ram') + bar('bar') + k('Slots', 'bots') + bar('bar2') +
          '<div class="cn-g2">' + g('RTT', 'rtt') + g('Seen', 'seen') + g('Egress', 'eg') + '</div>');
        link('main', id, id);
      });
      link('db', 'main', 'db');
    }

    /* ---- live values ---- */
    function setF(el, f, v) { var x = el.querySelector('[data-f="' + f + '"]'); if (x) x.textContent = v; }
    function setBar(el, f, pct, cls) { var u = el.querySelector('[data-f="' + f + '"]'); if (u) { u.style.width = Math.max(0, Math.min(100, pct)) + '%'; u.className = cls || ''; } }
    function state(n) { if (!n || !n.up) return 'bad'; if (n.slots && n.running >= n.slots) return 'warn'; if (n.totalMb && n.freeMb < 40 && n.moreFit === 0) return 'warn'; return 'ok'; }
    function ramText(n) { return n && n.totalMb ? Math.max(0, n.totalMb - n.freeMb) + '/' + n.totalMb + ' MB' : '–'; }
    function update() {
      var by = {}; (data.nodes || []).forEach(function (n) { by[n.id] = n; });
      var tot = { up: 0, n: 0, slots: 0, run: 0, ram: 0, used: 0 };
      Object.keys(els).forEach(function (id) {
        if (id === 'db') return;
        var n = by[id], st = state(n), c = els[id];
        c.classList.remove('ok', 'warn', 'bad'); c.classList.add(st);
        var pct = n && n.totalMb ? (n.totalMb - n.freeMb) / n.totalMb * 100 : 0;
        setBar(c, 'bar', pct, pct > 85 ? 'hot' : ''); setBar(c, 'bar2', n && n.up && n.slots ? n.running / n.slots * 100 : 0, n && n.slots && n.running >= n.slots ? 'hot' : '');
        setF(c, 'eg', n && n.up ? (n.egress ? 'OK' : 'Blocked') : '–');
        setF(c, 'bots', n && n.up ? n.running + '/' + n.slots : '–'); setF(c, 'ram', n && n.up ? ramText(n) : 'offline');
        if (id === 'main') { setF(c, 'rss', data.panel.rssMb + ' / 512 MB'); setBar(c, 'bar3', data.panel.rssMb / 5.12, data.panel.rssMb > 400 ? 'hot' : ''); setF(c, 'pup', dur(data.panel.uptime)); }
        else {
          setF(c, 'seen', n && n.sinceSeen != null ? dur(n.sinceSeen) : '–'); setF(c, 'rtt', n && n.up && n.rtt != null ? n.rtt + ' ms' : '–');
          setF(c, 'sub', n ? (n.up ? 'Render Free · 512 MB · Node ' + (n.nodeVersion || '').replace(/^v/, '').split('.')[0] + (n.build ? ' · ' + n.build : ' · old build') : (n.downFor ? 'Down for ' + dur(n.downFor) : 'Waiting for first contact')) : 'Not registered yet');
        }
        var lk = linkEls[id], ll = linkEls[id + ':l'];
        if (lk) { lk.classList.remove('ok', 'warn', 'bad'); lk.classList.add(st === 'bad' ? 'bad' : 'ok'); }
        if (ll) ll.textContent = id === 'main' ? '' : (n && n.up ? (n.rtt != null ? n.rtt + ' ms' : 'online') : 'offline');
        if (n) { tot.n++; if (n.up) tot.up++; tot.slots += n.slots || 0; tot.run += n.running || 0; tot.ram += n.totalMb || 0; tot.used += (n.totalMb || 0) - (n.freeMb || 0); }
        else tot.n++;
      });
      var m = by.main; setF(els.main, 'fleet', tot.up + '/' + tot.n + ' up');
      var d = data.db, dc = els.db; dc.classList.remove('ok', 'bad'); dc.classList.add(d && d.ok ? 'ok' : 'bad');
      if (d && d.ok) {
        setF(dc, 'dbsize', d.sizeMb + ' / 500 MB'); setF(dc, 'dbu', d.users); setF(dc, 'dbb', d.bots); setF(dc, 'dbms', d.ms + ' ms'); setF(dc, 'dbt', d.tables); setF(dc, 'dbi', d.images); setF(dc, 'dbup', d.uptime != null ? dur(d.uptime) : '–');
        setF(dc, 'dbconn', d.conns != null ? d.conns + ' / ' + d.maxConns : '–'); setF(dc, 'dbcache', d.cache != null ? d.cache + ' %' : '–');
        setBar(dc, 'dbbar', d.sizeMb / 5, d.sizeMb > 400 ? 'hot' : ''); setBar(dc, 'dbbar2', d.maxConns ? d.conns / d.maxConns * 100 : 0, ''); setBar(dc, 'dbbar3', d.cache || 0, '');
      }
      var dl = linkEls.db, dll = linkEls['db:l']; if (dl) { dl.classList.remove('ok', 'bad'); dl.classList.add(d && d.ok ? 'ok' : 'bad'); } if (dll) dll.textContent = d && d.ok ? d.ms + ' ms' : 'unreachable';
      stats.innerHTML = '<div><span>Nodes</span><b>' + tot.up + '<small>/' + tot.n + '</small></b></div><div><span>Bots running</span><b>' + tot.run + '<small>/' + tot.slots + '</small></b></div><div><span>Bot RAM</span><b>' + tot.used + '<small>/' + tot.ram + ' MB</small></b></div><div><span>Database</span><b>' + (d && d.ok ? d.ms + '<small> ms</small>' : '–') + '</b></div>';
      if (sel) renderSide(by);
      Object.keys(els).forEach(function (k) { els[k].classList.toggle('sel', k === sel); });
      Object.keys(linkEls).forEach(function (k) { if (k.indexOf(':') < 0) linkEls[k].classList.toggle('hi', sel === k || (sel === 'main' ) || (sel === 'db' && k === 'db')); });
    }
    function dur(s) { return s < 90 ? s + 's' : s < 5400 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h'; }
    function row(k, v) { return '<div class="cs-r"><span>' + k + '</span><b>' + v + '</b></div>'; }
    function renderSide(by) {
      var h = '';
      if (sel === 'db') {
        var d = data.db || {};
        h = '<h3>Primary Database</h3><p class="cs-sub">Vault · Supabase Postgres</p>' + row('Status', d.ok ? 'Healthy' : 'Unreachable') + row('Region', 'Ireland (eu-west-1)') + row('Version', 'PostgreSQL 17') +
          row('Size', d.ok ? d.sizeMb + ' MB of 500 MB' : '–') + row('Round trip', d.ok ? d.ms + ' ms' : '–') + row('Accounts', d.users != null ? d.users : '–') + row('Bots', d.bots != null ? d.bots : '–') + row('Desired running', d.running != null ? d.running : '–') + row('Stored images', d.images != null ? d.images : '–') + row('Audit rows', d.audit != null ? d.audit : '–') + row('Connections', d.conns != null ? d.conns + ' of ' + d.maxConns : '–') + row('Cache hit rate', d.cache != null ? d.cache + ' %' : '–') + row('Uptime', d.uptime != null ? dur(d.uptime) : '–');
      } else {
        var n = by[sel], isMain = sel === 'main';
        h = '<h3>' + (isMain ? 'Control Plane' : esc(nameOf(sel))) + '</h3><p class="cs-sub">' + (isMain ? 'Nexus · panel, scheduler and local runner' : esc(codeOf(sel)) + ' · Render Free runner') + '</p>';
        if (!n) h += row('Status', 'Not registered yet');
        else h += row('Status', n.up ? (state(n) === 'warn' ? 'Online · nearly full' : 'Online') : 'Offline' + (n.downFor ? ' for ' + dur(n.downFor) : '')) +
          row('Bots', n.up ? n.running + ' of ' + n.slots + ' slots' : '–') + row('Bot RAM', n.up ? ramText(n) : '–') + row('Room for more', n.up ? n.moreFit + ' bot' + (n.moreFit === 1 ? '' : 's') : '–') +
          (isMain ? row('Panel memory', data.panel.rssMb + ' MB') + row('Panel uptime', dur(data.panel.uptime)) : row('Round trip', n.rtt != null ? n.rtt + ' ms' : '–') + row('Last report', n.sinceSeen != null ? dur(n.sinceSeen) + ' ago' : '–')) +
          row('Outbound network', n.up ? (n.egress ? 'Reachable' : 'Blocked') : '–') + row('Runtime', n.nodeVersion || '–') + row('Build', n.build || 'old version');
      }
      side.innerHTML = '<button class="cs-x" id="cmX" aria-label="Close">×</button>' + h;
      side.classList.add('on'); var x = side.querySelector('#cmX'); if (x) x.onclick = function () { select(null); };
    }
    function select(id, focus) {
      sel = id; if (!id) { side.classList.remove('on'); update(); return; }
      if (data) update(); if (focus) focusOn(id);
    }

    /* ---- refresh ---- */
    async function refresh() {
      if (!document.body.contains(host)) { clearInterval(timer); return; }
      try {
        data = await apiFn('GET', '/api/admin/cluster');
        var maxId = 20; (data.nodes || []).forEach(function (n) { var k = Number(String(n.id).slice(1)); if (n.id !== 'main' && k > maxId) maxId = k; });
        var ids = []; for (var i = 1; i <= maxId; i++) ids.push('w' + i);
        var key = ids.join(',');
        if (key !== built) { built = key; build(ids); if (!fitted) { fit(false); fitted = true; } }
        update();
      } catch (e) { stats.innerHTML = '<div><span>Error</span><b>' + esc(e.message || 'failed') + '</b></div>'; }
    }

    /* ---- input: pan, wheel zoom, pinch ---- */
    var ptr = {}, drag = null, pinch = null, moved = 0;
    cm.addEventListener('pointerdown', function (e) {
      if (e.target.closest('.cm-top,.cm-side,.cm-legend')) return;
      ptr[e.pointerId] = { x: e.clientX, y: e.clientY }; try { cm.setPointerCapture(e.pointerId); } catch (x) {}
      var ids = Object.keys(ptr);
      if (ids.length === 1) { drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; moved = 0; cm.classList.add('grab'); }
      else if (ids.length === 2) { var a = ptr[ids[0]], b = ptr[ids[1]]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) }; drag = null; }
    });
    cm.addEventListener('pointermove', function (e) {
      if (!ptr[e.pointerId]) return; ptr[e.pointerId] = { x: e.clientX, y: e.clientY };
      var ids = Object.keys(ptr);
      if (ids.length >= 2 && pinch) {
        var a = ptr[ids[0]], b = ptr[ids[1]], d = Math.hypot(a.x - b.x, a.y - b.y), r = cm.getBoundingClientRect();
        zoomAt((a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top, d / pinch.d); pinch.d = d; moved = 99;
      } else if (drag) {
        var dx = e.clientX - drag.x, dy = e.clientY - drag.y; moved = Math.max(moved, Math.abs(dx) + Math.abs(dy));
        if (moved > 4) { view.x = drag.vx + dx; view.y = drag.vy + dy; apply(false); }
      }
    });
    function up(e) {
      if (!ptr[e.pointerId]) return; delete ptr[e.pointerId];
      if (!Object.keys(ptr).length) {
        cm.classList.remove('grab');
        if (drag && moved <= 4 && e.type === 'pointerup') { var t = document.elementFromPoint(e.clientX, e.clientY), c = t && t.closest && t.closest('.cn'); select(c ? c.dataset.id : null, false); }
        drag = null; pinch = null;
      } else if (Object.keys(ptr).length === 1) { var k = Object.keys(ptr)[0]; drag = { x: ptr[k].x, y: ptr[k].y, vx: view.x, vy: view.y }; moved = 99; pinch = null; }
    }
    cm.addEventListener('pointerup', up); cm.addEventListener('pointercancel', up);
    cm.addEventListener('wheel', function (e) {
      e.preventDefault(); var r = cm.getBoundingClientRect();
      var dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)));
    }, { passive: false });
    cm.addEventListener('dblclick', function (e) { if (e.target.closest('.cn')) return; var r = cm.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, 1.6, true); });
    host.querySelector('#cmIn').onclick = function () { zoomAt(cm.clientWidth / 2, cm.clientHeight / 2, 1.35, true); };
    host.querySelector('#cmOut').onclick = function () { zoomAt(cm.clientWidth / 2, cm.clientHeight / 2, 1 / 1.35, true); };
    host.querySelector('#cmFit').onclick = function () { select(null); fit(true); };
    cm.addEventListener('dblclick', function (e) { var c = e.target.closest('.cn'); if (c) { select(c.dataset.id, true); } });
    window.addEventListener('resize', function () { if (document.body.contains(host)) apply(false); });
    apply(false);
    var timer = setInterval(refresh, 5000); refresh();
  };
})();
