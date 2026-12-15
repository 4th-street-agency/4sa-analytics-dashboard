// Optimize: what /admin/api/heatmaps (core/server/heat.ts) and /admin/api/ab (core/server/ab.ts) answer, as the pages
// receive them in ctx.x, to the shapes in docs/plans/2026-11-12-ab-heatmaps.md. Used by smoke.mjs (shapes) and by
// checks/heatmaps.mjs and checks/ab-tests.mjs (the mock API). Neutral names only.

const BANDS = [25, 50, 75, 100];

// ---------- Heatmaps ----------
// The answer of core/server/heat.ts with page names (?labels=1): every element row has label, labelExact and interactive;
// the answer has devices (clicks and pageviews per device), small, names, runningTest and scroll.reach.
const REACH = [0.97, 0.94, 0.8, 0.68, 0.58, 0.49, 0.4, 0.32, 0.24, 0.18];
const noDevices = () => ({ desktop: { clicks: 0, views: 0 }, tablet: { clicks: 0, views: 0 }, mobile: { clicks: 0, views: 0 } });

export function heatEmpty(device = 'desktop') {
  return { ok: true, from: '2026-10-15', to: '2026-11-11', device, pages: [], path: null, total: 0, fallback: 0, fields: 0, clicks: [], elements: [],
    devices: noDevices(), small: true, names: 'path', runningTest: null,
    scroll: { views: 0, bands: BANDS.map(pct => ({ pct, reached: 0, share: 0 })), reach: REACH.map((_, i) => ({ pct: (i + 1) * 10, reached: 0, share: 0 })) }, retentionDays: 90 };
}

// The paths are the forms the tracker writes (core/tracker): an id stops the path, then a data attribute, then nth-of-type.
// What the server says about each selector of the test page (checks/heatmaps.mjs serves it at /pricing). Words in label
// are what plainPath gives; a row the page can name has labelExact false, and the page names it once the frame loads.
const META = {
  '#hero-cta': { label: 'Get a quote', labelExact: true, interactive: 'yes' },
  'nav:nth-of-type(1) > a:nth-of-type(2)': { label: 'Link 2, in menu bar', labelExact: false, interactive: 'unknown' },
  'nav:nth-of-type(1) > a:nth-of-type(3)': { label: 'Link 3, in menu bar', labelExact: false, interactive: 'unknown' },
  'section:nth-of-type(2) > div[data-plan="pro"] > button:nth-of-type(1)': { label: 'Button 1, in [data-plan="pro"]', labelExact: false, interactive: 'unknown' },
  'main:nth-of-type(1) > section:nth-of-type(1) > a:nth-of-type(1)': { label: 'Link 1, in section 1', labelExact: false, interactive: 'unknown' },
  'form:nth-of-type(1) > label:nth-of-type(1) > input:nth-of-type(1)': { label: 'Field 1, in label', labelExact: false, interactive: 'yes' },
  'section:nth-of-type(1)': { label: '<b>Bold</b>', labelExact: true, interactive: 'no' },
  'footer:nth-of-type(1) > a:nth-of-type(1)': { label: 'Link 1, in footer', labelExact: false, interactive: 'unknown' }
};
const FIELD = 'form:nth-of-type(1) > label:nth-of-type(1) > input:nth-of-type(1)';
// Clicks on /pricing on desktop; other pages and devices scale them, so every sum in an answer is true by construction.
const BASE = [
  { s: '#hero-cta', rx: 0.5, ry: 0.5, x: 0.5, y: 330, h: 2400, n: 140 },
  { s: '#hero-cta', rx: 0.3, ry: 0.4, x: 0.45, y: 328, h: 2400, n: 36 },
  { s: 'nav:nth-of-type(1) > a:nth-of-type(2)', rx: 0.5, ry: 0.5, x: 0.6, y: 30, h: 2400, n: 62 },
  { s: 'nav:nth-of-type(1) > a:nth-of-type(3)', rx: 0.4, ry: 0.6, x: 0.7, y: 30, h: 2400, n: 24 },
  { s: 'section:nth-of-type(2) > div[data-plan="pro"] > button:nth-of-type(1)', rx: 0.5, ry: 0.5, x: 0.52, y: 900, h: 2400, n: 48 },
  { s: 'main:nth-of-type(1) > section:nth-of-type(1) > a:nth-of-type(1)', rx: 0.5, ry: 0.5, x: 0.3, y: 1500, h: 2400, n: 9 },
  { s: FIELD, rx: null, ry: null, x: 0.4, y: 1860, h: 2400, n: 18 },
  { s: 'section:nth-of-type(1)', rx: 0.8, ry: 0.2, x: 0.8, y: 120, h: 2400, n: 12 },
  { s: 'footer:nth-of-type(1) > a:nth-of-type(1)', rx: 0.5, ry: 0.5, x: 0.2, y: 2200, h: 2400, n: 7 }
];
const K = { desktop: 1, tablet: 0.75, mobile: 0.5 };
const PAGES = {
  '/pricing': { f: 1, views: { desktop: 820, tablet: 615, mobile: 410 } },
  '/': { f: 0.85, views: { desktop: 700, tablet: 300, mobile: 500 } },
  '/contact': { f: 0.25, views: { desktop: 240, tablet: 60, mobile: 150 } },
  '/blog/a-long-post-about-something': { f: 0.03, views: { desktop: 90, tablet: 20, mobile: 60 } }
};
const clicksOf = (path, device, extra = []) => BASE.map(c => ({ ...c, n: Math.max(1, Math.round(c.n * K[device] * (PAGES[path] || PAGES['/pricing']).f)) })).concat(extra.map(({ meta, ...c }) => c));
const sum = list => list.reduce((a, c) => a + c.n, 0);
const devicesOf = (path, extra = []) => Object.fromEntries(Object.keys(K).map(d => [d, { clicks: sum(clicksOf(path, d, extra)), views: (PAGES[path] || PAGES['/pricing']).views[d] }]));
const small = (d, device) => d[device].views < 100 || d[device].clicks < 50;

