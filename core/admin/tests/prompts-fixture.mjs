// /admin/api/prompts answers for the tests, in the shape core/server/prompts.ts sends. Neutral names only.
// promptShapes() returns [[name, answer]]:
//   off      MONID_API_KEY is not set: no checks, two prompts written ahead
//   fresh    the key is set, prompts added, nothing checked yet
//   live     checks on every engine: cited, named, not found and a failed call, with history and competitors
//   placed   live, from a server that reads who each answer recommends (place, placeOf, cited, summary.recommended)
//   capped   the month's cap is reached
//   failing  every call failed, so there is no share to show
//   empty    the key is set and there are no prompts
// Each prompt also carries competitors ([{ domain, named, cited }], from answers.ts) and each latest check a tone
// (null is Not checked). trackedCompetitors is how many competitors the team tracks; 0 reads "None added".
const HEALTH_OK = { state: 'ok', answered: 11, of: 11, lastError: null, lastAt: '2026-10-21T13:04:00.000Z' };
const HEALTH_NEW = { state: 'new', answered: 0, of: 0, lastError: null, lastAt: null };
const ENGINES = [
  { id: 'chatgpt', label: 'ChatGPT', price: 0.0056, default: true, on: true, health: HEALTH_OK },
  { id: 'gemini', label: 'Gemini', price: 0.0048, default: true, on: true, health: HEALTH_OK },
  { id: 'ai-mode', label: 'Google AI Mode', price: 0.00015, default: true, on: true, health: { state: 'failing', answered: 2, of: 11, lastError: 'Google AI Mode answered with an error (503).', lastAt: '2026-10-21T13:04:00.000Z' } },
  { id: 'ai-overview', label: 'Google AI Overviews', price: 0.00015, default: false, on: false, health: HEALTH_NEW },
  { id: 'copilot', label: 'Bing AI Mode', price: 0.0048, default: false, on: false, health: HEALTH_NEW }
];
const SCHEDULE = { cadence: 'weekly', nextDue: '2026-10-28', perPrompt: 0.01055, monthly: { weekly: 0.5029, daily: 3.5297 }, runAll: { prompts: 11, engines: 3, cost: 0.1161 } };
const settings = (over = {}) => ({ domain: 'sample.test', domainFrom: 'site', brands: ['Sample Co'], country: 'US', cadence: 'weekly', ...over });
const at = days => new Date(Date.UTC(2026, 9, 21, 15) - days * 86400000).toISOString();
const prompt = (id, text, over = {}) => ({ id, text, topic: '', engines: ['chatgpt', 'gemini', 'ai-mode'], active: true, createdBy: 'owner@sample.test', createdAt: at(30),
  latest: {}, lastCheckedAt: null, trend: [], instead: [], competitors: [], sub: 'Anywhere', best: 'unchecked', score: null, bestPosition: null, ...over });
const summaryOf = (o = {}) => ({ checks: 0, cited: 0, citedShare: null, namedChecks: 0, named: 0, namedShare: null, prevChecks: 0, prevCitedShare: null, lastCheckedAt: null, ...o });
const base = (over = {}) => ({ ok: true, configured: true, settings: settings(), engines: ENGINES, spend: { month: 0, cap: 5, capped: false }, summary: summaryOf(), prompts: [], trackedCompetitors: 2, competitors: [], maxPrompts: 50, schedule: SCHEDULE, center: { cited: 0, of: 0 }, topics: [], weeks: [], losing: [], wins: {}, ...over });

