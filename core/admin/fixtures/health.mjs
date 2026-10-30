// Workstream 4: what /admin/api/content/health and /admin/api/ai/audit answer, as the pages receive it in ctx.x.
// Used by smoke.mjs (shapes) and by checks/health.mjs (the mock API). Neutral names only.
const T = '2026-10-21T17:00:00.000Z';
const HOSTILE = '<script>alert("title")</script> A title that a crawl brought back with markup in it and more words after';

const issue = (kind, label, url, severity, impressions, detail = {}) => ({ kind, label, url, severity, impressions, detail: { impressions, ...detail }, firstSeen: T, lastSeen: T, resolvedAt: null });
const speed = (performance, lcpMs, tbtMs, error = null) => ({ performance, lcpMs, cls: performance == null ? null : 0.04, tbtMs, takenAt: T, error });

export function healthFull() {
  return {
    ok: true, configured: true, running: false, crawling: false, more: false, lastCrawlAt: T, lastRunAt: T, pagesCrawled: 42,
    note: 'Checked 42 pages: 6 findings, 2 resolved. PageSpeed 3 of 3 pages measured.', error: null,
    counts: { open: 6, high: 2, medium: 2, low: 2 },
    issues: [
      issue('noindex-with-traffic', 'Hidden from search (noindex)', 'https://sample.test/services', 'high', 1240, { robots: 'noindex' }),
      issue('broken-page', 'Broken page', 'https://sample.test/old-offer', 'high', 88, { statusCode: 404 }),
      issue('duplicate-title', 'Same title as another page', 'https://sample.test/about', 'medium', null, { title: 'Sample Co', sharedWith: ['https://sample.test/'] }),
      issue('missing-meta-description', 'No meta description', 'https://sample.test/work', 'medium', 40),
      issue('long-title', 'Title too long', 'https://sample.test/blog/' + 'a-very-long-path-segment-'.repeat(8), 'low', 0, { title: HOSTILE, length: HOSTILE.length }),
      issue('missing-alt-text', 'Images without alt text', 'https://sample.test/gallery', 'low', 0, { images: 12, missingAlt: 5 })
    ],
    resolved: 2,
    fixed: [{ ...issue('missing-title', 'No title', 'https://sample.test/contact', 'low', 0), resolvedAt: T }],
    pagespeed: [
      { url: 'https://sample.test/', mobile: speed(62, 3120, 210), desktop: speed(91, 1100, 40) },
      { url: 'https://sample.test/services', mobile: speed(null, null, null, 'PageSpeed is limiting requests without a key (429). Add PAGESPEED_API_KEY to raise the quota.'), desktop: speed(88, 1300, 60) }
    ],
    mobilePerformance: 62
  };
}

export const healthEmpty = () => ({ ok: true, configured: true, running: false, crawling: false, more: false, lastCrawlAt: null, lastRunAt: null, pagesCrawled: null, note: null, error: null,
  counts: { open: 0, high: 0, medium: 0, low: 0 }, issues: [], resolved: 0, fixed: [], pagespeed: [], mobilePerformance: null });

// ---------- The AI audit ----------
const pillar = (id, label, weight, score) => ({ id, label, weight, score });
export function auditList(over = {}) {
  return {
    ok: true, configured: { firecrawl: true, monid: true }, site: { domain: 'sample.test' },
    competitors: [{ domain: 'rival.example', name: 'Rival Studio' }], prompts: 4, engines: ['ChatGPT', 'Perplexity', 'Google AI Mode'], spend: { month: 0.42, cap: 5 },
    audits: [
      { id: 7, domain: 'sample.test', kind: 'site', label: 'This site', status: 'done', step: 'Done', progress: 100, score: 71, grade: 'C', createdAt: T, createdBy: 'owner@sample.test', finishedAt: T, error: null, cost: 0.06 },
      { id: 6, domain: 'rival.example', kind: 'competitor', label: 'Rival Studio', status: 'running', step: 'Reading pages, 12 of 30', progress: 31, score: null, grade: null, createdAt: T, createdBy: 'owner@sample.test', finishedAt: null, error: null, cost: 0 },
      { id: 5, domain: 'elsewhere.example', kind: 'other', label: 'Other site', status: 'failed', step: 'Stopped', progress: 40, score: null, grade: null, createdAt: T, createdBy: 'owner@sample.test', finishedAt: T, error: 'Nothing could be measured. The site may be unreachable, or blocking automated requests.', cost: 0 }
    ],
    ...over
  };
}
const tr = (prompt, engine, label, ok, o = {}) => ({ prompt, engine, label, ok, error: ok ? null : 'Perplexity answered with an error (503).', mentioned: ok ? !!o.named : null,
  citedDomains: o.domains || [], citedOwnSite: !!o.cited, mentionContext: null, excerpt: ok ? (o.text || 'An answer.') : '', excerptTruncated: false,
  sources: (o.domains || []).map(d => ({ domain: d, url: `https://${d}/`, title: `About ${d}` })), costMicro: ok ? 5600 : 0 });