// The test page has #hero-cta, nav links, a footer link and a form; one selector (no main) no longer matches, so its
// clicks are drawn at their page position. extra: more click rows, each with its own meta (the checks add rows that a
// redesigned page would send to the wrong element).
export function heatFull(device = 'desktop', path = '/pricing', extra = []) {
  const clicks = clicksOf(path, device, extra), total = sum(clicks), by = {};
  const meta = { ...META, ...Object.fromEntries(extra.map(e => [e.s, e.meta])) };
  // Form field clicks are their own rows, never joined to a click row with the same path.
  clicks.forEach(c => { const k = `${c.rx === null ? 'field' : 'click'} ${c.s}`; by[k] = (by[k] || 0) + c.n; });
  const elements = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, count]) => { const s = k.slice(k.indexOf(' ') + 1); return { s, count, share: Math.round(count / total * 1000) / 1000, ...meta[s] }; });
  const devices = devicesOf(path, extra);
  const views = devices[device].views, reach = [0.92, 0.61, 0.34, 0.18];
  return {
    ok: true, from: '2026-10-15', to: '2026-11-11', device,
    pages: Object.keys(PAGES).map(p => { const d = devicesOf(p, p === path ? extra : []); return { path: p, clicks: d.desktop.clicks + d.tablet.clicks + d.mobile.clicks, devices: d }; }),
    path, total, fallback: 0, fields: clicks.filter(c => c.rx === null).reduce((a, c) => a + c.n, 0), clicks, elements,
    devices, small: small(devices, device), names: 'page',
    runningTest: path === '/pricing' ? { id: 'k3x9q2m1za', name: 'Pricing headline' } : null,
    scroll: { views, bands: BANDS.map((pct, i) => ({ pct, reached: Math.round(views * reach[i]), share: reach[i] })), reach: REACH.map((share, i) => ({ pct: (i + 1) * 10, reached: Math.round(views * share), share })) },
    retentionDays: 90
  };
}

