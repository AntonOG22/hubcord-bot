(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var all = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // reveal on scroll + counters
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      var c = e.target.querySelector('[data-count]');
      if (c) count(c);
      io.unobserve(e.target);
    });
  }, { threshold: 0.18 });
  all('.reveal, .bx').forEach(function (n) { io.observe(n); });
  function count(el) {
    var to = +el.dataset.count, suf = el.dataset.suffix || '', t0 = performance.now(), dur = 1400;
    (function step(t) {
      var p = Math.min(1, (t - t0) / dur), v = Math.round(to * (1 - Math.pow(1 - p, 3)));
      el.textContent = v + suf;
      if (p < 1) requestAnimationFrame(step);
    })(t0);
  }

  // nav shadow
  var nav = $('#x-nav');
  // cursor glow
  var cur = $('#x-cursor');
  window.addEventListener('mousemove', function (e) {
    if (reduce) return;
    cur.style.opacity = 1;
    cur.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)';
  }, { passive: true });

  // 3D dashboard frame: scroll flattens it, mouse tilts it
  var stage = $('#x-stage'), frame = $('#x-frame');
  var mx = 0, my = 0;
  function frameUpdate() {
    var r = stage.getBoundingClientRect(), vh = window.innerHeight;
    var p = Math.min(1, Math.max(0, (vh - r.top) / (vh * 0.9)));
    var rx = reduce ? 0 : (16 * (1 - p)) + my * -5;
    var ry = reduce ? 0 : mx * 7;
    var sc = 0.9 + 0.1 * p;
    frame.style.setProperty('--rx', rx.toFixed(2) + 'deg');
    frame.style.setProperty('--ry', ry.toFixed(2) + 'deg');
    frame.style.setProperty('--sc', sc.toFixed(3));
  }
  stage.addEventListener('mousemove', function (e) {
    var r = stage.getBoundingClientRect();
    mx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    my = ((e.clientY - r.top) / r.height - 0.5) * 2;
    frame.style.setProperty('--gx', ((mx + 1) * 50) + '%');
    frame.style.setProperty('--gy', ((my + 1) * 50) + '%');
    frameUpdate();
  });
  stage.addEventListener('mouseleave', function () { mx = my = 0; frameUpdate(); });
  var tick = false;
  window.addEventListener('scroll', function () {
    if (tick) return; tick = true;
    requestAnimationFrame(function () { tick = false; nav.classList.toggle('scrolled', window.scrollY > 24); if (inView) frameUpdate(); });
  }, { passive: true });
  var inView = true;
  new IntersectionObserver(function (es) { inView = es[0].isIntersecting; }, { rootMargin: '200px' }).observe(stage);
  frameUpdate();

  // spotlight cards
  all('.bx').forEach(function (c) {
    c.addEventListener('mousemove', function (e) {
      var r = c.getBoundingClientRect();
      c.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      c.style.setProperty('--my', (e.clientY - r.top) + 'px');
    });
  });
})();
