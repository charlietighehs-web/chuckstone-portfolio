// ── Design Mountain: every page title is a set of physical letters ──
// At rest it reads as plain type. Grab a letter (or knock the title down) and the letters fall
// onto the stage floor and pile into a mountain, like the interactive resume.
(() => {
  const stage = document.getElementById('stage'), name = document.getElementById('name');
  if (!stage || !name) return;
  const cv = document.getElementById('mountain'), c = cv.getContext('2d');
  const ui = document.getElementById('stage-ui'), hint = document.getElementById('stage-hint');
  const knockBtn = document.getElementById('knock'), rebuildBtn = document.getElementById('rebuild');
  if (!window.Matter) { if (ui) ui.hidden = true; return; }
  const { Engine, Bodies, Body, Composite, Query, Constraint, Sleeping } = Matter;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ink = getComputedStyle(name).color || '#161616';          // read before the type is hidden
  const swatchEl = name.querySelector('.last img');
  const swatch = new Image(); if (swatchEl) swatch.src = swatchEl.getAttribute('src');
  let engine, W = 0, H = 0, dpr = 1, font = '', items = [], drag = null, tween = null, visible = false, looping = false, dirty = true, lastW = 0, pending = [];

  function build() {
    const sr = stage.getBoundingClientRect();
    W = sr.width; H = sr.height; dpr = Math.min(devicePixelRatio || 1, 2);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const cs = getComputedStyle(name);
    font = `700 ${cs.fontSize} ${cs.fontFamily}`;
    c.font = font;

    engine = Engine.create({ gravity: { x: 0, y: 1.5 }, enableSleeping: true });
    const T = 200;
    Composite.add(engine.world, [
      Bodies.rectangle(W / 2, H + T / 2, W * 3, T, { isStatic: true, friction: 0.8 }),
      Bodies.rectangle(-T / 2, H / 2 - H, T, H * 4, { isStatic: true }),
      Bodies.rectangle(W + T / 2, H / 2 - H, T, H * 4, { isStatic: true }),
    ]);

    items = [];
    // the paint swatch under the title falls too
    if (swatchEl) {
      const ir = swatchEl.getBoundingClientRect();
      items.push(make({ img: true, x: ir.left - sr.left + ir.width / 2, y: ir.top - sr.top + ir.height / 2, w: ir.width, h: ir.height * 0.62 }));
    }

    // every letter, positioned exactly where the browser set it
    const range = document.createRange();
    name.querySelectorAll(':scope > span').forEach(line => {
      const node = [...line.childNodes].find(n => n.nodeType === 3);
      if (!node) return;
      const text = node.textContent;
      for (let i = 0; i < text.length; i++) {
        if (text[i].trim() === '') continue;
        range.setStart(node, i); range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        const m = c.measureText(text[i]);
        const penX = r.left - sr.left;
        const base = r.top - sr.top + m.fontBoundingBoxAscent;
        const left = penX - m.actualBoundingBoxLeft, right = penX + m.actualBoundingBoxRight;
        const top = base - m.actualBoundingBoxAscent, bottom = base + m.actualBoundingBoxDescent;
        const cx = (left + right) / 2, cy = (top + bottom) / 2;
        items.push(make({ ch: text[i], x: cx, y: cy, w: right - left, h: bottom - top, dx: penX - cx, dy: base - cy }));
      }
    });
    stage.classList.add('live');
    setState('rest');
    dirty = true;
  }

  function make(o) {
    const b = Bodies.rectangle(o.x, o.y, Math.max(o.w, 6), Math.max(o.h, 6), {
      friction: 0.7, frictionAir: 0.01, restitution: 0.18, density: o.img ? 0.0012 : 0.002, sleepThreshold: 40,
    });
    Body.setStatic(b, true);            // set after creation so the body keeps its real mass for later
    Composite.add(engine.world, b);
    return { ...o, body: b, home: { x: o.x, y: o.y }, free: false };
  }

  // Matter.js saves a body's mass when it is frozen. Freezing a body that is already frozen
  // overwrites that with infinite mass, and the letter flies off to NaN when it is next released,
  // so only ever switch a body that is in the other state.
  function freeze(body, on) {
    if (body.isStatic !== on) Body.setStatic(body, on);
  }

  function release(it, kick) {
    if (it.free || tween) return;
    it.free = true;
    freeze(it.body, false);
    Sleeping.set(it.body, false);
    if (kick) {
      const side = it.body.position.x < W / 2 ? 1 : -1;      // lean toward the middle, so it piles up
      Body.setVelocity(it.body, { x: side * Math.random() * 4 + (Math.random() - 0.5) * 6, y: -2 - Math.random() * 4 });
      Body.setAngularVelocity(it.body, (Math.random() - 0.5) * 0.4);
    }
    setState(items.every(i => i.free) ? 'fallen' : 'some');
    wake();
  }

  function setState(s) {
    if (knockBtn) knockBtn.hidden = s === 'fallen';
    if (rebuildBtn) rebuildBtn.hidden = s === 'rest';
    if (hint) hint.textContent = s === 'rest' ? 'Grab a letter and throw it.' : s === 'some' ? 'Keep going, or knock the rest down.' : 'Every block of the resume falls the same way.';
  }

  function knock() {
    if (tween) return;
    // bottom line first, so the lines above tumble onto loose letters instead of landing on a shelf
    const order = items.filter(i => !i.free).sort((a, b) => b.home.y - a.home.y || Math.random() - 0.5);
    order.forEach((it, k) => pending.push(setTimeout(() => release(it, true), reduce ? 0 : k * 45)));
  }

  function rebuild() {
    if (drag) endDrag();
    pending.forEach(clearTimeout); pending = [];        // a knock still in progress stops here
    const t0 = performance.now(), dur = reduce ? 0 : 900;
    items.forEach(it => {
      it.from = { x: it.body.position.x, y: it.body.position.y, a: ((it.body.angle + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI };
      freeze(it.body, true);
      Body.setVelocity(it.body, { x: 0, y: 0 }); Body.setAngularVelocity(it.body, 0);
    });
    tween = { t0, dur };
    wake();
  }

  function stepTween(now) {
    const k = tween.dur ? Math.min(1, (now - tween.t0) / tween.dur) : 1;
    const e = 1 - Math.pow(1 - k, 3);
    for (const it of items) {
      Body.setPosition(it.body, { x: it.from.x + (it.home.x - it.from.x) * e, y: it.from.y + (it.home.y - it.from.y) * e });
      Body.setAngle(it.body, it.from.a * (1 - e));
    }
    if (k >= 1) { tween = null; items.forEach(it => it.free = false); setState('rest'); }
  }

  function draw() {
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    c.font = font; c.fillStyle = ink; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
    for (const it of items) {
      const b = it.body;
      c.save();
      c.translate(b.position.x, b.position.y);
      c.rotate(b.angle);
      if (it.img) { if (swatch.complete && swatch.naturalWidth) c.drawImage(swatch, -it.w / 2, -it.h / 0.62 / 2, it.w, it.h / 0.62); }
      else c.fillText(it.ch, it.dx, it.dy);
      c.restore();
    }
  }

  function moving() {
    return tween || drag || items.some(i => i.free && !i.body.isSleeping);
  }
  function frame(now) {
    if (!visible) { looping = false; return; }
    if (tween) stepTween(now);
    else if (moving()) Engine.update(engine, 1000 / 60);
    if (dirty || moving()) { draw(); dirty = false; }
    requestAnimationFrame(frame);
  }
  function wake() { dirty = true; if (visible && !looping) { looping = true; requestAnimationFrame(frame); } }

  // grabbing letters
  const local = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const hit = p => { const b = Query.point(items.map(i => i.body), p)[0]; return b && items.find(i => i.body === b); };
  function endDrag() { if (drag) { Composite.remove(engine.world, drag); drag = null; } cv.classList.remove('grabbing'); }
  cv.addEventListener('pointerdown', e => {
    if (tween) return;
    const p = local(e), it = hit(p);
    if (!it) return;
    e.preventDefault();
    try { cv.setPointerCapture(e.pointerId); } catch {}
    release(it, false);
    drag = Constraint.create({ pointA: p, bodyB: it.body, pointB: { x: p.x - it.body.position.x, y: p.y - it.body.position.y }, stiffness: 0.14, damping: 0.08, length: 0 });
    Composite.add(engine.world, drag);
    cv.classList.add('grabbing');
    wake();
  });
  cv.addEventListener('pointermove', e => {
    const p = local(e);
    if (drag) { drag.pointA = p; Sleeping.set(drag.bodyB, false); return; }
    cv.classList.toggle('grab', !!hit(p));
  });
  cv.addEventListener('pointerup', endDrag);
  cv.addEventListener('pointercancel', endDrag);
  knockBtn?.addEventListener('click', knock);
  rebuildBtn?.addEventListener('click', rebuild);
  swatch.onload = () => { dirty = true; wake(); };

  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) wake(); }).observe(stage);
  addEventListener('resize', () => {
    if (Math.abs(stage.getBoundingClientRect().width - lastW) < 2) return;
    lastW = stage.getBoundingClientRect().width;
    endDrag(); tween = null; pending.forEach(clearTimeout); pending = []; build(); wake();
  });
  (document.fonts ? document.fonts.ready : Promise.resolve()).then(() => {
    lastW = stage.getBoundingClientRect().width;
    build(); wake();
  });
})();