export function liveAnswer() {
  return base({
    spend: { month: 0.42, cap: 5, capped: false },
    summary: summaryOf({ checks: 8, cited: 3, citedShare: 37.5, namedChecks: 8, named: 5, namedShare: 62.5, prevChecks: 8, prevCitedShare: 25, lastCheckedAt: at(1) }),
    prompts: [
      prompt('pk1a2b3c4d', 'Who makes the best corporate videos near me', { topic: 'Video', lastCheckedAt: at(1),
        sub: 'Anywhere', best: 'cited', score: 75, bestPosition: 2, engines: ['chatgpt', 'gemini', 'ai-mode'],
        latest: { chatgpt: { state: 'cited', checkedAt: at(1), position: 2, error: null, tone: 'positive', citedUrl: '/services' }, gemini: { state: 'named', checkedAt: at(1), position: null, error: null, tone: null },
          'ai-mode': { state: 'none', checkedAt: at(1), position: null, error: 'Google AI Mode answered with an error (503).', tone: null } },
        competitors: [{ domain: 'rival.example', named: true, cited: true }, { domain: 'a-very-long-competitor-domain-name-for-wrapping.example', named: false, cited: true }],
        trend: [{ day: '2026-10-06', cited: 0, named: 1, of: 2 }, { day: '2026-10-13', cited: 1, named: 1, of: 2 }, { day: '2026-10-20', cited: 1, named: 2, of: 2 }],
        instead: ['rival.example', 'directory.example', 'a-very-long-competitor-domain-name-for-wrapping.example'] }),
      prompt('pk5e6f7g8h', 'Which agency should a small business hire for a launch video with a tight budget and a short timeline', { lastCheckedAt: at(1),
        engines: ['chatgpt', 'gemini', 'ai-mode', 'copilot'], sub: 'Anywhere', best: 'cited', score: 50, bestPosition: 1,
        latest: { chatgpt: { state: 'absent', checkedAt: at(1), position: null, error: null, citedUrl: null }, gemini: { state: 'cited', checkedAt: at(1), position: 1, error: null, citedUrl: '/faq' },
          'ai-mode': { state: 'cited', checkedAt: at(1), position: 7, error: null, citedUrl: '/faq' }, copilot: { state: 'absent', checkedAt: at(1), position: null, error: null, citedUrl: null } },
        trend: [{ day: '2026-10-20', cited: 2, named: 3, of: 4 }], instead: ['rival.example'],
        competitors: [{ domain: 'rival.example', named: true, cited: false }] }),
      prompt('pk9i0j1k2l', 'Video production cost per minute', { active: false, engines: ['chatgpt'] }),
      prompt('pm1n2o3p4q', 'Best video production company in Columbus', { topic: 'Video', lastCheckedAt: at(1), sub: 'Columbus', best: 'absent', score: 0, bestPosition: null,
        latest: { chatgpt: { state: 'absent', checkedAt: at(1), position: null, error: null, tone: null, citedUrl: null }, gemini: { state: 'absent', checkedAt: at(1), position: null, error: null, tone: null, citedUrl: null },
          'ai-mode': { state: 'absent', checkedAt: at(1), position: null, error: null, tone: null, citedUrl: null } },
        instead: ['rival.test'], competitors: [{ domain: 'rival.test', named: true, cited: true }] })
    ],
    center: { cited: 2, of: 3 },
    topics: [{ topic: 'Video', score: 38, prompts: 2, cited: 1, named: 0, absent: 1, none: 0 }, { topic: '', score: 50, prompts: 1, cited: 1, named: 0, absent: 0, none: 0 }],
    weeks: [{ week: '2026-10-12', engine: 'all', of: 6, cited: 2, named: 3 }, { week: '2026-10-12', engine: 'chatgpt', of: 2, cited: 1, named: 1 },
      { week: '2026-10-19', engine: 'all', of: 8, cited: 3, named: 5 }, { week: '2026-10-19', engine: 'chatgpt', of: 3, cited: 1, named: 2 }],
    losing: [{ promptId: 'pm1n2o3p4q', winners: [{ domain: 'rival.test', url: 'https://rival.test/page', engines: ['chatgpt', 'gemini'] }], volume: 5400, dismissed: false }],
    wins: { pm1n2o3p4q: { winnerUrl: 'https://rival.test/page', gaps: ['FAQ answers the question', 'Comparison table'], action: 'Answer the question in the FAQ', target: '/faq', at: at(1), cost: 0.00215 } },
    competitors: [['rival.example', 5, 2], ['directory.example', 2, 1], ['a-very-long-competitor-domain-name-for-wrapping.example', 1, 1]]
  });
}

// A whole answer as an engine gives it (markdown, line breaks), and the excerpt the server keeps from it.
const ANSWER = '# Corporate film studios\n\nHere are some studios worth a look.\n\n1. **Sample Co** makes clear corporate films. [See their work](https://sample.test/work)\n2. **Rival Co** is known for launch videos.\n\n'
  + 'Sample Co is known for clear corporate films with a calm, steady style and quick turnarounds. '.repeat(7) + 'The last line of the answer.';
const EXCERPT = ANSWER.replace(/\s+/g, ' ').trim().slice(0, 600);
const OLD_CUT = 'An answer checked before the whole answer was kept. '.repeat(14).trim().slice(0, 600);

export function detailOf(id) {
  const p = liveAnswer().prompts.find(x => x.id === id) || liveAnswer().prompts[0];
  const src = (d, t) => ({ domain: d, url: `https://${d}/page`, title: t });
  const run = (engine, days, o) => ({ id: String(engine.length * 100 + days), engine, checkedAt: at(days), ok: true, error: null, cited: false, named: false, position: null,
    sources: [src('rival.example', 'Ten studios compared'), src('sample.test', 'Our corporate video work')], brands: ['Rival Co'], excerpt: 'Here are some studios worth a look. Sample Co is known for clear corporate films.', cost: 0.0056, attempts: 1, state: 'absent', tone: null, competitors: [], ...o });
  return { ok: true, prompt: { ...p, latest: undefined, trend: undefined, instead: undefined }, runs: [
    run('chatgpt', 1, { cited: true, named: true, position: 2, state: 'cited', tone: 'positive', competitors: [{ domain: 'rival.example', named: true, cited: true }], excerpt: EXCERPT, answer: ANSWER }),
    run('gemini', 1, { named: true, state: 'named', sources: [src('rival.example', 'Ten studios compared')], cost: 0.0048, tone: 'neutral', competitors: [{ domain: 'rival.example', named: false, cited: true }], excerpt: OLD_CUT, answer: null }),
    { ...run('ai-mode', 1, {}), ok: false, error: 'Google AI Mode answered with an error (503).', state: 'none', sources: [], brands: [], excerpt: '', cited: null, named: null, cost: 0, attempts: 3 },
    run('chatgpt', 8, { state: 'absent' })
  ] };
}