export function auditDone(id = 7) {
  const prompts = [
    tr('which studio is best for sample videos', 'chatgpt', 'ChatGPT', true, { named: true, cited: true, domains: ['sample.test', 'rival.example'], text: 'Sample Co is a good choice. <script>alert("answer")</script> More text follows here.' }),
    tr('which studio is best for sample videos', 'perplexity', 'Perplexity', false),
    tr('which studio is best for sample videos', 'ai-mode', 'Google AI Mode', true, { domains: ['rival.example'], text: 'Try rival studios in town.' })
  ];
  return {
    id, domain: 'sample.test', kind: 'site', label: 'This site', status: 'done', step: 'Done', progress: 100, score: 71, grade: 'C', createdAt: T, createdBy: 'owner@sample.test', finishedAt: T, error: null, cost: 0.06,
    pillarLabels: { renderability: 'Machine readability', structuredData: 'Structured data', answerability: 'Answerability', eeat: 'Trust signals', technical: 'Technical' },
    report: {
      score: 71, grade: 'C', formulaVersion: 2,
      pillars: [pillar('aiAccess', 'AI crawler access', 18, 92), pillar('aiVisibility', 'AI visibility', 18, 50), pillar('renderability', 'Machine readability', 16, 75), pillar('structuredData', 'Structured data', 13, 47),
        pillar('answerability', 'Answerability', 13, 81), pillar('performance', 'Speed', 12, null), pillar('eeat', 'Trust signals', 5, 58), pillar('technical', 'Technical', 5, 86)],
      headline: [
        { kind: 'renders-without-js', severity: 'high', message: '1 page: This page is effectively empty without JavaScript: about 0% of the content is in the raw HTML. Most AI crawlers do not run JavaScript.', pageCount: 1, pages: [{ url: 'https://sample.test/app', note: 'About 0%.' }], truncated: false },
        { kind: 'freshness', severity: 'medium', message: '3 pages: No published or updated date in the markup. Undated content reads as stale, and models prefer recent sources.', pageCount: 3, pages: [{ url: 'https://sample.test/' }, { url: 'https://sample.test/services' }, { url: 'https://sample.test/' + 'long-path-segment/'.repeat(10) }], truncated: false },
        { kind: 'no-llms-txt', severity: 'low', message: 'No llms.txt. It is an emerging convention for telling AI engines which pages matter most, and almost no competitor has one yet.', pageCount: 0, pages: [], truncated: false }
      ],
      signals: { robots: { found: true, url: 'https://sample.test/robots.txt', blocked: [], allowed: ['GPTBot'] }, llmsTxt: { found: false, url: 'https://sample.test/llms.txt', bytes: 0 }, sitemap: { found: true, url: 'https://sample.test/sitemap.xml', urlCount: 3 }, score: 92, grade: 'A', findings: [] },
      ai: { ran: true, skipped: null, prompts, engines: ['ChatGPT', 'Perplexity', 'Google AI Mode'],
        byEngine: [{ engine: 'chatgpt', label: 'ChatGPT', answered: 1, failed: 0, mentionRate: 1, citationRate: 1 }, { engine: 'perplexity', label: 'Perplexity', answered: 0, failed: 1, mentionRate: 0, citationRate: 0 }, { engine: 'ai-mode', label: 'Google AI Mode', answered: 1, failed: 0, mentionRate: 0, citationRate: 0 }],
        answered: 2, failed: 1, mentionRate: 0.5, citationRate: 0.5, topCompetitors: [{ domain: 'rival.example', times: 2 }], score: 50, grade: 'F', capped: { ran: 3, planned: 6 },
        findings: [{ kind: 'ai-check-capped', severity: 'low', message: 'The monthly Monid cap (ANALYTICS_MONID_MONTHLY_CAP) stopped the AI check after 3 of 6 planned calls. Rates cover only the calls that ran.' },
          { kind: 'partial-ai-check', severity: 'low', message: '1 of 3 calls failed and were left out of the rates.' }] },
      pagesGraded: 3, pagesFailed: 1, discovered: 4, speedMeasured: 0,
      notes: ['1 of 4 pages could not be read and are not graded.'], costMicro: 60000
    },
    pages: [
      { url: 'https://sample.test/app', title: '<script>alert("page")</script> The app', status: 200, score: 52, grade: 'F', scores: { renderability: 50, structuredData: 0, answerability: 70, eeat: 40, technical: 80 }, words: 120, js: false, speed: null },
      { url: 'https://sample.test/services', title: 'Sample services and pricing', status: 200, score: 84, grade: 'B', scores: { renderability: 100, structuredData: 70, answerability: 84, eeat: 62, technical: 88 }, words: 368, js: true, speed: 50 },
      { url: 'https://sample.test/' + 'long-path-segment/'.repeat(10), title: '', status: 200, score: 77, grade: 'C', scores: { renderability: 100, structuredData: 0, answerability: 80, eeat: 50, technical: 90 }, words: 400, js: true, speed: null }
    ]
  };
}
export const auditRunning = (id = 7, progress = 40, step = 'Reading pages, 12 of 30') => ({ ...auditDone(id), status: 'running', step, progress, score: null, grade: null, finishedAt: null, report: null, pages: [] });

