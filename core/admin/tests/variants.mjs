// Builds the data shapes the tests use from the fixture (fixtures/sample-data.js, the prototype's SAMPLE set).
// variants(Proto) returns [[name, (p) => data]]. Every result is plain JSON, so it can also be served as a mock API answer.
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
const clone = x => JSON.parse(JSON.stringify(x));
const iso = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

// meta as the contract describes it
export function metaFor(p, { lastEventAt = '2026-10-21T14:58:00Z', to = '2026-10-20', range } = {}) {
  const unit = p > 60 ? 'week' : 'day', buckets = unit === 'week' ? Math.ceil(p / 7) : p;
  const from = range ? range.from : addDays(to, -(p - 1));
  return { live: true, env: 'production', from, to: range ? range.to : to, prevFrom: addDays(from, -p), prevTo: addDays(from, -1), lastEventAt, unit, buckets };
}

// Saved step definitions for the fixture's funnel step names (the server keeps these in a_funnels.steps).
const DEFS = {
  'Visited the site': { kind: 'page', value: '*', match: 'is' },
  'Viewed a service page': { kind: 'page', value: '/services', match: 'starts' },
  'Opened contact': { kind: 'page', value: '/contact', match: 'is' },
  'Sent the form': { kind: 'event', value: 'lead_form_submitted' }
};
const defOf = name => DEFS[name] || { kind: 'page', value: (/^Viewed (\/\S*)$/.exec(name) || [0, '/'])[1], match: 'is' };

// The fixture trimmed to the MVP data shape: leads, traffic, ai without crawlers and reads, settings.site, plus meta.
export function mvp(d, p, opts) {
  const o = clone(d);
  delete o.search; delete o.improve;
  for (const k of ['reads', 'crawls', 'dReads', 'dCrawls', 'crawlers', 'crawlByDay', 'pages']) delete o.ai[k];
  o.settings = { site: o.settings.site };
  // The server sends each funnel's id and its saved definition (stepDefs) for the editor.
  if (o.traffic && Array.isArray(o.traffic.funnels)) o.traffic.funnels.forEach((f, i) => {
    f.id = i ? 'f' + i : 'default';
    f.stepDefs = f.steps.map((s, j) => ({ ...defOf(s[0]), ...(j && typeof s[2] === 'number' ? { tgt: s[2] } : {}) }));
  });
  // The server sends meta; label, unit, buckets, end and freshness are filled in by the UI from it.
  for (const k of ['p', 'label', 'unit', 'buckets', 'end', 'freshness']) delete o[k];
  o.meta = metaFor(p, opts);
  return o;
}

const KEEP = new Set(['p', 'buckets', 'target', 'tgt']);
const isDelta = k => /^d[A-Z]/.test(k);
// Every count becomes 0. withLists false also empties every list of rows.
function zeroed(v, key = '', lists = true, path = '') {
  if (typeof v === 'number') return KEEP.has(key) || /\.steps\.\d+\.2$/.test(path) ? v : 0;
  if (Array.isArray(v)) {
    if (isDelta(key)) return ['flat', 'No change'];
    if (!lists && v.length && typeof v[0] === 'object' && key !== 'steps' && key !== 'funnels' && key !== 'stepDefs') return [];
    return v.map((x, i) => zeroed(x, key, lists, path + '.' + i));
  }
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = k === 'meta' ? x : zeroed(x, k, lists, path + '.' + k);
    return o;
  }
  return v;
}
export function zero(d, lists = true) {
  const o = zeroed(d, '', lists);
  if (!lists) { o.leads.log = []; }
  else o.leads.log = [];
  // Funnels keep their steps, at zero.
  o.meta.lastEventAt = null;
  return o;
}

export function variants(Proto) {
  const base = p => clone(Proto.data(p));
  return [
    ['mvp', p => mvp(base(p), p)],
    ['full', p => { const o = base(p); o.meta = metaFor(p); return o; }],
    ['zero', p => zero(mvp(base(p), p), true)],
    ['empty', p => zero(mvp(base(p), p), false)]
  ];
}

// Loads fixtures/sample-data.js in a sandbox and returns its Proto.data(p) (the prototype's SAMPLE generator).
export function loadSample() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const ctx = vm.createContext({ console, globalThis: null }); ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(here, '..', 'fixtures', 'sample-data.js'), 'utf8'), ctx, { filename: 'sample-data.js' });
  return ctx.Proto.data;
}
