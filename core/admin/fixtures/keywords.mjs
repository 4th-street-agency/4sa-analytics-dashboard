// /admin/api/content/keywords answers for the smoke test and the browser check, in the shape core/server/keywords.ts
// sends. Neutral names only. keywordShapes() returns [[name, { group, page, x, err }]] for smoke.mjs; keywordsAnswer(kind)
// is the same answer for checks/keywords.mjs to serve.
//   locked     DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD are not set
//   fresh      the login is set, Search Console has queries, nothing refreshed yet
//   nodata     the login is set and Search Console has no queries yet
//   live       targets to write and to improve, topics, a removed one, a refresh in the past
//   removed    the same with 14 removed keywords and 13 operator queries left out
//   login      a wrong login: the last call failed, volumes are missing
//   capped     the month's calls are used up
const at = days => new Date(Date.UTC(2026, 9, 21, 15) - days * 86400000).toISOString();
const row = (keyword, action, o = {}) => ({ keyword, action, page: null, position: null, impressions: null, topic: null, status: 'open', volume: null, difficulty: null, cpc: null, score: 0, refreshedAt: at(2), ...o });
const base = (over = {}) => ({
  ok: true, configured: true, error: null, spend: { calls: 12, cap: 200 }, targets: [], rejected: [], operators: 0, counts: { write: 0, improve: 0 }, topics: [], refreshedAt: null,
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
    case 'removed': return base({ targets, counts: { write: 3, improve: 2 }, topics, refreshedAt: at(2), operators: 13,
      rejected: ['<img src=x> sample', 'a very long removed search about the complete planning checklist for a large indoor kitchen table renovation in a brand new building', ...Array.from({ length: 12 }, (_, i) => `removed phrase ${i + 1}`)] });
    case 'capped': return base({ spend: { calls: 200, cap: 200 }, targets, counts: { write: 3, improve: 2 }, topics, refreshedAt: at(9) });
    default: return base({ targets, counts: { write: 3, improve: 2 }, topics, rejected: ['sample service reviews'], refreshedAt: at(2) });
  }
}

// /admin/api/content/competitors, as core/server/competitors.ts sends it.
//   locked     no DataForSEO login: the free AI share still shows
//   empty      the login is set and no competitors are added yet
//   noanswers  competitors are added and no AI answers exist yet
//   fresh      competitors with AI share and nothing looked up yet
//   live       competitors with AI share, keywords, authority and gaps, and suggestions
//   login      a wrong login: the last call failed
const gap = (keyword, position, volume, o = {}) => ({ keyword, position, volume, difficulty: 30, url: `https://rival.example/${keyword.replace(/\s+/g, '-')}`, traffic: 40, ...o });
const comp = (domain, name, o = {}) => ({
  domain, name, aliases: [], addedBy: 'owner@sample.test', addedAt: at(30), answers: 12, aiNamed: 5, aiCited: 3, aiNamedShare: 41.7, aiCitedShare: 25,
  organicKeywords: null, organicTraffic: null, snapshotAt: null, authority: null, gaps: [], ...o
});
const cbase = (over = {}) => ({
  ok: true, configured: true, error: null, spend: { calls: 12, cap: 200 }, windowDays: 30, refreshCalls: 4, authorityCalls: 3,
  site: { domain: 'sample.test', answers: 12, aiCited: 6, aiCitedShare: 50, aiNamed: 8, aiNamedShare: 66.7, authority: null }, competitors: [], suggested: [], ...over
});

export function competitorsAnswer(kind) {
  const live = [
    comp('rival.example', 'Rival Co', { aliases: ['RivalCo'], organicKeywords: 1200, organicTraffic: 5401, snapshotAt: at(3), authority: { rank: 52, backlinks: 98000, referringDomains: 2300, fetchedAt: at(3) },
      gaps: [gap('door spring repair', 3, 900, { traffic: 300 }), gap('garage door opener installation near me with a very long tail phrase', 5, 140), gap('exactly fifty', 7, 50, { difficulty: null, traffic: null, url: null })] }),
    comp('another-competitor-with-a-very-long-domain-name.example', 'Another competitor with a long name', { answers: 12, aiNamed: 0, aiCited: 0, aiNamedShare: 0, aiCitedShare: 0, organicKeywords: 300, organicTraffic: 800, snapshotAt: at(3), gaps: [] }),
    comp('fresh.example', 'Fresh', { answers: 0, aiNamed: 0, aiCited: 0, aiNamedShare: null, aiCitedShare: null })
  ];
  switch (kind) {
    case 'locked': return cbase({ configured: false, competitors: [comp('rival.example', 'Rival Co')], refreshCalls: 2 });
    case 'empty': return cbase({ refreshCalls: 0, site: { domain: 'sample.test', answers: 0, aiCited: 0, aiCitedShare: null, aiNamed: null, aiNamedShare: null, authority: null }, suggested: [{ domain: 'cited.example', answers: 7, prompts: 4 }] });
    case 'noanswers': return cbase({ site: { domain: 'sample.test', answers: 0, aiCited: 0, aiCitedShare: null, aiNamed: null, aiNamedShare: null, authority: null }, competitors: [comp('rival.example', 'Rival Co', { answers: 0, aiNamed: 0, aiCited: 0, aiNamedShare: null, aiCitedShare: null })], refreshCalls: 2 });
    case 'fresh': return cbase({ competitors: [comp('rival.example', 'Rival Co'), comp('other.example', 'Other', { aiNamed: 0, aiCited: 1, aiNamedShare: 0, aiCitedShare: 8.3 })], refreshCalls: 4 });
    case 'login': return cbase({ error: 'DataForSEO did not accept the login. Check DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in your hosting settings.', competitors: [comp('rival.example', 'Rival Co')], refreshCalls: 2 });
    default: return cbase({ competitors: live, refreshCalls: 6, site: { domain: 'sample.test', answers: 12, aiCited: 6, aiCitedShare: 50, aiNamed: 8, aiNamedShare: 66.7, authority: { rank: 35, backlinks: 1200, referringDomains: 80, fetchedAt: at(3) } },
      suggested: [{ domain: 'cited.example', answers: 7, prompts: 4 }, { domain: 'blog.cited-too.example', answers: 3, prompts: 2 }] });
  }
}

export function shapes() {
  return [
    ...['locked', 'fresh', 'nodata', 'live', 'removed', 'login', 'capped'].map(k => [`keywords ${k}`, { group: 'content', page: 'keywords', x: keywordsAnswer(k) }]),
    ['keywords failed read', { group: 'content', page: 'keywords', x: null, err: 500 }],
    ['keywords before the migration', { group: 'content', page: 'keywords', x: null, err: 503 }],
    ...['locked', 'empty', 'noanswers', 'fresh', 'live', 'login'].map(k => [`competitors ${k}`, { group: 'content', page: 'competitors', x: competitorsAnswer(k) }]),
    ['competitors failed read', { group: 'content', page: 'competitors', x: null, err: 500 }],
    ['competitors before the migration', { group: 'content', page: 'competitors', x: null, err: 503 }]
  ];
}
