/* Content, Keyword map: the Search Console queries of the last 28 days as a ring (topic, subtopic, query) and as a
   table grouped by topic. #/content/map is the condensed card and the Queries card; #/content/map?view=canvas is the
   full canvas. Reads GET content/search?view=map (ctx.x):
     { ok, configured, connected, property, from, to, center: { top10, scored },
       topics: [{ topic, score, queries, clicks, impressions, position, prev: { clicks, impressions, position } }],
       queries: [{ id, query, topic, sub, page, clicks, impressions, ctr, position, prev, weeks, bot, score }],
       sources: { path: { google, bing, ai, direct, other } }, checks: { path: { gscClicks, trackedGoogle } },
       removed: [keyword], operators }   left out of everything above; operators is a count
   A query's score and its topic's score come from the server (a rank checker has none). Position is lower is better.
   Remove, Remove topic and Put back write PUT content/keywords, the list Keywords shows too. No outside call is made
   from this page. */
(function () {
  const STYLE = `<style>
.pg-kmap { display: flex; flex-direction: column; gap: 12px; }
.pg-kmap .kw-q { font-weight: 600; color: var(--ink); line-height: 1.35; }
.pg-kmap .kw-open { all: unset; box-sizing: border-box; display: inline-block; min-height: 24px; padding: 3px 0; margin: -3px 0; cursor: pointer; font-weight: 600; color: var(--ink); line-height: 1.35; overflow-wrap: anywhere; }
.pg-kmap .kw-open:hover { text-decoration: underline; text-underline-offset: 2px; }
.pg-kmap .kw-open:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; border-radius: 3px; }
.pg-kmap .kw-tag { display: inline-block; margin-left: 8px; padding: 1px 7px; border-radius: 6px; background: var(--raised); color: var(--ink-2); font-size: 11.5px; font-weight: 550; line-height: 1.5; vertical-align: 1px; white-space: nowrap; }
.pg-kmap .kw-tag.bot { background: var(--warn-soft); color: var(--warn-ink); }
.pg-kmap .kw-path { display: block; width: max-content; max-width: 100%; margin-top: 3px; font-size: 12px; font-weight: 500; color: var(--ink-3); text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pg-kmap .kw-path:hover { color: var(--acc-ink); text-decoration: underline; }
.pg-kmap tr.bot td { color: var(--ink-3); }
.pg-kmap .gt td.pos, .pg-kmap .gt td.src { white-space: normal; }
.pg-kmap .gt th.src { text-align: left; }
.pg-kmap .gt .delta { font-size: 11px; margin-left: 2px; }
.pg-kmap .gt .rm, .pg-kmap .gt tr.grp td.rm { padding-right: 8px; text-align: right; }
.pg-kmap .gt td.rm .btn { min-height: 28px; padding: 5px 8px; white-space: nowrap; }
.pg-kmap .gt tr:not(.grp) td.rm .btn { margin: -5px 0; }
.pg-kmap .gt tr.grp td.rm .btn:hover { background: var(--line); }
.pg-kmap .lab .r { white-space: normal; flex-wrap: wrap; justify-content: flex-end; gap: 4px 0; }
.kw-src { display: inline-flex; align-items: center; flex-wrap: wrap; row-gap: 4px; gap: 8px; }
.kw-sbar { display: inline-flex; width: 84px; height: 8px; border-radius: 4px; overflow: hidden; gap: 2px; background: var(--card); flex: none; }
.kw-sbar i { display: block; height: 100%; min-width: 3px; }
.kw-sbar.none { box-shadow: inset 0 0 0 1px var(--line-2); }
.kw-sg { font-size: 12px; color: var(--ink-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.kw-chk { font-size: 11px; padding: 2px 6px; cursor: help; }
.kw-legend { display: inline-flex; flex-wrap: wrap; gap: 4px 10px; margin-right: 14px; font-size: 11.5px; color: var(--ink-3); font-weight: 500; }
.kw-legend span, .kw-slist li { display: inline-flex; align-items: center; gap: 5px; }
.kw-legend i, .kw-slist i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
.kw-slist { list-style: none; padding: 0; margin: 10px 0 0; display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--ink-3); }
.kw-slist b { color: var(--ink); margin-left: 2px; font-variant-numeric: tabular-nums; }
.kw-s-google { background: var(--accent); } .kw-s-bing { background: oklch(62% 0.09 245); } .kw-s-ai { background: oklch(66% 0.09 185); } .kw-s-direct { background: var(--t7); } .kw-s-other { background: var(--t4); }
.kw-tags { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
.kw-kv { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin: 16px 0 0; }
.kw-kv dt { font-size: 12px; color: var(--ink-3); } .kw-kv dd { margin: 2px 0 0; font-size: 18px; font-weight: 700; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; }
.kw-kv dd .delta { font-size: 11.5px; margin-left: 4px; letter-spacing: 0; }
.kw-page { font-size: 13.5px; color: var(--ink); font-weight: 600; overflow-wrap: anywhere; }
.kw-spark { width: 100%; max-width: 280px; height: auto; display: block; }
.kw-spark path { fill: none; stroke: var(--accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.kw-spark circle { fill: var(--accent); stroke: var(--card); stroke-width: 2; }
.kw-do { display: flex; gap: 6px; align-items: flex-start; font-size: 13px; font-weight: 600; line-height: 1.4; margin: 4px 0 4px; }
.kw-do svg { width: 14px; height: 14px; stroke: var(--acc-ink); fill: none; stroke-width: 2.4; flex: none; margin-top: 2px; }
.mp-det .kw-sbar { width: 160px; height: 10px; }
@container (max-width: 960px) { .pg-kmap .kw-sbar { width: 60px; } .pg-kmap .gt td.qc { min-width: 180px; } }
@container (max-width: 720px) {
  .pg-kmap .gt td.src { grid-column: 1 / -1; grid-row: 2; }
  .pg-kmap .gt tr:not(.grp) td.src::before { display: none; }
  .pg-kmap .gt tr.grp td.gcc.src { grid-column: 1 / -1; }
  .pg-kmap .gt tr:not(.grp) td.rm { grid-column: 3; align-self: end; text-align: right; }
  .pg-kmap .gt tr.grp td.gq { grid-row: 1; padding-right: 112px; }
  .pg-kmap .gt tr.grp .gh { white-space: normal; }
  .pg-kmap .gt tr.grp td.rm { grid-column: 1 / -1; grid-row: 1; justify-self: end; padding: 0; }
  .pg-kmap .kw-legend { display: none; }
}
</style>`;
  const c0 = () => Proto.c;
  const SRC = [['google', 'Google'], ['bing', 'Bing'], ['ai', 'AI'], ['direct', 'Direct'], ['other', 'Other']];
  const BAND = { p1: 'Top 3', p2: '4 to 10', p3: '11 to 20', p4: '21 and beyond', p0: 'No data', bot: 'Likely rank checker' };
  const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 6l6 6-6 6"/></svg>';
  const fin = v => typeof v === 'number' && isFinite(v);
  const n0 = v => fin(v) ? v : 0;
  const pos1 = v => fin(v) ? v.toFixed(1) : 'None';
  const domain = () => { const G = globalThis, cfg = G.AdminConfig || {}; return String(cfg.domain || (G.location && G.location.hostname) || '').replace(/^https?:\/\//, '').replace(/\/.*$/, ''); };
  const siteUrl = page => `https://${domain()}${page && page.startsWith('/') ? page : '/' + (page || '')}`;
  const bandOf = q => q.bot ? 'bot' : !fin(q.position) ? 'p0' : q.position <= 3 ? 'p1' : q.position <= 10 ? 'p2' : q.position <= 20 ? 'p3' : 'p4';
  const topicName = t => t ? t : 'No topic';
  // Other holds the queries under no topic, so it is not one, and there is nothing to remove as a topic.
  const isTopic = t => !!t && t !== 'Other';
  // A path cut in the middle when long, so both ends stay readable; the full path is on hover.
  const midCut = (path, n = 26) => { path = String(path || ''); return path.length <= n ? path : path.slice(0, Math.ceil((n - 1) / 2)) + '…' + path.slice(path.length - Math.floor((n - 1) / 2)); };

  // Page state that lives across redraws: the picked query and the column sort.
  const state = { sel: null, sort: { key: 'score', dir: -1 } };

  const queriesOf = x => (x && Array.isArray(x.queries) ? x.queries : []).filter(q => q && q.id != null);
  function topicsOf(x) {
    const listed = (x && Array.isArray(x.topics) ? x.topics : []).filter(t => t && typeof t.topic === 'string');
    const by = new Map(listed.map(t => [t.topic, t]));
    queriesOf(x).forEach(q => { const t = q.topic || ''; if (!by.has(t)) by.set(t, { topic: t, score: null, queries: 0, clicks: 0, impressions: 0, position: null, prev: {} }); });
    return Proto.maps.byScore([...by.values()], t => fin(t.score) ? t.score : null, (a, b) => a.topic.localeCompare(b.topic));
  }
  const tie = (a, b) => (fin(a.position) ? a.position : 999) - (fin(b.position) ? b.position : 999) || String(a.query).localeCompare(String(b.query));
  const srcOf = (x, page) => { const s = (x && x.sources && x.sources[page]) || {}; return SRC.map(([k]) => n0(s[k])); };
  const srcSum = (x, pages) => [...new Set(pages)].reduce((a, pg) => a.map((v, i) => v + srcOf(x, pg)[i]), [0, 0, 0, 0, 0]);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  function checkOf(x, page) {
    const k = x && x.checks && x.checks[page];
    return k ? `GSC ${plural(n0(k.gscClicks), 'click', 'clicks')}, tracked ${plural(n0(k.trackedGoogle), 'Google visit', 'Google visits')}` : '';
  }
  function srcBar(v, { check = '', counts = false } = {}) {
    const c = c0(), total = v.reduce((a, b) => a + b, 0), share = total ? Math.round(v[0] / total * 100) : 0;
    const tip = total ? SRC.map(([, l], i) => `${l} ${v[i]}`).join(', ') : 'No tracked visits';
    const bar = total ? `<span class="kw-sbar" role="img" aria-label="${c.esc(tip)}" data-tip="${c.esc(c.esc(tip))}">${SRC.map(([k], i) => v[i] ? `<i class="kw-s-${k}" style="flex:${v[i]}"></i>` : '').join('')}</span>` : `<span class="kw-sbar none" role="img" aria-label="No tracked visits" data-tip="No tracked visits"></span>`;
    const chk = check ? `<span class="pill warn kw-chk" tabindex="0" aria-label="${c.esc('Check: ' + check)}" data-tip="${c.esc(c.esc(check))}">Check</span>` : '';
    const list = counts ? `<ul class="kw-slist">${SRC.map(([k, l], i) => `<li><i class="kw-s-${k}"></i>${l}<b>${v[i]}</b></li>`).join('')}</ul>` : '';
    return `<span class="kw-src">${bar}<span class="kw-sg">Google ${share}%</span>${chk}</span>${list}`;
  }
  const srcLegend = () => `<span class="kw-legend" aria-hidden="true">${SRC.map(([k, l]) => `<span><i class="kw-s-${k}"></i>${l}</span>`).join('')}</span>`;

  // The change to make, by position band (rule based, no outside call).
  function changeOf(q) {
    const p = q.position, page = q.page || '/';
    if (fin(p) && p <= 3) return `Keep ${page} as it is and link to it from your other pages`;
    if (fin(p) && p <= 10) return `Use "${q.query}" in the title and first heading of ${page}`;
    if (fin(p) && p <= 20) return `Answer "${q.query}" in its own section on ${page}`;
    return `Write a page that answers "${q.query}"`;
  }
  function briefOf(q) {
    const where = fin(q.position) ? `averages position ${q.position.toFixed(1)}` : 'has no average position yet';
    return `On ${domain()}, the Google query "${q.query}" ${where} over 28 days (${plural(n0(q.impressions), 'impression', 'impressions')}, ${plural(n0(q.clicks), 'click', 'clicks')}), landing on ${siteUrl(q.page)}.\nChange: ${changeOf(q)}.\n\nMake the change in the site code, then list the files you changed.`;
  }
  function spark(vals) {
    const pts = (Array.isArray(vals) ? vals : []).map((v, i) => [i, v]).filter(p => fin(p[1]));
    if (!pts.length) return c0().muted('No weekly positions yet.');
    const W = 260, H = 64, n = Math.max(vals.length - 1, 1), lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1])), span = Math.max(hi - lo, 4);
    const X = i => 6 + i / n * (W - 12), Y = v => 6 + (v - lo) / span * (H - 12);
    const d = pts.map((p, k) => `${k ? 'L' : 'M'} ${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(' '), lp = pts[pts.length - 1];
    return `<svg class="kw-spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${c0().esc('Average position by week: ' + vals.map(v => fin(v) ? v : 'none').join(', '))}"><path d="${d}"/><circle cx="${X(lp[0]).toFixed(1)}" cy="${Y(lp[1]).toFixed(1)}" r="3.5"/></svg>`;
  }
  // A query's detail: in the canvas panel and in the sheet the table opens. head = false leaves the title to the sheet.
  function detail(x, q, { head = true } = {}) {
    const c = c0();
    if (!q) return c.muted('Pick a query on the ring.');
    const band = bandOf(q), prev = q.prev || {};
    const kv = (l, v, d) => `<div><dt>${l}</dt><dd>${v}${d ? ` ${d}` : ''}</dd></div>`;
    const tags = q.bot ? c.pill('warn', 'Likely rank checker') : `${c.scoreRing(fin(q.score) ? q.score : null)}<span class="mp-band ${band}"><i></i>${BAND[band]}</span>`;
    const act = q.bot ? '' : `<h4>What to change</h4><div class="kw-do">${CHEV}<span>${c.esc(changeOf(q))}</span></div>${c.copyBtn(briefOf(q), { kind: 'primary' })}`;
    return `<div class="mp-det"><div class="path">${c.esc(topicName(q.topic))}, ${c.esc(q.sub || '')}</div>${head ? `<h3>${c.esc(q.query)}</h3>` : ''}<div class="kw-tags">${tags}</div>
      <dl class="kw-kv">${kv('Clicks', c.fmt(n0(q.clicks)), c.numDelta(n0(q.clicks), n0(prev.clicks)))}${kv('Impressions', c.fmt(n0(q.impressions)), c.numDelta(n0(q.impressions), n0(prev.impressions)))}${kv('CTR', (n0(q.ctr) * 100).toFixed(1) + '%')}${kv('Position', pos1(q.position), q.bot ? '' : c.posDelta(fin(q.position) ? q.position : null, fin(prev.position) ? prev.position : null))}</dl>
      <h4>Visits by source</h4>${srcBar(srcOf(x, q.page), { check: checkOf(x, q.page), counts: true })}
      <h4>Top page</h4><a class="kw-page" href="${c.esc(siteUrl(q.page))}" target="_blank" rel="noopener">${c.esc(q.page || '/')}</a>
      <h4>Position, 12 weeks</h4>${spark(q.weeks)}${act}</div>`;
  }

  function model(x) {
    const c = c0(), qs = queriesOf(x), topics = topicsOf(x), tmap = new Map(topics.map(t => [t.topic, t]));
    const topicScore = t => { const v = tmap.get(t); return v && fin(v.score) ? v.score : null; };
    const center = (x && x.center) || {}, top = n0(center.top10), of = n0(center.scored);
    return {
      key: 'content', base: 'content/map', title: 'Keyword map', panelTitle: 'Query',
      get sel() { return state.sel; }, set sel(v) { state.sel = v; },
      cv: { R0: 62, R1a: 66, R1b: 150, R2a: 154, R2b: 320, R3a: 326, R3b: 346, RL: 372, GAP: 21, subRadial: true, subR: [205, 280], cut: 40 },
      leaves: () => Proto.maps.orderLeaves(qs.map(q => ({ ...q, topic: q.topic || '', sub: q.sub || 'Other' })), () => topics.map(t => t.topic), topicScore, q => fin(q.score) && !q.bot ? q.score : null, tie)
        .map(q => ({ id: q.id, topic: q.topic, sub: q.sub, cls: bandOf(q), label: q.query, tip: `${c.esc(q.query)}<br><b>${q.bot ? 'Likely rank checker' : 'Position ' + pos1(q.position)}</b>, ${c.fmt(n0(q.impressions))} impressions` })),
      topicScore, shortTopic: t => topicName(t),
      topicLine: t => { const v = tmap.get(t) || {}; return `${c.fmt(n0(v.clicks))} clicks, ${c.fmt(n0(v.impressions))} impr.`; },
      center: () => ({ num: `${top} of ${of}`, sub: 'in the top 10', short: 'top 10', pct: of ? top / of * 100 : 0 }),
      sentence: () => topics.map(t => `${topicName(t.topic)}: score ${fin(t.score) ? t.score : 'none'}`).join('. ') || 'No queries yet.',
      summary: () => summary(x, topics),
      legend: () => `<div class="mp-legend">${['p1', 'p2', 'p3', 'p4', 'p0'].map(b => `<span><i class="mp-bd ${b}"></i>${BAND[b]}</span>`).join('')}</div>`,
      detail: () => detail(x, qs.find(q => q.id === state.sel))
    };
  }
  function summary(x, topics) {
    const c = c0();
    if (!topics.length) return c.empty('No topics yet.');
    const rows = topics.map(t => {
      const p = t.prev || {}, r1 = v => fin(v) ? Math.round(v * 10) / 10 : null;
      return `<tr><th scope="row">${c.esc(topicName(t.topic))}</th><td class="sc">${c.scoreRing(fin(t.score) ? t.score : null)}</td><td>${c.fmt(n0(t.clicks))} ${c.numDelta(n0(t.clicks), n0(p.clicks))}</td><td>${c.fmt(n0(t.impressions))} ${c.numDelta(n0(t.impressions), n0(p.impressions))}</td><td>${pos1(t.position)} ${c.posDelta(r1(t.position), r1(p.position))}</td></tr>`;
    }).join('');
    const scored = topics.filter(t => fin(t.score)), w = scored[scored.length - 1];
    return `<table class="mp-ms"><thead><tr><th scope="col"><span class="sr-only">Topic</span></th><th scope="col">Score</th><th scope="col">Clicks</th><th scope="col">Impressions</th><th scope="col">Position</th></tr></thead><tbody>${rows}</tbody></table>` +
      (w ? `<div class="mp-weak"><span>Weakest topic</span><b>${c.esc(topicName(w.topic))}</b>${c.scoreRing(w.score)}</div>` : '');
  }

  // The Queries table: grouped by topic in topic score order; inside a group, by the query score unless a column sort is on.
  const SORT = {
    clicks: q => n0(q.clicks), impressions: q => n0(q.impressions), ctr: q => n0(q.ctr), position: q => fin(q.position) ? q.position : 999,
    sources: (q, x) => { const v = srcOf(x, q.page), t = v.reduce((a, b) => a + b, 0); return t ? v[0] / t : -1; }
  };
  function rowsFor(x, t) {
    const list = queriesOf(x).filter(q => (q.topic || '') === t);
    if (state.sort.key === 'score' || !SORT[state.sort.key]) return Proto.maps.byScore(list, q => fin(q.score) && !q.bot ? q.score : null, tie);
    const f = SORT[state.sort.key];
    return list.sort((a, b) => (f(a, x) - f(b, x)) * state.sort.dir || tie(a, b));
  }
  function table(x) {
    const c = c0(), topics = topicsOf(x);
    const cols = [{ key: 'q', label: 'Query' }, { key: 'clicks', label: 'Clicks', num: true, sortKey: 'clicks' }, { key: 'impressions', label: 'Impressions', num: true, sortKey: 'impressions' },
      { key: 'ctr', label: 'CTR', num: true, sortKey: 'ctr' }, { key: 'position', label: 'Position', num: true, sortKey: 'position', cls: 'pos' }, { key: 'sources', label: 'Sources', sortKey: 'sources', cls: 'src' },
      { key: 'remove', label: 'Remove', srOnly: true, cls: 'rm' }];
    const removeBtn = (text, attr, name) => c.btn(text, { kind: 'quiet', attrs: `type="button" ${attr} aria-label="${c.esc(name)}"` });
    const groups = topics.map(t => {
      const all = queriesOf(x).filter(q => (q.topic || '') === t.topic), real = all.filter(q => !q.bot);
      return { id: t.topic || 'none', ring: fin(t.score) ? t.score : null, title: topicName(t.topic), sub: plural(real.length, 'query', 'queries'),
        cells: { clicks: c.fmt(n0(t.clicks)), impressions: c.fmt(n0(t.impressions)), position: fin(t.position) ? t.position.toFixed(1) : '', sources: srcBar(srcSum(x, all.map(q => q.page))),
          remove: isTopic(t.topic) ? removeBtn('Remove topic', `data-kw-remove-topic="${c.esc(t.topic)}"`, `Remove topic ${t.topic}`) : '' },
        rows: rowsFor(x, t.topic).map(q => ({ id: q.id, attrs: `data-kw="${c.esc(q.id)}" id="kw-${c.esc(q.id)}"${q.bot ? ' class="bot"' : ''}`, cells: {
          q: `<div class="kw-q"><button type="button" class="kw-open" data-kw-open="${c.esc(q.id)}">${c.esc(q.query)}</button>${q.sub ? `<span class="kw-tag">${c.esc(q.sub)}</span>` : ''}${q.bot ? '<span class="kw-tag bot">Likely rank checker</span>' : ''}<a class="kw-path" href="${c.esc(siteUrl(q.page))}" target="_blank" rel="noopener" title="${c.esc(q.page || '/')}">${c.esc(midCut(q.page || '/'))}</a></div>`,
          clicks: c.fmt(n0(q.clicks)), impressions: c.fmt(n0(q.impressions)), ctr: (n0(q.ctr) * 100).toFixed(1) + '%',
          position: `<span class="mp-band ${bandOf(q)}"><i></i>${pos1(q.position)}</span>${q.bot ? '' : ' ' + c.posDelta(fin(q.position) ? q.position : null, q.prev && fin(q.prev.position) ? q.prev.position : null)}`,
          sources: srcBar(srcOf(x, q.page), { check: checkOf(x, q.page) }),
          remove: removeBtn('Remove', `data-kw-remove="${c.esc(q.id)}"`, `Remove ${q.query}`)
        } }))
      };
    });
    return c.groupTable({ cls: 'kw', cols, groups, sort: state.sort.key === 'score' ? null : state.sort });
  }

  // Not loaded, not set up, or nothing yet.
  function blocked(c, x) {
    const err = Proto.loadError('content', 'map');
    if (!x) {
      if (err === 503) return c.card({ body: c.locked({ title: 'The keyword map is not available', level: 2, body: c.esc('Run the database migration (INSTALL.md step 3), then reload this page.') }) });
      return `<div class="card err"><div class="errmsg"><span>Could not load the keyword map.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
    }
    if (!x.configured || !x.connected) return c.card({ body: c.locked({ title: 'Connect Search Console', level: 2, body: 'The keyword map draws the queries Google search sends to this site, from its own Search Console.', action: c.setup('google', 'Set up Search Console') }) });
    if (!queriesOf(x).length && !c.removedList(x)) return c.card({ title: 'Keyword map', icon: 'map', body: c.empty('No Search Console queries in the last 28 days yet.') });
    return '';
  }

  function page(ctx) {
    const c = ctx.c, x = ctx.x, stop = blocked(c, x);
    if (stop) return `${STYLE}<div class="pg-kmap">${stop}</div>`;
    const left = removedCard(c, x), said = `<p class="kw-said" id="kw-said" role="status" aria-live="polite" tabindex="-1">${c.esc(notice)}</p>`;
    notice = '';
    if (!queriesOf(x).length) return `${STYLE}<div class="pg-kmap">${c.card({ title: 'Keyword map', icon: 'map', body: c.empty((x.removed || []).length ? 'Every query is removed.' : 'Every query is left out.') })}${left}${said}</div>`;
    const M = model(x);
    if (ctx.query && ctx.query.view === 'canvas') return STYLE + Proto.maps.canvas(M);
    const n = queriesOf(x).length;
    const right = `${srcLegend()}<span>${plural(n, 'query', 'queries')}${x.property ? ', ' + c.esc(c.propLabel(x.property)) : ''}</span>`;
    return `${STYLE}<div class="pg-kmap">${Proto.maps.card(M)}${c.card({ title: 'Queries', icon: 'search', right, cls: 'kw-card', body: `<div data-kw-table>${table(x)}</div>` })}${left}${said}</div>`;
  }
  function removedCard(c, x) {
    const body = c.removedList(x), count = (x.removed || []).length;
    return body ? c.card({ title: 'Removed', icon: 'lock', right: count ? c.fmt(count) : '', body: (count ? c.muted('Removed keywords stay off Keywords and the Keyword map, even after a sync or a refresh.') : '') + body }) : '';
  }
  // What the last action said, shown on the next draw.
  let notice = '';
  // Remove or put back keywords. The map reads again before it redraws, so there is no skeleton and the place stays; the
  // status line has focus first, so the redraw gives it back to the new one.
  async function change(btn, keywords, status, said) {
    btn.setAttribute('aria-disabled', 'true');
    const r = await Proto.write('PUT', 'content/keywords', { status, keywords });
    Proto.dropGets('content/search');
    await Proto.get('content/search?view=map').catch(() => null);
    notice = r.ok ? said : (r.message || 'Could not change that. Try again.');
    const line = document.getElementById('kw-said');
    if (line) { line.textContent = notice; line.focus({ preventScroll: true }); }
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
  function removeTopic(btn, x, topic) {
    const c = c0(), list = queriesOf(x).filter(q => q.topic === topic).map(q => q.query), many = plural(list.length, 'keyword', 'keywords');
    if (!list.length) return;
    Proto.confirm({ opener: btn, title: `Remove ${many}?`, confirmLabel: `Remove ${many}`,
      text: `Every query on the topic <strong>${c.esc(topic)}</strong> leaves the Keyword map and Keywords, even after a sync or a refresh. New searches on this topic can still appear. You can put each one back.`,
      onConfirm: () => change(btn, list, 'rejected', `Removed ${many} on "${topic}". They stay out, even after a refresh.`) });
  }

  function hydrate(root, ctx) {
    if (ctx.page !== 'map') return;
    const x = ctx.x;
    if (blocked(ctx.c, x)) return;
    if (ctx.query && ctx.query.view === 'canvas' && queriesOf(x).length) { Proto.maps.mount(root, model(x)); return; }
    const pg = root.querySelector('.pg-kmap'); if (!pg) return;
    pg.addEventListener('click', e => {
      const b = e.target.closest('[data-kw-remove], [data-kw-remove-topic], [data-kw-restore]');
      if (!b) return;
      e.stopPropagation();
      if (b.getAttribute('aria-disabled') === 'true') return;
      if (b.matches('[data-kw-restore]')) { change(b, [b.dataset.kwRestore], 'open', `Put "${b.dataset.kwRestore}" back.`); return; }
      if (b.matches('[data-kw-remove-topic]')) { removeTopic(b, x, b.dataset.kwRemoveTopic); return; }
      const q = queriesOf(x).find(r => r.id === b.dataset.kwRemove);
      if (q) change(b, [q.query], 'rejected', `Removed "${q.query}". It stays out, even after a refresh.`);
    });
    const cardEl = root.querySelector('.kw-card'); if (!cardEl) return;
    Proto.maps.fitRings(root);
    cardEl.addEventListener('click', e => {
      const s = e.target.closest('[data-sort]');
      if (s) {
        const k = s.dataset.sort;
        state.sort = state.sort.key === k ? { key: k, dir: -state.sort.dir } : { key: k, dir: k === 'position' ? 1 : -1 };
        Proto.redraw(cardEl.querySelector('[data-kw-table]'), table(x));
        if (Proto.stickNow) Proto.stickNow();
        const nb = cardEl.querySelector(`[data-sort="${k}"]`); if (nb) nb.focus({ preventScroll: true });
        return;
      }
      const o = e.target.closest('[data-kw-open]');
      if (o) {
        // The sheet walks the queries in table order.
        const items = [...cardEl.querySelectorAll('[data-kw-open]')].map(b => queriesOf(x).find(q => q.id === b.dataset.kwOpen)).filter(Boolean);
        const at = items.findIndex(q => q.id === o.dataset.kwOpen);
        state.sel = o.dataset.kwOpen;
        Proto.detailSheet({ opener: o, title: q => q.query, items, index: Math.max(at, 0), render: q => detail(x, q, { head: false }), onShow: (b, q) => { state.sel = q.id; } });
      }
    });
  }

  // One query's card, from any page: the map's own detail when the query is on it, else the numbers its row had.
  Proto.openQuery = (opener, query, row = {}) => {
    const c = c0();
    Proto.sheetStyle('keyword-map', STYLE);
    const s = Proto.sheet({ opener, title: query, saveLabel: 'Done', done: true, rerender: false });
    s.host.querySelector('.fx').classList.add('fx-detail');
    s.body.innerHTML = '<p class="muted" role="status">Loading</p>';
    Proto.get('content/search?view=map').catch(() => null).then(x => {
      const q = queriesOf(x).find(r => String(r.query).toLowerCase() === String(query).toLowerCase());
      if (q) { Proto.redraw(s.body, detail(x, q, { head: false }) + c.muted('The last 28 days.')); return; }
      const kv = [['Clicks', row.clicks, c.fmt], ['Impressions', row.impressions, c.fmt], ['CTR', row.ctr, v => (v * 100).toFixed(1) + '%'], ['Position', row.position, pos1], ['Position before', row.before, pos1]]
        .filter(r => fin(r[1])).map(([l, v, f]) => `<div><dt>${l}</dt><dd>${c.esc(String(f(v)))}</dd></div>`).join('');
      Proto.redraw(s.body, `<div class="mp-det">${kv ? `<dl class="kw-kv">${kv}</dl>` : ''}${c.muted('This query is not one of the 100 on the Keyword map, so its page and history are not shown.')}</div>`);
    });
    return s;
  };

  Proto.addPages('content', { pages: { map: page }, hydrate, load: p => (p === 'map' ? Proto.get('content/search?view=map') : null) });
})();
