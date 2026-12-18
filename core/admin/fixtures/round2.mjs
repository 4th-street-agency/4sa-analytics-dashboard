// Round 2 contract fixtures: the answers the server sends for the AI search, Keyword map, AI platforms and AI audit
// pages (see docs/plans/2026-11-11-analytics-round2-build.md, section 2). Neutral names only: sample.test, rival.test,
// Sample Co. Both the server contract test and the UI checks read this file.
//   promptsLive()      GET /admin/api/prompts, configured, every new field
//   promptsPlaced()    the same with each answer's place, placeOf and cited, and summary.recommended
//   promptsMany(n)     n prompts across 3 topics with long texts (the overlap checks)
//   mapAnswer()        GET /admin/api/content/search?view=map, full
//   mapMany(n)         the same with n queries
//   mapRing()          the same with 5 topics of very unequal size and 22 queries, 6 in the top 10 (the half ring checks)
//   promptsRing()      22 prompts across the same 5 topics, 3 cited (the Topic map half ring checks)
//   mapRemoved()       mapAnswer with an Other topic, 2 removed keywords and 13 operator queries left out
//   mapAllRemoved()    connected, every query removed
//   mapEmpty()         connected, no data
//   mapOff()           not configured or not connected
//   auditList()        GET /admin/api/ai/audit
//   auditReport()      GET /admin/api/ai/audit?id=
//   shapes()           the smoke list (see fixtures/README.md)
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { liveAnswer, placedAnswer } from '../tests/prompts-fixture.mjs';

export const LONG_PROMPT = 'Which company should a mid sized venue hire to install and maintain a large indoor display wall, with a clear price, a fast timeline and a written warranty, in Columbus?';
export const LONG_PATH = '/guides/the-complete-planning-checklist-for-a-large-indoor-display-wall-in-a-new-building/step-by-step';
const PLACES = ['Columbus', 'Dayton', 'Toledo', 'Cleveland', 'Akron', 'Cincinnati'];
const TOPICS = ['Installation', 'Repairs', 'Pricing'];

/** The prompts answer with every round 2 field. The base shape lives in tests/prompts-fixture.mjs. */
export function promptsLive() { return liveAnswer(); }
/** The same with the place of the site in each answer (answer placement). */
export function promptsPlaced() { return placedAnswer(); }

/** n prompts across 3 topics, long texts included, with their scores, subtopics and best results. */
export function promptsMany(n = 50) {
  const base = liveAnswer();
  const bests = ['cited', 'named', 'absent', 'none', 'unchecked'];
  const prompts = Array.from({ length: n }, (_, i) => {
    const topic = TOPICS[i % 3], best = bests[i % bests.length], place = PLACES[i % PLACES.length];
    const text = i === 0 ? LONG_PROMPT : `Who offers the best ${topic.toLowerCase()} service in ${place} number ${i}?`;
    const score = best === 'cited' ? 100 : best === 'named' ? 50 : best === 'absent' ? 0 : null;
    return { ...base.prompts[0], id: `pm${String(i).padStart(8, '0')}`, text, topic, sub: i % 7 === 6 ? 'Anywhere' : place, best, score,
      bestPosition: best === 'cited' ? 1 + (i % 5) : null, latest: {}, trend: [], instead: [], competitors: [] };
  });
  const by = t => prompts.filter(p => p.topic === t);
  const count = (list, k) => list.filter(p => p.best === k).length;
  const topics = TOPICS.map(t => {
    const l = by(t), sc = l.filter(p => p.score != null);
    return { topic: t, score: sc.length ? Math.round(sc.reduce((a, p) => a + p.score, 0) / sc.length) : null, prompts: l.length, cited: count(l, 'cited'), named: count(l, 'named'), absent: count(l, 'absent'), none: count(l, 'none') + count(l, 'unchecked') };
  }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.topic.localeCompare(b.topic));
  return { ...base, prompts, topics, center: { cited: count(prompts, 'cited'), of: n }, losing: [], wins: {} };
}

export const WEEKS = ['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19'];

// ---------- Keyword map ----------
const win = { from: '2026-09-21', to: '2026-10-18', prevFrom: '2026-08-24', prevTo: '2026-09-20' };
const series = (a, b) => Array.from({ length: 12 }, (_, i) => (i < 2 ? null : Math.max(1, Math.round(a + (b - a) * (i / 11) + (i % 3 === 0 ? 1 : -1)))));
const qrow = (id, query, topic, sub, page, clicks, impressions, position, prevPos, over = {}) => ({ id, query, topic, sub, page, clicks, impressions,
  ctr: impressions ? Math.round((clicks / impressions) * 10000) / 10000 : 0, position, prev: { clicks: Math.max(0, clicks - 1), impressions: Math.round(impressions * 0.8), position: prevPos },
  weeks: series(prevPos || position + 3, position), bot: false, score: null, ...over });

