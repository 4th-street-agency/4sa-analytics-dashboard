// /admin/api/content/keywords answers for the smoke test and the browser check, in the shape core/server/keywords.ts
// sends. Neutral names only. keywordShapes() returns [[name, { group, page, x, err }]] for smoke.mjs; keywordsAnswer(kind)
// is the same answer for checks/keywords.mjs to serve.
//   locked     DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD are not set
//   fresh      the login is set, Search Console has queries, nothing refreshed yet
//   nodata     the login is set and Search Console has no queries yet
//   live       targets to write and to improve, topics, a rejected one, a refresh in the past
//   login      a wrong login: the last call failed, volumes are missing
//   capped     the month's calls are used up
const at = days => new Date(Date.UTC(2026, 9, 21, 15) - days * 86400000).toISOString();
const row = (keyword, action, o = {}) => ({ keyword, action, page: null, position: null, impressions: null, topic: null, status: 'open', volume: null, difficulty: null, cpc: null, score: 0, refreshedAt: at(2), ...o });
const base = (over = {}) => ({
  ok: true, configured: true, error: null, spend: { calls: 12, cap: 200 }, targets: [], rejected: [], counts: { write: 0, improve: 0 }, topics: [], refreshedAt: null,
  refreshCalls: 3, refreshSeeds: ['phrase one', 'phrase two'], hasSearchData: true, ...over
});

export function keywordsAnswer(kind) {
  const targets = [
    row('sample service cost', 'improve', { page: 'https://sample.test/pricing', position: 9, impressions: 140, volume: 1900, difficulty: 34, topic: 'sample service', score: 3940 }),
    row('sample service near me', 'improve', { page: 'https://sample.test/services/design', position: 14, impressions: 60, volume: 880, difficulty: 41, topic: 'sample service', score: 1820 }),
    row('how long does a sample service take', 'write', { volume: 590, difficulty: 22, topic: 'sample service', score: 708 }),
    row('sample service checklist for a very long winded kitchen table renovation project', 'write', { volume: 70, difficulty: 18, score: 84 }),
    row('another phrase without numbers', 'write', { score: 0 })
  ];
  const topics = [{ topic: 'sample service', keywords: ['sample service cost', 'sample service near me', 'how long does a sample service take'], volume: 3370 }];
  switch (kind) {
    case 'locked': return base({ configured: false, refreshCalls: 3 });
    case 'fresh': return base({ spend: { calls: 0, cap: 200 } });
    case 'nodata': return base({ hasSearchData: false, refreshCalls: 0, refreshSeeds: [], spend: { calls: 0, cap: 200 } });
    case 'login': return base({ error: 'DataForSEO did not accept the login. Check DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in your hosting settings.', targets: targets.slice(0, 2).map(t => ({ ...t, volume: null, difficulty: null, score: 0 })), counts: { write: 0, improve: 2 }, refreshedAt: at(1) });
    case 'capped': return base({ spend: { calls: 200, cap: 200 }, targets, counts: { write: 3, improve: 2 }, topics, refreshedAt: at(9) });
    default: return base({ targets, counts: { write: 3, improve: 2 }, topics, rejected: ['sample service reviews'], refreshedAt: at(2) });
  }
}

export function shapes() {
  return [
    ...['locked', 'fresh', 'nodata', 'live', 'login', 'capped'].map(k => [`keywords ${k}`, { group: 'content', page: 'keywords', x: keywordsAnswer(k) }]),
    ['keywords failed read', { group: 'content', page: 'keywords', x: null, err: 500 }],
    ['keywords before the migration', { group: 'content', page: 'keywords', x: null, err: 503 }]
  ];
}
