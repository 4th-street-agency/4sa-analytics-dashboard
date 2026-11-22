/* The map renderer: one ring for the Topic map (prompts) and the Keyword map (Search Console queries). Pure string
   builders plus mount(), which binds pan and zoom on the full canvas.

   Proto.maps:
     orderLeaves(items, topicsOf, topicScoreOf, leafScore, tie)  leaves ordered topic by score, then subtopic by mean
                                                  score, then leaf by score, so each topic and subtopic is one span
     halfRing(M)        the condensed half ring: topic ring inside, one tick per leaf colored by leaf.cls, the share in
                        the center. A tick opens the canvas with that leaf picked. A topic label shows only when its box
                        fits inside its segment (a step smaller before it is hidden, never under 11px); fitRings(root)
                        re-measures in the browser, on load and when the ring's width changes.
     card(M)            the condensed card: half ring, M.summary() under it, Open canvas
     canvas(M)          the full canvas: back link and legend, the stage, the zoom buttons, the side panel
     mount(root, M, { onPick })  pan (drag), zoom (wheel, ctrl+wheel and Safari gestures as trackpad pinch, two pointer
                        pinch), Fit, Reset, a click under 5px of movement picks a leaf. Returns unmount; every listener
                        sits on one AbortController that Proto.onLeave aborts. ?sel=<id> opens with that leaf picked.
     panZoom(surface, o)  the pan and zoom under mount, for any surface (the Page map uses it with draggable cards).
                        See its comment for o.
   M = { key, base, title, panelTitle, cv: { R0, R1a, R1b, R2a, R2b, R3a, R3b, RL, GAP, subRadial, subR, cut },
         leaves() => [{ id, topic, sub, cls, label, tip }], topicScore(t), shortTopic(t), topicLine(t),
         center() => { num, sub, short, pct }, sentence(), summary() => html, legend() => html, detail() => html, sel }
   leaf.tip is HTML (escaped by the model); labels are cut at cv.cut (38) characters with the full text in the tip.
   On the canvas each topic and place label takes the largest form that fits inside its own slice and clears every
   label placed before it (topics first, wider slices first), or is left out; see "Canvas ring labels" below. */
