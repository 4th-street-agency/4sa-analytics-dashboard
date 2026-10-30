// Workstream 2: content/suggestions and content/calendar answers (core/server/gaps.ts), for smoke.mjs and the browser
// check (checks/suggestions.mjs builds its mock API from the same gaps). Neutral names only.

const addDays = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const stamp = (day, h = 15) => `${day}T${String(h).padStart(2, '0')}:00:00.000Z`;

/** A board's worth of suggestions, dated around today (YYYY-MM-DD). */
export function sampleGaps(today) {
  const g = (id, o) => ({ id, kind: 'manual', title: '', summary: '', evidence: {}, priority: 'p2', status: 'suggested', path: null, targetDate: null,
    notionPageId: null, notionUrl: null, publishedUrl: null, publishedAt: null, measureAfter: null, measuredAt: null, verdict: null, impact: null,
    hasBrief: false, createdBy: 'detector', createdAt: stamp(addDays(today, -6)), updatedAt: stamp(addDays(today, -6)), ...o });
  return [
    g(1, { kind: 'ranking-drop', title: '"widget repair cost" fell 4.2 places in Google', path: '/pricing',
      summary: 'Its average position went from 5.1 to 9.3 week over week, on 1,240 impressions this week.',
      evidence: { query: 'widget repair cost', page: 'https://www.example.com/pricing', priorPosition: 5.1, currentPosition: 9.3, delta: 4.2, impressions: 1240, priorImpressions: 1310, weekEnding: addDays(today, -2), identity: 'ranking-drop:widget repair cost' } }),
    g(2, { kind: 'gsc-hilo', priority: 'p3', title: '"same day widget service" ranks 2.4 but few people click', path: '/services',
      summary: '3,400 impressions and 31 clicks in 28 days, a 0.9% click rate against the site\'s 7.8% at positions 1 to 3. The ranking is there; the title and description are losing the click.',
      evidence: { query: 'same day widget service', page: 'https://www.example.com/services', impressions: 3400, clicks: 31, ctr: 0.0091, baselineCtr: 0.078, position: 2.4, days: 28 } }),
    g(3, { kind: 'citation-loss', status: 'in_progress', targetDate: addDays(today, 5), title: 'No longer cited on ChatGPT for "who repairs widgets near me"',
      summary: 'ChatGPT cited the site for this prompt in the answer before, and its latest answer does not. Both answers came back without an error.',
      evidence: { promptId: 'pexample01', prompt: 'who repairs widgets near me', engine: 'chatgpt', citedAt: stamp(addDays(today, -9)), lostAt: stamp(addDays(today, -2)) } }),
    g(4, { kind: 'keyword-target', priority: 'p3', title: 'Write a page for "widget maintenance checklist"', summary: 'About 880 searches a month, difficulty 23 of 100. No page on the site ranks for it yet.',
      evidence: { keyword: 'widget maintenance checklist', query: 'widget maintenance checklist', volume: 880, difficulty: 23 } }),
    g(5, { status: 'in_progress', priority: 'p1', title: 'A page comparing repair and replacement', path: '/repair-or-replace', targetDate: addDays(today, -3),
      notionPageId: '0a1b2c3d-0000-4000-8000-00000000abcd', notionUrl: 'https://www.notion.so/0a1b2c3d000040008000000000000abcd', createdBy: 'owner@example.com', summary: 'Buyers ask this on every call.' }),
    g(6, { kind: 'site-issue', status: 'published', title: 'Fix the broken page on /old-offer', path: '/old-offer', publishedAt: stamp(addDays(today, -4)), measureAfter: stamp(addDays(today, 17)),
      summary: 'Site health found a high severity broken page on this page.', evidence: { issue: 'broken-page', url: 'https://www.example.com/old-offer' } }),
    g(7, { status: 'published', title: 'A guide to widget sizes', path: '/guides/widget-sizes', publishedAt: stamp(addDays(today, -40)), measureAfter: stamp(addDays(today, -19)),
      measuredAt: stamp(addDays(today, -18)), verdict: 'improved', impact: { note: 'Clicks up 24% (82 to 102).' }, createdBy: 'owner@example.com' }),
    g(8, { status: 'dismissed', priority: 'p3', title: 'An idea that was dropped', createdBy: 'owner@example.com' })
  ];
}

