// Interactive dot-grid background shared by the landing page and the dashboard.
// A fixed canvas sits behind everything: a faint grid of dots that light up
// emerald and get pushed away from the mouse, then spring back.
// Fast version: the resting grid is drawn ONCE into an offscreen image. A frame only
// copies that image and redraws the few dots near the mouse, so it stays cheap
// even on slow computers. It idles (no frames) when nothing is moving, and it
// never draws while the tab is hidden.
(function () {
  const canvas = document.createElement('canvas');
  canvas.id = 'dot-bg';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d', { alpha: true });

  const SPACING = 28;
  const RADIUS = 170; // mouse influence radius
  const PUSH = 14; // max displacement in px
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let w = 0, h = 0, dpr = 1, cols = 0, rows = 0;
  let dots = [];
  let base = null; // offscreen image of the resting grid
  let active = []; // indexes of dots that are away from rest
  let mouse = { x: -9999, y: -9999 };
  let raf = 0;

  function paintBase() {
    base = document.createElement('canvas');
    base.width = canvas.width;
    base.height = canvas.height;
    const b = base.getContext('2d');
    b.setTransform(dpr, 0, 0, dpr, 0, 0);
    b.fillStyle = 'rgba(255,255,255,0.15)';
    b.beginPath();
    for (let i = 0; i < dots.length; i++) {
      b.moveTo(dots[i].hx + 1.1, dots[i].hy);
      b.arc(dots[i].hx, dots[i].hy, 1.1, 0, 6.2832);
    }
    b.fill();
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    cols = Math.ceil(w / SPACING) + 1;
    rows = Math.ceil(h / SPACING) + 1;
    dots = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        dots.push({ hx: c * SPACING + SPACING / 2, hy: r * SPACING + SPACING / 2, ox: 0, oy: 0, glow: 0 });
      }
    }
    active = []; dirty = null;
    paintBase();
    draw(true);
    kick();
  }

  let dirty = null; // {x0,y0,x1,y1} in CSS px: area touched by the previous frame
  function draw(full) {
    if (full || !dirty) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      dirty = null;
      if (full) return;
    }
    // area covered by the dots we are about to draw
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let k = 0; k < active.length; k++) {
      const d = dots[active[k]];
      if (d.hx - 22 < x0) x0 = d.hx - 22; if (d.hy - 22 < y0) y0 = d.hy - 22;
      if (d.hx + 22 > x1) x1 = d.hx + 22; if (d.hy + 22 > y1) y1 = d.hy + 22;
    }
    const prev = dirty;
    if (prev) { x0 = Math.min(x0, prev.x0); y0 = Math.min(y0, prev.y0); x1 = Math.max(x1, prev.x1); y1 = Math.max(y1, prev.y1); }
    if (x1 < x0) { dirty = null; return; }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(w, Math.ceil(x1)); y1 = Math.min(h, Math.ceil(y1));
    // repaint only that area from the resting image
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.clip();
    ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(base, Math.round(x0 * dpr), Math.round(y0 * dpr), Math.round((x1 - x0) * dpr), Math.round((y1 - y0) * dpr), Math.round(x0 * dpr), Math.round(y0 * dpr), Math.round((x1 - x0) * dpr), Math.round((y1 - y0) * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let k = 0; k < active.length; k++) {
      const d = dots[active[k]];
      ctx.clearRect(d.hx - 2, d.hy - 2, 4, 4);
      const g = d.glow;
      const r = 1.1 + g * 1.9;
      const a = 0.15 + g * 0.85;
      ctx.fillStyle = 'rgba(' + Math.round(255 - g * 193) + ',' + Math.round(255 - g * 48) + ',' + Math.round(255 - g * 81) + ',' + a.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(d.hx + d.ox, d.hy + d.oy, r, 0, 6.2832);
      ctx.fill();
    }
    ctx.restore();
    dirty = { x0: x0, y0: y0, x1: x1, y1: y1 };
  }

  function frame() {
    raf = 0;
    if (document.hidden) return;
    // wait while the page is being scrolled so scrolling gets all the time
    if (document.documentElement.classList.contains('scrolling')) { setTimeout(kick, 120); return; }
    // only dots inside the mouse radius, or still springing back, need work
    const next = [];
    const seen = new Set(active);
    const x0 = Math.max(0, Math.floor((mouse.x - RADIUS) / SPACING));
    const x1 = Math.min(cols - 1, Math.ceil((mouse.x + RADIUS) / SPACING));
    const y0 = Math.max(0, Math.floor((mouse.y - RADIUS) / SPACING));
    const y1 = Math.min(rows - 1, Math.ceil((mouse.y + RADIUS) / SPACING));
    if (x1 >= x0 && y1 >= y0) {
      for (let r = y0; r <= y1; r++) for (let c = x0; c <= x1; c++) seen.add(r * cols + c);
    }
    let moving = false;
    seen.forEach(function (i) {
      const d = dots[i];
      if (!d) return;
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
      d.ox += (tx - d.ox) * 0.18;
      d.oy += (ty - d.oy) * 0.18;
      d.glow += (tg - d.glow) * 0.18;
      const unsettled = Math.abs(tx - d.ox) > 0.02 || Math.abs(ty - d.oy) > 0.02 || Math.abs(tg - d.glow) > 0.01;
      if (unsettled) moving = true;
      if (unsettled || d.glow >= 0.02) next.push(i);
      else { d.ox = d.oy = d.glow = 0; }
    });
    active = next;
    draw(false);
    if (moving) raf = requestAnimationFrame(frame);
  }

  function kick() {
    if (!raf && !document.hidden) raf = requestAnimationFrame(frame);
  }

  let rt = 0;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(resize, 120); });
  window.addEventListener('mousemove', (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    kick();
  }, { passive: true });
  document.addEventListener('mouseleave', () => {
    mouse.x = mouse.y = -9999;
    kick();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
  window.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (t) { mouse.x = t.clientX; mouse.y = t.clientY; kick(); }
  }, { passive: true });
  window.addEventListener('touchend', () => { mouse.x = mouse.y = -9999; kick(); });

  resize();
})();