(function (G) {
  const P = G.Proto, c = P.c, esc = c.esc;
  const spansOf = (ordered, key) => { const out = []; ordered.forEach((p, i) => { const k = key(p), last = out[out.length - 1]; if (last && last.k === k) last.n++; else out.push({ k, i, n: 1 }); }); return out; };
  const cut = (t, n = 38) => { t = String(t == null ? '' : t); return t.length > n ? t.slice(0, n - 2).trimEnd() + '…' : t; };
  const byScore = (items, scoreOf, tie) => items.slice().sort((a, b) => (scoreOf(b) ?? -1) - (scoreOf(a) ?? -1) || tie(a, b));
  const num = (v, d = 1) => (Number.isFinite(v) ? v : 0).toFixed(d);
  function orderLeaves(items, topicsOf, topicScoreOf, leafScore, tie) {
    const topics = byScore(topicsOf(), topicScoreOf, (a, b) => String(a).localeCompare(String(b)));
    return topics.flatMap(t => {
      const its = items.filter(x => x.topic === t), subs = [...new Set(its.map(x => x.sub))];
      const subScore = s => { const v = its.filter(x => x.sub === s).map(leafScore).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
      return byScore(subs, subScore, (a, b) => String(a).localeCompare(String(b))).flatMap(s => byScore(its.filter(x => x.sub === s), leafScore, tie));
    });
  }
  function arc(cx, cy, r0, r1, a0, a1) {
    const p = (r, a) => `${num(cx + r * Math.cos(a), 2)} ${num(cy + r * Math.sin(a), 2)}`, big = a1 - a0 > Math.PI ? 1 : 0;
    return `M ${p(r1, a0)} A ${r1} ${r1} 0 ${big} 1 ${p(r1, a1)} L ${p(r0, a1)} A ${r0} ${r0} 0 ${big} 0 ${p(r0, a0)} Z`;
  }
  const scoreWord = s => s == null ? 'none' : s;

  // Condensed: a half ring read left to right. The topic ring labels a segment only when the label's box lies inside it.
  const HR = { C: 210, CY: 200, R0: 74, R1a: 78, R1b: 146, R2a: 152, R2b: 186, W: 420, TOP: 12, H: 190 };
  // Label sizes in rendered px, largest first. The last is the smallest label size the dashboard uses (axis labels, 11px);
  // a label that does not fit at it is hidden, and the table under the ring names every topic. PAD is the clear space
  // kept between a label box and the segment's edges. CH and LH estimate a box (width per character, height) as a
  // factor of the font size before the browser can measure it.
  const LABEL = { sizes: [12.5, 11.5, 11], PAD: 3, CH: 0.6, LH: 1.25 };
  // True when the box (w by h, centered at cx, cy) lies inside the annular sector R1a..R1b between angles a0 and a1,
  // keeping PAD clear of the arcs and of both radial edges. Nine points: the corners, the edge middles and the center.
  function boxInSector(cx, cy, w, h, a0, a1) {
    for (const x of [cx - w / 2, cx, cx + w / 2]) for (const y of [cy - h / 2, cy, cy + h / 2]) {
      const dx = x - HR.C, dy = y - HR.CY, d = Math.hypot(dx, dy);
      let t = Math.atan2(dy, dx); if (t < 0) t += Math.PI * 2;
      if (d < HR.R1a + LABEL.PAD || d > HR.R1b - LABEL.PAD || (t - a0) * d < LABEL.PAD || (a1 - t) * d < LABEL.PAD) return false;
    }
    return true;
  }
  // The label's center: the segment's angular middle at the ring band's radial middle.
  const labelAt = (a0, a1) => { const m = (a0 + a1) / 2, r = (HR.R1a + HR.R1b) / 2; return [HR.C + r * Math.cos(m), HR.CY + r * Math.sin(m)]; };
  // The largest size, in user units, at which a label of this length fits its segment, or 0. The box is estimated here,
  // before the browser can measure it. scale is rendered px per user unit.
  function labelSize(text, a0, a1, scale) {
    const [x, y] = labelAt(a0, a1);
    for (const px of LABEL.sizes) {
      const fs = px / scale;
      if (boxInSector(x, y, text.length * fs * LABEL.CH, fs * LABEL.LH, a0, a1)) return fs;
    }
    return 0;
  }
  function halfRing(M) {
    const ordered = M.leaves(), n = Math.max(ordered.length, 1), { C, CY, R0, R1a, R1b, R2a, R2b } = HR;
    const step = Math.PI / n, ang = i => Math.PI + i * step;
    let g = '', lab = '';
    spansOf(ordered, p => p.topic).forEach((s, j) => {
      const a0 = ang(s.i), a1 = ang(s.i + s.n), name = M.shortTopic(s.k), word = `${name}, score ${scoreWord(M.topicScore(s.k))}`;
      // The title names the segment whether or not its label shows.
      g += `<path class="w t1${j % 2 ? ' b' : ''}" data-seg="${j}" d="${arc(C, CY, R1a, R1b, a0, a1)}" data-tip="${esc(`<b>${esc(s.k)}</b>, score ${scoreWord(M.topicScore(s.k))}`)}"><title>${esc(word)}</title></path>`;
      const fs = labelSize(name, a0, a1, 1), [x, y] = labelAt(a0, a1);
      lab += `<text class="hl1${fs ? '' : ' off'}" data-seg="${j}" data-a0="${num(a0, 4)}" data-a1="${num(a1, 4)}" x="${num(x)}" y="${num(y)}" text-anchor="middle"${fs ? ` style="font-size:${num(fs)}px"` : ''}>${esc(name)}</text>`;
    });
    const gap = Math.min(0.012, step * 0.12);
    ordered.forEach((p, i) => { g += `<path class="tick ${esc(p.cls)}" d="${arc(C, CY, R2a, R2b, ang(i) + gap, ang(i + 1) - gap)}" data-open="${esc(p.id)}" data-map-base="${esc(M.base)}" data-tip="${esc(p.tip)}"/>`; });
    // The score arc is the track's own path, so it has the track's radius, width and start: the track's left end. The dash
    // is in user units (a share of the half circle's length) so it does not depend on pathLength, which Safari ignores for dashes.
    const ce = M.center(), hr = R0 - 8, half = `M ${C - hr} ${CY} A ${hr} ${hr} 0 0 1 ${C + hr} ${CY}`, len = Math.PI * hr, fill = Math.min(100, Math.max(0, ce.pct || 0)) / 100 * len;
    const ctr = `<path class="ctr" d="M ${C - R0} ${CY} A ${R0} ${R0} 0 0 1 ${C + R0} ${CY} Z"/><path class="trk" d="${half}"/><path class="prog" d="${half}" stroke-dasharray="${num(fill, 2)} ${num(len + 1, 2)}"/><text class="cn" x="${C}" y="${CY - 26}" text-anchor="middle">${esc(ce.num)}</text><text class="cs" x="${C}" y="${CY - 9}" text-anchor="middle">${esc(ce.short)}</text>`;
    return `<svg viewBox="0 ${HR.TOP} ${HR.W} ${HR.H}" role="img" aria-label="${esc(M.sentence())}">${g}${ctr}${lab}</svg>`;
  }
  // In the browser, size each topic label by measuring it: the first size that fits its segment, else hidden. Runs on
  // the ring's own width, so a narrow phone screen (smaller scale, larger labels in user units) hides more.
  function fitRing(svg) {
    const scale = svg.getBoundingClientRect().width / HR.W;
    if (!scale) return;
    svg.querySelectorAll('.hl1').forEach(t => {
      const a0 = +t.dataset.a0, a1 = +t.dataset.a1, [x, y] = labelAt(a0, a1);
      t.classList.remove('off');
      let fit = 0;
      for (const px of LABEL.sizes) {
        const fs = px / scale; t.style.fontSize = fs + 'px';
        const b = t.getBBox();
        if (boxInSector(b.x + b.width / 2, b.y + b.height / 2, b.width, b.height, a0, a1)) { fit = fs; break; }
      }
      t.classList.toggle('off', !fit);
    });
  }
  // Fit every half ring under root now and whenever its width changes.
  function fitRings(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    root.querySelectorAll('.mp-hr svg').forEach(svg => {
      fitRing(svg);
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => fitRing(svg)); ro.observe(svg);
      if (P.onLeave) P.onLeave(() => ro.disconnect());
    });
  }
  const card = M => c.card({ title: M.title, icon: 'map', cls: 'mp-card', right: `<a class="btn" href="#/${esc(M.base)}?view=canvas" data-canvas>${c.icon('expand', '')}Open canvas</a>`,
    body: `<div class="mp-cm"><div class="mp-hr">${halfRing(M)}</div><div class="mp-cms">${M.summary()}</div></div>` });

  // Canvas ring labels, in world units (1 unit is 1px at 100%). Each label tries its candidates in order, largest first,
  // and takes the first whose box lies inside its own segment (PAD clear of every edge) and clears every label already
  // placed by GAP. A label with no candidate that fits is left out; its segment's tip still names it. Box widths are
  // estimated (CH, width per character as a factor of the font size, by weight), on the wide side so a label that is
  // placed also fits once the browser draws it.
  const TAU = Math.PI * 2, LB = { PAD: 4, GAP: 3, LH: 1.32, CH: { 650: 0.62, 600: 0.6, 400: 0.56 }, MIN: 4 };
  // Text width in world units: measured with the dashboard's font when a browser is there (plus 4% for rendering
  // differences), else estimated from the character count.
  let meter = null;
  function textW(t, fs, wt) {
    if (meter === null) {
      try {
        const ctx = document.createElement('canvas').getContext('2d'), font = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'system-ui, sans-serif';
        meter = ctx ? (s, f, w) => { ctx.font = `${w} ${f}px ${font}`; return ctx.measureText(s).width * 1.04; } : false;
      } catch (err) { meter = false; }
    }
    return meter ? meter(String(t), fs, wt) : String(t).length * fs * (LB.CH[wt] || 0.6);
  }
  // The corners, edge middles and center of a box { x, y, w, h, rot }: w by h centered at x, y, turned rot radians.
  function boxPts(b) {
    const co = Math.cos(b.rot || 0), si = Math.sin(b.rot || 0), out = [];
    for (const u of [-0.5, 0, 0.5]) for (const v of [-0.5, 0, 0.5]) { const dx = u * b.w, dy = v * b.h; out.push([b.x + dx * co - dy * si, b.y + dx * si + dy * co]); }
    return out;
  }
  // True when the box lies in the band r0..r1 between angles a0 and a1, PAD clear of the arcs and both radial edges.
  // With edges false only the arcs bound it (a radial label that may lean over its neighbors' slices).
  function inBand(b, r0, r1, a0, a1, edges = true) {
    return boxPts(b).every(([x, y]) => {
      const d = Math.hypot(x, y), t = ((Math.atan2(y, x) - a0) % TAU + TAU) % TAU;
      return d >= r0 + LB.PAD && d <= r1 - LB.PAD && (!edges || (t * d >= LB.PAD && (a1 - a0 - t) * d >= LB.PAD));
    });
  }
  // True when the two boxes come within GAP of each other (separating axis test on both boxes' axes).
  function clash(a, b) {
    for (const r of [a.rot || 0, (a.rot || 0) + Math.PI / 2, b.rot || 0, (b.rot || 0) + Math.PI / 2]) {
      const ax = Math.cos(r), ay = Math.sin(r), pa = boxPts(a).map(([x, y]) => x * ax + y * ay), pb = boxPts(b).map(([x, y]) => x * ax + y * ay);
      if (Math.max(...pa) + LB.GAP <= Math.min(...pb) || Math.max(...pb) + LB.GAP <= Math.min(...pa)) return false;
    }
    return true;
  }
  // A horizontal block of lines [{ t, cls, fs, wt }] centered at x, y.
  function block(x, y, lines) {
    const h = lines.reduce((s, l) => s + l.fs * LB.LH, 0), w = Math.max(...lines.map(l => textW(l.t, l.fs, l.wt)));
    let at = y - h / 2, svg = '';
    for (const l of lines) { svg += `<text class="cv-l ${l.cls}" x="${num(x)}" y="${num(at + l.fs * 0.98)}" text-anchor="middle">${esc(l.t)}</text>`; at += l.fs * LB.LH; }
    return { box: { x, y, w, h, rot: 0 }, svg: `<g class="cv-lb">${svg}</g>` };
  }
  // A text cut with an ellipsis to the longest start that fits room, or null when under MIN characters would show.
  function fitText(t, fs, wt, room) {
    let s = String(t);
    if (textW(s, fs, wt) <= room) return s;
    for (let k = s.length - 1; k >= LB.MIN; k--) { const c = s.slice(0, k).trimEnd() + '…'; if (textW(c, fs, wt) <= room) return c; }
    return null;
  }
  // Lines along the radius at r, angle m, read left to right on either side, stacked across the slice (one or two
  // lines); each is cut with an ellipsis to fit room.
  function radial(r, m, ts, cls, fs, wt, room, cut = true) {
    const ls = ts.map(t => cut ? fitText(t, fs, wt, room) : textW(t, fs, wt) <= room ? String(t) : null);
    if (ls.some(l => l == null)) return null;
    const flip = Math.cos(m) < 0, rot = flip ? m + Math.PI : m, x = r * Math.cos(m), y = r * Math.sin(m), lh = fs * LB.LH, deg = num(rot * 180 / Math.PI);
    const size = fs !== 12 ? ` style="font-size:${num(fs)}px"` : '';
    const svg = ls.map((l, k) => `<text class="cv-l ${cls} rad" x="${num(x)}" y="${num(y + (k - (ls.length - 1) / 2) * lh)}" transform="rotate(${deg} ${num(x)} ${num(y)})" text-anchor="middle" dominant-baseline="central"${size}>${esc(l)}</text>`).join('');
    return { box: { x, y, w: Math.max(...ls.map(l => textW(l, fs, wt))), h: lh * ls.length, rot }, svg: `<g class="cv-lb">${svg}</g>` };
  }
  const halves = t => { const w = String(t).split(' '); if (w.length < 2) return null; const k = Math.ceil(w.length / 2); return [w.slice(0, k).join(' '), w.slice(k).join(' ')]; };
  // Angles to try a horizontal block at, inside a0..a1: the middle first, then points across the segment, those nearest
  // 12 or 6 o'clock first, where the band runs horizontally and a wide block fits.
  function spots(a0, a1) {
    const m = (a0 + a1) / 2, more = [];
    for (let f = 0.1; f < 0.95; f += 0.1) more.push(a0 + (a1 - a0) * f);
    return [m, ...more.sort((p, q) => Math.abs(Math.cos(p)) - Math.abs(Math.cos(q)))];
  }
  // The topic label's candidates: name (one line, then two), score and cited line, at the middle or another spot in
  // the segment; then the name alone at 15 and 13; then the name along the radius, one line then two, at 12 and 11,
  // whole; then the same cut with an ellipsis.
  function topicCands(CV, a0, a1, name, score, line) {
    const m = (a0 + a1) / 2, r = (CV.R1a + CV.R1b) / 2, two = halves(name), out = [], at = a => [r * Math.cos(a), r * Math.sin(a)];
    const nm = (ts, fs) => ts.map(t => ({ t, cls: fs === 15 ? 'lt1' : 'lt1 sm', fs, wt: 650 }));
    const facts = [{ t: `Score ${score}`, cls: 'lt1s', fs: 12.5, wt: 650 }, { t: line, cls: 'lt1c', fs: 12, wt: 400 }];
    const names = [[name], two].filter(Boolean), where = spots(a0, a1);
    for (const ts of names) for (const a of where) out.push(() => block(...at(a), [...nm(ts, 15), ...facts]));
    for (const fs of [15, 13]) for (const ts of names) for (const a of where) out.push(() => block(...at(a), nm(ts, fs)));
    const room = CV.R1b - CV.R1a - 2 * LB.PAD;
    // Along the radius, the label also tries sitting further out, where a thin slice is wider.
    for (const cut of [false, true]) for (const fs of [12, 11]) for (const ts of names) for (const dr of [0, 14, 24]) out.push(() => radial(r + dr, m, ts, 'lt1r', fs, 650, room - 2 * dr, cut));
    return out;
  }
  function subCands(CV, a0, a1, name, j) {
    const m = (a0 + a1) / 2, out = [];
    if (CV.subRadial) {
      // Long bands: along the radius at two alternating radii, so neighbors in thin slices can both show.
      for (const r of [CV.subR[j % 2], CV.subR[(j + 1) % 2]]) out.push(() => radial(r, m, [name], 'lt2', 12, 600, 2 * Math.min(r - CV.R2a, CV.R2b - r) - 2 * LB.PAD));
      return { out, edges: false };
    }
    const r = (CV.R2a + CV.R2b) / 2, x = r * Math.cos(m), y = r * Math.sin(m);
    for (const fs of [13.5, 12]) out.push(() => block(x, y, [{ t: name, cls: fs === 13.5 ? 'lt2' : 'lt2 sm', fs, wt: 600 }]));
    for (const cut of [false, true]) for (const fs of [12, 11]) out.push(() => radial(r, m, [name], 'lt2', fs, 600, CV.R2b - CV.R2a - 2 * LB.PAD, cut));
    return { out, edges: true };
  }

  // Full canvas. World coordinates are centered on 0,0; the view is translate(tx, ty) scale(k).
  function world(M) {
    const CV = M.cv, ordered = M.leaves(), n = Math.max(ordered.length, 1), step = Math.PI * 2 / n, start = -Math.PI / 2, ang = i => start + i * step;
    let g = '', lab = '', lines = '';
    const want = [];
    spansOf(ordered, p => p.topic).forEach((s, j) => {
      const a0 = ang(s.i), a1 = ang(s.i + s.n), short = M.shortTopic(s.k), score = scoreWord(M.topicScore(s.k)), line = M.topicLine(s.k);
      g += `<path class="w t1${j % 2 ? ' b' : ''}" d="${arc(0, 0, CV.R1a, CV.R1b, a0, a1)}" data-tip="${esc(`<b>${esc(s.k)}</b><br>Score ${score}, ${esc(line)}`)}"/>`;
      want.push({ rank: 0, n: s.n, a0, a1, r0: CV.R1a, r1: CV.R1b, edges: true, cands: topicCands(CV, a0, a1, short, score, line) });
    });
    spansOf(ordered, p => p.topic + '\u0000' + p.sub).forEach((s, j) => {
      const a0 = ang(s.i), a1 = ang(s.i + s.n), [topic, name] = s.k.split('\u0000');
      g += `<path class="w t2${j % 2 ? ' b' : ''}" d="${arc(0, 0, CV.R2a, CV.R2b, a0, a1)}" data-tip="${esc(`<b>${esc(name)}</b><br>${esc(M.shortTopic(topic))}`)}"/>`;
      const { out, edges } = subCands(CV, a0, a1, name, j);
      want.push({ rank: 1, n: s.n, a0, a1, r0: CV.R2a, r1: CV.R2b, edges, cands: out });
    });
    // Topics first, then places; within each, the widest segment first, so a thin slice gives way to a wide one.
    const kept = [];
    want.sort((a, b) => a.rank - b.rank || b.n - a.n || a.a0 - b.a0).forEach(w => {
      for (const make of w.cands) {
        const c = make();
        if (!c || !inBand(c.box, w.r0, w.r1, w.a0, w.a1, w.edges) || kept.some(k => clash(k, c.box))) continue;
        kept.push(c.box); lab += c.svg; return;
      }
    });
    // Leaf labels sit outside the ring, one column per side, at least GAP apart, joined to their wedge by a leader line.
    const items = ordered.map((p, i) => { const m = ang(i + 0.5); return { p, i, m, side: Math.cos(m) >= -1e-9 ? 1 : -1, y: CV.RL * Math.sin(m) }; });
    [1, -1].forEach(side => {
      const col = items.filter(it => it.side === side).sort((a, b) => a.y - b.y);
      for (let k = 1; k < col.length; k++) col[k].y = Math.max(col[k].y, col[k - 1].y + CV.GAP);
      const over = col.length ? col[col.length - 1].y - (CV.RL + 30) : 0;
      if (over > 0) { col.forEach(it => { it.y -= over; }); for (let k = col.length - 2; k >= 0; k--) col[k].y = Math.min(col[k].y, col[k + 1].y - CV.GAP); }
    });
    items.forEach(({ p, i, m, side, y }) => {
      const a0 = ang(i), a1 = ang(i + 1), sel = p.id === M.sel ? ' sel' : '';
      g += `<path class="w lf ${esc(p.cls)}${sel}" d="${arc(0, 0, CV.R3a, CV.R3b, a0, a1)}" data-pick="${esc(p.id)}" data-tip="${esc(p.tip)}"/>`;
      // The picked prompt is marked by a short ink arc just outside its wedge, so the wedge keeps its fill and its edges.
      const inset = Math.min(0.01, (a1 - a0) * 0.15);
      lines += `<path class="mk${sel}" data-mk="${esc(p.id)}" d="${arc(0, 0, CV.R3b + 3, CV.R3b + 6, a0 + inset, a1 - inset)}"/>`;
      const x = side * (Math.sqrt(Math.max(CV.RL * CV.RL - y * y, 0)) + 8);
      const sx = (CV.R3b + 3) * Math.cos(m), sy = (CV.R3b + 3) * Math.sin(m), ex = (CV.R3b + 14) * Math.cos(m), ey = (CV.R3b + 14) * Math.sin(m);
      lines += `<polyline class="ld" points="${num(sx)},${num(sy)} ${num(ex)},${num(ey)} ${num(x - side * 4)},${num(y)}"/>`;
      lab += `<g class="cv-pl${sel}" data-pick="${esc(p.id)}" data-tip="${esc(p.tip)}"><circle class="dot ${esc(p.cls)}" cx="${num(x + side * 5)}" cy="${num(y)}" r="4"/><text class="cv-l lt3" x="${num(x + side * 14)}" y="${num(y + 4.5)}" text-anchor="${side > 0 ? 'start' : 'end'}">${esc(cut(p.label, CV.cut || 38))}</text></g>`;
    });
    const ce = M.center(), rr = CV.R0 - 10;
    const ctr = `<circle class="ctr" cx="0" cy="0" r="${CV.R0}"/><circle class="trk" cx="0" cy="0" r="${rr}" pathLength="100"/><circle class="prog" cx="0" cy="0" r="${rr}" pathLength="100" stroke-dasharray="${num(ce.pct || 0, 2)} 100" transform="rotate(-90)"/><text class="cv-l cn" x="0" y="2" text-anchor="middle">${esc(ce.num)}</text><text class="cv-l cs" x="0" y="22" text-anchor="middle">${esc(ce.sub)}</text>`;
    return `${g}${lines}${ctr}${lab}`;
  }
  const MINUS = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12h14"/></svg>', PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"/></svg>';
  const X = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const HATCH = '<defs><pattern id="mp-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="var(--mp-0)"/><rect width="1.5" height="6" fill="var(--mp-3)"/></pattern></defs>';
  // The page header carries the title (h1), so the bar holds the way back and the legend.
  const canvas = M => `<div class="mp-cv" data-map="${esc(M.key)}">
    <div class="mp-cv-bar"><a class="crumb" href="#/${esc(M.base)}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>Back to the ${esc(M.title.toLowerCase())}</a>${M.legend()}</div>
    <div class="mp-cv-stage"><svg class="mp-cv-svg" role="img" aria-label="${esc(M.title + '. ' + M.sentence())}">${HATCH}<g class="mp-world mp-sun ${esc(M.key)}">${world(M)}</g></svg>
      <div class="mp-cv-zoom" role="group" aria-label="Zoom"><button type="button" data-z="out" aria-label="Zoom out">${MINUS}</button><span class="mp-pct" aria-live="polite">100%</span><button type="button" data-z="in" aria-label="Zoom in">${PLUS}</button><button type="button" data-z="fit">Fit</button><button type="button" data-z="reset">Reset</button></div>
      <section class="mp-cv-panel card" aria-label="${esc(M.panelTitle)}" hidden><div class="lab"><span>${c.icon(M.key === 'ai' ? 'ai' : 'search')}${esc(M.panelTitle)}</span><button type="button" class="iconbtn" data-cv-close aria-label="Close">${X}</button></div><div class="cbody" data-det></div></section>
    </div></div>`;

  // Pan and zoom for any surface, shared by the ring maps (mount below) and the Page map (page-map.js). One view
  // { k, tx, ty }: what is drawn at world x shows at x * k + tx. Pointer events cover mouse drag, touch drag and two
  // finger pinch; wheel covers mouse wheels and trackpad pinch (Chrome and Firefox send it as wheel with ctrlKey);
  // Safari's gesture events cover its trackpad pinch. o:
  //   apply(view)     draws the view (required)
  //   min, max        zoom limits, default 0.2 and 6
  //   wheel           'zoom' (default): the wheel zooms toward the cursor. 'pan': the wheel pans (shift or a side
  //                   scroll pans sideways) and ctrl or cmd with the wheel zooms toward the cursor
  //   grab(e)         optional: on a one pointer press, an object { move(dx, dy), end(moved) } to drag instead of panning
  //                   (dx and dy in world units), or null to pan
  //   ignore(e)       optional: true for a press to leave alone, such as one on a button
  //   onClick(e)      optional: a press that moved under 5px
  //   onChange(view)  optional: after a pan or a zoom by the pointer, the wheel or a gesture
  //   signal          the AbortSignal that removes every listener
  // Returns { view, apply, zoomAt(px, py, f), zoomBy(f), set(k, tx, ty) }; px and py are relative to the surface.
  function panZoom(surface, o) {
    const view = { k: 1, tx: 0, ty: 0 }, min = o.min || 0.2, max = o.max || 6, on = { signal: o.signal };
    const apply = () => o.apply(view);
    const changed = () => { if (o.onChange) o.onChange(view); };
    const zoomAt = (px, py, f) => { const k = Math.min(max, Math.max(min, view.k * f)), r = k / view.k; view.tx = px - (px - view.tx) * r; view.ty = py - (py - view.ty) * r; view.k = k; apply(); };
    const local = e => { const r = surface.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const pts = new Map(); let moved = 0, last = null, pinch = null, grab = null;
    surface.addEventListener('pointerdown', e => {
      if (e.button || (o.ignore && o.ignore(e))) return;
      try { surface.setPointerCapture(e.pointerId); } catch (err) { /* a synthetic pointer */ }
      pts.set(e.pointerId, local(e)); moved = 0; last = local(e); surface.classList.add('drag');
      if (pts.size === 1) grab = o.grab ? o.grab(e) || null : null;
      else if (grab) { grab.end(false); grab = null; }
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; }
    }, on);
    surface.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      const p = local(e); pts.set(e.pointerId, p);
      if (pts.size >= 2 && pinch) {
        const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        view.tx += m[0] - pinch.m[0]; view.ty += m[1] - pinch.m[1]; zoomAt(m[0], m[1], d / (pinch.d || d)); pinch = { d, m }; moved += 10; return;
      }
      const dx = p[0] - last[0], dy = p[1] - last[1]; moved += Math.abs(dx) + Math.abs(dy); last = p;
      if (grab) { grab.move(dx / view.k, dy / view.k, moved); return; }
      view.tx += dx; view.ty += dy; apply();
    }, on);
    const up = e => {
      const wasClick = pts.size === 1 && moved < 5 && pts.has(e.pointerId);
      pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
      if (!pts.size) {
        surface.classList.remove('drag');
        if (grab) { grab.end(moved >= 5); grab = null; } else if (moved >= 5) changed();
      }
      if (wasClick && o.onClick) o.onClick(e);
      if (pts.size === 1) last = [...pts.values()][0];
    };
    surface.addEventListener('pointerup', up, on); surface.addEventListener('pointercancel', up, on);
    surface.addEventListener('wheel', e => {
      e.preventDefault();
      const [x, y] = local(e);
      if (o.wheel === 'pan' && !e.ctrlKey && !e.metaKey) {
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? surface.clientHeight : 1;
        let dx = e.deltaX * unit, dy = e.deltaY * unit;
        if (e.shiftKey && !dx) { dx = dy; dy = 0; }
        view.tx -= dx; view.ty -= dy; apply();
      } else zoomAt(x, y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
      changed();
    }, { passive: false, signal: o.signal });
    let g0 = 1;
    surface.addEventListener('gesturestart', e => { e.preventDefault(); g0 = 1; }, on);
    surface.addEventListener('gesturechange', e => { e.preventDefault(); const [x, y] = local(e); zoomAt(x, y, e.scale / g0); g0 = e.scale; }, on);
    surface.addEventListener('gestureend', () => changed(), on);
    return {
      view, apply, zoomAt,
      zoomBy: f => { zoomAt(surface.clientWidth / 2, surface.clientHeight / 2, f); changed(); },
      set: (k, tx, ty) => { view.k = Math.min(max, Math.max(min, k)); view.tx = tx; view.ty = ty; apply(); changed(); }
    };
  }

  // The ring canvas: pan and zoom (panZoom), Fit, Reset, and a click under 5px of movement picks a leaf.
  function mount(root, M, { onPick } = {}) {
    const cv = root.querySelector('.mp-cv'), svg = cv && cv.querySelector('.mp-cv-svg'), w = cv && cv.querySelector('.mp-world');
    if (!svg || !w) return () => {};
    const ac = new AbortController(), on = { signal: ac.signal };
    const pctEl = cv.querySelector('.mp-pct'), panel = cv.querySelector('.mp-cv-panel');
    const pz = panZoom(svg, {
      signal: ac.signal,
      apply: v => { w.setAttribute('transform', `translate(${num(v.tx, 2)} ${num(v.ty, 2)}) scale(${num(v.k, 4)})`); pctEl.textContent = Math.round(v.k * 100) + '%'; },
      // Pointer capture retargets the event to the svg, so find what is under the pointer.
      onClick: e => { const hit = document.elementFromPoint(e.clientX, e.clientY), pk = hit && hit.closest('[data-pick]'); if (pk && cv.contains(pk)) pick(pk.dataset.pick); }
    });
    const view = pz.view, apply = pz.apply, zoomAt = pz.zoomAt;
    const fit = () => {
      w.setAttribute('transform', '');
      const b = w.getBBox(), W = svg.clientWidth, H = svg.clientHeight, pad = 28;
      if (!b.width || !b.height || !W || !H) return;
      const k = Math.min((W - 2 * pad) / b.width, (H - 2 * pad) / b.height, 1.6);
      view.k = k; view.tx = W / 2 - (b.x + b.width / 2) * k; view.ty = H / 2 - (b.y + b.height / 2) * k; apply();
    };
    const reset = () => { view.k = 1; view.tx = svg.clientWidth / 2; view.ty = svg.clientHeight / 2; apply(); };
    const pick = id => {
      M.sel = id;
      cv.querySelectorAll('.lf, .cv-pl, .mk').forEach(el => el.classList.toggle('sel', (el.dataset.pick || el.dataset.mk) === id));
      panel.hidden = false;
      P.redraw(panel.querySelector('[data-det]'), M.detail());
      if (onPick) { try { onPick(id, panel); } catch (err) { console.error(err); } }
    };
    const closePanel = () => { if (panel.hidden) return false; panel.hidden = true; return true; };
    fit();
    cv.addEventListener('click', e => {
      const z = e.target.closest('[data-z]');
      if (z) { const r = svg.getBoundingClientRect(), mx = r.width / 2, my = r.height / 2; ({ in: () => zoomAt(mx, my, 1.25), out: () => zoomAt(mx, my, 0.8), fit, reset })[z.dataset.z](); return; }
      if (e.target.closest('[data-cv-close]')) { closePanel(); cv.querySelector('[data-z="fit"]').focus(); }
    }, on);
    // Escape closes the panel first; a sheet open over the page answers its own Escape.
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !document.querySelector('.fx-host:not(.fx-closing)') && closePanel()) { e.preventDefault(); cv.querySelector('[data-z="fit"]').focus(); } }, on);
    window.addEventListener('resize', fit, on);
    const sel = P.query && P.query.sel;
    if (sel && M.leaves().some(l => l.id === sel)) pick(sel);
    const unmount = () => ac.abort();
    if (P.onLeave) P.onLeave(unmount);
    return unmount;
  }

  // A tick on the condensed ring opens the canvas with that leaf picked.
  if (typeof document !== 'undefined') document.addEventListener('click', e => {
    const t = e.target && e.target.closest ? e.target.closest('[data-open][data-map-base]') : null;
    if (!t || !P.navigate) return;
    P.navigate(`${t.dataset.mapBase}?view=canvas&sel=${encodeURIComponent(t.dataset.open)}`);
  });

  P.maps = { orderLeaves, halfRing, fitRings, card, canvas, mount, panZoom, cut, byScore, spansOf };
})(globalThis);
