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
    var ok = d && d.tracked, status = ok ? d.status : 'offline';
    card.dataset.status = status;
    if (ok) {
      $('dev-name').textContent = d.username;
      if (d.avatar) $('dev-avatar').src = d.avatar;
      $('dev-handle').textContent = d.handle || '';
      $('dev-dm-input').placeholder = 'Message @' + (d.handle || 'developer');
    }
    var pl = $('dev-platform');
    if (ok && d.platform && status !== 'offline') { pl.textContent = PLAT[d.platform]; pl.hidden = false; } else pl.hidden = true;
    var text = LABEL[status] || 'Offline';
    if (ok && d.customStatus && d.customStatus.text) text = (d.customStatus.emoji ? d.customStatus.emoji + ' ' : '') + d.customStatus.text;
    $('dev-status-text').textContent = ok ? text : 'Status unavailable right now';
    var box = $('dev-acts'); box.textContent = '';
    var list = ok ? (d.activities || []) : [], title = 'Status';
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
    fetch('/api/public/dev-presence').then(function (r) { return r.json(); }).then(render).catch(function () { render(null); });
  }
  $('dev-dm').addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = $('dev-dm-input').value.trim(), go = function () { window.open('https://discord.com/users/' + uid, '_blank', 'noopener'); };
    if (msg && navigator.clipboard) { navigator.clipboard.writeText(msg).then(go, go); $('dev-dm-input').value = ''; $('dev-dm-input').placeholder = 'Copied. Paste it in the chat that just opened'; } else go();
  });
  render(null); poll(); setTimeout(poll, 1200); setTimeout(poll, 3500); setInterval(poll, 30000);
})();