export function mapAnswer() {
  const queries = [
    qrow('q1', 'display wall installation dayton', 'Installation', 'Dayton', '/services/installation', 14, 410, 4.2, 6.1, { score: 60 }),
    qrow('q2', 'indoor display wall cost', 'Pricing', 'Price', '/pricing', 3, 520, 11.8, 14.2, { score: 25 }),
    qrow('q3', 'sample co', 'Installation', 'Head term', '/', 60, 300, 1.2, 1.3, { score: 100 }),
    qrow('q4', 'display wall repair columbus', 'Repairs', 'Columbus', '/services/repairs', 5, 180, 8.9, 12.0, { score: 60 }),
    qrow('q5', 'led panel replacement near me', 'Repairs', 'Near me', '/faq', 0, 90, 27.4, null, { score: 5 }),
    qrow('q6', LONG_PROMPT.toLowerCase().replace(/[?,]/g, ''), 'Pricing', 'Columbus', LONG_PATH, 0, 24, 33.6, 35.1, { score: 5 }),
    qrow('q7', 'display wall rank test', 'Installation', 'Head term', '/', 0, 4, 1.0, null, { bot: true, score: null })
  ];
  return { ok: true, configured: true, connected: true, property: 'sc-domain:sample.test', ...win,
    center: { top10: 3, scored: 6 }, removed: [], operators: 0,
    topics: [
      { topic: 'Installation', score: 79, queries: 2, clicks: 74, impressions: 710, position: 3.1, prev: { clicks: 61, impressions: 560, position: 4.4 } },
      { topic: 'Repairs', score: 41, queries: 2, clicks: 5, impressions: 270, position: 14.4, prev: { clicks: 4, impressions: 210, position: 17.0 } },
      { topic: 'Pricing', score: 18, queries: 2, clicks: 3, impressions: 544, position: 12.9, prev: { clicks: 2, impressions: 430, position: 15.2 } }
    ],
    queries,
    sources: { '/': { google: 38, bing: 4, ai: 2, direct: 11, other: 1 }, '/services/installation': { google: 9, bing: 0, ai: 1, direct: 3, other: 0 }, '/faq': { google: 0, bing: 0, ai: 0, direct: 2, other: 0 }, [LONG_PATH]: { google: 0, bing: 0, ai: 0, direct: 0, other: 0 } },
    checks: { '/': { gscClicks: 0, trackedGoogle: 3 }, '/pricing': { gscClicks: 12, trackedGoogle: 2 } } };
}

export function mapMany(n = 50) {
  const a = mapAnswer();
  const queries = Array.from({ length: n }, (_, i) => qrow(`m${i}`, i === 0 ? a.queries[5].query : `display wall ${TOPICS[i % 3].toLowerCase()} ${PLACES[i % PLACES.length].toLowerCase()} ${i}`, TOPICS[i % 3], PLACES[i % PLACES.length],
    i === 0 ? LONG_PATH : `/services/page-${i}`, i % 4, 20 + i * 7, 2 + (i % 38), 3 + (i % 40), { score: [100, 60, 25, 5][i % 4] }));
  return { ...a, queries, center: { top10: queries.filter(x => x.position <= 10).length, scored: n } };
}

/** The same with one query under no topic (Other), 2 removed keywords and 13 operator queries left out. */
export function mapRemoved() {
  const a = mapAnswer(), other = qrow('q8', 'wall of text', 'Other', 'Text', '/faq', 0, 12, 44.1, null, { score: 0 });
  return { ...a, queries: [...a.queries, other], center: { top10: 3, scored: 7 }, removed: ['screen saver', 'wall panel recipes'], operators: 13,
    topics: [...a.topics, { topic: 'Other', score: 0, queries: 1, clicks: 0, impressions: 12, position: 44.1, prev: { clicks: 0, impressions: 10, position: null } }] };
}
export function mapAllRemoved() { return { ...mapEmpty(), removed: ['display wall repair columbus', 'screen saver'], operators: 1 }; }

