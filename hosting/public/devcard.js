(function () {
  var $ = function (id) { return document.getElementById(id); };
  var LABEL = { online: 'Online', idle: 'Idle', dnd: 'Do Not Disturb', offline: 'Offline' };
  var PLAT = { web: 'On Discord Web', desktop: 'On Discord Desktop', mobile: 'On Discord Mobile' };

  // link to the Emerald bot site (address comes from the server, hidden until it is configured)
  fetch('/api/platform').then(function (r) { return r.json(); }).then(function (p) {
    if (!p || !/^https:\/\//.test(p.emeraldUrl || '')) return;
    document.querySelectorAll('[data-em]').forEach(function (a) { a.href = p.emeraldUrl; a.classList.remove('hidden'); });
    document.querySelectorAll('[data-emwrap]').forEach(function (w) { w.classList.remove('hidden'); });
  }).catch(function () {});

  var card = $('dev-card');
  if (!card) return;
  var uid = card.dataset.uid;
  try { var ms = Number((BigInt(uid) >> 22n) + 1420070400000n); $('dev-since').textContent = new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }); } catch (e) {}
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function render(d) {
    // the profile is always there; only the live status changes
    var live = d && d.live, status = live ? d.status : 'offline';
    card.dataset.status = status;
    if (d && d.username) {
      $('dev-name').textContent = d.username;
      if (d.avatar && $('dev-avatar').getAttribute('src') !== d.avatar) $('dev-avatar').src = d.avatar;
      $('dev-handle').textContent = d.handle || '';
      $('dev-dm-input').placeholder = 'Message @' + (d.handle || 'developer');
      var tg = $('dev-tag');
      if (d.tag) {
        tg.textContent = '';
        if (d.tagBadge) { var bi = document.createElement('img'); bi.src = d.tagBadge; bi.alt = ''; bi.width = 14; bi.height = 14; tg.appendChild(bi); }
        tg.appendChild(document.createTextNode(d.tag)); tg.hidden = false;
      }
    }
    var pl = $('dev-platform');
    if (live && d.platform && status !== 'offline') { pl.textContent = PLAT[d.platform]; pl.hidden = false; } else pl.hidden = true;
    var text = LABEL[status] || 'Offline';
    if (live && d.customStatus && d.customStatus.text) text = (d.customStatus.emoji ? d.customStatus.emoji + ' ' : '') + d.customStatus.text;
    $('dev-status-text').textContent = text;
    var box = $('dev-acts'); box.textContent = '';
    var list = live ? (d.activities || []) : [], title = 'Status';
    list.forEach(function (a) {
      if (title === 'Status') title = a.type === 0 ? 'Playing' : 'Activity';
      var r = el('div', 'dev-act'); r.appendChild(el('div', 'dev-act-name', a.name));
      if (a.details) r.appendChild(el('div', 'dev-act-sub', a.details));
      if (a.state) r.appendChild(el('div', 'dev-act-sub', a.state));
      box.appendChild(r);
    });
    $('dev-act-panel').hidden = !box.firstChild; $('dev-act-title').textContent = title;
  }
  function poll() {
    if (document.hidden || !document.body.contains(card) || card.offsetParent === null) return;
    fetch('/api/public/dev-presence').then(function (r) { return r.json(); }).then(render).catch(function () {});
  }
  $('dev-dm').addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = $('dev-dm-input').value.trim(), go = function () { window.open('https://discord.com/users/' + uid, '_blank', 'noopener'); };
    if (msg && navigator.clipboard) { navigator.clipboard.writeText(msg).then(go, go); $('dev-dm-input').value = ''; $('dev-dm-input').placeholder = 'Copied. Paste it in the chat that just opened'; } else go();
  });
  poll(); setTimeout(poll, 1200); setTimeout(poll, 3500); setInterval(poll, 30000);
})();
