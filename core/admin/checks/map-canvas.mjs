// The full map canvas (proto-map.js world): ring labels on the Topic map and the Keyword map. The crowded case is
// fixtures/round2.mjs promptsDense: 26 prompts over 13 topics, most with one to three prompts, each split by place, so
// most topic and place slices are thin. Measured in the browser, in world coordinates, at Fit:
//   - no two ring labels touch (each label's lines against every other label's lines, as turned boxes)
//   - every line of a topic or place label lies inside a segment of its own ring
//   - prompt labels outside the ring do not touch each other
//   - the picked prompt is marked by the arc outside its wedge, and the wedge keeps its own edge (no ink outline)
//   - ring label text against its segment is 4.5:1 or more, in light and dark
// at 1440x900 light and 1000x800 dark. Screenshots: canvas-<case>-<width>-<scheme>.png in the screenshot folder.
import path from 'node:path';
import { promptsDense } from '../fixtures/round2.mjs';

const MEASURE = () => {
  const w = document.querySelector('.mp-world'), inv = w.getCTM().inverse();
  const quad = el => { const b = el.getBBox(), m = inv.multiply(el.getCTM()); return [[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]].map(([x, y]) => { const p = new DOMPoint(x, y).matrixTransform(m); return [p.x, p.y]; }); };
  // True when a line separates the two quads (separating axis test on every edge of both).
  const apart = (A, B) => { for (const P of [A, B]) for (let i = 0; i < 4; i++) { const [x1, y1] = P[i], [x2, y2] = P[(i + 1) % 4], nx = y2 - y1, ny = x1 - x2; const pa = A.map(([x, y]) => x * nx + y * ny), pb = B.map(([x, y]) => x * nx + y * ny); if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return true; } return false; };
  const groups = [...w.querySelectorAll('.cv-lb')].map(g => ({ t: g.textContent, lines: [...g.querySelectorAll('text')].map(t => ({ cls: t.getAttribute('class'), q: quad(t) })) }));
  const overlaps = [];
  for (let a = 0; a < groups.length; a++) for (let b = a + 1; b < groups.length; b++) if (groups[a].lines.some(A => groups[b].lines.some(B => !apart(A.q, B.q)))) overlaps.push([groups[a].t, groups[b].t]);
  const segs = { t1: [...w.querySelectorAll('.w.t1')], t2: [...w.querySelectorAll('.w.t2')] };
  const outside = groups.filter(g => g.lines.some(l => { const ring = /lt1/.test(l.cls) ? segs.t1 : segs.t2; return !l.q.every(([x, y]) => ring.some(s => s.isPointInFill(new DOMPoint(x, y)))); })).map(g => g.t);
  const leaf = [...w.querySelectorAll('.cv-pl text')].map(quad);
  let leafOver = 0;
  for (let a = 0; a < leaf.length; a++) for (let b = a + 1; b < leaf.length; b++) if (!apart(leaf[a], leaf[b])) leafOver++;
  // Contrast of each ring's label color against its two segment fills, from the rendered colors.
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgb = c => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = '#000'; cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); return [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const lum = c => { const [r, g, b] = rgb(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const fillOf = sel => { const e = w.querySelector(sel); return e ? getComputedStyle(e).fill : null; };
  const contrast = [];
  for (const [txt, seg] of [['.lt1', '.w.t1'], ['.lt1', '.w.t1.b'], ['.lt2', '.w.t2'], ['.lt2', '.w.t2.b']]) {
    const t = fillOf(`.cv-lb ${txt}`), s = fillOf(seg);
    if (t && s) contrast.push(ratio(t, s));
  }
  const picked = w.querySelector('.lf.sel');
  return { topics: segs.t1.length, topicLabels: groups.filter(g => g.lines.some(l => /lt1/.test(l.cls))).length, places: segs.t2.length, placeLabels: groups.filter(g => g.lines.every(l => /lt2/.test(l.cls))).length,
    overlaps, outside, leafOver, contrast, marks: w.querySelectorAll('.mk.sel').length, pickedStroke: picked ? getComputedStyle(picked).stroke === getComputedStyle(w.querySelector('.lf:not(.sel)')).stroke : null };
};

export async function run({ open, ok, BASE, OUT }) {
  const cases = [['topic', { signedIn: true, prompts: promptsDense() }, '#/ai/map?view=canvas&sel=pd00000021', true],
    ['keyword', { signedIn: true, ring: 1 }, '#/content/map?view=canvas', false]];
  for (const [name, state, hash, picked] of cases) {
    for (const [w, h, scheme] of [[1440, 900, 'light'], [1000, 800, 'dark']]) {
      const { ctx, page } = await open(w, h, state, { url: BASE + hash, scheme });
      await page.waitForSelector('.mp-cv-svg .cv-pl'); await page.waitForTimeout(250);
      const tag = `map canvas: ${name} map at ${w}px, ${scheme}`;
      const m = await page.evaluate(MEASURE);
      await page.screenshot({ path: path.join(OUT, `canvas-${name}-${w}-${scheme}.png`) });
      ok(`${tag}: no two ring labels touch, and every label lies inside a segment of its own ring`, m.overlaps.length === 0 && m.outside.length === 0, JSON.stringify({ overlaps: m.overlaps, outside: m.outside }));
      ok(`${tag}: most topic and place segments keep a label`, m.topicLabels >= Math.ceil(m.topics * 0.75) && m.placeLabels >= Math.ceil(m.places * 0.75), JSON.stringify({ topics: m.topics, topicLabels: m.topicLabels, places: m.places, placeLabels: m.placeLabels }));
      ok(`${tag}: prompt labels outside the ring do not touch`, m.leafOver === 0, String(m.leafOver));
      ok(`${tag}: ring labels are 4.5:1 or more against their segments`, m.contrast.length >= 2 && m.contrast.every(r => r >= 4.5), JSON.stringify(m.contrast));
      if (picked) ok(`${tag}: the picked prompt has one mark outside its wedge and its wedge keeps the ring's own edge`, m.marks === 1 && m.pickedStroke === true, JSON.stringify({ marks: m.marks, pickedStroke: m.pickedStroke }));
      await ctx.close();
    }
  }
}