// Five topics of very unequal size: one holds about 60 percent of the queries and their impressions, three are medium,
// one holds a single query. 22 queries, 6 of them in the top 10. The half ring checks read this to put a narrow, a wide
// and a tiny segment on one ring.
export const RING_TOPICS = [['video wall', 13], ['projectors', 4], ['stage lighting', 2], ['audio mixing', 2], ['cables', 1]];
export function mapRing() {
  const a = mapAnswer(); let i = 0;
  const queries = RING_TOPICS.flatMap(([topic, n]) => Array.from({ length: n }, (_, k) => {
    const j = i++, position = j < 6 ? 2 + j : 12 + j;
    return qrow(`g${j}`, `${topic} query ${k + 1}`, topic, k % 2 ? 'Cost' : 'Install', `/services/page-${j}`, j % 5, Math.round(topic === 'video wall' ? 90 : 60 - n * 8) + j, position, position + 2, { score: [100, 60, 25, 5][j % 4] });
  }));
  const topics = RING_TOPICS.map(([topic, n], t) => {
    const q = queries.filter(x => x.topic === topic);
    return { topic, score: 70 - t * 12, queries: n, clicks: q.reduce((s, x) => s + x.clicks, 0), impressions: q.reduce((s, x) => s + x.impressions, 0), position: 8 + t * 3, prev: { clicks: 1, impressions: 1, position: 9 + t * 3 } };
  });
  return { ...a, queries, topics, center: { top10: 6, scored: 22 } };
}
export function promptsRing() {
  const base = liveAnswer(); let i = 0;
  const bests = ['cited', 'cited', 'cited', 'named', 'absent', 'none'];
  const prompts = RING_TOPICS.flatMap(([topic, n]) => Array.from({ length: n }, (_, k) => {
    const j = i++, best = j < 3 ? 'cited' : bests[3 + (j % 3)];
    return { ...base.prompts[0], id: `pr${String(j).padStart(8, '0')}`, text: `Who offers the best ${topic} in Columbus number ${k + 1}?`, topic, sub: k % 2 ? 'Cost' : 'Install', best,
      score: best === 'cited' ? 100 : best === 'named' ? 50 : best === 'absent' ? 0 : null, bestPosition: best === 'cited' ? 1 + j : null, latest: {}, trend: [], instead: [], competitors: [] };
  }));
  const topics = RING_TOPICS.map(([topic, n], t) => {
    const l = prompts.filter(p => p.topic === topic), c = k => l.filter(p => p.best === k).length;
    return { topic, score: 80 - t * 15, prompts: n, cited: c('cited'), named: c('named'), absent: c('absent'), none: c('none') };
  });
  return { ...base, prompts, topics, center: { cited: 3, of: 22 }, losing: [], wins: {} };
}
// A crowded Topic map: 26 prompts over 13 topics, most with one to three prompts, each topic split by place. Thin topic
// and place slices, long prompt texts, and two prompts that share their first words.
export const DENSE_TOPICS = [['P0 Corporate', 3], ['P1 Commercial', 3], ['P2 Hire', 2], ['P0 Events', 2], ['P1 Studio', 2], ['P0 Cost', 2], ['P1 Brand films', 2],
  ['P0 Nonprofit', 2], ['P2 Hire guide', 2], ['P1 Testimonials', 2], ['', 2], ['P0 Brand', 1], ['P2 Corporate', 1]];
export function promptsDense() {
  const base = liveAnswer(); let i = 0;
  const bests = ['cited', 'cited', 'named', 'cited', 'absent', 'none'];
  const prompts = DENSE_TOPICS.flatMap(([topic, n]) => Array.from({ length: n }, (_, k) => {
    const j = i++, best = bests[j % bests.length];
    return { ...base.prompts[0], id: `pd${String(j).padStart(8, '0')}`, text: `${j % 7 === 0 ? 'Who should I hire for video production' : 'How much does a commercial video shoot cost'} for ${topic || 'a small team'} near Columbus, option ${k + 1}?`,
      topic, sub: k % 2 ? 'Anywhere' : 'Columbus', best, score: best === 'cited' ? 100 : best === 'named' ? 50 : best === 'absent' ? 0 : null, bestPosition: best === 'cited' ? 1 + (j % 4) : null, latest: {}, trend: [], instead: [], competitors: [] };
  }));
  const topics = DENSE_TOPICS.map(([topic, n], t) => {
    const l = prompts.filter(p => p.topic === topic), c = k => l.filter(p => p.best === k).length;
    return { topic, score: Math.max(0, 83 - t * 7), prompts: n, cited: c('cited'), named: c('named'), absent: c('absent'), none: c('none') };
  });
  return { ...base, prompts, topics, center: { cited: prompts.filter(p => p.best === 'cited').length, of: prompts.length }, losing: [], wins: {} };
}
export function mapEmpty() { return { ok: true, configured: true, connected: true, property: 'sc-domain:sample.test', ...win, center: { top10: 0, scored: 0 }, topics: [], queries: [], sources: {}, checks: {}, removed: [], operators: 0 }; }
export function mapOff() { return { ok: true, configured: false, connected: false, property: '', ...win, center: { top10: 0, scored: 0 }, topics: [], queries: [], sources: {}, checks: {}, removed: [], operators: 0 }; }