export function shapes() {
  const g = { group: 'content', page: 'health' }, a = { group: 'ai', page: 'audit' };
  return [
    ['health: not configured', { ...g, x: { ...healthEmpty(), configured: false } }],
    ['health: configured, not checked yet', { ...g, x: healthEmpty() }],
    ['health: a full answer, with a hostile title and a failed PageSpeed call', { ...g, x: healthFull() }],
    ['health: the last check failed', { ...g, x: { ...healthFull(), error: 'Firecrawl refused the key (401). Check FIRECRAWL_API_KEY.' } }],
    ['health: checking now', { ...g, x: { ...healthEmpty(), running: true, crawling: true, more: true, note: 'Crawl crawl-1abc started. 3 of 40 pages read so far.' } }],
    ['health: nothing open', { ...g, x: { ...healthEmpty(), lastCrawlAt: T, pagesCrawled: 12 } }],
    ['health: a failed read', { ...g, x: null, err: 500 }],
    ['health: before the migration', { ...g, x: null, err: 503 }],
    ['health: the server says why it is not ready', { ...g, x: { ok: false, notReady: true, message: 'Site health needs the database migration. Run it (INSTALL.md step 3), then reload.' } }],
    ['audit: not configured, no audits', { ...a, x: { list: auditList({ configured: { firecrawl: false, monid: false }, audits: [] }), audit: null, id: null } }],
    ['audit: configured, no audits, no prompts, no competitors', { ...a, x: { list: auditList({ audits: [], prompts: 0, competitors: [], configured: { firecrawl: true, monid: false } }), audit: null, id: null } }],
    ['audit: the list with done, running and failed audits', { ...a, x: { list: auditList(), audit: null, id: null } }],
    ['audit: a finished report, with markup in a title and an answer', { ...a, x: { list: auditList(), audit: auditDone(), id: '7' } }],
    ['audit: a report with AI visibility not measured', { ...a, x: { list: auditList(), audit: (() => { const d = auditDone(); d.report.ai = { ...d.report.ai, ran: false, skipped: 'MONID_API_KEY is not set, so AI visibility was not measured.', prompts: [], byEngine: [], answered: 0, failed: 0, mentionRate: null, citationRate: null, topCompetitors: [], score: null, grade: null, capped: null, findings: [] }; return d; })(), id: '7' } }],
    ['audit: running', { ...a, x: { list: auditList(), audit: auditRunning(), id: '7' } }],
    ['audit: queued', { ...a, x: { list: auditList(), audit: { ...auditRunning(), status: 'queued', step: 'Waiting to start', progress: 0 }, id: '7' } }],
    ['audit: stopped', { ...a, x: { list: auditList(), audit: { ...auditRunning(), status: 'failed', step: 'Stopped', error: 'Nothing could be measured. The site may be unreachable, or blocking automated requests.' }, id: '7' } }],
    ['audit: an audit that no longer exists', { ...a, x: { list: auditList(), audit: { missing: 404 }, id: '99' } }],
    ['audit: a failed read', { ...a, x: null, err: 500 }],
    ['audit: before the migration', { ...a, x: null, err: 503 }],
    ['audit: the server says why it is not ready', { ...a, x: { ok: false, notReady: true, message: 'Not built yet.' } }]
  ];
}
