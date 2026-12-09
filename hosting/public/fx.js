(function () {
  'use strict';
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // cursor spotlight on cards (cheap: one passive listener, one write per frame)
  var raf = 0, lx = 0, ly = 0, lt = null;
  document.addEventListener('pointermove', function (e) {
    lx = e.clientX; ly = e.clientY; lt = e.target;
    if (raf) return;
    raf = requestAnimationFrame(function () {
      raf = 0;
      var c = lt && lt.closest && lt.closest('.card,.panel,.bot,.kpi,.g,.opt');
      if (!c) return;
      var r = c.getBoundingClientRect();
      c.style.setProperty('--mx', (lx - r.left) + 'px'); c.style.setProperty('--my', (ly - r.top) + 'px');
    });
  }, { passive: true });

  // mark scrolling so CSS can pause decorative work
  var st=0;window.addEventListener('scroll',function(){if(!st)document.documentElement.classList.add('scrolling');clearTimeout(st);st=setTimeout(function(){st=0;document.documentElement.classList.remove('scrolling')},140)},{passive:true,capture:true});

  // reveal landing sections when they scroll into view
  if (!reduce && 'IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var el = en.target; io.unobserve(el); el.classList.add('rvin');
        setTimeout(function () { el.classList.remove('rv', 'rvin'); el.style.removeProperty('--d'); }, 1200);
      });
    }, { threshold: 0, rootMargin: '0px 0px 700px 0px' });
    document.querySelectorAll('#landing .card, #landing .head, #landing .free > *, #landing details, #landing .final, #landing .lim div, #landing .demo').forEach(function (el) {
      var i = Array.prototype.indexOf.call(el.parentNode.children, el);
      el.classList.add('rv'); el.style.setProperty('--d', Math.min(i, 3) * 40 + 'ms'); io.observe(el);
    });
  }

  // landing: example console that types itself
  var out = document.getElementById('demoOut');
  if (out) {
    var script = [['d', '$ start my-bot'], ['d', 'Installing dependencies…'], ['d', 'added 14 packages'], ['k', 'Logged in as MyBot#1234'], ['k', 'Registered 4 slash commands'], ['d', '> /ping'], ['k', 'Pong!']];
    var li = 0, ci = 0, html = '', timer = 0;
    var demoSeen = true; if ('IntersectionObserver' in window) new IntersectionObserver(function (en) { demoSeen = en[0].isIntersecting; }).observe(out);
    var esc = function (s) { return s.replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); };
    function frame() {
      var land = document.getElementById('landing');
      if (!land || land.classList.contains('hidden') || document.hidden || !demoSeen) { timer = setTimeout(frame, 700); return; }
      if (li >= script.length) { timer = setTimeout(function () { li = 0; ci = 0; html = ''; frame(); }, 3500); return; }
      var ln = script[li], t = ln[1];
      if (reduce) { out.innerHTML = script.map(function (l) { return '<span class="' + l[0] + '">' + esc(l[1]) + '</span>'; }).join('\n'); return; }
      ci++;
      out.innerHTML = html + '<span class="' + ln[0] + '">' + esc(t.slice(0, ci)) + '</span><span class="cur"></span>';
      if (ci >= t.length) { html += '<span class="' + ln[0] + '">' + esc(t) + '</span>\n'; li++; ci = 0; timer = setTimeout(frame, ln[0] === 'k' ? 650 : 380); }
      else timer = setTimeout(frame, ln[0] === 'd' && t.charAt(0) === '$' ? 70 : 22);
    }
    frame();
  }
})();
