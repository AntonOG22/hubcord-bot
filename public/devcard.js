(function () {
  var card = document.getElementById('dev-card');
  if (!card) return;
  var $ = function (id) { return document.getElementById(id); };
  var uid = card.dataset.uid;
  var LABEL = { online: 'Online', idle: 'Idle', dnd: 'Do Not Disturb', offline: 'Offline' };
  var PLAT = { web: 'On Discord Web', desktop: 'On Discord Desktop', mobile: 'On Discord Mobile' };
  var handle = '';
  var spot = null;

  // Account creation date from the Discord snowflake.
  try {
    var ms = Number((BigInt(uid) >> 22n) + 1420070400000n);
    $('dev-since').textContent = new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  } catch (e) {}

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function fmt(t) { t = Math.max(0, Math.floor(t / 1000)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }

  function renderActs(d, status) {
    var box = $('dev-acts');
    box.textContent = '';
    spot = null;
    var title = 'Status';
    if (d && d.tracked && d.spotify) {
      title = 'Listening to Spotify';
      spot = d.spotify;
      var row = el('div', 'dev-spotify');
      if (d.spotify.art) { var im = el('img', 'dev-art'); im.src = d.spotify.art; im.alt = ''; im.width = 56; im.height = 56; row.appendChild(im); }
      var info = el('div', 'dev-sp-info');
      info.appendChild(el('div', 'dev-sp-song', d.spotify.song));
      info.appendChild(el('div', 'dev-sp-sub', 'by ' + d.spotify.artist));
      if (d.spotify.album) info.appendChild(el('div', 'dev-sp-sub', 'on ' + d.spotify.album));
      var bar = el('div', 'dev-bar'); var fill = el('i'); fill.id = 'dev-bar-fill'; bar.appendChild(fill);
      var tm = el('div', 'dev-times'); tm.appendChild(el('span', null, '0:00')).id = 'dev-t-now'; tm.appendChild(el('span', null, '0:00')).id = 'dev-t-end';
      info.appendChild(bar); info.appendChild(tm);
      row.appendChild(info); box.appendChild(row);
      tickSpot();
    }
    var list = d && d.tracked ? (d.activities || []) : [];
    list.forEach(function (a) {
      if (a.name === 'Spotify') return;
      if (title === 'Status') title = a.type === 0 ? 'Playing' : 'Activity';
      var r = el('div', 'dev-act');
      r.appendChild(el('div', 'dev-act-name', a.name));
      if (a.details) r.appendChild(el('div', 'dev-act-sub', a.details));
      if (a.state) r.appendChild(el('div', 'dev-act-sub', a.state));
      box.appendChild(r);
    });
    $('dev-act-panel').hidden = !box.firstChild;
    $('dev-act-title').textContent = title;
  }
  function tickSpot() {
    if (!spot || !spot.start || !spot.end) return;
    var total = spot.end - spot.start, now = Math.min(total, Math.max(0, Date.now() - spot.start));
    var f = $('dev-bar-fill'); if (!f) return;
    f.style.width = (now / total * 100) + '%';
    $('dev-t-now').textContent = fmt(now); $('dev-t-end').textContent = fmt(total);
  }
  setInterval(tickSpot, 1000);

  function render(d) {
    var ok = d && d.tracked;
    var status = ok ? d.status : 'offline';
    card.dataset.status = status;
    if (ok) {
      $('dev-name').textContent = d.username;
      if (d.avatar) $('dev-avatar').src = d.avatar;
      handle = d.handle || '';
      $('dev-handle').textContent = handle;
      $('dev-dm-input').placeholder = 'Message @' + (handle || 'developer');
    }
    var tg = $('dev-tag');
    if (ok && d.tag) {
      tg.textContent = '';
      if (d.tagBadge) { var bi = document.createElement('img'); bi.src = d.tagBadge; bi.alt = ''; bi.width = 14; bi.height = 14; tg.appendChild(bi); }
      tg.appendChild(document.createTextNode(d.tag)); tg.hidden = false;
    } else { tg.hidden = true; }
    var pl = $('dev-platform');
    if (ok && d.platform && status !== 'offline') { pl.textContent = PLAT[d.platform]; pl.hidden = false; } else { pl.hidden = true; }
    var text = LABEL[status] || 'Offline';
    if (ok && d.customStatus && d.customStatus.text) text = (d.customStatus.emoji ? d.customStatus.emoji + ' ' : '') + d.customStatus.text;
    $('dev-status-text').textContent = ok ? text : 'Status unavailable right now';
    renderActs(d, status);
  }
  var DEMO = { tracked: true, status: 'online', username: 'Anton23456', handle: 'anton234560105', tag: 'ANBS', platform: 'web', customStatus: null, spotify: null, activities: [],
    avatar: 'https://cdn.discordapp.com/avatars/1496498092004868279/5db79298bb9baffe223a02d989e9061b.png?size=128',
    tagBadge: 'https://cdn.discordapp.com/guild-tag-badges/1494720909645189252/344636899e7eb3b32b36250bb97bd6bf.png?size=64' };
  function poll() {
    fetch('/api/public/dev-presence').then(function (r) { return r.json(); }).then(render).catch(function () {
      render(window.EMERALD_DEMO ? DEMO : null);
    });
  }

  $('dev-dm').addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = $('dev-dm-input').value.trim();
    var go = function () { window.open('https://discord.com/users/' + uid, '_blank', 'noopener'); };
    if (msg && navigator.clipboard) { navigator.clipboard.writeText(msg).then(go, go); $('dev-dm-input').value = ''; $('dev-dm-input').placeholder = 'Copied — paste it in the chat that just opened'; }
    else go();
  });
  poll();
  setInterval(poll, 20000);
})();