// ---------- AI audit ----------
export function auditList() {
  return { ok: true, configured: { firecrawl: true, monid: true }, site: { domain: 'sample.test' }, competitors: [{ domain: 'rival.test', name: 'Rival Co' }], prompts: 11, engines: ['ChatGPT', 'Gemini', 'Google AI Mode'],
    spend: { month: 0.42, cap: 10 }, estimate: { most: 0.18 },
    audits: [{ id: 7, domain: 'sample.test', kind: 'site', label: 'This site', status: 'done', step: 'Done', progress: 100, score: 72, grade: 'C', createdAt: '2026-10-19T13:00:00.000Z', createdBy: 'person@sample.test', finishedAt: '2026-10-19T13:09:00.000Z', error: null, cost: 0.12 }] };
}

export function auditReport() {
  const f = (kind, severity, message, intended, over = {}) => ({ kind, severity, message, pageCount: 0, pages: [], truncated: false, intended, ...over });
  return { ok: true, audit: { ...auditList().audits[0], pillarLabels: { renderability: 'Machine readability', structuredData: 'Structured data', answerability: 'Answerability', eeat: 'Trust signals', technical: 'Technical' }, pages: [],
    report: { score: 72, grade: 'C', formulaVersion: 1, pillars: [{ id: 'aiAccess', label: 'AI crawler access', weight: 18, score: 90 }, { id: 'aiVisibility', label: 'AI visibility', weight: 18, score: 40 }],
      headline: [
        f('no-llms-txt', 'warn', 'No llms.txt file', { by: 'person@sample.test', at: '2026-10-20T10:00:00.000Z' }),
        f('thin-pages', 'warn', '4 pages: Too little text to quote', null, { pageCount: 4, pages: [{ url: 'https://sample.test/faq', note: '120 words' }, { url: `https://sample.test${LONG_PATH}`, note: '90 words' }] }),
        f('blocked-crawler', 'fail', 'GPTBot is blocked in robots.txt', null)
      ], signals: null, ai: { ran: true, skipped: null, prompts: [], engines: ['chatgpt'], byEngine: [], answered: 3, failed: 0, mentionRate: 0.5, citationRate: 0.25, topCompetitors: [{ domain: 'rival.test', times: 3 }], score: 40, grade: 'D', capped: null, findings: [] },
      pagesGraded: 12, pagesFailed: 0, discovered: 14, speedMeasured: 5, notes: [], costMicro: 120000 } } };
}

// ---------- Smoke list ----------
const here = path.dirname(fileURLToPath(import.meta.url));
const files = path.join(here, '..', 'files');
const has = (file, needle) => { try { const t = fs.readFileSync(path.join(files, file), 'utf8'); return !needle || t.includes(needle); } catch (e) { return false; } };
/** A page is listed once its file exists, so smoke never fails on a page a UI lane has not built yet. */
export function shapes() {
  const all = [
    ['map full', has('page-content-map.js'), { group: 'content', page: 'map', x: mapAnswer() }],
    ['map ring', has('page-content-map.js'), { group: 'content', page: 'map', x: mapRing() }],
    ['map with removed keywords', has('page-content-map.js'), { group: 'content', page: 'map', x: mapRemoved() }],
    ['map with every query removed', has('page-content-map.js'), { group: 'content', page: 'map', x: mapAllRemoved() }],
    ['map empty', has('page-content-map.js'), { group: 'content', page: 'map', x: mapEmpty() }],
    ['map not connected', has('page-content-map.js'), { group: 'content', page: 'map', x: mapOff() }],
    ['map failed', has('page-content-map.js'), { group: 'content', page: 'map', x: null }],
    ['map before the migration', has('page-content-map.js'), { group: 'content', page: 'map', x: null, err: 503 }],
    ['audit list', has('page-ai-audit.js'), { group: 'ai', page: 'audit', x: { list: auditList(), audit: null, id: null } }],
    ['audit report', has('page-ai-audit.js'), { group: 'ai', page: 'audit', x: { list: auditList(), audit: auditReport().audit, id: '7' } }],
    ['platforms', has('page-settings.js', "'platforms'") || has('page-settings.js', ' platforms:'), { group: 'settings', page: 'platforms', x: promptsLive() }],
    ['ai map', has('page-ai-map.js'), { group: 'ai', page: 'map', x: null, prompts: promptsLive() }],
    ['ai map with places', has('page-ai-map.js'), { group: 'ai', page: 'map', x: null, prompts: promptsPlaced() }],
    ['ai map ring', has('page-ai-map.js'), { group: 'ai', page: 'map', x: null, prompts: promptsRing() }]
  ];
  return all.filter(s => s[1]).map(s => [s[0], s[2]]);
}