export function promptShapes() {
  return [
    ['off', base({ configured: false, trackedCompetitors: 0, prompts: [prompt('pa1b2c3d4e', 'Best wedding videographer in town'), prompt('pf5g6h7i8j', 'How much does a promo video cost')] })],
    ['fresh', base({ prompts: [prompt('pa1b2c3d4e', 'Best wedding videographer in town')] })],
    ['live', liveAnswer()],
    ['placed', placedAnswer()],
    ['capped', { ...liveAnswer(), spend: { month: 5.01, cap: 5, capped: true } }],
    ['failing', base({ settings: settings({ brands: [], domainFrom: 'host' }), prompts: [prompt('pa1b2c3d4e', 'Best wedding videographer in town', { lastCheckedAt: at(2),
      latest: { chatgpt: { state: 'none', checkedAt: at(2), position: null, error: 'The Monid wallet is empty. Add funds at app.monid.ai.' } } })] })],
    ['empty', base()]
  ];
}

/** The same kind of answer as the server keeps it formatted (answerMd): headings, a list in a list, numbered businesses
 *  with details between them, a wide table, a quote and citations written as the sources' titles (detailOf's). */
export function answerMarkdown() {
  return `**Sample Co** is the first studio I would call for a corporate film, then get a second quote from **Rival Co**. [Ten studios compared](https://rival.example/page)

## Studios worth a call

1. **Sample Co**

Clear corporate films with a calm, steady style. [Our corporate video work](https://sample.test/page)[Ten studios compared](https://rival.example/page)

- Phone: [555-0100](tel:5550100)
- Known for:
    - Quick turnarounds
    - A fixed price, agreed first

2. **Rival Co**

Launch videos with a larger crew. See [their reel (2026)](https://rival.example/reel_(2026)).

### What it is likely to cost

| Type of film | Typical price | What it includes |
| --- | --- | --- |
| **Interview** | $1,500 to $3,000 | One day of filming, one finished film, captions |
| **Launch film** | $6,000 to $12,000 | Two days of filming, a script, music and three cuts |
| **Training series** | $9,000 to $20,000 | Four to six films with one shared look |

> **Before you call:** write down where the film will be shown. It decides the length and the price.

* * *

## What to ask

1. Who will be on set?
2. How many rounds of changes are included?
3. Who owns the raw footage?
`;
}

/** liveAnswer() from a server that reads who each answer recommends: place (1 based), placeOf (how many it recommends,
 *  null when not read yet) and cited on each latest check, and summary.recommended. Scores use the same points. */
export function placedAnswer() {
  const a = liveAnswer(), [video, launch, , columbus] = a.prompts;
  const put = (p, engine, place, placeOf, cited, over = {}) => { p.latest[engine] = { ...p.latest[engine], ...over, place, placeOf, cited }; };
  put(video, 'chatgpt', 1, 3, true); put(video, 'gemini', 2, 4, false); put(video, 'ai-mode', null, null, null);
  put(launch, 'chatgpt', null, 3, false); put(launch, 'gemini', null, 0, true); put(launch, 'ai-mode', 10, 10, true); put(launch, 'copilot', null, null, false);
  put(columbus, 'chatgpt', null, 3, false); put(columbus, 'gemini', null, 3, false); put(columbus, 'ai-mode', null, null, false, { state: 'named' });
  Object.assign(video, { score: 88 }); Object.assign(launch, { score: 50 }); Object.assign(columbus, { score: 17, best: 'named' });
  return { ...a, summary: { ...a.summary, recommended: { first: 1, of: 6, firstShare: 16.7 } },
    topics: [{ topic: 'Video', score: 45, prompts: 2, cited: 1, named: 1, absent: 0, none: 0 }, { topic: '', score: 50, prompts: 1, cited: 1, named: 0, absent: 0, none: 0 }] };
}

/** detailOf() from the same server: place and picks on every run, answerMd on each engine's newest one. A null pick is a
 *  business the engine did not name, [] recommends nobody, and picks null has not been read. */
export function placedDetail(id) {
  const d = detailOf(id), [first, second, failed, older] = d.runs;
  return { ...d, runs: [
    { ...first, answerMd: answerMarkdown(), place: 1, picks: ['Sample Co', null, 'Rival Co'] },
    { ...second, answerMd: null, place: 2, picks: ['Rival Co', 'Sample Co', 'Gamma Studio', 'Delta Films'] },
    { ...failed, answerMd: null, place: null, picks: null },
    { ...older, answerMd: null, place: null, picks: [] },
    { ...older, id: '715', checkedAt: at(15), state: 'named', named: true, answerMd: null, place: null, picks: null }
  ] };
}
