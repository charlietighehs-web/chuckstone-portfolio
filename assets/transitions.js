// Scroll-in reveals for every page: each block fades and springs into place as it comes on
// screen, a few at a time in a short cascade. The styles live in site.css (.reveal / .in);
// this only decides what moves and when. Nothing is hidden unless this script runs.
(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;

  // the outermost of these in the page body move as one; the physics title, the menu scene and
  // the lightbox look after themselves
  const SEL = [
    'main h2', 'main h3', 'main h4', 'main p', 'main figure', 'main blockquote', 'main ul', 'main ol', 'main dl',
    'main details', 'main img', 'main video', 'main .btn', 'main .piece', 'main .reel', 'main .poster-btn', 'main .tags',
    'main .cap', 'main .caps', 'main .ig-id', 'main .kinds', 'main .principles', 'main .pano', 'main .next-page a',
    'footer .wrap > *',
  ].join(', ');
  const skip = el => el.closest('#stage, .menu, dialog, .lb, .stage-ui');
  const all = [...document.querySelectorAll(SEL)].filter(el => !skip(el));
  const set = new Set(all);
  const items = all.filter(el => { for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false; return true; });

  for (const el of items) el.classList.add('reveal');

  let batch = [], queued = false;
  const flush = () => {
    queued = false;
    batch.sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return ra.top - rb.top || ra.left - rb.left; });
    batch.forEach((el, i) => { el.style.setProperty('--rv-delay', Math.min(i * 0.06, 0.42) + 's'); el.classList.add('in'); });
    batch = [];
  };
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      batch.push(e.target);
    }
    if (batch.length && !queued) { queued = true; requestAnimationFrame(flush); }
  }, { rootMargin: '0px 0px -6% 0px', threshold: 0.01 });
  items.forEach(el => io.observe(el));

  // the trigger line sits a little above the bottom edge, so whatever is at the very foot of the
  // page could never cross it: at the bottom, everything on screen comes in
  const atFoot = () => {
    if (scrollY + innerHeight < document.documentElement.scrollHeight - 4) return;
    for (const el of items) {
      if (el.classList.contains('in') || !el.classList.contains('reveal')) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight && (r.width || r.height)) { io.unobserve(el); batch.push(el); }
    }
    if (batch.length && !queued) { queued = true; requestAnimationFrame(flush); }
  };
  addEventListener('scroll', atFoot, { passive: true });
  addEventListener('load', atFoot);

  // once an element has arrived, drop the bookkeeping so its own hovers run untouched
  addEventListener('animationend', e => {
    const el = e.target;
    if (e.animationName === 'rv-rise' && el.classList.contains('in')) { el.classList.remove('reveal', 'in'); el.style.removeProperty('--rv-delay'); }
  });
})();
