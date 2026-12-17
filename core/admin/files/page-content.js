/* Content: the summary page of the Content group (Search Dashboard rollup). Reads GET /admin/api/content/summary
   (core/server/score.ts) as ctx.x, through the load function given to Proto.addPages:
     the visibility score with its history chart and its parts (search, AI answers, engagement),
     open suggestions with the top three, what was published and what it did,
     and one card per area linking to its page. An area whose key is not set is a locked card that names the setting.
   A brand new site shows every card with what is missing and no broken value. The other Content pages are added to the
   same group by page-content-search.js, page-content-keywords.js, page-content-health.js and page-content-suggestions.js. */
(function () {
  // Local styles. Only proto.css tokens, scoped under .pg-cs.
  const STYLE = `<style>
    .pg-cs { display: flex; flex-direction: column; gap: 12px; }
    .pg-cs-parts, .pg-cs-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
    .pg-cs-parts li, .pg-cs-items li { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 12px; padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-cs-parts li:first-child, .pg-cs-items li:first-child { border-top: 0; padding-top: 2px; }
    .pg-cs-parts b, .pg-cs-items b { font-weight: 600; color: var(--ink); font-size: 13.5px; line-height: 1.4; overflow-wrap: anywhere; min-width: 0; flex: 1 1 200px; }
    .pg-cs-parts .v { font-variant-numeric: tabular-nums; font-weight: 650; color: var(--ink); font-size: 13.5px; }
    .pg-cs-items li { position: relative; } .pg-cs-open { all: unset; box-sizing: border-box; cursor: pointer; display: inline-block; min-height: 24px; padding: 2px 0; margin: -2px 0; border-radius: 4px; overflow-wrap: anywhere; }
    .pg-cs-open::after { content: ''; position: absolute; inset: 0; } .pg-cs-items li:hover .pg-cs-open { text-decoration: underline; text-underline-offset: 2px; } .pg-cs-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-cs-sub { flex: 1 0 100%; font-size: 12.5px; color: var(--ink-3); line-height: 1.45; overflow-wrap: anywhere; }
    .pg-cs-area p { margin: 0; font-size: 13.5px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-cs-area p + p { margin-top: 6px; }
    .pg-cs-area .big { font-size: 22px; font-weight: 650; color: var(--ink); font-variant-numeric: tabular-nums; line-height: 1.2; }
    .pg-cs-area code, .pg-cs code { font-size: 12px; overflow-wrap: anywhere; }
    .pg-cs-off p { color: var(--ink-3); }
    .pg-cs-now { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; margin: 0 0 12px; }
    .pg-cs-now .big { font-size: 28px; font-weight: 650; line-height: 1.15; color: var(--ink); font-variant-numeric: tabular-nums; }
    .pg-cs-now .of { font-size: 13px; color: var(--ink-3); }
    .pg-cs-area .btn, .pg-cs-more:focus-visible { border-radius: 6px; }
    .pg-cs-more:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-cs-more { display: inline-block; margin-top: 10px; font-size: 13px; font-weight: 600; color: var(--ink); min-height: 24px; line-height: 24px; }
  </style>`;

  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many || one + 's'}`;
  const tz = () => (globalThis.AdminConfig || {}).timezone;
  const day = ymd => (Proto.fmtDay ? Proto.fmtDay(ymd) : ymd);
  const when = isoStamp => { try { return new Date(isoStamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz() }); } catch (err) { return ''; } };
  const PRIORITY = { p1: ['bad', 'High'], p2: ['warn', 'Medium'], p3: ['neutral', 'Low'] };
  const STATUS = { suggested: 'Suggested', in_progress: 'In progress' };
  const VERDICT = { improved: ['good', 'Improved'], no_change: ['neutral', 'No change'], declined: ['bad', 'Declined'], inconclusive: ['neutral', 'Inconclusive'] };
  const code = (c, names) => names.map(n => `<code>${c.esc(n)}</code>`).join(' and ');

  function failed(c) {
    const body = Proto.loadError('content', '') === 503
      ? c.card({ body: c.locked({ title: 'The Content summary needs a database update', body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) })
      : '<div class="card err"><div class="errmsg"><span>Could not load the Content summary.</span><button type="button" class="btn" data-retry>Retry</button></div></div>';
    return STYLE + `<div class="pg-cs">${body}</div>`;
  }

  // The score history: the latest run of days that all have a score (up to 90), so every bar is a real score. Up to
  // 45 days it is one bar a day; beyond that, one bar a week, the average of its days, the last week ending on the last day.
  function history(byDay) {
    const list = Array.isArray(byDay) ? byDay.filter(r => r && typeof r.day === 'string' && typeof r.score === 'number') : [];
    if (!list.length) return null;
    const run = [list[list.length - 1]];
    for (let i = list.length - 2; i >= 0; i--) {
      const gap = Math.round((Date.parse(run[0].day + 'T12:00:00Z') - Date.parse(list[i].day + 'T12:00:00Z')) / 864e5);
      if (gap !== 1) break;
      run.unshift(list[i]);
    }
    const end = run[run.length - 1].day, scores = run.map(r => r.score);
    if (scores.length <= 45) return { unit: 'day', series: scores, end, days: scores.length };
    const n = Math.ceil(scores.length / 7), sums = Array(n).fill(0), counts = Array(n).fill(0);
    scores.forEach((v, i) => { const k = n - 1 - Math.floor((scores.length - 1 - i) / 7); sums[k] += v; counts[k]++; });
    return { unit: 'week', series: sums.map((s, k) => Math.round(s / counts[k])), end, days: scores.length };
  }

  function scoreDelta(S) {
    if (S.prev28 == null || S.today == null) return null;
    const d = S.today - S.prev28;
    return d > 0 ? ['up', `Up ${fmt(d)} from 28 days before`] : d < 0 ? ['down', `Down ${fmt(-d)} from 28 days before`] : ['flat', 'Same as 28 days before'];
  }
  const pctDelta = (cur, prev) => {
    if (prev == null || !prev) return null;
    const d = Math.round((cur - prev) / prev * 100);
    return d > 0 ? ['up', `Up ${fmt(d)}%`] : d < 0 ? ['down', `Down ${fmt(-d)}%`] : ['flat', 'No change'];
  };

  function partsCard(c, P) {
    P = P || {};
    const pct = v => `${Math.round(Number(v || 0) * 100)}`;
    const w = p => `${Math.round(Number(p.weight || 0) * 100)}% of the score`;
    // A part in points (score.ts) is their average. One stored before that, or by an older server, is the share that cite the site.
    const aiLine = p => (p.basis === 'points' || p.points != null
      ? `The average of the ${plural(p.answers, 'latest answer')} to target prompts. ${plural(p.cited, 'cites', 'cite')} the site. First place or a cited website counts 100, second or third 75, any other mention 50.`
      : `${fmt(p.cited)} of the ${plural(p.answers, 'latest answer')} to target prompts cite the site.`);
    const rows = [
      ['Search', P.search, p => `Ranking strength on ${plural(p.queries, 'query', 'queries')} with impressions, average position ${Number(p.position || 0).toLocaleString('en-US', { maximumFractionDigits: 1 })}.`, 'Not counted: no Search Console data yet.'],
      ['AI answers', P.ai, aiLine, 'Not counted: no target prompt answers yet.'],
      ['Engagement', P.engagement, p => `${fmt(p.engaged)} of ${plural(p.sessions, 'visit')} that day were engaged.`, 'Not counted: no tracked visits that day.']
    ].map(([name, p, line, none]) => p
      ? `<li><b>${name}</b><span class="v">${pct(p.value)} of 100</span><span class="pg-cs-sub">${c.esc(line(p))} ${c.esc(w(p))}.</span></li>`
      : `<li><b>${name}</b><span class="pg-cs-sub">${c.esc(none)}</span></li>`).join('');
    return c.card({ title: 'What makes the score', icon: 'idea', body: `<ul class="pg-cs-parts">${rows}</ul>${c.muted('Search counts for half, AI answers for 35% and engagement for 15%. A part with no data is left out and the others share its weight, so it never counts as 0. The score compares only with this site\'s own past.')}` });
  }

  function scoreCard(c, S) {
    const h = history(S.byDay);
    if (!h) return c.card({ title: 'Visibility score', icon: 'rank', body: c.empty('No score yet. The first one is worked out the day after Search Console, target prompts or the site\'s own tracking has a day of data.') });
    const right = h.unit === 'day' ? `${plural(h.days, 'day')}` : `${plural(h.days, 'day')}, by week`;
    // The number first: today's score and how it moved, then the history.
    const d = scoreDelta(S);
    const now = typeof S.today === 'number' ? `<p class="pg-cs-now"><span class="big">${fmt(S.today)}</span><span class="of">of 100 today</span>${d ? c.delta(d) : ''}</p>` : '';
    // Days before this one were scored on links alone, so a rise there is the new count, not a win. A chart with no such day needs no note.
    const before = /^\d{4}-\d\d-\d\d$/.test(S.aiPointsFrom || '') && S.byDay.some(r => r && typeof r.score === 'number' && r.day < S.aiPointsFrom);
    const from = before ? c.muted(`From ${c.esc(day(S.aiPointsFrom))}, AI answers count recommendations as well as links.`) : '';
    return `<div class="pg-cs-chart">${c.card({ title: `Visibility score ${c.byUnit(h.unit)}`, icon: 'rank', right: c.esc(right), body: now + c.bars({ series: h.series, unit: h.unit, noun: 'point', end: h.end }) + from })}</div>`;
  }

  // A suggestion's title opens that suggestion (page-content-suggestions.js).
  const opens = (c, g) => `<button type="button" class="pg-cs-open" data-cs-open="${c.esc(String(g.id))}" aria-haspopup="dialog">${c.esc(g.title)}</button>`;

  function suggestionsCard(c, G) {
    const top = Array.isArray(G.top) ? G.top : [];
    const body = top.length
      ? `<ul class="pg-cs-items">${top.map(g => {
          const pr = PRIORITY[g.priority] || PRIORITY.p2;
          const sub = [STATUS[g.status] || '', g.targetDate ? `Target ${day(g.targetDate)}` : '', g.path || ''].filter(Boolean).join('. ');
          return `<li><b>${opens(c, g)}</b>${c.pill(pr[0], pr[1])}${sub ? `<span class="pg-cs-sub">${c.esc(sub)}</span>` : ''}</li>`;
        }).join('')}</ul>`
      : c.empty('No open suggestions. The detectors raise them from Search Console, target prompts, site health and keyword targets, and anyone can add one.');
    const n = G.open || 0;
    return c.card({ title: 'Open suggestions', icon: 'idea', right: n ? c.esc(`${fmt(n)} open`) : '', body: body + `<a class="pg-cs-more" href="#/content/suggestions">${n > top.length ? `All ${plural(n, 'open suggestion')}` : 'Suggestions'}</a>` });
  }

  function publishedCard(c, list) {
    list = Array.isArray(list) ? list : [];
    const body = list.length
      ? `<ul class="pg-cs-items">${list.map(g => {
          const v = VERDICT[g.verdict];
          const tag = v ? c.pill(v[0], v[1]) : c.pill('acc', 'Measuring');
          const sub = v ? (g.note || '') : g.measureAfter ? `Published ${when(g.publishedAt)}. Measured after ${when(g.measureAfter)}, against the 28 days before it went live.` : `Published ${when(g.publishedAt)}.`;
          return `<li><b>${opens(c, g)}</b>${tag}${sub ? `<span class="pg-cs-sub">${c.esc(sub)}</span>` : ''}</li>`;
        }).join('')}</ul>`
      : c.empty('Nothing published or measured in the last 28 days. Mark a suggestion published and it is measured 31 days later.');
    return c.card({ title: 'Published and what it did', icon: 'check', right: 'Last 28 days', body: body + '<a class="pg-cs-more" href="#/content/calendar">Calendar</a>' });
  }

  // One card per area. go makes the whole card a link to the area's page; an area that is off says which setting turns it on.
  function area(c, { title, icon, go, off, body }) {
    // Off: the card leads to the one step that turns it on, its row on Settings, Connections.
    if (off) return c.card({ title, icon: 'lock', go: `settings/connections?setup=${off.key}`, link: 'Set up', cls: 'pg-cs-area pg-cs-off', body: `<p>${off.text}</p>` });
    return c.card({ title, icon, go, link: 'Open', cls: 'pg-cs-area', body });
  }
  function areas(c, x) {
    const M = x.modules || {}, G = M.google || {}, S = x.search || {}, H = x.health || {}, K = x.keywords || {}, sg = x.suggestions || {}, counts = sg.counts || {};
    const searchBody = !G.connected ? '<p>Set up. Select Connect Search Console on its page, with a Google user that has access to the property.</p>'
      : !S.to ? '<p>Connected. The first sync backfills 16 months of data with the next daily run, or with Sync now.</p>'
      : `<p class="big">${fmt(S.clicks)}</p><p>${S.clicks === 1 ? 'click' : 'clicks'} from Google search in the 28 days to ${c.esc(day(S.to))}${S.prev != null ? `, against ${fmt(S.prev)} the 28 days before` : ''}.</p>`;
    const kwBody = (K.write || K.improve)
      ? `<p class="big">${fmt(K.write + K.improve)}</p><p>keyword targets: ${fmt(K.write)} to write, ${fmt(K.improve)} to improve.</p>`
      : '<p>No keyword targets yet. Refresh targets on its page; each refresh costs keyword lookups, named first.</p>';
    const hlBody = !H.checkedAt ? '<p>Not checked yet. The first crawl runs with the next weekly run, or with Run now.</p>'
      : `<p class="big">${fmt(H.open)}</p><p>open ${H.open === 1 ? 'issue' : 'issues'}${H.high ? `, ${fmt(H.high)} high severity` : ''}. Checked ${c.esc(when(H.checkedAt))}.</p>`;
    const sgBody = `<p class="big">${fmt(sg.open || 0)}</p><p>open: ${fmt(counts.suggested || 0)} suggested, ${fmt(counts.in_progress || 0)} in progress.</p>${M.notion ? '' : `<p>Push to Notion is off until ${code(c, ['NOTION_TOKEN'])} is set.</p>`}`;
    const cpBody = `<p>Who AI answers cite instead of this site, free from target prompts${M.dataforseo ? ', and each competitor\'s keywords and authority' : ''}.</p>${M.dataforseo ? '' : `<p>Keywords and authority are off until ${code(c, ['MONID_API_KEY'])} is set.</p>`}`;
    const calBody = `<p class="big">${fmt(counts.published || 0)}</p><p>published in all. Target dates and publish days, by month.</p>`;
    const cards = [
      area(c, { title: 'Search Console', icon: 'search', go: 'content/search', body: searchBody,
        off: G.configured ? '' : { key: 'google', text: `Off until ${code(c, ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'])} are set, from the site's own Google OAuth app.` } }),
      area(c, { title: 'Keywords', icon: 'rank', go: 'content/keywords', body: kwBody,
        off: M.dataforseo ? '' : { key: 'monid', text: `Off until ${code(c, ['MONID_API_KEY'])} is set.` } }),
      area(c, { title: 'Competitors', icon: 'users', go: 'content/competitors', body: cpBody,
        off: M.dataforseo || M.monid ? '' : { key: 'monid', text: `Off until ${code(c, ['MONID_API_KEY'])} is set, for AI share, keywords and authority.` } }),
      area(c, { title: 'Site health', icon: 'pulse', go: 'content/health', body: hlBody,
        off: M.firecrawl ? '' : { key: 'monid', text: `Off until ${code(c, ['MONID_API_KEY'])} is set.` } }),
      area(c, { title: 'Suggestions', icon: 'idea', go: 'content/suggestions', body: sgBody }),
      area(c, { title: 'Calendar', icon: 'clock', go: 'content/calendar', body: calBody })
    ];
    return c.row('111', ...cards.slice(0, 3)) + c.row('111', ...cards.slice(3));
  }

  function summaryPage({ c, x }) {
    if (!x || typeof x !== 'object') return failed(c);
    const S = x.score || {}, sg = x.suggestions || {}, M = x.modules || {}, Se = x.search || {}, H = x.health || {}, K = x.keywords || {};
    const searching = !!(M.google && M.google.connected && Se.to);
    const tiles = [
      c.tile({ label: 'Search clicks, 28 days', icon: 'cursor', value: searching ? Se.clicks : 'None yet', delta: searching ? pctDelta(Se.clicks, Se.prev) : null, go: 'content/search' }),
      c.tile({ label: 'Keywords to write', icon: 'idea', value: K.write || 0, go: 'content/keywords' }),
      c.tile({ label: 'Keywords to improve', icon: 'rank', value: K.improve || 0, go: 'content/keywords' }),
      c.tile({ label: 'Open site issues', icon: 'pulse', value: H.checkedAt ? H.open : 'None yet', go: 'content/health' })
    ];
    return STYLE + `<div class="pg-cs">${[
      c.tiles(tiles),
      c.row('21', scoreCard(c, S), partsCard(c, x.parts)),
      c.row('11', suggestionsCard(c, sg), publishedCard(c, x.published28)),
      areas(c, x)
    ].join('')}</div>`;
  }

  Proto.addPages('content', {
    summary: summaryPage,
    hydrate(root) {
      const pg = root.querySelector('.pg-cs');
      if (!pg || pg.dataset.csReady) return;
      pg.dataset.csReady = '1';
      pg.addEventListener('click', e => {
        const b = e.target.closest('[data-cs-open]'); if (!b) return;
        e.stopPropagation();
        // A change made in the sheet redraws the summary when the sheet closes.
        Proto.openSuggestion(b, b.dataset.csOpen, { onClose: changed => { if (changed) { Proto.dropGets('content/summary'); window.dispatchEvent(new HashChangeEvent('hashchange')); } } });
      });
    },
    load: page => (page ? null : Proto.get('content/summary'))
  });
})();
