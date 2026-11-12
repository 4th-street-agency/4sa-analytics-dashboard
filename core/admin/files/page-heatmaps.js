/* Optimize, Heatmaps: where people click on a page and how far down they scroll. Reads GET /admin/api/heatmaps
   (core/server/heat.ts) for the period on screen, ?path= and ?device=, through Proto.heatmaps; ctx.x is its answer.
   The page in a frame: a same-origin iframe of <path>?_4sa_nt=1 named _4sa_nt (the tracker records nothing in it), at the
   device's width (1280, 834 or 390 px), scaled to fit the card. After it loads, each click group is drawn on a canvas over
   it at its element's box plus rx, ry; a selector that no longer matches is drawn at its page position (x times the
   document width, y) and counted in a note. Form field clicks are always drawn at their page position. Fold lines at 25,
   50, 75 and 100% of the page say how many visits reached them.
   A site whose pages refuse to be framed (no load, or a document that is unreadable or empty after 4 seconds) gets a
   plain message with the fix; the side list and the scroll bands still show. */
(function () {
  const O = () => Proto.opt;
  const DEVICES = [['desktop', 'Desktop', 1280], ['tablet', 'Tablet', 834], ['mobile', 'Mobile', 390]];
  const WIDTH = { desktop: 1280, tablet: 834, mobile: 390 };
  const MAX_H = 9000, WAIT_MS = 4000;
  const deviceOf = (ctx, x) => (WIDTH[ctx.query && ctx.query.device] ? ctx.query.device : WIDTH[x && x.device] ? x.device : 'desktop');
  // A same-origin page path only: one leading slash, never two (that would be another host).
  const safePath = p => typeof p === 'string' && /^\/(?!\/)[^\s\\?#]*$/.test(p) ? p : null;

  // ---------- A selector in plain words ----------
  // 'main > section:nth-of-type(2) > a:nth-of-type(3)' reads "Link 3, in section 2"; an id or a data attribute names
  // the place: '#hero-cta' reads "#hero-cta"; '[data-plan="pro"] > button' reads 'Button, in [data-plan="pro"]'.
  const WORDS = { a: 'Link', button: 'Button', img: 'Image', input: 'Field', textarea: 'Text box', select: 'Menu', label: 'Label', h1: 'Heading', h2: 'Heading', h3: 'Heading',
    h4: 'Heading', h5: 'Heading', h6: 'Heading', p: 'Text', li: 'List item', svg: 'Icon', span: 'Text', nav: 'Menu bar', header: 'Header', footer: 'Footer', form: 'Form',
    section: 'Section', div: 'Box', main: 'Main area', picture: 'Image', video: 'Video', summary: 'Summary', details: 'Details' };
  function part(seg) {
    const id = /#([A-Za-z0-9_-]+)/.exec(seg), data = /(\[data-[^\]]+\])/.exec(seg);
    if (id) return { named: true, text: '#' + id[1] };
    const tag = (/^([a-z][a-z0-9]*)/i.exec(seg) || [])[1] || '';
    if (data) return { named: true, text: tag && !/^(div|span)$/i.test(tag) ? `${WORDS[tag.toLowerCase()] || tag} ${data[1]}` : data[1] };
    const nth = /:nth-of-type\((\d+)\)/.exec(seg), cls = /\.([A-Za-z][A-Za-z0-9_-]*)/.exec(seg);
    const word = WORDS[tag.toLowerCase()] || tag || 'Element';
    return { named: false, text: `${word}${nth ? ' ' + nth[1] : ''}${cls && !nth ? ` .${cls[1]}` : ''}` };
  }
  function shortSel(s) {
    const segs = String(s || '').split(/\s*>\s*|\s+/).filter(Boolean);
    if (!segs.length) return 'Element';
    const last = part(segs[segs.length - 1]);
    if (last.named) return last.text;
    // The nearest named place above it, else its parent in words.
    for (let i = segs.length - 2; i >= 0; i--) { const p = part(segs[i]); if (p.named) return `${last.text}, in ${p.text}`; }
    return segs.length > 1 ? `${last.text}, in ${part(segs[segs.length - 2]).text.toLowerCase()}` : last.text;
  }
  Proto.opt.shortSel = shortSel;

  function failed(c) {
    return `<div class="pg-hm">${Proto.loadError('optimize', 'heatmaps') === 503 ? O().migrateCard(c, 'Heatmaps need a database update') : O().errCard('the heatmap')}</div>`;
  }

  function controls(c, x, device) {
    const pages = Array.isArray(x.pages) ? x.pages : [], cur = x.path || '';
    const opts = pages.map(p => `<option value="${c.esc(p.path)}"${p.path === cur ? ' selected' : ''}>${c.esc(p.path)}, ${c.esc(O().plural(p.clicks, 'click'))}</option>`).join('');
    // A path asked for that has no clicks in the window still shows as the one picked.
    const extra = cur && !pages.some(p => p.path === cur) ? `<option value="${c.esc(cur)}" selected>${c.esc(cur)}, no clicks</option>` : '';
    const pick = pages.length || cur
      ? `<div class="hm-pick"><label class="fl" for="hm-page">Page</label><span class="hm-sel"><select id="hm-page" data-hm-page>${extra}${opts}</select></span></div>` : '';
    const seg = c.seg('hm-device', DEVICES.map(d => [d[0], d[1]]), device).replace('role="group"', 'role="group" aria-labelledby="hm-dev-l"');
    return `<div class="card hm-ctl">${pick}<div class="hm-dev"><span class="fl" id="hm-dev-l">Device</span>${seg}</div></div>`;
  }

  function sideList(c, x) {
    const els = Array.isArray(x.elements) ? x.elements : [];
    if (!els.length) return c.card({ title: 'Most clicked', icon: 'cursor', body: c.empty('No clicks on this page and device in this period.') });
    const rows = els.map((e, i) => `<li><button type="button" class="hm-el" data-hm-el="${i}" title="${c.esc(e.s)}"><span class="hm-el-n">${c.esc(shortSel(e.s))}</span><span class="hm-el-v"><b>${c.esc(O().fmt(e.count))}</b> ${c.esc(O().pct(e.share))}</span><span class="hm-bar" aria-hidden="true"><i style="transform:scaleX(${Math.min(1, Math.max(0, Number(e.share) || 0)).toFixed(3)})"></i></span><code class="hm-el-s">${c.esc(e.s)}</code></button></li>`).join('');
    return c.card({ title: 'Most clicked', icon: 'cursor', right: c.esc(`${O().plural(x.total || 0, 'click')}`), body: `<ol class="hm-els">${rows}</ol><p class="hm-hint">Select one to find it on the page.</p>` });
  }

  function scrollCard(c, x) {
    const S = x.scroll || {}, bands = Array.isArray(S.bands) ? S.bands : [];
    if (!S.views) return c.card({ title: 'How far people scroll', icon: 'traffic', body: c.empty('No scroll depth recorded on this page and device in this period.') });
    const rows = bands.map(b => `<div class="r"><span>${c.esc(`${b.pct}% down the page`)}</span><b>${c.esc(O().pct(b.share))}</b><div class="bar"><i style="transform:scaleX(${Math.min(1, Math.max(0, Number(b.share) || 0)).toFixed(3)})"></i></div><div class="sub">${c.esc(`${O().fmt(b.reached)} of ${O().plural(S.views, 'visit')}`)}</div></div>`).join('');
    return c.card({ title: 'How far people scroll', icon: 'traffic', right: c.esc(O().plural(S.views, 'visit')), body: `<div class="rows">${rows}</div>` });
  }

  function frameCard(c, x, device) {
    const path = safePath(x.path);
    if (!path) return c.card({ title: 'The page', icon: 'page', body: c.empty('This path cannot be shown in a frame. Pick a page from the list.') });
    const w = WIDTH[device], label = DEVICES.find(d => d[0] === device)[1];
    const src = `${path}?_4sa_nt=1`;
    const body = `<div class="hm-notes" data-hm-notes aria-live="polite"></div>
      <div class="hm-stage" data-hm-stage data-w="${w}" role="region" aria-label="${c.esc(`Heatmap of ${path} on ${label}`)}" tabindex="0">
        <div class="hm-box" data-hm-box><div class="hm-scale" data-hm-scale style="width:${w}px" inert><iframe name="_4sa_nt" data-hm-frame title="${c.esc(`${path} as visitors on ${label} see it`)}" src="${c.esc(src)}" style="width:${w}px;height:900px"></iframe><canvas class="hm-heat" data-hm-heat aria-hidden="true"></canvas><div class="hm-mark" data-hm-mark hidden></div></div><div class="hm-folds" data-hm-folds aria-hidden="true"></div></div>
        <p class="hm-wait" data-hm-wait>Loading the page</p>
      </div>
      <div class="hm-refused" data-hm-refused hidden><h3>This site's pages refuse to be shown in a frame</h3><p>So the clicks cannot be drawn over the page. The list of most clicked elements and how far people scroll still work.</p><p>To fix it, let the site frame its own pages: send <code>X-Frame-Options: SAMEORIGIN</code>, or <code>Content-Security-Policy: frame-ancestors 'self'</code>, on the site's pages.</p></div>
      <div class="hm-legend" aria-hidden="true"><span>Fewer clicks</span><i></i><span>More clicks</span></div>`;
    return c.card({ title: `Clicks on ${path}`, icon: 'page', right: c.esc(`${label}, ${w} px wide`), cls: 'hm-frame', body });
  }

  function heatPage(ctx) {
    const { c, x } = ctx;
    if (!x || typeof x !== 'object') return failed(c);
    const device = deviceOf(ctx, x), pages = Array.isArray(x.pages) ? x.pages : [];
    const parts = [controls(c, x, device)];
    if (!pages.length && !x.path) {
      parts.push(c.card({ title: 'No clicks yet', icon: 'cursor', body: c.empty('No clicks recorded on any page in this period. Pick a longer period, or come back after the next visits. The site needs the current tracker, which sends clicks and scroll depth.') }));
      return `<div class="pg-hm">${parts.join('')}</div>`;
    }
    parts.push(`<div class="row l21 hm-row">${frameCard(c, x, device)}<div class="hm-side">${sideList(c, x)}${scrollCard(c, x)}</div></div>`);
    parts.push(c.muted(`Clicks and scroll depth are kept for ${O().plural(Number(x.retentionDays) || 90, 'day')}. Heatmaps never record what anyone types, only where they click and how far they scroll.`));
    return `<div class="pg-hm">${parts.join('')}</div>`;
  }

  // ---------- The frame, the heat and the fold lines ----------
  // Heat colors, from few clicks to many. A classic heat scale: people read it without a key.
  const STOPS = [[0, [37, 99, 235, 0]], [0.25, [37, 99, 235, 150]], [0.5, [22, 190, 160, 190]], [0.72, [250, 204, 21, 215]], [1, [239, 68, 68, 235]]];
  let palette = null;
  function paletteOf() {
    if (palette) return palette;
    palette = new Uint8ClampedArray(256 * 4);
    for (let i = 0; i < 256; i++) {
      const t = i / 255; let k = 0; while (k < STOPS.length - 2 && t > STOPS[k + 1][0]) k++;
      const [t0, a] = STOPS[k], [t1, b] = STOPS[k + 1], f = (t - t0) / (t1 - t0 || 1);
      for (let j = 0; j < 4; j++) palette[i * 4 + j] = a[j] + (b[j] - a[j]) * f;
    }
    return palette;
  }
  // Points are { x, y, n } in page pixels. Each is a soft blob whose strength is its share of the busiest point, then the
  // summed strength is colored through the palette, only inside the box the points cover.
  function paint(canvas, W, H, points, r) {
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, W, H);
    if (!points.length) return;
    const max = Math.max(...points.map(p => p.n), 1);
    const blob = document.createElement('canvas'); blob.width = blob.height = r * 2;
    const bg = blob.getContext('2d'), grad = bg.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, 'rgba(0,0,0,1)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
    bg.fillStyle = grad; bg.fillRect(0, 0, r * 2, r * 2);
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    points.forEach(p => {
      g.globalAlpha = Math.min(1, 0.35 + 0.65 * p.n / max);
      g.drawImage(blob, p.x - r, p.y - r);
      x0 = Math.min(x0, p.x - r); y0 = Math.min(y0, p.y - r); x1 = Math.max(x1, p.x + r); y1 = Math.max(y1, p.y + r);
    });
    g.globalAlpha = 1;
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
    if (x1 <= x0 || y1 <= y0) return;
    const img = g.getImageData(x0, y0, x1 - x0, y1 - y0), d = img.data, pal = paletteOf();
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3]; if (!a) continue;
      const k = a * 4; d[i] = pal[k]; d[i + 1] = pal[k + 1]; d[i + 2] = pal[k + 2]; d[i + 3] = pal[k + 3];
    }
    g.putImageData(img, x0, y0);
  }

  function readable(frame) {
    let doc = null;
    try { doc = frame.contentDocument; } catch (err) { return { ok: false }; }
    if (!doc || !doc.documentElement) return { ok: false };
    if (doc.URL === 'about:blank') return { ok: false, blank: true };
    const body = doc.body;
    if (!body || (!body.children.length && !body.textContent.trim())) return { ok: false, empty: true };
    return { ok: true, doc };
  }

  function hydrate(root, ctx) {
    if (ctx.group !== 'optimize' || ctx.page !== 'heatmaps' || !ctx.x) return;
    const x = ctx.x, device = deviceOf(ctx, x), path = x.path || '';
    const go = q => Proto.navigate(`optimize/heatmaps?${new URLSearchParams(q).toString()}`);
    const pick = root.querySelector('[data-hm-page]');
    if (pick) pick.addEventListener('change', () => go({ path: pick.value, device }));
    const seg = root.querySelector('.lseg[data-seg="hm-device"]');
    if (seg) seg.addEventListener('segchange', e => { if (e.detail && WIDTH[e.detail.value]) go(path ? { path, device: e.detail.value } : { device: e.detail.value }); });

    const stage = root.querySelector('[data-hm-stage]');
    if (!stage) return;
    const frame = stage.querySelector('[data-hm-frame]'), canvas = stage.querySelector('[data-hm-heat]'), box = stage.querySelector('[data-hm-box]');
    const scaleEl = stage.querySelector('[data-hm-scale]'), folds = stage.querySelector('[data-hm-folds]'), wait = stage.querySelector('[data-hm-wait]');
    const mark = stage.querySelector('[data-hm-mark]'), notes = root.querySelector('[data-hm-notes]'), refused = root.querySelector('[data-hm-refused]'), legend = root.querySelector('.hm-legend');
    const W = WIDTH[device];
    let H = 900, k = 1, drawn = false, gone = false, doc = null;
    const fit = () => {
      if (gone) return;
      k = Math.min(1, stage.clientWidth / W) || 1;
      scaleEl.style.transform = `scale(${k})`;
      box.style.width = `${Math.round(W * k)}px`; box.style.height = `${Math.round(H * k)}px`;
      folds.querySelectorAll('[data-pct]').forEach(f => { f.style.top = `${(+f.dataset.pct / 100 * H * k).toFixed(1)}px`; });
    };
    const ro = new ResizeObserver(fit); ro.observe(stage);
    fit();

    function refuse() {
      if (drawn || gone) return;
      gone = true; ro.disconnect();
      stage.hidden = true; if (legend) legend.hidden = true; refused.hidden = false;
    }
    function draw() {
      const docH = Math.max(doc.documentElement.scrollHeight, doc.body ? doc.body.scrollHeight : 0);
      H = Math.min(MAX_H, Math.max(200, docH));
      frame.style.height = `${H}px`;
      const docW = Math.max(doc.documentElement.scrollWidth, W);
      const sx = doc.defaultView ? doc.defaultView.scrollX : 0, sy = doc.defaultView ? doc.defaultView.scrollY : 0;
      let moved = 0, fields = 0;
      const points = [];
      (Array.isArray(x.clicks) ? x.clicks : []).forEach(cl => {
        const n = Number(cl.n) || 0; if (!n) return;
        const atPage = () => points.push({ x: (Number(cl.x) || 0) * docW, y: Number(cl.y) || 0, n });
        if (cl.rx == null || cl.ry == null) { fields += n; atPage(); return; }
        let el = null;
        try { el = doc.querySelector(cl.s); } catch (err) { el = null; }
        const r = el && el.getBoundingClientRect();
        if (!r || (!r.width && !r.height)) { moved += n; atPage(); return; }
        points.push({ x: r.left + sx + cl.rx * r.width, y: r.top + sy + cl.ry * r.height, n });
      });
      paint(canvas, W, H, points.filter(p => p.y >= 0 && p.y <= H), device === 'mobile' ? 26 : device === 'tablet' ? 32 : 38);
      canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
      const bands = (x.scroll && Array.isArray(x.scroll.bands) && x.scroll.views) ? x.scroll.bands : [];
      folds.innerHTML = bands.map(b => `<div class="hm-fold${b.pct === 100 ? ' end' : ''}" data-pct="${+b.pct}"><span>${Proto.c.esc(`${O().pct(b.share)} of visits reached here`)}</span></div>`).join('');
      const say = [];
      if (moved) say.push(`${O().plural(moved, 'click')} drawn at ${moved === 1 ? 'its' : 'their'} page position because the element changed.`);
      if (fields) say.push(`${O().plural(fields, 'click')} on form fields drawn at ${fields === 1 ? 'its' : 'their'} page position. What people type is never recorded.`);
      if (H === MAX_H) say.push(`The page is drawn to its first ${O().fmt(MAX_H)} px.`);
      notes.innerHTML = say.map(t => `<p>${Proto.c.esc(t)}</p>`).join('');
      notes.dataset.moved = String(moved);
      fit();
    }
    function settle() {
      const r = readable(frame);
      if (!r.ok) return r;
      doc = r.doc; drawn = true; wait.hidden = true; stage.classList.add('ready');
      draw();
      // Late images and fonts can change the page's height: measure again a little later.
      setTimeout(() => { if (!gone && doc && doc.documentElement) { try { draw(); } catch (err) { /* the frame went away */ } } }, 700);
      return r;
    }
    const onLoad = () => {
      if (drawn || gone) return;
      const r = settle();
      // Unreadable now means refused (another origin, or the browser's error page): it will not change.
      if (!r.ok && !r.blank && !r.empty) refuse();
    };
    frame.addEventListener('load', onLoad);
    // Already loaded before hydrate ran (a cached page): settle now.
    if (frame.contentDocument && frame.contentDocument.readyState === 'complete' && frame.contentDocument.URL !== 'about:blank') onLoad();
    const t = setTimeout(() => { if (!drawn && !settle().ok) refuse(); }, WAIT_MS);
    Proto.onLeave(() => { gone = true; clearTimeout(t); ro.disconnect(); });

    // The side list: select an element to outline it on the page and scroll it into view.
    root.querySelectorAll('[data-hm-el]').forEach(b => b.addEventListener('click', () => {
      const e = (x.elements || [])[+b.dataset.hmEl];
      root.querySelectorAll('[data-hm-el][aria-pressed]').forEach(o => o.removeAttribute('aria-pressed'));
      if (!e) return;
      if (gone) { notes.innerHTML = `<p>${Proto.c.esc('The page is not shown here, so the element cannot be outlined.')}</p>`; return; }
      let el = null;
      try { el = doc && doc.querySelector(e.s); } catch (err) { el = null; }
      const r = el && el.getBoundingClientRect();
      if (!r || (!r.width && !r.height)) { mark.hidden = true; notes.innerHTML = `<p>${Proto.c.esc(`${shortSel(e.s)} is not on the page any more, so its clicks are drawn at their page position.`)}</p>`; return; }
      b.setAttribute('aria-pressed', 'true');
      const sx = doc.defaultView.scrollX, sy = doc.defaultView.scrollY;
      Object.assign(mark.style, { left: `${r.left + sx - 4}px`, top: `${r.top + sy - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
      mark.hidden = false;
      const y = (r.top + sy) * k;
      stage.scrollTo({ top: Math.max(0, y - stage.clientHeight / 3), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }));
  }

  function load(page) {
    if (page !== 'heatmaps') return null;
    const q = Proto.query || {};
    return Proto.heatmaps({ path: safePath(q.path) || '', device: WIDTH[q.device] ? q.device : 'desktop' });
  }

  Proto.addPages('optimize', { pages: { heatmaps: heatPage }, hydrate, load });
})();