// The same page with a small sample: 75 pageviews on mobile.
export function heatSmall(path = '/pricing') {
  const a = heatFull('mobile', path), views = 75;
  const devices = { ...a.devices, mobile: { ...a.devices.mobile, views } };
  return { ...a, devices, small: true, scroll: { ...a.scroll, views, bands: a.scroll.bands.map(b => ({ ...b, reached: Math.round(views * b.share) })), reach: a.scroll.reach.map(r => ({ ...r, reached: Math.round(views * r.share) })) } };
}

// An answer from before the page names: none of the new fields.
export function heatOld(device = 'desktop', path = '/pricing') {
  const a = heatFull(device, path);
  const { devices, small, names, runningTest, ...rest } = a;
  return { ...rest, pages: a.pages.map(p => ({ path: p.path, clicks: p.clicks })), elements: a.elements.map(e => ({ s: e.s, count: e.count, share: e.share })), scroll: { views: a.scroll.views, bands: a.scroll.bands } };
}

// ---------- A/B tests ----------
const V = (key, label, path, weight) => ({ key, label, path, weight });
const baseTest = (o = {}) => ({
  id: 'k3x9q2m1za', name: 'Pricing headline', controlPath: '/pricing', variants: [V('a', 'Original', '/pricing', 50), V('b', 'Variant B', '/pricing-b', 50)],
  status: 'running', goal: 'leads', startedAt: '2026-11-03T15:00:00.000Z', stoppedAt: null, winner: null, createdBy: 'owner@sample.test',
  createdAt: '2026-11-02T15:00:00.000Z', updatedAt: '2026-11-03T15:00:00.000Z', ...o
});

export const testRunning = () => baseTest();
export const testDraft = () => baseTest({ id: 'd7f2p0w4hc', name: 'Contact form length', controlPath: '/contact', variants: [V('a', 'Original', '/contact', 34), V('b', 'Variant B', '/contact-short', 33), V('c', 'Variant C', '/contact-steps', 33)], status: 'draft', startedAt: null, updatedAt: '2026-11-10T15:00:00.000Z' });
export const testWon = () => baseTest({ id: 'w0n5t8r2ab', name: 'Home hero photo', controlPath: '/', variants: [V('a', 'Original', '/', 50), V('b', 'Variant B', '/home-b', 50)], status: 'won', startedAt: '2026-09-20T15:00:00.000Z', stoppedAt: '2026-10-18T15:00:00.000Z', winner: 'b' });

export function abList(kind = 'full') {
  if (kind === 'empty') return { ok: true, tests: [], maxRunning: 5 };
  return { ok: true, maxRunning: 5, tests: [
    { ...testRunning(), leader: { key: 'b', label: 'Variant B', pBest: 0.87 } },
    { ...testDraft(), leader: null },
    { ...testWon(), leader: { key: 'b', label: 'Variant B', pBest: 0.98 } }
  ] };
}

function days(n, start, perDay) {
  const out = [];
  const d0 = new Date(start + 'T12:00:00Z');
  for (let i = 0; i < n; i++) {
    const d = new Date(d0); d.setUTCDate(d.getUTCDate() + i);
    out.push({ day: d.toISOString().slice(0, 10), ...perDay(i) });
  }
  return out;
}

// A running test that needs more time: B leads, 87% likely best.
export function abResultsRunning(s) {
  return { ok: true, test: testRunning(), results: {
    variants: [
      { key: 'a', label: 'Original', path: '/pricing', visitors: 415, leads: 21, rate: 0.0506, pBest: 0.13, lift: null },
      { key: 'b', label: 'Variant B', path: '/pricing-b', visitors: 61, leads: 5, rate: 0.082, pBest: 0.87, lift: { mean: 0.62, low: -0.21, high: 1.58 } }
    ],
    days: 5,
    verdict: { state: 'keep-running', missing: ['Variant B needs 39 more visitors', '2 more days', 'No variant is 95% likely to be best yet'] },
    split: s && s.abSplitBad ? { assigned: 3, unassigned: 41, ok: false } : { assigned: 476, unassigned: 2, ok: true },
    // Running totals per day, as ab.ts sends them; the last day equals the totals above.
    daily: days(5, '2026-11-03', i => ({ a: { visitors: 83 * (i + 1), leads: 4 * (i + 1) + (i > 3 ? 1 : 0) }, b: { visitors: 12 * (i + 1) + 1, leads: i + 1 } }))
  } };
}

