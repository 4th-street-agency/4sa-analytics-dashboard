// The condensed half ring (proto-map.js halfRing), on Content > Keyword map and AI search > Topic map. The fixture has five
// topics of very unequal size (one holds about 60 percent of the queries), 22 queries, 6 in the top 10 (fixtures/round2.mjs
// mapRing, promptsRing). Geometry is measured in the browser, not read from the markup:
//   - no visible topic label crosses its segment's edge (every sampled point of the label's box is inside the segment path)
//   - every segment keeps a name (title) whether or not its label shows, and a label never drops under the smallest size
//   - the score arc has the track's radius and width, the same start, and lies inside the hub
//   - the ring does not touch the card header or the table below it
// at 1440 and 390, in light and dark. Screenshots: ring-<page>-<width>-<scheme>.png in the screenshot folder.
import path from 'node:path';
import { mapRing, promptsRing } from '../fixtures/round2.mjs';

export function mock(ep, req, url, s, answer) {
  if (!s.ring || req.method() !== 'GET' || ep !== 'content/search' || url.searchParams.get('view') !== 'map') return undefined;
  return answer(200, mapRing());
}

// Runs in the page. card is the selector of the card that holds the ring, table the selector of the table under it.
const MEASURE = ({ card, table }) => {
  const svg = document.querySelector(`${card} .mp-hr svg`), K = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
  const pt = (x, y) => new DOMPoint(x, y);
  const segs = [...svg.querySelectorAll('.w.t1')], labels = [...svg.querySelectorAll('.hl1')];
  const shown = labels.filter(l => getComputedStyle(l).display !== 'none');
  const cross = [];
  for (const l of shown) {
    const seg = svg.querySelector(`.w.t1[data-seg="${l.dataset.seg}"]`), b = l.getBBox(), bad = [];
    for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) if (!seg.isPointInFill(pt(b.x + b.width * fx, b.y + b.height * fy))) bad.push([fx, fy]);
    if (bad.length) cross.push({ text: l.textContent, bad: bad.length });
  }
  const smallest = Math.min(Infinity, ...shown.map(l => parseFloat(getComputedStyle(l).fontSize) * K));
  const unnamed = segs.filter(s => !((s.querySelector('title') || {}).textContent || '').trim()).length;
  const trk = svg.querySelector('.trk'), prog = svg.querySelector('.prog'), ctr = svg.querySelector('.ctr');
  const arcOf = p => { const m = p.getAttribute('d').match(/M\s*([\d.-]+)\s+([\d.-]+)\s+A\s*([\d.-]+)/); return { x: +m[1], y: +m[2], r: +m[3] }; };
  const a = arcOf(trk), b = arcOf(prog), cs = e => parseFloat(getComputedStyle(e).strokeWidth);
  const hub = ctr.getBBox(), tb = trk.getBBox(), pb = prog.getBBox();
  const dash = (getComputedStyle(prog).strokeDasharray.match(/[\d.]+/g) || []).map(Number);
  const cn = svg.querySelector('.cn').textContent;
  // The ring's drawn extent: every segment and tick.
  let top = Infinity, bottom = -Infinity;
  for (const e of svg.querySelectorAll('.w')) { const r = e.getBoundingClientRect(); top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); }
  const cardEl = document.querySelector(card), head = cardEl.querySelector('.lab').getBoundingClientRect(), tbl = document.querySelector(table).getBoundingClientRect();
  const cmEl = cardEl.querySelector('.mp-cm'), gapPx = parseFloat(getComputedStyle(cmEl).getPropertyValue('--mp-gap')) || 0;
  return { segments: segs.length, labels: labels.length, shown: shown.length, cross, unnamed, smallest: +smallest.toFixed(1), cn,
    arc: { dr: +Math.abs(a.r - b.r).toFixed(2), dsw: +Math.abs(cs(trk) - cs(prog)).toFixed(2), dx: +Math.abs(a.x - b.x).toFixed(2), dy: +Math.abs(a.y - b.y).toFixed(2), dash: dash[0],
      inside: pb.x >= tb.x - 0.5 && pb.x + pb.width <= tb.x + tb.width + 0.5 && pb.y >= tb.y - 0.5 && pb.y + pb.height <= tb.y + tb.height + 0.5 && pb.y + pb.height <= hub.y + hub.height + 0.5 },
    gapTop: +(top - head.bottom).toFixed(1), gapBottom: +(tbl.top - bottom).toFixed(1), tokenGap: gapPx,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, mainSideways: (() => { const m = document.querySelector('.main'); return m ? m.scrollWidth - m.clientWidth : 0; })() };
};

export async function run({ open, ok, BASE, OUT }) {
  const pages = [['keyword map', { signedIn: true, ring: 1 }, '#/content/map', '.mp-card', '.mp-ms', 'ring-keyword-map'],
    ['topic map', { signedIn: true, u2: { prompts: promptsRing() } }, '#/ai/map', '.mp-card', '.mp-ms', 'ring-topic-map']];
  for (const [name, state, hash, card, table, shot] of pages) {
    for (const [w, h, scheme] of [[1440, 900, 'light'], [390, 844, 'light'], [1440, 900, 'dark'], [390, 844, 'dark']]) {
      const { ctx, page } = await open(w, h, state, { url: BASE + hash, scheme });
      await page.waitForSelector(`${card} .mp-hr .tick`); await page.waitForTimeout(250);
      const tag = `map ring: ${name} at ${w}px, ${scheme}`;
      await page.screenshot({ path: path.join(OUT, `${shot}-${w}-${scheme}.png`), fullPage: true });
      let m; try { m = await page.evaluate(MEASURE, { card, table }); } catch (e) { ok(`${tag}: the ring can be measured`, false, String(e.message).split('\n')[0]); await ctx.close(); continue; }
      ok(`${tag}: 5 topic segments and a center of 22`, m.segments === 5 && /^(6|3) of 22$/.test(m.cn), JSON.stringify({ segments: m.segments, cn: m.cn }));
      ok(`${tag}: no visible label crosses its segment's edge, and at least one shows`, m.cross.length === 0 && m.shown >= 1, JSON.stringify({ shown: m.shown, labels: m.labels, cross: m.cross }));
      ok(`${tag}: a label that shows is at least 11px, and every segment keeps its name`, m.smallest >= 11 - 0.01 && m.unnamed === 0, JSON.stringify({ smallest: m.smallest, unnamed: m.unnamed }));
      ok(`${tag}: the score arc has the track's radius (within 1px), width and start, and lies inside the hub`, m.arc.dr <= 1 && m.arc.dsw === 0 && m.arc.dx <= 0.5 && m.arc.dy <= 0.5 && m.arc.inside, JSON.stringify(m.arc));
      ok(`${tag}: the ring clears the card header and the table by the card's gap`, m.gapTop >= m.tokenGap && m.gapBottom >= m.tokenGap && m.tokenGap >= 12, JSON.stringify({ gapTop: m.gapTop, gapBottom: m.gapBottom, token: m.tokenGap }));
      ok(`${tag}: no sideways scroll`, m.sideways <= 0 && m.mainSideways <= 0, JSON.stringify({ page: m.sideways, main: m.mainSideways }));
      await ctx.close();
    }
  }
}
