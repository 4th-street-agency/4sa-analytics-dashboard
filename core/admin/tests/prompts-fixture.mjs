// /admin/api/prompts answers for the tests, in the shape core/server/prompts.ts sends. Neutral names only.
// promptShapes() returns [[name, answer]]:
//   off      MONID_API_KEY is not set: no checks, two prompts written ahead
//   fresh    the key is set, prompts added, nothing checked yet
//   live     checks on every engine: cited, named, not found and a failed call, with history and competitors
//   capped   the month's cap is reached
//   failing  every call failed, so there is no share to show
//   empty    the key is set and there are no prompts
// Each prompt also carries competitors ([{ domain, named, cited }], from answers.ts) and each latest check a tone
// (null is Not checked). trackedCompetitors is how many competitors the team tracks; 0 reads "None added".
const ENGINES = [
  { id: 'chatgpt', label: 'ChatGPT', price: 0.0056, default: true },
  { id: 'perplexity', label: 'Perplexity', price: 0.0048, default: true },
  { id: 'ai-mode', label: 'Google AI Mode', price: 0.00015, default: true },
  { id: 'ai-overview', label: 'Google AI Overviews', price: 0.00015, default: false },
  { id: 'copilot', label: 'Copilot', price: 0.008, default: false }
];
const settings = (over = {}) => ({ domain: 'sample.test', domainFrom: 'site', brands: ['Sample Co'], country: 'US', cadence: 'weekly', ...over });
const at = days => new Date(Date.UTC(2026, 9, 21, 15) - days * 86400000).toISOString();
const prompt = (id, text, over = {}) => ({ id, text, topic: '', engines: ['chatgpt', 'perplexity', 'ai-mode'], active: true, createdBy: 'owner@sample.test', createdAt: at(30),
  latest: {}, lastCheckedAt: null, trend: [], instead: [], competitors: [], ...over });
const summaryOf = (o = {}) => ({ checks: 0, cited: 0, citedShare: null, namedChecks: 0, named: 0, namedShare: null, prevChecks: 0, prevCitedShare: null, lastCheckedAt: null, ...o });
const base = (over = {}) => ({ ok: true, configured: true, settings: settings(), engines: ENGINES, spend: { month: 0, cap: 5, capped: false }, summary: summaryOf(), prompts: [], trackedCompetitors: 2, competitors: [], maxPrompts: 50, ...over });

export function liveAnswer() {
  return base({
    spend: { month: 0.42, cap: 5, capped: false },
    summary: summaryOf({ checks: 8, cited: 3, citedShare: 37.5, namedChecks: 8, named: 5, namedShare: 62.5, prevChecks: 8, prevCitedShare: 25, lastCheckedAt: at(1) }),
    prompts: [
      prompt('pk1a2b3c4d', 'Who makes the best corporate videos near me', { topic: 'Video', lastCheckedAt: at(1),
        latest: { chatgpt: { state: 'cited', checkedAt: at(1), position: 2, error: null, tone: 'positive' }, perplexity: { state: 'named', checkedAt: at(1), position: null, error: null, tone: null },
          'ai-mode': { state: 'none', checkedAt: at(1), position: null, error: 'Google AI Mode answered with an error (503).', tone: null } },
        competitors: [{ domain: 'rival.example', named: true, cited: true }, { domain: 'a-very-long-competitor-domain-name-for-wrapping.example', named: false, cited: true }],
        trend: [{ day: '2026-10-06', cited: 0, named: 1, of: 2 }, { day: '2026-10-13', cited: 1, named: 1, of: 2 }, { day: '2026-10-20', cited: 1, named: 2, of: 2 }],
        instead: ['rival.example', 'directory.example', 'a-very-long-competitor-domain-name-for-wrapping.example'] }),
      prompt('pk5e6f7g8h', 'Which agency should a small business hire for a launch video with a tight budget and a short timeline', { lastCheckedAt: at(1),
        engines: ['chatgpt', 'perplexity', 'ai-mode', 'copilot'],
        latest: { chatgpt: { state: 'absent', checkedAt: at(1), position: null, error: null }, perplexity: { state: 'cited', checkedAt: at(1), position: 1, error: null },
          'ai-mode': { state: 'cited', checkedAt: at(1), position: 7, error: null }, copilot: { state: 'absent', checkedAt: at(1), position: null, error: null } },
        trend: [{ day: '2026-10-20', cited: 2, named: 3, of: 4 }], instead: ['rival.example'],
        competitors: [{ domain: 'rival.example', named: true, cited: false }] }),
      prompt('pk9i0j1k2l', 'Video production cost per minute', { active: false, engines: ['chatgpt'] })
    ],
    competitors: [['rival.example', 5, 2], ['directory.example', 2, 1], ['a-very-long-competitor-domain-name-for-wrapping.example', 1, 1]]
  });
}

export function detailOf(id) {
  const p = liveAnswer().prompts.find(x => x.id === id) || liveAnswer().prompts[0];
  const src = (d, t) => ({ domain: d, url: `https://${d}/page`, title: t });
  const run = (engine, days, o) => ({ id: String(engine.length * 100 + days), engine, checkedAt: at(days), ok: true, error: null, cited: false, named: false, position: null,
    sources: [src('rival.example', 'Ten studios compared'), src('sample.test', 'Our corporate video work')], brands: ['Rival Co'], excerpt: 'Here are some studios worth a look. Sample Co is known for clear corporate films.', cost: 0.0056, attempts: 1, state: 'absent', tone: null, competitors: [], ...o });
  return { ok: true, prompt: { ...p, latest: undefined, trend: undefined, instead: undefined }, runs: [
    run('chatgpt', 1, { cited: true, named: true, position: 2, state: 'cited', tone: 'positive', competitors: [{ domain: 'rival.example', named: true, cited: true }] }),
    run('perplexity', 1, { named: true, state: 'named', sources: [src('rival.example', 'Ten studios compared')], cost: 0.0048, tone: 'neutral', competitors: [{ domain: 'rival.example', named: false, cited: true }] }),
    { ...run('ai-mode', 1, {}), ok: false, error: 'Google AI Mode answered with an error (503).', state: 'none', sources: [], brands: [], excerpt: '', cited: null, named: null, cost: 0, attempts: 3 },
    run('chatgpt', 8, { state: 'absent' })
  ] };
}

export function promptShapes() {
  return [
    ['off', base({ configured: false, trackedCompetitors: 0, prompts: [prompt('pa1b2c3d4e', 'Best wedding videographer in town'), prompt('pf5g6h7i8j', 'How much does a promo video cost')] })],
    ['fresh', base({ prompts: [prompt('pa1b2c3d4e', 'Best wedding videographer in town')] })],
    ['live', liveAnswer()],
    ['capped', { ...liveAnswer(), spend: { month: 5.01, cap: 5, capped: true } }],
    ['failing', base({ settings: settings({ brands: [], domainFrom: 'host' }), prompts: [prompt('pa1b2c3d4e', 'Best wedding videographer in town', { lastCheckedAt: at(2),
      latest: { chatgpt: { state: 'none', checkedAt: at(2), position: null, error: 'The Monid wallet is empty. Add funds at app.monid.ai.' } } })] })],
    ['empty', base()]
  ];
}