// A finished test with a clear winner.
export function abResultsWinner() {
  return { ok: true, test: baseTest({ status: 'stopped', stoppedAt: '2026-11-10T15:00:00.000Z' }), results: {
    variants: [
      { key: 'a', label: 'Original', path: '/pricing', visitors: 640, leads: 28, rate: 0.0438, pBest: 0.02, lift: null },
      { key: 'b', label: 'Variant B', path: '/pricing-b', visitors: 656, leads: 47, rate: 0.0716, pBest: 0.98, lift: { mean: 0.65, low: 0.22, high: 1.12 } }
    ],
    days: 8,
    verdict: { state: 'winner', winner: 'b', missing: [] },
    daily: days(8, '2026-11-03', i => ({ a: { visitors: 80 * (i + 1), leads: 3 * (i + 1) + Math.ceil(i / 2) }, b: { visitors: 82 * (i + 1), leads: 5 * (i + 1) + i } }))
  } };
}

// A draft has no results yet: every count 0, no daily rows.
export function abResultsDraft() {
  const t = testDraft();
  return { ok: true, test: t, results: {
    variants: t.variants.map(v => ({ key: v.key, label: v.label, path: v.path, visitors: 0, leads: 0, rate: 0, pBest: 1 / t.variants.length, lift: v.key === 'a' ? null : { mean: 0, low: 0, high: 0 } })),
    days: 0, verdict: { state: 'keep-running', missing: ['No variant is 95% likely to be best yet'] }, daily: []
  } };
}

// ---------- smoke shapes ----------
export function shapes() {
  return [
    ['summary: no data', { group: 'optimize', page: null, x: { heat: heatEmpty(), ab: abList('empty'), heatErr: 0, abErr: 0 } }],
    ['summary: full', { group: 'optimize', page: null, x: { heat: heatFull(), ab: abList(), heatErr: 0, abErr: 0 } }],
    ['summary: heat before the migration, A/B failed', { group: 'optimize', page: null, x: { heat: null, ab: null, heatErr: 503, abErr: 500 } }],
    ['summary: failed read', { group: 'optimize', page: null, x: null }],
    ['summary: before the migration', { group: 'optimize', page: null, x: null, err: 503 }],
    ['heatmaps: no data', { group: 'optimize', page: 'heatmaps', x: heatEmpty() }],
    ['heatmaps: full desktop', { group: 'optimize', page: 'heatmaps', x: heatFull() }],
    ['heatmaps: full mobile', { group: 'optimize', page: 'heatmaps', x: heatFull('mobile') }],
    ['heatmaps: failed read', { group: 'optimize', page: 'heatmaps', x: null }],
    ['heatmaps: before the migration', { group: 'optimize', page: 'heatmaps', x: null, err: 503 }],
    ['ab: no tests', { group: 'optimize', page: 'ab', x: abList('empty') }],
    ['ab: full list', { group: 'optimize', page: 'ab', x: abList() }],
    ['ab: results, keep running', { group: 'optimize', page: 'ab', x: abResultsRunning() }],
    ['ab: results, winner', { group: 'optimize', page: 'ab', x: abResultsWinner() }],
    ['ab: results, draft', { group: 'optimize', page: 'ab', x: abResultsDraft() }],
    ['ab: results, won', { group: 'optimize', page: 'ab', x: { ...abResultsWinner(), test: testWon() } }],
    ['ab: failed read', { group: 'optimize', page: 'ab', x: null }],
    ['ab: before the migration', { group: 'optimize', page: 'ab', x: null, err: 503 }]
  ];
}
