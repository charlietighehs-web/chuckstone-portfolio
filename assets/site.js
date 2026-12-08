// Shared page behavior: top bar, looping clips, film previews, the lightbox, copy email,
// the manifesto reader button, and the 360° panorama. Each part runs only if its page has it.
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = id => document.getElementById(id);

  const yr = $('yr'); if (yr) yr.textContent = new Date().getFullYear();

  const read = $('read-manifesto');
  if (read) read.addEventListener('click', () => document.querySelector('.vg-cover button')?.click());

  // ── copy email (mail links don't open for every viewer) ──
  const copyBtn = $('copy-email');
  if (copyBtn) copyBtn.addEventListener('click', () => {
    const email = copyBtn.dataset.email;
    const done = () => { copyBtn.textContent = 'Copied'; setTimeout(() => copyBtn.textContent = 'Copy email', 1800); };
    const fallback = () => {
      const a = $('contact-email'); if (!a) return;
      const r = document.createRange(); r.selectNodeContents(a);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      a.scrollIntoView({ block: 'center' });
    };
    try { navigator.clipboard.writeText(email).then(done, fallback); } catch { fallback(); }
  });

  // ── top bar rule once the page scrolls ──
  const bar = $('bar');
  if (bar) addEventListener('scroll', () => bar.classList.toggle('scrolled', scrollY > 8), { passive: true });

  // ── looping clips play only while on screen ──
  const loops = document.querySelectorAll('video.loop');
  if (!reduce) {
    const io = new IntersectionObserver(entries => {
      for (const e of entries) {
        const v = e.target;
        if (e.isIntersecting) { v.preload = 'auto'; v.play().catch(() => {}); }
        else v.pause();
      }
    }, { threshold: 0.25 });
    loops.forEach(v => io.observe(v));
  } else {
    loops.forEach(v => v.setAttribute('controls', ''));
  }

  // ── film cards: muted preview on hover ──
  document.querySelectorAll('.poster-btn').forEach(btn => {
    const v = btn.querySelector('video');
    if (!v || reduce) return;
    btn.addEventListener('mouseenter', () => {
      v.preload = 'auto';
      v.play().then(() => btn.classList.add('previewing')).catch(() => {});
    });
    btn.addEventListener('mouseleave', () => { v.pause(); btn.classList.remove('previewing'); });
  });

  // ── lightbox ──
  const lb = $('lb');
  if (lb) {
    const stage = $('lb-stage'), cap = $('lb-cap');
    let group = [], idx = 0;
    const show = el => {
      stage.replaceChildren();
      const src = el.dataset.src;
      let node;
      if (el.dataset.lb === 'video') {
        node = document.createElement('video');
        Object.assign(node, { src, controls: true, autoplay: true, playsInline: true });
      } else {
        node = new Image();
        node.src = src;
        node.alt = el.querySelector('img')?.alt || '';
      }
      stage.append(node);
      cap.innerHTML = el.dataset.caption || '';
    };
    const open = el => {
      const g = el.dataset.group;
      group = g ? [...document.querySelectorAll(`[data-lb][data-group="${g}"]`)] : [el];
      idx = Math.max(0, group.indexOf(el));
      lb.toggleAttribute('data-single', group.length < 2);
      show(group[idx]);
      lb.showModal();
      document.querySelectorAll('.poster-btn video').forEach(v => v.pause());
    };
    const step = d => { if (group.length > 1) { idx = (idx + d + group.length) % group.length; show(group[idx]); } };
    const close = () => lb.close();
    lb.addEventListener('close', () => stage.replaceChildren());
    document.querySelectorAll('[data-lb]').forEach(el => el.addEventListener('click', () => open(el)));
    $('lb-x').onclick = close;
    $('lb-prev').onclick = () => step(-1);
    $('lb-next').onclick = () => step(1);
    lb.addEventListener('click', e => { if (e.target === lb || e.target === stage || e.target.classList.contains('lb-inner')) close(); });
    addEventListener('keydown', e => {
      if (!lb.open) return;
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
    });
  }

  // ── 360° panorama: an equirectangular render, drawn twice side by side so it wraps ──
  const pano = $('pano');
  if (pano) {
    const canvas = pano.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    const hint = $('pano-hint');
    const poster = new Image(); poster.src = 'assets/video/flood-360.jpg';
    const vid = document.createElement('video');
    Object.assign(vid, { src: 'assets/video/flood-360.mp4', muted: true, loop: true, playsInline: true, preload: 'none' });
    vid.setAttribute('muted', ''); vid.setAttribute('playsinline', '');
    const BAND = [0.17, 0.83];        // drop the stretched poles of the sphere
    let offset = 0, vel = reduce ? 0 : -0.25, dragging = false, lastX = 0, lastT = 0, visible = false, touched = false;

    const size = () => {
      const r = pano.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
    };
    const frame = () => {
      const src = vid.readyState >= 2 ? vid : (poster.complete && poster.naturalWidth ? poster : null);
      if (src) {
        const sw = src.videoWidth || src.naturalWidth, sh = src.videoHeight || src.naturalHeight;
        const sy = sh * BAND[0], bh = sh * (BAND[1] - BAND[0]);
        const scale = canvas.height / bh, dw = sw * scale;
        if (!dragging) { offset += vel; if (!touched || Math.abs(vel) > 0.02) vel = touched ? vel * 0.95 : vel; }
        const x = ((offset % dw) + dw) % dw;
        for (let k = -1; k <= Math.ceil(canvas.width / dw); k++) {
          ctx.drawImage(src, 0, sy, sw, bh, x + k * dw, 0, dw, canvas.height);
        }
      }
      if (visible) requestAnimationFrame(frame);
    };
    new IntersectionObserver(([e]) => {
      const was = visible; visible = e.isIntersecting;
      if (visible) { vid.preload = 'auto'; if (!reduce) vid.play().catch(() => {}); if (!was) requestAnimationFrame(frame); }
      else vid.pause();
    }, { threshold: 0.05 }).observe(pano);
    poster.onload = size;
    addEventListener('resize', size); size();

    pano.addEventListener('pointerdown', e => {
      dragging = true; touched = true; lastX = e.clientX; lastT = performance.now(); vel = 0;
      pano.setPointerCapture(e.pointerId); pano.classList.add('dragging'); if (hint) hint.style.opacity = 0;
    });
    pano.addEventListener('pointermove', e => {
      if (!dragging) return;
      const d = (e.clientX - lastX) * (canvas.width / pano.clientWidth), now = performance.now();
      offset += d; vel = d / Math.max(1, (now - lastT) / 16.7); lastX = e.clientX; lastT = now;
    });
    const end = () => { dragging = false; pano.classList.remove('dragging'); };
    pano.addEventListener('pointerup', end); pano.addEventListener('pointercancel', end);
  }
})();