/** GET content/suggestions?id=&brief=1: a brief in the seven sections, as the server builds it. */
export function briefAnswer(g) {
  const slug = String(g.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || `suggestion-${g.id}`;
  const markdown = [`# Brief: ${g.title}`, 'For the agent building this page: follow this site repo\'s AGENTS.md and CLAUDE.md and its brand voice, and use no em dashes or en dashes. Do not invent facts.',
    `## 1. Goal\n\n${g.summary || g.title}`, '## 2. Who ranks or is cited now\n\nNot known yet.', '## 3. What the answers and results say\n\nNot known yet.', '## 4. Brands named\n\nNot known yet.',
    `## 5. The page to build\n\n- Path: ${g.path || 'Not known yet.'}\n- Working title: ${g.title}`, '## 6. Facts to use\n\nNot known yet. The team fills this in.', '## 7. Done means\n\n- The page is live.\n- It is linked from at least one existing page on the site.'].join('\n\n') + '\n';
  return { ok: true, markdown, filename: `brief-${slug}.md` };
}

const countsOf = gaps => {
  const c = { suggested: 0, in_progress: 0, published: 0, dismissed: 0 };
  for (const g of gaps) c[g.status]++;
  return c;
};

/** GET content/suggestions for these gaps. */
export function listAnswer(gaps, today, notion = { configured: false, databaseId: null, database: null, error: null }) {
  return { ok: true, gaps: gaps.filter(g => g.status !== 'dismissed'), dismissed: gaps.filter(g => g.status === 'dismissed'), counts: countsOf(gaps), today, notion };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const shift = (ym, by) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + by, 1)).toISOString().slice(0, 7);

/** GET content/calendar?month= for these gaps, as the server builds it (publish day in UTC here; the server uses the site's zone). */
export function calendarAnswer(gaps, today, month) {
  const ym = month || today.slice(0, 7);
  const count = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const days = Array.from({ length: count }, (_, i) => ({ day: `${ym}-${String(i + 1).padStart(2, '0')}`, gaps: [] }));
  for (const g of gaps) {
    if (g.status === 'dismissed') continue;
    const published = g.status === 'published' && g.publishedAt;
    const on = published ? g.publishedAt.slice(0, 10) : g.targetDate;
    const d = on && days.find(x => x.day === on);
    if (d) d.gaps.push({ ...g, onDay: on, dateKind: published ? 'published' : 'target', overdue: !published && on < today });
  }
  const unscheduled = gaps.filter(g => (g.status === 'suggested' || g.status === 'in_progress') && !g.targetDate);
  return { ok: true, month: ym, label: `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`, prev: shift(ym, -1), next: shift(ym, 1), today, days, unscheduled };
}

export function shapes() {
  const today = '2026-10-21', gaps = sampleGaps(today);
  const page = (name, p, x, err = 0) => [name, { group: 'content', page: p, x, err }];
  const notionOn = { configured: true, databaseId: 'db1', database: 'Content calendar', error: null };
  const notionBad = { configured: true, databaseId: 'db1', database: 'Content calendar', error: 'The Notion integration cannot see that database. In Notion, open the database, choose Connections, and add the integration.' };
  return [
    page('suggestions: a full board', 'suggestions', listAnswer(gaps, today, notionOn)),
    page('suggestions: a brand new site', 'suggestions', listAnswer([], today)),
    page('suggestions: Notion set but failing', 'suggestions', listAnswer(gaps.slice(0, 3), today, notionBad)),
    page('suggestions: Notion set, no database picked', 'suggestions', listAnswer(gaps.slice(0, 2), today, { configured: true, databaseId: null, database: null, error: null })),
    page('suggestions: before the migration', 'suggestions', { ok: false, status: 503, message: 'Suggestions need the database migration. Run it (INSTALL.md step 3), then reload.' }),
    page('suggestions: a failed read', 'suggestions', null, 500),
    page('suggestions: a failed read before the migration', 'suggestions', null, 503),
    page('calendar: this month', 'calendar', calendarAnswer(gaps, today, '2026-10')),
    page('calendar: an empty month', 'calendar', calendarAnswer([], today, '2026-12')),
    page('calendar: before the migration', 'calendar', { ok: false, status: 503, message: 'Suggestions need the database migration. Run it (INSTALL.md step 3), then reload.' }),
    page('calendar: a failed read', 'calendar', null, 502)
  ];
}
