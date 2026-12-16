/* Content, Suggestions and Calendar (Search Dashboard rollup, Workstream 2).
   Suggestions: the board of what to write or fix, raised by the daily check (ranking drops, low click rates, lost AI
   citations, failing AI engines, site health, keyword targets), by other pages, or added by hand. Each one moves
   Suggested, In progress, Published; Dismissed is hidden until asked for. A card opens a sheet with its evidence,
   its schedule, its brief and Push to Notion.
   Calendar: the month of target dates (published pieces on their publish day), with previous and next month, and the
   suggestions not scheduled yet. Phones get a list grouped by status and an agenda instead of the month grid.
   Reads content/suggestions and content/calendar (core/server/gaps.ts) through Proto.get, as ctx.x. After a write the
   page reads again and re-renders behind any open sheet (Proto.peek holds the newest answer).
   badges(ctx) gives the menu's Suggestions badge: the open count (suggested and in progress). */
(function () {
  const LIST = 'content/suggestions';
  const API = () => ((globalThis.AdminConfig || {}).api || '/admin/api');
  const calPath = () => { const m = (Proto.query || {}).month; return /^\d{4}-(0[1-9]|1[0-2])$/.test(m || '') ? `content/calendar?month=${m}` : 'content/calendar'; };

  // Local styles. Only proto.css tokens, scoped under .pg-sg and .pg-cal.
  const STYLE = `<style>
    .pg-sg { display: flex; flex-direction: column; gap: 12px; }
    .pg-sg-board { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; align-items: start; }
    .pg-sg-col { background: var(--raised); border-radius: 18px; padding: 12px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .pg-sg-col[hidden] { display: none; }
    .pg-sg-col > h2 { font-size: 13px; font-weight: 650; color: var(--ink-2); display: flex; align-items: center; gap: 8px; margin: 2px 4px 0; }
    .pg-sg-col > h2 .n { font-variant-numeric: tabular-nums; color: var(--ink-3); font-weight: 600; }
    .pg-sg-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
    .pg-sg-card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 12px; display: flex; flex-direction: column; gap: 6px; min-width: 0; box-shadow: var(--shadow-card); }
    .pg-sg-meta { display: flex; flex-wrap: wrap; gap: 6px; }
    .pg-sg-t { margin: 0; font-size: 14px; line-height: 1.35; }
    .pg-sg-open { all: unset; box-sizing: border-box; cursor: pointer; display: block; min-height: 24px; padding: 2px 0; font-weight: 650; color: var(--ink); overflow-wrap: anywhere; border-radius: 4px; }
    .pg-sg-open:hover { text-decoration: underline; text-underline-offset: 2px; }
    .pg-sg-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-sg-sum { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--ink-2); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
    .pg-sg-when { margin: 0; font-size: 12px; color: var(--ink-3); }
    .pg-sg-when.late { color: var(--warn-ink); font-weight: 600; }
    .pg-sg-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
    .pg-sg-acts .btn { padding: 5px 10px; min-height: 28px; }
    .pg-sg-none { font-size: 12.5px; color: var(--ink-3); margin: 0 4px 4px; }
    .pg-sg-more { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    @container (max-width: 860px) { .pg-sg-board { grid-template-columns: minmax(0, 1fr); } }
    .pg-sg-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; font-size: 13px; margin: 0; }
    .pg-sg-kv dt { color: var(--ink-3); } .pg-sg-kv dd { margin: 0; overflow-wrap: anywhere; }
    .pg-sg-q { font-size: 15px; font-weight: 650; line-height: 1.4; overflow-wrap: anywhere; margin: 0 0 4px; }
    .pg-sg-p { font-size: 13.5px; line-height: 1.5; color: var(--ink-2); margin: 0; overflow-wrap: anywhere; }
    .pg-sg-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pg-sg > #sg-page-status { margin: 0; }
    .pg-sg > #sg-page-status:empty { margin-top: -12px; }
    .pg-sg-row .btn { white-space: normal; overflow-wrap: anywhere; text-align: left; max-width: 100%; }
    .pg-sg-status { flex: 1 0 100%; font-size: 13px; color: var(--ink-2); margin: 0; min-height: 1em; }
    .pg-sg-sec { border-top: 1px solid var(--line); padding-top: 14px; display: flex; flex-direction: column; gap: 8px; }
    .pg-sg-sec h3 { font-size: 14px; font-weight: 650; margin: 0; }
    .fx .pg-sg-date { font: inherit; font-size: 14px; color: var(--ink); background: var(--card); border: 1px solid var(--line-2); border-radius: 10px; height: 38px; padding: 0 10px; color-scheme: light dark; }
    .fx .pg-sg-date:focus { border-color: var(--accent); }
    .fx .pg-sg-help { font-size: 12.5px; color: var(--ink-3); margin-top: 6px; line-height: 1.4; }
    .fx input.pg-sg-in { width: 100%; }
    .pg-sg-md { margin: 0; padding: 14px; background: var(--raised); border-radius: 12px; font: 12.5px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 52vh; overflow: auto; }
    .pg-sg-md:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-sg-dbs { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
    .pg-sg-dbs label { display: flex; align-items: center; gap: 8px; min-height: 28px; font-size: 14px; overflow-wrap: anywhere; }
    .pg-sg-dbs input { width: 18px; height: 18px; accent-color: var(--ink); }
    .pg-cal-nav { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .pg-cal-nav .btn { padding: 5px 10px; min-height: 28px; }
    .pg-cal-grid { width: 100%; border-collapse: separate; border-spacing: 4px; table-layout: fixed; }
    .pg-cal-grid th { font-size: 11.5px; font-weight: 650; color: var(--ink-3); text-align: left; padding: 0 6px 2px; }
    .pg-cal-grid td { vertical-align: top; background: var(--raised); border-radius: 10px; height: 92px; padding: 6px; min-width: 0; }
    .pg-cal-grid td.blank { background: transparent; }
    .pg-cal-grid td[aria-current=date] { box-shadow: inset 0 0 0 2px var(--ink-2); }
    .pg-cal-n { display: block; font-size: 12px; font-weight: 650; color: var(--ink-2); font-variant-numeric: tabular-nums; margin-bottom: 4px; }
    .pg-cal-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
    .pg-cal-item { all: unset; box-sizing: border-box; cursor: pointer; display: block; width: 100%; min-height: 24px; padding: 3px 6px; border-radius: 6px; background: var(--card); font-size: 12px; line-height: 1.3; color: var(--ink); overflow-wrap: anywhere; }
    .pg-cal-item:hover { text-decoration: underline; text-underline-offset: 2px; }
    .pg-cal-item:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .pg-cal-item::before { content: ''; display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; background: var(--line-2); box-shadow: inset 0 0 0 1px var(--ink-3); }
    .pg-cal-item.published::before { background: var(--good); box-shadow: none; }
    .pg-cal-item.late::before { background: var(--warn-ink); box-shadow: none; }
    .pg-sg-acts .btn, .pg-cal-nav .btn { white-space: nowrap; }
    @media (prefers-reduced-motion: no-preference) { .pg-sg-card { transition: box-shadow .15s ease; } .pg-sg-card:hover { box-shadow: var(--shadow-card), 0 0 0 1px var(--line-2); } }
    .pg-cal-agenda { display: none; list-style: none; margin: 0; padding: 0; flex-direction: column; gap: 14px; }
    .pg-cal-agenda h2 { font-size: 13px; font-weight: 650; color: var(--ink-2); margin: 0 0 6px; }
    .pg-cal-agenda .pg-cal-item { font-size: 13px; padding: 6px 8px; }
    @container (max-width: 640px) { .pg-cal-grid { display: none; } .pg-cal-agenda { display: flex; } }
  </style>`;

  // ---------- Words ----------
  const KIND = { 'ranking-drop': 'Ranking drop', 'gsc-hilo': 'Low click rate', 'citation-loss': 'AI citation lost', 'engine-failure': 'AI engine failing',
    'site-issue': 'Site health', 'keyword-target': 'New page', manual: 'Idea', 'competitor-gap': 'Competitor gap' };
  const PRIORITY = { p1: ['warn', 'High'], p2: ['neutral', 'Medium'], p3: ['neutral', 'Low'] };
  const STATUS = { suggested: 'Suggested', in_progress: 'In progress', published: 'Published', dismissed: 'Dismissed' };
  const VERDICT = { improved: ['good', 'Improved'], no_change: ['neutral', 'No change'], declined: ['bad', 'Declined'], inconclusive: ['neutral', 'Inconclusive'] };
  const ENGINE = { chatgpt: 'ChatGPT', perplexity: 'Perplexity', 'ai-mode': 'Google AI Mode', 'ai-overview': 'Google AI Overviews', copilot: 'Bing AI Mode' };
  const human = k => { const s = String(k).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
  const kindOf = k => KIND[k] || human(k);
  const tz = () => (globalThis.AdminConfig || {}).timezone;
  const fmtStamp = iso => { try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: tz() }); } catch (err) { return ''; } };
  const fmtDay = day => { try { return new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); } catch (err) { return day; } };
  const longDay = day => { try { return new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (err) { return day; } };
  const plural = (n, one, many) => `${Number(n || 0).toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
  const pill = (c, pair) => c.pill(pair[0], pair[1]);
  const isList = X => !!X && X.ok !== false && Array.isArray(X.gaps);

  // The newest answer for a path: Proto.peek holds what a write's re-read brought back; ctx.x is what the page loaded.
  const current = (path, x) => (globalThis.Proto && Proto.peek ? Proto.peek(path) : null) || x;

  // A failed read. 503 is the migration not run yet (or a server that does not have this page), said in the server's
  // own words; anything else offers Retry.
  function unavailable(c, stub, X, what) {
    const status = (X && X.status) || Proto.loadError('content', stub.split('/')[1]);
    if (status === 503) {
      const said = X && typeof X.message === 'string' && X.message ? X.message : 'Run the database migration (INSTALL.md step 3), then reload this page.';
      return STYLE + `<div class="pg-stub" data-stub="${stub}">${c.card({ body: c.locked({ title: `${what} cannot load yet`, body: c.esc(said), level: 2 }) })}</div>`;
    }
    return STYLE + `<div class="card err"><div class="errmsg"><span>Could not load ${what.toLowerCase()}.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
  }

  function whenLine(g, today) {
    if (g.status === 'published') {
      const when = g.publishedAt ? `Published ${fmtStamp(g.publishedAt)}` : 'Published';
      if (g.verdict) return `${when}. Measured.`;
      return g.measureAfter ? `${when}. Measured after ${fmtStamp(g.measureAfter)}.` : `${when}.`;
    }
    if (!g.targetDate) return 'Not scheduled';
    return g.targetDate < today ? `Overdue, was due ${fmtDay(g.targetDate)}` : `Due ${fmtDay(g.targetDate)}`;
  }

  const NEXT = { suggested: ['in_progress', 'Start'], in_progress: ['published', 'Mark published'] };

  function cardHtml(c, g, today) {
    const pills = [c.pill('neutral', kindOf(g.kind)), pill(c, PRIORITY[g.priority] || PRIORITY.p2)];
    if (g.notionPageId) pills.push(c.pill('acc', 'In Notion'));
    if (g.verdict) pills.push(pill(c, VERDICT[g.verdict] || VERDICT.inconclusive));
    const late = g.status !== 'published' && g.targetDate && g.targetDate < today;
    const next = NEXT[g.status];
    const acts = [];
    if (next) acts.push(c.btn(next[1], { kind: 'primary', attrs: `type="button" data-sg-move="${next[0]}" data-sg-id="${g.id}"` }));
    if (g.status === 'suggested' || g.status === 'in_progress') acts.push(c.btn('Schedule', { attrs: `type="button" data-sg-schedule="${g.id}"` }));
    acts.push(cardBrief(c, g));
    if (g.status === 'dismissed') { acts.length = 0; acts.push(c.btn('Restore', { attrs: `type="button" data-sg-move="suggested" data-sg-id="${g.id}"` })); }
    return `<li class="pg-sg-card" data-sg-card="${g.id}">
      <div class="pg-sg-meta">${pills.join('')}</div>
      <h3 class="pg-sg-t"><button type="button" class="pg-sg-open" data-sg-open="${g.id}">${c.esc(g.title)}</button></h3>
      ${g.summary ? `<p class="pg-sg-sum">${c.esc(g.summary)}</p>` : ''}
      <p class="pg-sg-when${late ? ' late' : ''}">${c.esc(g.status === 'dismissed' ? 'Dismissed' : whenLine(g, today))}</p>
      <div class="pg-sg-acts">${acts.filter(Boolean).join('')}</div>
    </li>`;
  }

  // ---------- Suggestions ----------
  let showDismissed = false;

  function suggestionsPage({ c, x }) {
    const X = current(LIST, x);
    if (!isList(X)) return unavailable(c, LIST, X, 'Suggestions');
    const counts = X.counts || {}, gaps = X.gaps, today = X.today || '';
    const open = (counts.suggested || 0) + (counts.in_progress || 0);
    const add = c.btn('Add a suggestion', { kind: 'primary', icon: 'plus', attrs: 'type="button" data-sg-add' });
    const line = !gaps.length && !counts.dismissed
      ? 'No suggestions yet. They appear when the daily check finds a change worth acting on, or when you add one.'
      : `<strong>${plural(open, 'open suggestion')}</strong>: ${(counts.suggested || 0).toLocaleString('en-US')} suggested and ${(counts.in_progress || 0).toLocaleString('en-US')} in progress. ${plural(counts.published || 0, 'published piece')} so far.`;
    const cols = ['suggested', 'in_progress', 'published'].map(st => {
      const list = gaps.filter(g => g.status === st);
      return `<section class="pg-sg-col" aria-labelledby="sg-col-${st}"><h2 id="sg-col-${st}">${STATUS[st]} <span class="n">${list.length.toLocaleString('en-US')}</span></h2>
        ${list.length ? `<ul class="pg-sg-list">${list.map(g => cardHtml(c, g, today)).join('')}</ul>` : `<p class="pg-sg-none">${st === 'suggested' ? 'Nothing waiting.' : st === 'in_progress' ? 'Nothing started.' : 'Nothing published yet.'}</p>`}</section>`;
    }).join('');
    const dis = Array.isArray(X.dismissed) ? X.dismissed : [];
    const disBtn = dis.length ? c.btn(showDismissed ? 'Hide dismissed' : `Show dismissed (${dis.length.toLocaleString('en-US')})`, { kind: 'quiet', attrs: 'type="button" id="sg-show-dismissed" aria-controls="sg-dismissed" aria-expanded="' + showDismissed + '"' }) : '';
    const disList = dis.length ? `<section class="pg-sg-col" id="sg-dismissed" aria-labelledby="sg-col-dismissed"${showDismissed ? '' : ' hidden'}><h2 id="sg-col-dismissed">${STATUS.dismissed} <span class="n">${dis.length.toLocaleString('en-US')}</span></h2><ul class="pg-sg-list">${dis.map(g => cardHtml(c, g, today)).join('')}</ul></section>` : '';
    return STYLE + `<div class="pg-sg" data-sg-page="suggestions">
      ${c.hl(line, 'Highlights', add)}
      <p class="pg-sg-status" id="sg-page-status" role="status" aria-live="polite"></p>
      ${notionBar(c, X.notion)}
      <div class="pg-sg-board">${cols}</div>
      ${disBtn ? `<div class="pg-sg-more">${disBtn}</div>` : ''}${disList}
    </div>`;
  }

  // ---------- Push to Notion ----------
  const notionNow = () => { const L = Proto.peek ? Proto.peek(LIST) : null; return isList(L) && L.notion ? L.notion : null; };
  const notionReady = N => !!N && N.configured && !!N.databaseId;

  function notionBar(c, N) {
    if (!N) return '';
    if (!N.configured) return c.card({ title: 'Push to Notion', icon: 'book', body: c.muted('Briefs can go straight into your team\'s Notion database as draft pages, and a page set to Published there moves its suggestion to Published here. Add <code>NOTION_TOKEN</code>, your team\'s own Notion integration token, in the hosting settings to turn it on.') });
    const pick = c.btn(N.databaseId ? 'Change' : 'Pick the database', { kind: N.databaseId ? '' : 'primary', attrs: 'type="button" id="sg-notion-pick"' });
    const body = N.error ? `<p class="pg-sg-p">${c.pill('bad', 'Needs attention')} ${c.esc(N.error)}</p>`
      : N.databaseId ? `<p class="pg-sg-p">Briefs go to <strong>${c.esc(N.database || 'the chosen database')}</strong>. A page set to Published there moves its suggestion to Published here, once a day.</p>`
      : c.muted('Pick the Notion database briefs go to. The integration must be shared with it: in Notion, open the database, choose Connections, and add the integration.');
    return c.card({ title: 'Push to Notion', icon: 'book', right: pick, body });
  }

  // ---------- Calendar ----------
  const DOW = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];

  function itemHtml(c, g) {
    const cls = g.dateKind === 'published' ? ' published' : g.overdue ? ' late' : '';
    const said = g.dateKind === 'published' ? 'Published' : g.overdue ? 'Overdue' : STATUS[g.status] || '';
    return `<li><button type="button" class="pg-cal-item${cls}" data-sg-open="${g.id}"><span class="sr-only">${c.esc(said)}: </span>${c.esc(g.title)}</button></li>`;
  }

  function calendarPage({ c, x }) {
    const path = calPath(), X = current(path, x);
    if (!X || X.ok === false || !Array.isArray(X.days)) return unavailable(c, 'content/calendar', X, 'The calendar');
    const first = X.days[0] ? X.days[0].day : X.month + '-01';
    const lead = (new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7;
    const cells = Array.from({ length: lead }, () => null).concat(X.days);
    while (cells.length % 7) cells.push(null);
    const rows = [];
    for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
    const grid = `<table class="pg-cal-grid"><caption class="sr-only">${c.esc(X.label)}</caption><thead><tr>${DOW.map(([s, l]) => `<th scope="col" abbr="${l}">${s}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(d => !d ? '<td class="blank"></td>'
      : `<td${d.day === X.today ? ' aria-current="date"' : ''}><span class="pg-cal-n">${Number(d.day.slice(8, 10))}</span>${d.gaps.length ? `<ul class="pg-cal-items">${d.gaps.map(g => itemHtml(c, g)).join('')}</ul>` : ''}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const busy = X.days.filter(d => d.gaps.length);
    const agenda = `<ol class="pg-cal-agenda">${busy.length ? busy.map(d => `<li><h2>${c.esc(longDay(d.day))}${d.day === X.today ? ' (today)' : ''}</h2><ul class="pg-cal-items">${d.gaps.map(g => itemHtml(c, g)).join('')}</ul></li>`).join('')
      : `<li>${c.empty(`Nothing is scheduled in ${X.label}.`)}</li>`}</ol>`;
    const nav = `<div class="pg-cal-nav">
      ${c.btn('Previous', { attrs: `type="button" id="sg-cal-prev" data-sg-month="${X.prev}" aria-label="Previous month, ${c.esc(X.prev)}"` })}
      ${X.today && X.today.slice(0, 7) !== X.month ? c.btn('This month', { attrs: `type="button" id="sg-cal-now" data-sg-month="${X.today.slice(0, 7)}"` }) : ''}
      ${c.btn('Next', { attrs: `type="button" id="sg-cal-next" data-sg-month="${X.next}" aria-label="Next month, ${c.esc(X.next)}"` })}</div>`;
    const scheduled = busy.reduce((n, d) => n + d.gaps.length, 0);
    const un = Array.isArray(X.unscheduled) ? X.unscheduled : [];
    const unCard = c.card({ title: 'Not scheduled yet', icon: 'clock', right: un.length.toLocaleString('en-US'), body: un.length
      ? `<ul class="pg-sg-list">${un.map(g => `<li class="pg-sg-card"><div class="pg-sg-meta">${c.pill('neutral', kindOf(g.kind))}${pill(c, PRIORITY[g.priority] || PRIORITY.p2)}<span class="pill neutral">${c.esc(STATUS[g.status] || '')}</span></div>
          <p class="pg-sg-t"><button type="button" class="pg-sg-open" data-sg-open="${g.id}">${c.esc(g.title)}</button></p>
          <div class="pg-sg-acts">${c.btn('Schedule', { kind: 'primary', attrs: `type="button" data-sg-schedule="${g.id}"` })}</div></li>`).join('')}</ul>`
      : c.empty('Every open suggestion has a date.') });
    return STYLE + `<div class="pg-sg" data-sg-page="calendar">
      ${c.hl(`<strong>${plural(scheduled, 'piece')}</strong> on the calendar in ${c.esc(X.label)}${un.length ? `, and ${plural(un.length, 'open suggestion')} with no date yet` : ''}.`, 'Highlights')}
      ${c.card({ title: X.label, icon: 'clock', right: nav, body: grid + agenda })}
      ${unCard}
    </div>`;
  }

  // ---------- Sheets ----------
  const c0 = () => Proto.c;
  const onPage = () => { const el = document.querySelector('[data-sg-page]'); return el ? el.dataset.sgPage : ''; };
  // Reads the board and the calendar again, then redraws the page behind the sheet.
  async function refresh() {
    Proto.dropGets(LIST); Proto.dropGets('content/calendar');
    const reads = [Proto.get(LIST, { force: true }).catch(() => null)];
    if (onPage() === 'calendar') reads.push(Proto.get(calPath(), { force: true }).catch(() => null));
    await Promise.all(reads);
    Proto.rerender();
  }
  const focusLater = sel => { const el = [...document.querySelectorAll(sel)].find(x => x.getClientRects().length); if (el) el.focus(); };

  const EV_LABEL = { query: 'Query', keyword: 'Keyword', page: 'Page', url: 'Page', prompt: 'Prompt', engine: 'AI engine', priorPosition: 'Position before',
    currentPosition: 'Position now', delta: 'Places lost', impressions: 'Impressions', priorImpressions: 'Impressions the week before', clicks: 'Clicks',
    ctr: 'Click rate', baselineCtr: 'Site click rate at this position', position: 'Average position', volume: 'Searches a month', difficulty: 'Difficulty',
    topic: 'Topic', issue: 'Issue', sample: 'Latest error', failures: 'Failed checks in a row', citedAt: 'Last cited', lostAt: 'Not cited since',
    firstSeen: 'First seen', lastAt: 'Last check', weekEnding: 'Week ending', endingOn: 'Through', domain: 'Competitor', keywords: 'Keywords' };
  const EV_SKIP = new Set(['identity', 'promptId', 'detail', 'days']);
  function evidenceRows(c, ev) {
    const out = [];
    for (const [k, v] of Object.entries(ev || {})) {
      if (EV_SKIP.has(k) || v == null || v === '') continue;
      let s;
      if (Array.isArray(v)) { if (!v.every(x => typeof x === 'string' || typeof x === 'number')) continue; s = v.join(', '); }
      else if (typeof v === 'number') s = /ctr$/i.test(k) ? `${(v * 100).toFixed(1)}%` : v.toLocaleString('en-US');
      else if (typeof v === 'string') s = k === 'engine' ? (ENGINE[v] || v) : /At$|Seen$/.test(k) && !isNaN(Date.parse(v)) ? fmtStamp(v) : /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmtDay(v) : v;
      else if (typeof v === 'boolean') s = v ? 'Yes' : 'No';
      else continue;
      out.push(`<dt>${c.esc(EV_LABEL[k] || human(k))}</dt><dd>${c.esc(String(s).slice(0, 300))}</dd>`);
    }
    return out.length ? `<dl class="pg-sg-kv">${out.join('')}</dl>` : '<p class="muted">No evidence was recorded with this one.</p>';
  }

  function impactHtml(c, g) {
    if (g.status !== 'published' && !g.verdict) return '';
    let body;
    if (g.verdict) {
      const note = g.impact && typeof g.impact.note === 'string' ? g.impact.note : '';
      body = `<p class="pg-sg-p">${pill(c, VERDICT[g.verdict] || VERDICT.inconclusive)} ${c.esc(note)}</p>${g.measuredAt ? `<p class="muted">Measured ${c.esc(fmtStamp(g.measuredAt))}.</p>` : ''}`;
    } else body = `<p class="pg-sg-p">${g.measureAfter ? `Measured after ${c.esc(fmtStamp(g.measureAfter))}, against Search Console for its page.` : 'Waiting to be measured.'}</p>`;
    return `<section class="pg-sg-sec"><h3>What it did</h3>${body}</section>`;
  }

  function detailBody(g, { scheduling, msg }) {
    const c = c0();
    const who = g.createdBy === 'detector' ? 'Raised by the daily check' : `Added by ${g.createdBy}`;
    const meta = [kindOf(g.kind), `${(PRIORITY[g.priority] || PRIORITY.p2)[1]} priority`, STATUS[g.status], g.createdAt ? `${who} on ${fmtStamp(g.createdAt)}` : who].join('. ');
    const moves = [];
    if (g.status === 'suggested') moves.push(c.btn('Start', { kind: 'primary', attrs: 'type="button" data-k="move" data-sg-to="in_progress"' }));
    if (g.status === 'in_progress') moves.push(c.btn('Mark published', { kind: 'primary', attrs: 'type="button" data-k="move" data-sg-to="published"' }), c.btn('Back to suggested', { attrs: 'type="button" data-k="back" data-sg-to="suggested"' }));
    if (g.status === 'published' && !g.verdict) moves.push(c.btn('Back to in progress', { attrs: 'type="button" data-k="back" data-sg-to="in_progress"' }));
    if (g.status === 'dismissed') moves.push(c.btn('Restore', { kind: 'primary', attrs: 'type="button" data-k="move" data-sg-to="suggested"' }));
    const canSchedule = g.status === 'suggested' || g.status === 'in_progress';
    if (canSchedule && !scheduling) moves.push(c.btn('Schedule', { attrs: 'type="button" data-k="schedule" data-sg-sched' }));
    moves.push(briefButton(c, g));
    moves.push(notionButton(c, g));
    if (g.status !== 'dismissed') moves.push(c.btn('Dismiss', { kind: 'danger', attrs: 'type="button" data-k="dismiss" data-sg-to="dismissed"' }));
    const sched = !canSchedule ? '' : scheduling
      ? `<section class="pg-sg-sec"><h3><label for="sg-date">Target date</label></h3><div class="pg-sg-row"><input type="date" id="sg-date" class="pg-sg-date" value="${c.esc(g.targetDate || '')}">
          ${c.btn('Save date', { kind: 'primary', attrs: 'type="button" data-k="date-save" data-sg-date-save' })}${g.targetDate ? c.btn('Clear date', { attrs: 'type="button" data-k="date-clear" data-sg-date-clear' }) : ''}${c.btn('Cancel', { kind: 'quiet', attrs: 'type="button" data-k="date-cancel" data-sg-date-cancel' })}</div>
          <p class="pg-sg-help">The day it should be published. It puts this suggestion on the calendar.</p></section>`
      : `<section class="pg-sg-sec"><h3>Target date</h3><p class="pg-sg-p">${g.targetDate ? c.esc(fmtDay(g.targetDate)) : 'Not scheduled yet.'}</p></section>`;
    const prio = `<section class="pg-sg-sec"><h3 id="sg-prio-l">Priority</h3><div class="chips" role="group" aria-labelledby="sg-prio-l">${['p1', 'p2', 'p3'].map(p => `<button type="button" class="chip" data-k="prio-${p}" data-sg-prio="${p}" aria-pressed="${g.priority === p}">${PRIORITY[p][1]}</button>`).join('')}</div></section>`;
    return `<div><p class="pg-sg-q">${c.esc(g.title)}</p><p class="muted">${c.esc(meta)}</p></div>
      ${g.summary ? `<p class="pg-sg-p">${c.esc(g.summary)}</p>` : ''}
      <div class="pg-sg-row">${moves.filter(Boolean).join('')}<p class="pg-sg-status" role="status" aria-live="polite">${c.esc(msg || '')}</p></div>
      ${sched}${prio}
      <section class="pg-sg-sec"><h3>Evidence</h3>${evidenceRows(c, g.evidence)}${g.path ? `<p class="muted">Page: ${c.esc(g.path)}</p>` : ''}</section>
      ${impactHtml(c, g)}`;
  }

  // The brief: on every card but a dismissed one, and in the suggestion's sheet.
  function cardBrief(c, g) { return c.btn('Brief', { attrs: `type="button" data-sg-brief="${g.id}"` }); }
  function briefButton(c) { return c.btn('Brief', { attrs: 'type="button" data-k="brief" data-sg-brief' }); }
  function notionButton(c, g) {
    if (g.notionPageId && g.notionUrl) return `<a class="btn" data-k="notion" href="${c.esc(g.notionUrl)}" target="_blank" rel="noopener noreferrer">Open in Notion</a>`;
    if (!notionReady(notionNow()) || g.status === 'dismissed' || g.status === 'published') return '';
    return c.btn('Push to Notion', { attrs: 'type="button" data-k="push" data-sg-push' });
  }

  const SAID = { in_progress: 'Started.', published: 'Marked published. It will be measured in 31 days.', suggested: 'Moved to suggested.', dismissed: 'Dismissed. It is under Show dismissed.' };

  function openDetail(opener, id, { scheduling = false, onClose = null } = {}) {
    const c = c0();
    let changed = false;
    Proto.sheetStyle('suggestions', STYLE);
    const s = Proto.sheet({ opener, title: 'Suggestion', saveLabel: 'Done', rerender: false, onSave: () => true, onClose: () => { if (onClose) onClose(changed); } });
    s.host.querySelector('.fx-foot .quiet').hidden = true;
    let g = null, busy = false, sched = scheduling;
    const draw = msg => Proto.redraw(s.body, detailBody(g, { scheduling: sched, msg }));
    s.body.innerHTML = '<p class="muted" role="status">Loading</p>';
    Promise.all([Proto.get(`${LIST}?id=${id}`, { force: true }), Proto.get(LIST).catch(() => null)]).then(([r]) => {
      g = r.gap; draw();
      // The sheet focuses its first control when it opens; if that ran while this was loading, start here instead.
      const first = sched ? s.body.querySelector('#sg-date') : s.body.querySelector('button');
      if (first && (sched || !s.body.contains(document.activeElement))) first.focus();
    }, () => { s.body.innerHTML = '<div class="card err"><div class="errmsg"><span>Could not load this suggestion.</span></div></div>'; });
    const save = async (body, said) => {
      if (busy) return; busy = true;
      const r = await Proto.write('PUT', `${LIST}?id=${id}`, body);
      busy = false;
      if (!r.ok) { draw(r.message || 'Could not save. Try again.'); return false; }
      g = r.body.gap; sched = false; changed = true; draw(said);
      refresh();
      return true;
    };
    const saveDate = async clear => {
      const d = s.body.querySelector('#sg-date'), v = clear ? '' : (d ? d.value : '');
      if (!clear && !v) { draw('Pick a date, or Cancel.'); const again = s.body.querySelector('#sg-date'); if (again) again.focus(); return; }
      const ok = await save({ target_date: v || null }, v ? `Scheduled for ${fmtDay(v)}.` : 'The date is cleared.');
      if (ok) { const b = s.body.querySelector('[data-sg-sched]'); if (b) b.focus(); }
    };
    s.body.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || !g || busy) return;
      if (b.matches('[data-sg-to]')) save({ status: b.dataset.sgTo }, SAID[b.dataset.sgTo]);
      else if (b.matches('[data-sg-sched]')) { sched = true; draw(); const d = s.body.querySelector('#sg-date'); if (d) d.focus(); }
      else if (b.matches('[data-sg-date-save]')) saveDate(false);
      else if (b.matches('[data-sg-date-clear]')) saveDate(true);
      else if (b.matches('[data-sg-date-cancel]')) { sched = false; draw(); const x = s.body.querySelector('[data-sg-sched]'); if (x) x.focus(); }
      else if (b.matches('[data-sg-prio]')) save({ priority: b.dataset.sgPrio }, `Priority set to ${PRIORITY[b.dataset.sgPrio][1].toLowerCase()}.`);
      else if (b.matches('[data-sg-brief]')) openBrief(b, id);
      else if (b.matches('[data-sg-push]')) pushFrom(s, b, id, gap => { g = gap; changed = true; draw('In Notion.'); refresh(); });
    });
    s.body.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.matches('#sg-date')) { e.preventDefault(); saveDate(false); }
    });
    return s;
  }

  function openAdd(opener) {
    const c = c0();
    let prio = 'p2', busy = false;
    const s = Proto.sheet({ opener, title: 'Add a suggestion', saveLabel: 'Add suggestion', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const f = sel => s.body.querySelector(sel), title = f('#sg-title'), summary = f('#sg-summary'), path = f('#sg-path');
      if (title.value.trim().length < 3) { err('Give it a title of at least 3 characters.', title); return false; }
      busy = true;
      Proto.write('POST', LIST, { title: title.value, summary: summary.value, path: path.value.trim() || null, priority: prio }).then(async r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not save. Try again.', ({ summary, path })[r.field] || title); return; }
        s.close();
        await refresh();
        focusLater(`[data-sg-open="${r.body.gap.id}"]`);
      });
      return false;
    } });
    s.body.innerHTML = `<div><label class="fl" for="sg-title">Title</label><input id="sg-title" class="pg-sg-in" type="text" maxlength="200" placeholder="For example: a page on a service buyers ask about"></div>
      <div><label class="fl" for="sg-summary">Why (optional)</label><textarea id="sg-summary" rows="3" maxlength="2000"></textarea></div>
      <div><label class="fl" for="sg-path">Page path (optional)</label><input id="sg-path" class="pg-sg-in" type="text" maxlength="300" placeholder="/services/example">
        <p class="pg-sg-help">Where the page lives or will live, after the domain. It is the page measured once this is published.</p></div>
      <div><span class="fl" id="sg-add-prio-l">Priority</span><div class="chips" role="group" aria-labelledby="sg-add-prio-l">${['p1', 'p2', 'p3'].map(p => `<button type="button" class="chip" data-prio="${p}" aria-pressed="${p === prio}">${PRIORITY[p][1]}</button>`).join('')}</div></div>`;
    s.body.addEventListener('click', e => {
      const b = e.target.closest('[data-prio]'); if (!b) return;
      prio = b.dataset.prio;
      s.body.querySelectorAll('[data-prio]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.prio === prio)));
    });
  }

  // ---- The brief: Copy brief, Download brief-<slug>.md (and Push to Notion) ----
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (err) { /* blocked: fall back to a selection copy */ }
    const t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    t.remove();
    return ok;
  }
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function briefBody(B, msg) {
    const c = c0();
    return `<p class="muted">Built from this suggestion's evidence and the site's own pages, for an agent working in the site repo. It invents nothing: section 6 is for the team's facts.</p>
      <div class="pg-sg-row">${c.btn('Copy brief', { kind: 'primary', icon: 'copy', attrs: 'type="button" data-k="copy" data-sg-copy' })}${c.btn(`Download ${B.filename}`, { attrs: 'type="button" data-k="download" data-sg-download' })}${briefPush(c, B)}
        <p class="pg-sg-status" role="status" aria-live="polite">${c.esc(msg || '')}</p></div>
      <pre class="pg-sg-md" tabindex="0" aria-label="The brief, as Markdown">${c.esc(B.markdown)}</pre>`;
  }
  function briefPush(c, B) {
    const L = Proto.peek ? Proto.peek(LIST) : null, g = isList(L) ? L.gaps.find(x => x.id === B.id) : null;
    if (!g) return '';
    return notionButton(c, g);
  }

  // Opened from inside a suggestion's sheet, the shell returns focus to the Brief button there when this closes.
  function openBrief(opener, id) {
    const s = Proto.sheet({ opener, title: 'Brief', saveLabel: 'Done', rerender: false, onSave: () => true });
    s.host.querySelector('.fx-foot .quiet').hidden = true;
    let B = null;
    const draw = msg => Proto.redraw(s.body, briefBody(B, msg));
    s.body.innerHTML = '<p class="muted" role="status">Building the brief</p>';
    Proto.get(`${LIST}?id=${id}&brief=1`, { force: true }).then(r => {
      if (!r || typeof r.markdown !== 'string' || !r.markdown) { s.body.innerHTML = '<div class="card err"><div class="errmsg"><span>Could not build the brief. Try again.</span></div></div>'; return; }
      B = Object.assign({}, r, { id: Number(id) }); draw();
      const f = s.body.querySelector('[data-sg-copy]');
      if (f && !s.body.contains(document.activeElement)) f.focus();
    }, () => { s.body.innerHTML = '<div class="card err"><div class="errmsg"><span>Could not build the brief. Try again.</span></div></div>'; });
    s.body.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b || !B) return;
      if (b.matches('[data-sg-copy]')) draw((await copyText(B.markdown)) ? 'Copied. Paste it into the agent working in the site repo.' : 'This browser blocked copying. Use Download instead.');
      else if (b.matches('[data-sg-download]')) { download(B.filename, B.markdown); draw(`Downloaded ${B.filename}.`); }
      else if (b.matches('[data-sg-push]')) pushFrom(s, b, id, () => { draw('In Notion.'); refresh(); });
    });
    return s;
  }

  // Push to Notion from a sheet: the status line says what happened, in Notion's words when it failed.
  async function pushFrom(s, b, id, after) {
    if (b.getAttribute('aria-disabled') === 'true') return;
    b.setAttribute('aria-disabled', 'true');
    const st = s.body.querySelector('.pg-sg-status');
    if (st) st.textContent = 'Pushing to Notion.';
    const r = await Proto.write('POST', `${LIST}?id=${id}&action=push`);
    b.removeAttribute('aria-disabled');
    if (!r.ok) { const now = s.body.querySelector('.pg-sg-status'); if (now) now.textContent = r.message || 'Could not push to Notion. Try again.'; return; }
    await refresh();
    after(r.body.gap);
    const link = s.body.querySelector('[data-k="notion"]'); if (link) link.focus();
  }

  // Picking the Notion database: the ones the integration can see, or a pasted link.
  async function getSaying(path) {
    try { return await Proto.get(path, { force: true }); } catch (err) {
      let message = '';
      try { const r = await fetch(`${API()}/${path}`, { credentials: 'same-origin', headers: { accept: 'application/json' } }); const j = await r.json(); if (j && typeof j.message === 'string') message = j.message; } catch (e) { /* the status alone */ }
      return { ok: false, message };
    }
  }
  function openPicker(opener) {
    const c = c0();
    let busy = false, list = null;
    const s = Proto.sheet({ opener, title: 'Notion database for briefs', saveLabel: 'Use this database', rerender: false, onSave: ({ err }) => {
      if (busy || !list) return false;
      const chosen = s.body.querySelector('input[name="sg-db"]:checked'), pasted = s.body.querySelector('#sg-db-link');
      const database = (pasted && pasted.value.trim()) || (chosen ? chosen.value : '');
      if (!database) { err('Pick a database, or paste the link to it.', pasted); return false; }
      busy = true;
      Proto.write('PUT', `${LIST}?notion=1`, { database }).then(async r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not use that database. Try again.', pasted && pasted.value.trim() ? pasted : chosen || pasted); return; }
        s.close();
        await refresh();
        focusLater('#sg-notion-pick');
      });
      return false;
    } });
    s.body.innerHTML = '<p class="muted" role="status">Asking Notion which databases the integration can see</p>';
    getSaying(`${LIST}?notion=1`).then(r => {
      list = r;
      const N = (r && r.notion) || {};
      const dbs = r && r.ok && Array.isArray(r.databases) ? r.databases : [];
      const head = !r || !r.ok ? `<p class="pg-sg-p">${c.pill('bad', 'Notion said')} ${c.esc((r && r.message) || 'Could not reach Notion. Try again.')}</p>`
        : dbs.length ? '' : '<p class="pg-sg-p">The integration cannot see any database yet. In Notion, open the database, choose Connections, and add the integration, then open this again.</p>';
      const radios = dbs.length ? `<fieldset class="pg-sg-dbs"><legend class="fl">Databases the integration can see</legend>${dbs.map((d, i) => `<label><input type="radio" name="sg-db" value="${c.esc(d.id)}"${d.id === N.databaseId || (!N.databaseId && i === 0) ? ' checked' : ''}> ${c.esc(d.title)}</label>`).join('')}</fieldset>` : '';
      s.body.innerHTML = `${head}${radios}<div><label class="fl" for="sg-db-link">Or paste the link to the database</label><input id="sg-db-link" class="pg-sg-in" type="text" maxlength="500" placeholder="https://www.notion.so/...">
        <p class="pg-sg-help">Pages are added with the title, the target date when the database has a date property, and the brief. The status is left to the database's default.</p></div>`;
      const f = s.body.querySelector('input[name="sg-db"]:checked') || s.body.querySelector('#sg-db-link');
      if (f) f.focus();
    });
  }

  // Month navigation keeps focus on the button that was pressed, across the reload.
  let focusAfter = null;

  // The Content summary opens a suggestion with this.
  Proto.openSuggestion = openDetail;

  Proto.addPages('content', {
    pages: { suggestions: suggestionsPage, calendar: calendarPage },
    // The menu's Suggestions badge: the open count (suggested and in progress), from the last board read.
    badges: () => {
      const L = Proto.peek ? Proto.peek(LIST) : null;
      if (isList(L) && L.counts) return { suggestions: (L.counts.suggested || 0) + (L.counts.in_progress || 0) };
      return {};
    },
    load: page => {
      const path = page === 'calendar' ? calPath() : page === 'suggestions' ? LIST : null;
      if (!path) return null;
      // A failure resolves with the server's own message, so the page can say what is wrong (the migration, say).
      return Proto.get(path).catch(async err => {
        if (err && err.status === 401) throw err;
        let message = '';
        try { const r = await fetch(`${API()}/${path}`, { credentials: 'same-origin', headers: { accept: 'application/json' } }); const b = await r.json(); if (b && typeof b.message === 'string') message = b.message; } catch (e) { /* the status alone */ }
        return { ok: false, status: (err && err.status) || 0, message };
      });
    },
    hydrate(root) {
      const pg = root.querySelector('[data-sg-page]');
      if (!pg) return;
      if (focusAfter) { const sel = focusAfter; focusAfter = null; focusLater(sel); }
      if (pg.dataset.sgReady) return;
      pg.dataset.sgReady = '1';
      pg.addEventListener('click', async e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.matches('[data-sg-open]')) { e.stopPropagation(); openDetail(b, b.dataset.sgOpen); }
        else if (b.matches('[data-sg-schedule]')) { e.stopPropagation(); openDetail(b, b.dataset.sgSchedule, { scheduling: true }); }
        else if (b.matches('[data-sg-add]')) { e.stopPropagation(); openAdd(b); }
        else if (b.matches('#sg-notion-pick')) { e.stopPropagation(); openPicker(b); }
        else if (b.matches('[data-sg-brief]')) { e.stopPropagation(); openBrief(b, b.dataset.sgBrief); }
        else if (b.matches('#sg-show-dismissed')) { showDismissed = !showDismissed; Proto.rerender(); focusLater('#sg-show-dismissed'); }
        else if (b.matches('[data-sg-month]')) { focusAfter = '#' + b.id; Proto.navigate(`content/calendar?month=${b.dataset.sgMonth}`); }
        else if (b.matches('[data-sg-move]')) {
          e.stopPropagation();
          if (b.getAttribute('aria-disabled') === 'true') return;
          b.setAttribute('aria-disabled', 'true');
          const r = await Proto.write('PUT', `${LIST}?id=${b.dataset.sgId}`, { status: b.dataset.sgMove });
          if (!r.ok) { b.removeAttribute('aria-disabled'); const st = document.querySelector('#sg-page-status'); if (st) st.textContent = r.message || 'Could not save. Try again.'; return; }
          await refresh();
          focusLater(`[data-sg-open="${b.dataset.sgId}"]`);
        }
      });
    }
  });
})();
