// Dashboard polish: spotlight cards, stat icons + count-up. Pure decoration — no app logic.
(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // spotlight: cards glow where the mouse is (event delegation, cheap)
  var raf = 0, last = null;
  document.addEventListener('mousemove', function (e) {
    var card = e.target.closest && e.target.closest('.tab-panel .card');
    if (!card) return;
    last = { card: card, x: e.clientX, y: e.clientY };
    if (raf) return;
    raf = requestAnimationFrame(function () {
      raf = 0;
      var r = last.card.getBoundingClientRect();
      last.card.style.setProperty('--mx', (last.x - r.left) + 'px');
      last.card.style.setProperty('--my', (last.y - r.top) + 'px');
    });
  }, { passive: true });

  // icons on the overview stat cards
  var ICONS = {
    'Bot Ping': '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
    'Members': '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M17 5.5a3 3 0 010 5.6M21 20c0-2.6-1.5-4.8-3.7-5.6"/>',
    'Dashboard Uptime': '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
    'Boost Tier': '<path d="M13 3L5 14h6l-1 7 8-11h-6l1-7z"/>'
  };
  function decorate() {
    document.querySelectorAll('#tab-overview .stat-card').forEach(function (c) {
      if (c.querySelector('.stat-ico')) return;
      var l = c.querySelector('.stat-label');
      var p = l && ICONS[l.textContent.trim()];
      if (!p) return;
      var s = document.createElement('span');
      s.className = 'stat-ico';
      s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
      c.appendChild(s);
    });
  }
  decorate();
  new MutationObserver(decorate).observe(document.body, { childList: true, subtree: true });

  // page-head icon badge per category, copied from the matching tab-strip icon
  function pageIcons() {
    document.querySelectorAll('.tab-panel').forEach(function (panel) {
      var head = panel.querySelector('.page-head');
      if (!head || head.querySelector('.page-head-ico')) return;
      var btn = document.querySelector('.nav-button[data-tab="' + panel.id.replace('tab-', '') + '"] .nav-icon svg');
      if (!btn) return;
      var b = document.createElement('span');
      b.className = 'page-head-ico';
      b.setAttribute('aria-hidden', 'true');
      b.appendChild(btn.cloneNode(true));
      head.insertBefore(b, head.firstChild);
    });
  }
  pageIcons();

  // count-up for numeric stats when their value changes
  function countUp(el) {
    var shown = parseFloat(el.dataset.shown || '0'), target = parseFloat(el.textContent);
    if (isNaN(target) || String(target) !== el.textContent.trim()) return;
    if (reduce || shown === target) { el.dataset.shown = target; return; }
    el.dataset.shown = target;
    var t0 = performance.now(), from = isNaN(shown) ? 0 : shown, dur = 700;
    el.dataset.busy = '1';
    (function step(t) {
      var p = Math.min(1, (t - t0) / dur), v = Math.round(from + (target - from) * (1 - Math.pow(1 - p, 3)));
      el.dataset.busy = p < 1 ? '1' : '';
      el.textContent = p < 1 ? v : target;
      if (p < 1) requestAnimationFrame(step);
    })(t0);
  }
  ['bot-ping', 'member-count'].forEach(function (id) {
    var el = document.getElementById(id);
    if (!el) return;
    new MutationObserver(function () { if (!el.dataset.busy) countUp(el); }).observe(el, { childList: true, characterData: true, subtree: true });
  });
})();
