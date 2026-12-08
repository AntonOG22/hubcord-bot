// Interactive dot-grid background shared by the landing page and the dashboard.
// A fixed canvas sits behind everything: a faint grid of dots that light up
// emerald and get pushed away from the mouse, then spring back. Pure canvas,
// no dependencies; idles (no frames drawn) when nothing is moving.
(function () {
  const canvas = document.createElement('canvas');
  canvas.id = 'dot-bg';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d');

  const SPACING = 28;
  const RADIUS = 170; // mouse influence radius
  const PUSH = 14; // max displacement in px
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let w = 0, h = 0, dpr = 1, cols = 0, rows = 0;
  let dots = [];
  let mouse = { x: -9999, y: -9999 };
  let raf = 0;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cols = Math.ceil(w / SPACING) + 1;
    rows = Math.ceil(h / SPACING) + 1;
    dots = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        dots.push({ hx: c * SPACING + SPACING / 2, hy: r * SPACING + SPACING / 2, ox: 0, oy: 0, glow: 0 });
      }
    }
    kick();
  }

  function frame() {
    raf = 0;
    ctx.clearRect(0, 0, w, h);
    let moving = false;
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i];
      const dx = d.hx - mouse.x;
      const dy = d.hy - mouse.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      let tx = 0, ty = 0, tg = 0;
      if (dist < RADIUS) {
        const f = 1 - dist / RADIUS;
        const e = f * f * (3 - 2 * f); // smoothstep
        tg = e;
        if (!reduced && dist > 0.01) {
          tx = (dx / dist) * PUSH * e;
          ty = (dy / dist) * PUSH * e;
        }
      }
      // ease toward target (spring-ish)
      d.ox += (tx - d.ox) * 0.18;
      d.oy += (ty - d.oy) * 0.18;
      d.glow += (tg - d.glow) * 0.18;
      if (Math.abs(tx - d.ox) > 0.02 || Math.abs(ty - d.oy) > 0.02 || Math.abs(tg - d.glow) > 0.01) moving = true;

      const x = d.hx + d.ox;
      const y = d.hy + d.oy;
      const g = d.glow;
      const r = 1.1 + g * 1.9;
      if (g < 0.02) {
        ctx.fillStyle = 'rgba(255,255,255,0.15)';
      } else {
        const a = 0.15 + g * 0.85;
        ctx.fillStyle = 'rgba(' + Math.round(255 - g * 193) + ',' + Math.round(255 - g * 48) + ',' + Math.round(255 - g * 81) + ',' + a.toFixed(3) + ')';
      }
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 6.2832);
      ctx.fill();
    }
    if (moving) raf = requestAnimationFrame(frame);
  }

  function kick() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  window.addEventListener('resize', resize);
  window.addEventListener('mousemove', (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    kick();
  }, { passive: true });
  document.addEventListener('mouseleave', () => {
    mouse.x = mouse.y = -9999;
    kick();
  });
  window.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (t) { mouse.x = t.clientX; mouse.y = t.clientY; kick(); }
  }, { passive: true });
  window.addEventListener('touchend', () => { mouse.x = mouse.y = -9999; kick(); });

  resize();
})();
