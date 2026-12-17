// Workstream 7: answers from GET /admin/api/content/summary (core/server/score.ts summary), for smoke.mjs and
// checks/content-summary.mjs. The Content summary and the AI search summary both read it. Neutral names only.
//   fresh()   a brand new site: no score, no key set, nothing yet
//   pointed() full, with the first day whose AI part uses points (score.aiPointsFrom)
//   full()    every module on, a score with history and parts, suggestions, published work with verdicts, an audit

const DAY = 86_400_000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
// Fixed for smoke, so its output never changes. The check passes its own end day.
const END = '2026-10-20';
const addDays = (s, n) => iso(Date.parse(s + 'T00:00:00Z') + n * DAY);
const stamp = (day, h = 17) => `${day}T${String(h).padStart(2, '0')}:00:00.000Z`;

export function fresh() {
  return {
    ok: true,
    score: { day: null, today: null, prev28: null, byDay: [] }, parts: null,
    modules: { google: { configured: false, connected: false }, dataforseo: false, firecrawl: false, notion: false, monid: false },
    suggestions: { counts: { suggested: 0, in_progress: 0, published: 0, dismissed: 0 }, open: 0, top: [] },
    published28: [],
    search: { clicks: 0, prev: null, impressions: 0, from: null, to: null },
    health: { open: 0, high: 0, checkedAt: null },
    keywords: { write: 0, improve: 0 },
    audit: null
  };
}

/** Every module on, 90 days of scores ending on end. */
export function full(end = END) {
  const byDay = Array.from({ length: 90 }, (_, i) => ({ day: addDays(end, i - 89), score: Math.round(48 + 10 * Math.sin(i / 9) + i * 0.12) }));
  const today = byDay[89].score, prev28 = byDay[61].score;
  return {
    ok: true,
    score: { day: end, today, prev28, byDay },
    parts: {
      search: { value: 0.5333, weight: 0.5, queries: 214, impressions: 18_450, position: 11.2 },
      ai: { value: 0.4, weight: 0.35, cited: 6, answers: 15 },
      engagement: { value: 0.62, weight: 0.15, sessions: 140, engaged: 87 }
    },
    modules: { google: { configured: true, connected: true }, dataforseo: true, firecrawl: true, notion: true, monid: true },
    suggestions: {
      counts: { suggested: 5, in_progress: 2, published: 6, dismissed: 1 }, open: 7,
      top: [
        { id: 4, title: 'A page on widget repair costs', kind: 'keyword-target', priority: 'p1', status: 'suggested', targetDate: addDays(end, 9), path: '/widget-repair-costs' },
        { id: 5, title: 'A page comparing repair and replacement', kind: 'manual', priority: 'p1', status: 'in_progress', targetDate: null, path: '/repair-or-replace' },
        { id: 2, title: '"sample service near me" fell 4.0 places in Google', kind: 'ranking-drop', priority: 'p2', status: 'suggested', targetDate: null, path: '/services' }
      ]
    },
    published28: [
      { id: 6, title: 'Fix the broken page on /old-offer', path: '/old-offer', publishedAt: stamp(addDays(end, -4)), measureAfter: stamp(addDays(end, 27)), measuredAt: null, verdict: null, note: null },
      { id: 7, title: 'A guide to widget sizes', path: '/guides/widget-sizes', publishedAt: stamp(addDays(end, -40)), measureAfter: stamp(addDays(end, -9)), measuredAt: stamp(addDays(end, -8)), verdict: 'improved', note: 'Clicks up 24% (82 to 102).' },
      { id: 8, title: 'A page on sample service pricing', path: '/pricing', publishedAt: stamp(addDays(end, -45)), measureAfter: stamp(addDays(end, -14)), measuredAt: stamp(addDays(end, -13)), verdict: 'no_change', note: 'Clicks, position and impressions all stayed within 10% of where they started.' }
    ],
    search: { clicks: 1_284, prev: 1_120, impressions: 41_200, from: addDays(end, -30), to: addDays(end, -3) },
    health: { open: 9, high: 2, checkedAt: stamp(addDays(end, -2), 9) },
    keywords: { write: 18, improve: 31 },
    audit: { id: 3, domain: 'sample.test', kind: 'site', status: 'done', score: 71, grade: 'C', finishedAt: stamp(addDays(end, -6)) }
  };
}

/** full(), with the day the AI part began to use points: 5 days before the end. */
export function pointed(end = END) {
  const x = full(end);
  x.score.aiPointsFrom = addDays(end, -5);
  x.parts.ai = { value: 0.55, weight: 0.35, cited: 6, answers: 15, basis: 'points', points: 8.25 };
  return x;
}

/** Keys set but nothing has run yet: Search Console connected with no rows, never crawled, no audit. */
export function waiting() {
  const x = fresh();
  x.modules = { google: { configured: true, connected: true }, dataforseo: true, firecrawl: true, notion: false, monid: true };
  return x;
}

/** Search Console set up but not connected, and an audit still running. */
export function partial() {
  const x = full();
  x.modules.google.connected = false;
  x.search = { clicks: 0, prev: null, impressions: 0, from: null, to: null };
  x.parts = { ai: { value: 0.4, weight: 0.7, cited: 6, answers: 15 }, engagement: { value: 0.62, weight: 0.3, sessions: 140, engaged: 87 } };
  x.score.prev28 = null;
  x.audit = { id: 4, domain: 'sample.test', kind: 'site', status: 'running', score: null, grade: null, finishedAt: null };
  return x;
}

export function shapes() {
  return [
    ['content new site', { group: 'content', x: fresh() }],
    ['content keys set, nothing yet', { group: 'content', x: waiting() }],
    ['content partial', { group: 'content', x: partial() }],
    ['content full', { group: 'content', x: full() }],
    ['content with AI points', { group: 'content', x: pointed() }],
    ['content failed read', { group: 'content', x: null }],
    ['content before the migration', { group: 'content', x: null, err: 503 }],
    ['ai summary new site', { group: 'ai', x: fresh() }],
    ['ai summary partial', { group: 'ai', x: partial() }],
    ['ai summary full', { group: 'ai', x: full() }],
    ['ai summary failed read', { group: 'ai', x: null }]
  ];
}
