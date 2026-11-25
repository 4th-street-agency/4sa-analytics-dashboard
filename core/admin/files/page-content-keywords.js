/* Content, Keywords and Competitors (Search Dashboard rollup, Workstream 3).
   Keywords: the targets to write or improve, the topic map, Refresh and Research. Both pages read their own endpoint
   (/admin/api/content/keywords, /admin/api/content/competitors) through the page loader, as ctx.x, not the period data.
   Every paid action says its cost first and spends nothing until it is confirmed: in DataForSEO calls on the site's own
   DataForSEO login, or in dollars when DataForSEO runs through Monid (x.spend.via 'monid'), where the tile is the month's
   Monid spend against the shared cap and each confirm uses the server's estimate at Monid's listed prices. A page whose
   settings are missing shows a locked card that names them; a failed read says so and never reads as zero. */
(function () {
  const STYLE = `<style>
    .pg-kw { display: flex; flex-direction: column; gap: 12px; }
    .pg-kw-cell b { display: block; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
    .pg-kw-cell .muted { display: block; font-size: 11.5px; margin-top: 1px; overflow-wrap: anywhere; }
    .pg-kw-path { overflow-wrap: anywhere; color: var(--ink-2); }
    .pg-kw-open { all: unset; box-sizing: border-box; cursor: pointer; display: block; min-height: 24px; padding: 3px 0; border-radius: 4px; }
    .pg-kw-open:hover b, .pg-kw tbody tr:hover [data-kw-card] b { text-decoration: underline; text-underline-offset: 2px; }
    .pg-kw tbody tr:has([data-kw-card]) { cursor: pointer; }
    .pg-kw-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-cp-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; font-size: 13px; margin: 0; }
    .pg-cp-kv dt { color: var(--ink-3); } .pg-cp-kv dd { margin: 0; overflow-wrap: anywhere; }
    .pg-cp-h { font-size: 14px; font-weight: 650; margin: 4px 0 0; }
    @media (max-width: 420px) { .pg-cp-kv { grid-template-columns: minmax(0, 1fr); gap: 2px 0; } .pg-cp-kv dd { margin-bottom: 8px; } }
    .pg-kw-lacks { margin: 6px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.5; color: var(--ink-2); }
    .pg-kw-links li { padding: 2px 0; }
    .pg-kw-facts { display: grid; gap: 12px; }
    .pg-kw-facts .pg-cp-kv { grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; } .pg-kw-facts .pg-cp-kv dd { margin: 0; }
    .fx-sec > p:last-child { margin-bottom: 0; }
    .pg-kw-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0; }
    .pg-kw-h4 { font-size: 12px; font-weight: 600; color: var(--ink-3); margin: 16px 0 8px; }
    .pg-kw-vis .kw-sbar { width: 160px; height: 10px; }
    .fx-sec .kw-kv { margin-top: 0; }
    .pg-kw-load { display: grid; gap: 8px; }
    .pg-kw-act { display: flex; flex-wrap: wrap; gap: 8px; }
    .pg-kw-status { flex: 1 0 100%; font-size: 13px; color: var(--ink-2); margin: 0; }
    .pg-kw-status:empty { display: none; }
    .pg-kw .btn { min-height: 28px; }
    .pg-kw .tbl td, .pg-kw .tbl th { font-variant-numeric: tabular-nums; }
    .pg-kw td .btn[data-kw-remove] { white-space: nowrap; }
    .pg-kw-rej li > span { min-width: 0; flex: 1 1 220px; }
    .pg-kw-topics { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
    .pg-kw-topic { padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-kw-topic:first-child { border-top: 0; padding-top: 2px; }
    .pg-kw-tname { font-size: 14px; font-weight: 650; margin: 0 0 3px; display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; }
    .pg-kw-tname .muted { font-weight: 500; font-size: 12.5px; }
    .pg-kw-topic p { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-kw-rej { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
    .pg-kw-rej li { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; justify-content: space-between; padding: 6px 0; border-top: 1px solid var(--line); font-size: 13px; overflow-wrap: anywhere; }
    .pg-kw-rej li:first-child { border-top: 0; }
    .fx .pg-kw-help { font-size: 12.5px; color: var(--ink-3); margin-top: 6px; line-height: 1.4; }
  </style>`;

  const n = v => (v == null ? '' : Number(v).toLocaleString('en-US'));
  const plural = (v, one, many) => `${n(v)} ${v === 1 ? one : many || one + 's'}`;
  const fmtDate = iso => { try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: (globalThis.AdminConfig || {}).timezone }); } catch (err) { return ''; } };
  // A page as its path: no host, no query string, no hash.
  const pathOf = u => { const p = String(u || '').replace(/^https?:\/\/[^/]+/i, '').replace(/[?#].*$/, ''); return p || '/'; };
  const none = c => ({ html: `<span class="muted">${c.esc('No data')}</span>`, sort: -1 });
  const cost = calls => calls === 1 ? '1 DataForSEO call' : `${n(calls)} DataForSEO calls`;
  // Through Monid: dollars on the shared Monid cap instead of calls.
  // spend.via is the route the server chose, so the tile follows it alone. A DataForSEO login set on the site wins over
  // Monid (keys.ts route), which is the one way to see calls here while Monid is connected: the tile says so.
  const viaMonid = x => !!(x && x.spend && x.spend.via === 'monid');
  const finite = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const money = v => { const m = Number(v) || 0; return '$' + (m > 0 && m < 0.01 ? m.toFixed(4) : m.toFixed(2)); };
  const leftUsd = x => Math.max(0, finite(x.spend.monthCap) - finite(x.spend.month));
  const monthLine = x => `from your ${money(x.spend.monthCap)} a month for every Monid feature (${money(x.spend.month)} spent so far, ${money(leftUsd(x))} left)`;
  const spentOf = b => (typeof b.cost === 'number' ? `${money(b.cost)} of Monid credit` : cost(b.calls || 0));
  const spendTile = (c, x, spend) => viaMonid(x)
    ? c.tile({ label: 'Monid spend', icon: 'pulse', value: money(x.spend.month), unit: `of ${money(x.spend.monthCap)} this month` })
    : c.tile({ label: spend.via === 'direct' ? 'DataForSEO calls, your own login' : 'DataForSEO calls', icon: 'pulse', value: spend.calls, unit: `of ${n(spend.cap)} this month` });
  // What the last action said, shown once on the next draw of the page (a write re-renders the page from the server).
  let notice = '';
  const takeNotice = () => { const v = notice; notice = ''; return v; };
  const redraw = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const REMOVED_NOTE = 'Removed keywords stay off Keywords and the Keyword map, even after a sync or a refresh.';

  function failed(c, group) {
    if (Proto.loadError('content', group) === 503) return c.card({ body: c.locked({ title: `${group === 'keywords' ? 'Keywords need' : 'Competitors need'} a database update`, body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) });
    return `<div class="card err"><div class="errmsg"><span>Could not load ${group}.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
  }

  function lockedCard(c, title, body) {
    return c.card({ body: c.locked({ title, level: 2, body, action: c.setup('monid', 'Set up Monid') }) });
  }
  const keyLine = 'Add <code>MONID_API_KEY</code> in your hosting settings, then redeploy. <code>DATAFORSEO_LOGIN</code> and <code>DATAFORSEO_PASSWORD</code> are optional, to use your own DataForSEO account instead.';

  function errorCard(c, x) {
    return x.error ? c.card({ title: 'DataForSEO needs attention', icon: 'lock', body: `<p>${c.esc(x.error)}</p>${c.muted('Nothing below is shown as zero because of this: a number that could not be fetched reads No data.')}` }) : '';
  }

  // ---------- Keywords ----------
  function targetsTable(c, x) {
    const rows = x.targets.map(t => {
      const act = t.action === 'improve' ? c.pill('acc', 'Improve') : c.pill('good', 'Write');
      const where = t.action === 'improve' && t.page ? `<span class="pg-kw-path">${c.esc(pathOf(t.page))}</span>` : '<span class="muted">New page</span>';
      return [
        { html: `<button type="button" class="pg-kw-open" data-kw-card="${c.esc(t.keyword)}" data-kw-${t.action === 'improve' ? 'improve' : 'write'} aria-haspopup="dialog"><span class="pg-kw-cell"><b>${c.esc(t.keyword)}</b>${t.topic ? `<span class="muted">${c.esc(t.topic)}</span>` : ''}</span></button>`, sort: t.keyword },
        { html: act, sort: t.action },
        { html: where, sort: t.page || '' },
        t.position == null ? { html: '<span class="muted">Not ranking</span>', sort: 9999 } : { html: n(Math.round(t.position)), sort: t.position },
        t.volume == null ? none(c) : t.volume,
        t.difficulty == null ? none(c) : t.difficulty,
        { html: c.btn('Remove', { kind: 'quiet', attrs: `type="button" data-kw-remove="${c.esc(t.keyword)}" aria-label="Remove ${c.esc(t.keyword)}"` }), sort: '' }
      ];
    });
    return c.table({ cols: [{ label: 'Keyword', strong: true }, { label: 'Do this' }, { label: 'Page' }, { label: 'Position', num: true }, { label: 'Searches a month', num: true, bar: true },
      { label: 'Difficulty', num: true }, { label: 'Remove', srOnly: true }], rows });
  }

  function keywordsPage({ c, x }) {
    if (!x) return STYLE + `<div class="pg-kw">${failed(c, 'keywords')}</div>`;
    const spend = x.spend || { calls: 0, cap: 200 }, said = takeNotice();
    const parts = [];
    const mapLink = '<a class="btn" href="#/content/map" data-go="content/map">Keyword map</a>';
    const act = x.configured ? `<div class="pg-kw-act">${c.btn('Refresh targets', { kind: 'primary', icon: 'pulse', attrs: 'type="button" data-kw-refresh' })}${c.btn('Research a keyword', { icon: 'search', attrs: 'type="button" data-kw-research' })}${mapLink}</div>` : `<div class="pg-kw-act">${mapLink}</div>`;
    if (!x.configured) {
      parts.push(c.hl('Find the pages worth writing and the pages worth improving. Search Console says what already ranks; DataForSEO adds how often each phrase is searched.', 'Highlights', act));
      parts.push(lockedCard(c, 'Turn on keyword research', `Targets come from your Search Console queries, and DataForSEO fills in search volume and difficulty and suggests phrases you do not rank for. It runs through Monid, or your own DataForSEO account when its login is set, and a refresh uses a few calls, never more than your monthly limit. ${keyLine}`));
    } else {
      const w = x.counts.write, i = x.counts.improve;
      const line = !x.targets.length ? (x.hasSearchData ? 'No targets yet. Refresh to build them from your Search Console queries.' : 'No targets yet. Search Console has no queries to build them from yet.')
        : `<strong>${plural(w, 'new page')}</strong> to write and <strong>${plural(i, 'page')}</strong> to improve.`;
      parts.push(c.hl(line, 'Highlights', act));
      parts.push(c.tiles([
        c.tile({ label: 'Pages to write', icon: 'page', value: w }),
        c.tile({ label: 'Pages to improve', icon: 'improve', value: i }),
        spendTile(c, x, spend),
        c.tile({ label: 'Last refreshed', icon: 'clock', value: x.refreshedAt ? fmtDate(x.refreshedAt).replace(/,? \d{4}$/, '') : 'Never' })
      ]));
      const err = errorCard(c, x);
      if (err) parts.push(err);
      if (x.targets.length) parts.push(c.card({ title: 'Keyword targets', icon: 'search', right: n(x.targets.length), body: targetsTable(c, x) }));
      else parts.push(c.card({ title: 'Keyword targets', icon: 'search', body: c.empty(x.hasSearchData ? 'No targets yet.' : 'No Search Console queries yet. Connect Search Console and let the first sync finish.') }));
      const removed = c.removedList({ removed: x.rejected, operators: x.operators }), count = (x.rejected || []).length;
      if (removed) parts.push(c.card({ title: 'Removed', icon: 'lock', right: count ? n(count) : '', body: (count ? c.muted(REMOVED_NOTE) : '') + removed }));
      parts.push(`<p class="kw-said pg-kw-status" id="kw-said" role="status" aria-live="polite" tabindex="-1">${c.esc(said)}</p>`);
    }
    return STYLE + `<div class="pg-kw">${parts.join('')}</div>`;
  }

  // ---------- Sheets and actions (Keywords) ----------
  const say = (root, msg) => { const el = root.querySelector('.pg-kw-status'); if (el) el.textContent = msg; };

  function confirmRefresh(btn, x, root) {
    const c = Proto.c, calls = x.refreshCalls, spend = x.spend, left = Math.max(0, spend.cap - spend.calls);
    if (!calls) { say(root, x.hasSearchData ? 'Nothing to refresh: every number is already saved.' : 'Search Console has no queries yet, so there is nothing to expand from.'); return; }
    const usd = viaMonid(x) && typeof x.refreshCost === 'number' ? x.refreshCost : null;
    const over = usd !== null ? (usd > leftUsd(x) ? ' That is more than is left this month, so it stops when the limit is reached.' : '')
      : calls > left ? ` Only ${n(left)} ${left === 1 ? 'call is' : 'calls are'} left this month, so it will stop when they run out.` : '';
    const uses = usd !== null ? `This costs about <strong>${c.esc(money(usd))}</strong> of Monid credit, ${c.esc(monthLine(x))}.`
      : `This uses up to <strong>${c.esc(cost(calls))}</strong>, from your ${n(spend.cap)} a month (${n(spend.calls)} used so far).`;
    Proto.confirm({ opener: btn, title: 'Refresh keyword targets?', confirmLabel: usd !== null ? `Refresh, about ${money(usd)}` : `Refresh, up to ${calls === 1 ? '1 call' : calls + ' calls'}`,
      text: `${uses}${c.esc(over)} It expands ${c.esc(plural((x.refreshSeeds || []).length, 'phrase'))} from Search Console and looks up the volume of the rest. Nothing is spent until you confirm.`,
      onConfirm: async () => {
        say(root, 'Refreshing. This can take a minute.');
        root.querySelectorAll('[data-kw-refresh], [data-kw-research]').forEach(b => b.setAttribute('aria-disabled', 'true'));
        const r = await Proto.write('POST', 'content/keywords?action=refresh', {});
        const b = r.body || {};
        notice = !r.ok ? (r.message || 'Could not refresh. Try again.')
          : `Refreshed with ${spentOf(b)}: ${plural(b.added || 0, 'new target')}, ${plural(b.updated || 0, 'updated')}.${b.error ? ` DataForSEO said: ${b.error}` : ''}${b.message ? ' ' + b.message : ''}`;
        redraw();
      } });
  }

  function openResearch(btn, x) {
    let busy = false;
    const usd = viaMonid(x) && typeof x.researchCost === 'number' ? x.researchCost : null;
    const s = Proto.sheet({ opener: btn, title: 'Research a keyword', saveLabel: usd !== null ? `Research, about ${money(usd)}` : 'Research, 1 call', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const input = s.body.querySelector('#kw-seed');
      if (input.value.trim().length < 3) { err('Write a phrase of at least 3 characters.', input); return false; }
      busy = true;
      Proto.write('POST', 'content/keywords?action=research', { seed: input.value.trim() }).then(r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not research that. Try again.', input); return; }
        const ideas = (r.body && r.body.ideas) || [];
        notice = `Researched "${input.value.trim()}" with ${r.body && typeof r.body.cost === 'number' ? spentOf(r.body) : cost((r.body && r.body.calls) || 1)}: ${plural(ideas.length, 'idea')} kept as targets.`;
        s.close();
        redraw();
      });
      return false;
    } });
    const left = Math.max(0, x.spend.cap - x.spend.calls);
    s.body.innerHTML = `<div><label class="fl" for="kw-seed">Phrase to expand</label><input id="kw-seed" type="text" maxlength="80" placeholder="For example: a service or a problem">
      <p class="pg-kw-help">Finds phrases that contain it, with how often each is searched. The ones you do not rank for become Write targets. ${usd !== null ? `This costs about ${money(usd)} of Monid credit (${money(leftUsd(x))} left this month).` : `This uses 1 DataForSEO call (${n(left)} left this month).`}</p></div>`;
  }

  // Remove or put back one keyword. The page reads again before it redraws, so there is no skeleton and the place stays;
  // the status line has focus first, so the redraw gives it back to the new one. A sort the person picked is put back too.
  let sorted = null;
  async function change(btn, keyword, status, said) {
    btn.setAttribute('aria-disabled', 'true');
    const r = await Proto.write('PUT', 'content/keywords', { status, keywords: [keyword] });
    Proto.dropGets('content/search');
    await Proto.get('content/keywords').catch(() => null);
    notice = r.ok ? said : (r.message || 'Could not change that. Try again.');
    const line = document.getElementById('kw-said'), th = document.querySelector('.pg-kw table th[aria-sort]');
    if (line) { line.textContent = notice; line.focus({ preventScroll: true }); }
    sorted = th ? [th.dataset.col, th.getAttribute('aria-sort') === 'ascending' ? 2 : 1] : null;
    redraw();
  }

  // The keyword card: everything stored about one target and the prompt for an agent, from GET content/keywords?keyword=
  // (core/server/keyword-card.ts). Every row opens it, and Previous and Next walk the table in the order on screen.
  const fin = v => typeof v === 'number' && isFinite(v);
  const pos1 = v => (fin(v) ? v.toFixed(1) : 'None');
  const posOf = v => String(Math.round(v * 10) / 10);
  const day = iso => (iso && Proto.fmtDay ? Proto.fmtDay(String(iso).slice(0, 10)) : '');
  const LOADING = '<p class="sr-only" role="status">Loading</p><div class="pg-kw-load" aria-hidden="true"><span class="skbar hl"></span><span class="skbar line"></span><span class="skbar line"></span><span class="skbar chart"></span><span class="skbar line"></span><span class="skbar line"></span></div>';
  const cardFailed = (c, status) => `<div class="card err"><div class="errmsg" role="alert"><span>${status === 404 ? 'That keyword is not a target. Reload the page.' : 'Could not load this keyword.'}</span><button type="button" class="btn" data-kw-retry>Retry</button></div></div>`;
  const rateDelta = (c, now, was) => {
    if (!fin(now) || !fin(was)) return c.delta(['flat', 'New', 'small']);
    const d = Math.round((now - was) * 1000) / 10;
    return c.delta([d > 0 ? 'up' : d < 0 ? 'down' : 'flat', `${Math.abs(d)} ${Math.abs(d) === 1 ? 'pt' : 'pts'}`, ...(d ? [] : ['small'])]);
  };
  function cardTraffic(c, K) {
    const S = K.search;
    if (!S) return `<p>${K.action === 'write' ? 'The site does not show for this search yet.' : 'Google did not show the site for this search in the last 28 days.'}</p>`;
    const P = S.prev || {}, kv = (l, v, d) => `<div><dt>${l}</dt><dd>${c.esc(v)} ${d}</dd></div>`;
    const rate = S.impressions ? `${(finite(S.ctr) * 100).toFixed(1)}%` : 'None', was = P.impressions ? finite(P.clicks) / P.impressions : null;
    const line = c.posLine(S.weeks), dates = [day(S.from), day(S.to)].filter(Boolean).join(' to ');
    return `${dates ? `<p>${c.esc(dates)}. Changes are against the 28 days before.</p>` : ''}
      <dl class="kw-kv">${kv('Impressions', n(finite(S.impressions)), c.numDelta(finite(S.impressions), finite(P.impressions)))}${kv('Clicks', n(finite(S.clicks)), c.numDelta(finite(S.clicks), finite(P.clicks)))}${kv('Click rate', rate, rateDelta(c, S.impressions ? finite(S.ctr) : null, was))}${kv('Position', pos1(S.position), c.posDelta(fin(S.position) ? S.position : null, fin(P.position) ? P.position : null))}</dl>
      ${line ? `<h4 class="pg-kw-h4">Position, 12 weeks</h4>${line}` : ''}`;
  }
  function cardBody(c, K) {
    const arr = v => (Array.isArray(v) ? v : []), sec = (title, html) => (html ? `<section class="fx-sec"><h3>${c.esc(title)}</h3>${html}</section>` : '');
    const improve = K.action === 'improve', V = K.visits;
    const facts = [['Page', improve && K.page ? c.pageLink(K.page) : 'New page'], ['Searches a month', fin(K.volume) ? n(K.volume) : 'No data'], ['Difficulty', fin(K.difficulty) ? `${n(K.difficulty)} of 100` : 'No data'],
      ['Cost per click', fin(K.cpc) ? `$${K.cpc.toFixed(2)}` : ''], ['Last refreshed', K.refreshedAt ? c.esc(fmtDate(K.refreshedAt)) : '']].filter(f => f[1]);
    const pages = arr(K.pages).map(p => `<li><span>${c.pageLink(p.page)} <span class="muted">${c.esc([plural(finite(p.impressions), 'impression'), plural(finite(p.clicks), 'click'), fin(p.position) ? `position ${posOf(p.position)}` : ''].filter(Boolean).join(', '))}</span></span></li>`);
    const related = arr(K.related).map(r => `<li><span><strong>${c.esc(r.keyword)}</strong> <span class="muted">${c.esc([r.action === 'write' ? 'Write a page' : `Improve${r.page ? ' ' + r.page : ''}`, fin(r.position) ? `position ${posOf(r.position)}` : '', fin(r.impressions) ? plural(r.impressions, 'impression') : '', fin(r.volume) ? `${n(r.volume)} searches a month` : ''].filter(Boolean).join(', '))}</span></span></li>`);
    const reasons = arr(K.reasons).map(x => `<li>${c.esc(x)}</li>`), links = arr(K.links).map(l => `<li>${c.pageLink(l)}</li>`);
    return `<div class="pg-kw-facts"><p class="pg-kw-tags">${improve ? c.pill('acc', 'Improve') : c.pill('good', 'Write')}${K.topic ? `<span class="muted">${c.esc(K.topic)}</span>` : ''}</p>
        <dl class="pg-cp-kv">${facts.map(([a, b]) => `<dt>${c.esc(a)}</dt><dd>${b}</dd>`).join('')}</dl></div>
      ${sec('Search traffic', cardTraffic(c, K))}
      ${V ? sec('Visits to the page', `<p>${V.total ? `${plural(V.total, 'tracked visit')} that landed on it, in the same 28 days.` : 'No tracked visits landed on it in the same 28 days.'}</p>${V.total ? `<div class="pg-kw-vis">${c.sourceBar(c.SOURCES.map(([k]) => finite(V[k])), { counts: true })}</div>` : ''}`) : ''}
      ${pages.length ? sec('Your pages for this search', `<ul class="pg-kw-rej">${pages.join('')}</ul>`) : ''}
      ${reasons.length ? sec('Why it is here', `<ul class="pg-kw-lacks">${reasons.join('')}</ul>`) : ''}
      ${links.length ? sec('Link to it from', `<ul class="pg-kw-lacks pg-kw-links">${links.join('')}</ul>`) : ''}
      ${related.length ? sec('Related searches', `<ul class="pg-kw-rej">${related.join('')}</ul>`) : ''}
      ${K.prompt ? `<div class="pg-kw-act">${c.copyBtn(K.prompt, { kind: 'primary' })}</div>` : ''}`;
  }
  function openCard(opener, x, pg) {
    const c = Proto.c, by = new Map(x.targets.map(t => [t.keyword, t]));
    const items = [...pg.querySelectorAll('tbody [data-kw-card]')].map(b => by.get(b.dataset.kwCard)).filter(Boolean);
    const at = items.findIndex(t => t.keyword === opener.dataset.kwCard);
    if (at < 0) return;
    let on = null; // the keyword on screen: an answer that arrives after Previous or Next is dropped
    const read = (body, t) => {
      const my = on = {}, draw = html => { if (on === my && body.isConnected) Proto.redraw(body, html); };
      Proto.get(`content/keywords?keyword=${encodeURIComponent(t.keyword)}`)
        .then(K => draw(K && typeof K.keyword === 'string' ? cardBody(c, K) : cardFailed(c, 0)), err => draw(cardFailed(c, (err && err.status) || 0)));
    };
    const sh = Proto.detailSheet({ opener, title: t => t.keyword, items, index: at, render: () => LOADING, onShow: read });
    sh.body.addEventListener('click', e => {
      if (!e.target.closest('[data-kw-retry]')) return;
      sh.host.querySelector('[data-save]').focus({ preventScroll: true });
      sh.body.innerHTML = LOADING;
      read(sh.body, items[sh.index()]);
    });
  }

  function hydrateKeywords(root, ctx) {
    const pg = root.querySelector('.pg-kw:not(.pg-cp)');
    if (!pg || pg.dataset.kwReady) return;
    pg.dataset.kwReady = '1';
    if (sorted) { const th = pg.querySelector(`table th[data-col="${sorted[0]}"]`); for (let i = 0; th && i < sorted[1]; i++) th.click(); sorted = null; }
    pg.addEventListener('click', e => {
      // A row opens its card from anywhere on it but a button, a link or the end of a text selection.
      const row = e.target.closest('tbody tr'), rowBtn = row && !e.target.closest('a, button') && (window.getSelection() || {}).isCollapsed !== false && row.querySelector('[data-kw-card]');
      const b = e.target.closest('[data-kw-refresh], [data-kw-research], [data-kw-remove], [data-kw-restore], [data-kw-card]') || rowBtn;
      if (!b || b.getAttribute('aria-disabled') === 'true') return;
      e.stopPropagation();
      const x = ctx.x;
      if (!x) return;
      if (b.matches('[data-kw-refresh]')) confirmRefresh(b, x, pg);
      else if (b.matches('[data-kw-research]')) openResearch(b, x);
      else if (b.matches('[data-kw-card]')) openCard(b, x, pg);
      else if (b.matches('[data-kw-remove]')) change(b, b.dataset.kwRemove, 'rejected', `Removed "${b.dataset.kwRemove}". It stays out, even after a refresh.`);
      else change(b, b.dataset.kwRestore, 'open', `Put "${b.dataset.kwRestore}" back.`);
    });
  }

  // ---------- Competitors ----------
  const pct = v => (v == null ? null : `${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`);
  // A share with its count under it. No answers yet is not 0%.
  const shareCell = (c, count, total, share) => total
    ? { html: `<span class="pg-kw-cell"><b>${c.esc(pct(share))}</b><span class="muted">${c.esc(`${n(count)} of ${plural(total, 'answer')}`)}</span></span>`, sort: share }
    : { html: '<span class="muted">No answers yet</span>', sort: -1 };
  const orNone = (c, v) => (v == null ? none(c) : v);

  function competitorsTable(c, x) {
    const rows = x.competitors.map(k => [
      { html: `<button type="button" class="pg-kw-open" data-cp-open="${c.esc(k.domain)}"><span class="pg-kw-cell"><b>${c.esc(k.name)}</b><span class="muted">${c.esc(k.domain)}</span></span></button>`, sort: k.name.toLowerCase() },
      shareCell(c, k.aiNamed, k.answers, k.aiNamedShare),
      shareCell(c, k.aiCited, k.answers, k.aiCitedShare),
      orNone(c, k.organicKeywords),
      k.authority && k.authority.rank != null ? k.authority.rank : none(c),
      k.snapshotAt ? k.gaps.length : none(c)
    ]);
    return c.table({ cols: [{ label: 'Competitor', strong: true }, { label: 'Named in AI answers', num: true, bar: true }, { label: 'Cited in AI answers', num: true },
      { label: 'Organic keywords', num: true }, { label: 'Authority', num: true }, { label: 'Keyword gaps', num: true }], rows });
  }

  function suggestedCard(c, x) {
    const list = x.suggested || [];
    if (!list.length) return '';
    return c.card({ title: 'Cited most in answers', icon: 'ai', right: n(list.length), body:
      c.muted('These sites are cited across several of your target prompts and are not on your list. A directory or a publication is not a competitor, so add only the ones that are.') +
      `<ul class="pg-kw-rej">${list.map(s => `<li><span><strong>${c.esc(s.domain)}</strong> <span class="muted">${c.esc(`cited in ${plural(s.answers, 'answer')}, ${plural(s.prompts, 'prompt')}`)}</span></span>${c.btn('Add', { kind: 'quiet', icon: 'plus', attrs: `type="button" data-cp-suggest="${c.esc(s.domain)}" aria-label="Add ${c.esc(s.domain)} as a competitor"` })}</li>`).join('')}</ul>` });
  }

  // Brands the AI answers named (stored with each check, so this costs nothing). With a website, one click adds it; without
  // one the add sheet opens with the name filled in, for the website to be typed.
  function namedCard(c, x) {
    const list = x.namedBrands || [];
    if (!list.length) return '';
    return c.card({ title: 'Named in AI answers', icon: 'ai', right: n(list.length), body:
      c.muted('Businesses the answers recommended that are not on your list. The website is the cited source that looks like theirs, so check it before you add it.') +
      `<ul class="pg-kw-rej">${list.map((b, i) => `<li><span><strong>${c.esc(b.name)}</strong> <span class="muted">${c.esc(`${b.domain ? b.domain + '. ' : 'Website not in the answers. '}Named in ${plural(b.answers, 'answer')}, ${plural(b.prompts, 'prompt')}`)}</span></span>${c.btn(b.domain ? 'Add as competitor' : 'Add with a website', { kind: 'quiet', icon: 'plus', attrs: `type="button" data-cp-brand="${i}" aria-label="${c.esc(b.domain ? `Add as competitor: ${b.name} (${b.domain})` : `Add with a website: ${b.name}`)}"` })}</li>`).join('')}</ul>` });
  }

  function competitorsPage({ c, x }) {
    if (!x) return STYLE + `<div class="pg-kw pg-cp">${failed(c, 'competitors')}</div>`;
    const spend = x.spend || { calls: 0, cap: 200 }, said = takeNotice(), list = x.competitors || [], S = x.site || {};
    const parts = [];
    const buttons = [c.btn('Add a competitor', { kind: 'primary', icon: 'plus', attrs: 'type="button" data-cp-add' })];
    // Authority is looked up for the site itself too, so it needs no competitor to start from; keywords are per competitor.
    if (x.configured && list.length) buttons.push(c.btn('Refresh keywords', { icon: 'pulse', attrs: 'type="button" data-cp-refresh' }));
    if (x.configured && (list.length || S.domain)) buttons.push(c.btn('Refresh authority', { icon: 'rank', attrs: 'type="button" data-cp-authority' }));
    const status = `<p class="pg-kw-status" role="status" aria-live="polite">${c.esc(said)}</p>`;
    const line = !list.length ? 'No competitors yet. Add the businesses you compete with to see how often AI answers name and cite them next to you.'
      : !S.answers ? `<strong>${plural(list.length, 'competitor')}</strong> tracked. There are no AI answers from the last ${x.windowDays} days yet, so there is no share to compare. Add target prompts to start.`
      : `Your site is cited in <strong>${c.esc(pct(S.aiCitedShare))}</strong> of the last ${x.windowDays} days of AI answers${S.aiNamedShare != null ? ` and named&nbsp;in&nbsp;<strong>${c.esc(pct(S.aiNamedShare))}</strong>` : ''}. ${plural(list.length, 'competitor')} tracked.`;
    parts.push(c.hl(line, 'Highlights', `<div class="pg-kw-act">${buttons.join('')}</div>${status}`));
    parts.push(c.tiles([
      c.tile({ label: 'Competitors tracked', icon: 'users', value: list.length }),
      c.tile({ label: 'Your site cited', icon: 'check', value: S.aiCitedShare == null ? 'No answers yet' : S.aiCitedShare, unit: S.aiCitedShare == null ? '' : '%' }),
      c.tile({ label: 'Your authority', icon: 'rank', value: S.authority && S.authority.rank != null ? S.authority.rank : 'No data', unit: S.authority && S.authority.rank != null ? 'of 100' : '' }),
      spendTile(c, x, spend)
    ]));
    if (!x.configured) parts.push(lockedCard(c, 'Turn on competitor keywords and authority', `AI share below is free and always current. Each competitor's keywords and the authority numbers come from DataForSEO, through Monid or your own DataForSEO account: keywords take 2 calls per competitor and authority takes 3 calls in all, only when you ask. ${keyLine}`));
    const err = errorCard(c, x);
    if (err) parts.push(err);
    parts.push(c.card({ title: 'Competitor comparison', icon: 'rank', right: n(list.length), body: list.length ? competitorsTable(c, x) : c.empty('No competitors yet.') }));
    const nb = namedCard(c, x);
    if (nb) parts.push(nb);
    const sg = suggestedCard(c, x);
    if (sg) parts.push(sg);
    return STYLE + `<div class="pg-kw pg-cp">${parts.join('')}</div>`;
  }

  // The sheet for one competitor: what the pages above summarise, and each keyword gap with Make a suggestion.
  const suggestionOf = (k, g) => ({
    title: `Compete for "${g.keyword}"`,
    summary: `${k.name} ranks number ${g.position} for "${g.keyword}", which is searched about ${n(g.volume)} times a month. Your site has no Search Console impressions for it in the last 28 days.${g.url ? ` Their page: ${g.url}` : ''}`,
    priority: g.volume >= 500 ? 'p1' : g.volume >= 150 ? 'p2' : 'p3',
    kind: 'competitor-gap',
    evidence: { keyword: g.keyword, competitor: k.name, competitorDomain: k.domain, competitorPosition: g.position, competitorUrl: g.url || '', volume: g.volume, difficulty: g.difficulty == null ? '' : g.difficulty, traffic: g.traffic == null ? '' : g.traffic }
  });

  function sheetBody(c, k, x, done, msg) {
    const A = k.authority;
    const kv = [
      ['Website', k.domain], ['Other names', k.aliases.length ? k.aliases.join(', ') : 'None'],
      ['Named in AI answers', k.answers ? `${n(k.aiNamed)} of ${plural(k.answers, 'answer')} (${pct(k.aiNamedShare)})` : 'No answers yet'],
      ['Cited in AI answers', k.answers ? `${n(k.aiCited)} of ${plural(k.answers, 'answer')} (${pct(k.aiCitedShare)})` : 'No answers yet'],
      ['Organic keywords', k.organicKeywords == null ? 'No data. Refresh keywords to look it up.' : n(k.organicKeywords)],
      ['Estimated organic visits', k.organicTraffic == null ? 'No data' : `${n(k.organicTraffic)} a month`],
      ['Authority', A && A.rank != null ? `${A.rank} of 100, ${A.backlinks == null ? 'no backlink count' : plural(A.backlinks, 'backlink')}${A.referringDomains == null ? '' : `, ${plural(A.referringDomains, 'referring site')}`}` : 'No data. Refresh authority to look it up.'],
      ['Keywords looked up', k.snapshotAt ? fmtDate(k.snapshotAt) : 'Not yet']
    ];
    const gaps = k.gaps.length ? c.table({ cols: [{ label: 'Keyword', strong: true }, { label: 'Their position', num: true }, { label: 'Searches a month', num: true, bar: true }, { label: 'Difficulty', num: true }, { label: 'Suggestion', srOnly: true }],
      rows: k.gaps.map((g, i) => [g.keyword, g.position, g.volume, g.difficulty == null ? none(c) : g.difficulty,
        done.has(g.keyword) ? { html: c.pill('good', 'Suggested'), sort: '1' } : { html: c.btn('Make a suggestion', { kind: 'quiet', attrs: `type="button" data-cp-gap="${i}" aria-label="${c.esc('Make a suggestion for ' + g.keyword)}"` }), sort: '' }]) })
      : c.muted(k.snapshotAt ? `No keyword gaps: nothing it ranks in the top 10 for has 50 or more searches a month and is missing from your Search Console.` : 'Refresh keywords to see what this competitor ranks for that you do not.');
    return `<dl class="pg-cp-kv">${kv.map(([a, b]) => `<dt>${c.esc(a)}</dt><dd>${c.esc(b)}</dd>`).join('')}</dl>
      <div class="pg-kw-act">${x.configured ? c.btn(viaMonid(x) && typeof x.refreshCost === 'number' ? `Refresh keywords, about ${money(x.refreshCost)}` : 'Refresh keywords, 2 calls', { icon: 'pulse', attrs: 'type="button" data-cp-one' }) : ''}${c.btn('Remove', { kind: 'quiet', attrs: 'type="button" data-cp-remove' })}
        <p class="pg-kw-status" role="status" aria-live="polite">${c.esc(msg || '')}</p></div>
      <div><p class="pg-cp-h">Keyword gaps</p>${gaps}</div>`;
  }

  function openCompetitor(opener, x, domain) {
    const c = Proto.c, k = x.competitors.find(r => r.domain === domain);
    if (!k) return;
    const done = new Set();
    const s = Proto.sheet({ opener, title: k.name, saveLabel: 'Done', rerender: false, onSave: () => true });
    s.host.querySelector('.fx-foot .quiet').hidden = true;
    const draw = msg => Proto.redraw(s.body, sheetBody(c, k, x, done, msg));
    draw('');
    s.body.addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b || b.getAttribute('aria-disabled') === 'true') return;
      if (b.matches('[data-cp-gap]')) {
        const g = k.gaps[Number(b.dataset.cpGap)];
        if (!g) return;
        b.setAttribute('aria-disabled', 'true');
        const r = await Proto.write('POST', 'content/suggestions', suggestionOf(k, g));
        if (r.ok) done.add(g.keyword);
        draw(r.ok ? `Suggested "${g.keyword}". It is on the Suggestions page.` : (r.status === 503 ? 'Suggestions are not available yet. Try again later.' : (r.message || 'Could not make the suggestion. Try again.')));
        const again = s.body.querySelector(`[data-cp-gap="${CSS.escape(b.dataset.cpGap)}"]`) || s.body.querySelector('[data-cp-gap]');
        if (again) again.focus();
      } else if (b.matches('[data-cp-one]')) refreshConfirm(b, x, [k.domain]);
      else if (b.matches('[data-cp-remove]')) {
        Proto.confirm({ opener: b, title: `Remove ${k.name}?`, confirmLabel: 'Remove competitor',
          text: `${c.esc(k.name)} leaves the list, and its saved keywords and authority are deleted. ${viaMonid(x) ? 'What was already spent stays counted this month.' : 'Calls already spent stay counted this month.'} You can add it again later.`,
          onConfirm: async () => {
            const r = await Proto.write('DELETE', `content/competitors?domain=${encodeURIComponent(k.domain)}`);
            notice = r.ok ? `Removed ${k.name}.` : (r.message || 'Could not remove it. Try again.');
            s.close(); redraw();
          } });
      }
    });
  }

  function refreshConfirm(btn, x, only) {
    const c = Proto.c, count = only ? only.length : x.competitors.length, calls = count * 2, spend = x.spend, left = Math.max(0, spend.cap - spend.calls);
    const each = viaMonid(x) && typeof x.refreshCost === 'number' ? x.refreshCost : null, usd = each === null ? null : each * count;
    const fits = Math.min(count, each ? Math.floor(leftUsd(x) / each) : Math.floor(left / 2));
    const over = fits >= count ? '' : each !== null ? ` Only ${money(leftUsd(x))} is left this month, so it will stop after ${plural(fits, 'competitor')}.`
      : ` Only ${n(left)} ${left === 1 ? 'call is' : 'calls are'} left this month, so it will stop after ${plural(fits, 'competitor')}.`;
    const uses = usd !== null ? `This costs about <strong>${c.esc(money(usd))}</strong> of Monid credit (${c.esc(money(each))} for each of ${c.esc(plural(count, 'competitor'))}), ${c.esc(monthLine(x))}.`
      : `This uses up to <strong>${c.esc(cost(calls))}</strong> (2 for each of ${c.esc(plural(count, 'competitor'))}), from your ${n(spend.cap)} a month (${n(spend.calls)} used so far).`;
    Proto.confirm({ opener: btn, title: only ? 'Refresh this competitor?' : 'Refresh competitor keywords?', confirmLabel: usd !== null ? `Refresh, about ${money(usd)}` : `Refresh, up to ${calls === 1 ? '1 call' : calls + ' calls'}`,
      text: `${uses}${c.esc(over)} Each pull saves their organic size and their top 200 keywords. Nothing is spent until you confirm.`,
      onConfirm: async () => {
        const root = document.querySelector('.pg-cp');
        if (root) say(root, 'Refreshing. This can take a minute.');
        const r = await Proto.write('POST', 'content/competitors?action=refresh' + (only && only.length === 1 ? `&domain=${encodeURIComponent(only[0])}` : ''), {});
        const b = r.body || {}, bad = (b.results || []).filter(z => !z.ok);
        notice = !r.ok ? (r.message || 'Could not refresh. Try again.')
          : `Refreshed ${plural((b.results || []).length - bad.length, 'competitor')} with ${spentOf(b)}.${bad.length ? ` DataForSEO said: ${bad[0].error}` : ''}${b.capped ? ` The monthly limit stopped it${b.skipped ? `, so ${plural(b.skipped, 'competitor')} ${b.skipped === 1 ? 'was' : 'were'} not started` : ''}.` : ''}`;
        redraw();
      } });
  }

  function authorityConfirm(btn, x) {
    const c = Proto.c, spend = x.spend, left = Math.max(0, spend.cap - spend.calls), calls = x.authorityCalls;
    const usd = viaMonid(x) && typeof x.authorityCost === 'number' ? x.authorityCost : null;
    const uses = usd !== null ? `This costs about <strong>${c.esc(money(usd))}</strong> of Monid credit for your site and every competitor together, ${c.esc(monthLine(x))}.${usd > leftUsd(x) ? ' That is more than is left this month, so nothing will be sent.' : ''}`
      : `This uses <strong>${c.esc(cost(calls))}</strong> for your site and every competitor together, from your ${n(spend.cap)} a month (${n(spend.calls)} used so far, ${n(left)} left).${left < calls ? ' That is not enough this month, so nothing will be sent.' : ''}`;
    Proto.confirm({ opener: btn, title: 'Refresh authority?', confirmLabel: usd !== null ? `Refresh, about ${money(usd)}` : `Refresh, ${calls} calls`,
      text: `${uses} Authority comes from the DataForSEO Backlinks service, which is a separate subscription. Nothing is spent until you confirm.`,
      onConfirm: async () => {
        const root = document.querySelector('.pg-cp');
        if (root) say(root, 'Looking up authority.');
        const r = await Proto.write('POST', 'content/competitors?action=authority', {});
        notice = r.ok ? `Looked up authority for ${plural(((r.body || {}).rows || []).length, 'site')} with ${spentOf(r.body || {})}.` :  (r.message || 'Could not look up authority. Try again.');
        redraw();
      } });
  }

  function openAdd(opener, prefill) {
    let busy = false;
    const s = Proto.sheet({ opener, title: 'Add a competitor', saveLabel: 'Add competitor', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const f = id => s.body.querySelector(id), domain = f('#cp-domain');
      if (!domain.value.trim()) { err('Write their website, such as example.com.', domain); return false; }
      busy = true;
      Proto.write('POST', 'content/competitors', { domain: domain.value, name: f('#cp-name').value, aliases: f('#cp-aliases').value }).then(r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not add it. Try again.', r.field === 'name' ? f('#cp-name') : r.field === 'aliases' ? f('#cp-aliases') : domain); return; }
        notice = `Added ${r.body.competitor.name}. Its share of AI answers shows now; refresh its keywords when you want them.`;
        s.close(); redraw();
      });
      return false;
    } });
    s.body.innerHTML = `<div><label class="fl" for="cp-domain">Website</label><input id="cp-domain" type="text" maxlength="100" placeholder="example.com" autocapitalize="none" spellcheck="false"></div>
      <div><label class="fl" for="cp-name">Name (optional)</label><input id="cp-name" type="text" maxlength="60" placeholder="How AI answers write it">
        <p class="pg-kw-help">Used to spot them in AI answers. Leave it empty to use the website without its ending.</p></div>
      <div><label class="fl" for="cp-aliases">Other names (optional)</label><input id="cp-aliases" type="text" maxlength="400" placeholder="Short forms, separated by commas">
        <p class="pg-kw-help">An answer names them when the name or one of these appears as whole words. Adding a competitor costs nothing.</p></div>`;
    if (prefill) { const nm = s.body.querySelector('#cp-name'), dm = s.body.querySelector('#cp-domain'); nm.value = prefill; dm.focus(); }
  }

  function hydrateCompetitors(root, ctx) {
    const pg = root.querySelector('.pg-cp');
    if (!pg || pg.dataset.cpReady) return;
    pg.dataset.cpReady = '1';
    pg.addEventListener('click', async e => {
      const b = e.target.closest('[data-cp-open], [data-cp-add], [data-cp-refresh], [data-cp-authority], [data-cp-suggest], [data-cp-brand]');
      if (!b || b.getAttribute('aria-disabled') === 'true') return;
      e.stopPropagation();
      const x = ctx.x;
      if (!x) return;
      if (b.matches('[data-cp-open]')) openCompetitor(b, x, b.dataset.cpOpen);
      else if (b.matches('[data-cp-add]')) openAdd(b);
      else if (b.matches('[data-cp-refresh]')) refreshConfirm(b, x, null);
      else if (b.matches('[data-cp-authority]')) authorityConfirm(b, x);
      else if (b.matches('[data-cp-brand]')) {
        const nb = (x.namedBrands || [])[Number(b.dataset.cpBrand)];
        if (!nb) return;
        if (!nb.domain) { openAdd(b, nb.name); return; }
        b.setAttribute('aria-disabled', 'true');
        const r = await Proto.write('POST', 'content/competitors', { domain: nb.domain, name: nb.name });
        notice = r.ok ? `Added ${r.body.competitor.name}.` : (r.message || 'Could not add it. Try again.');
        redraw();
      } else if (b.matches('[data-cp-suggest]')) {
        b.setAttribute('aria-disabled', 'true');
        const r = await Proto.write('POST', 'content/competitors', { domain: b.dataset.cpSuggest });
        notice = r.ok ? `Added ${r.body.competitor.name}.` : (r.message || 'Could not add it. Try again.');
        redraw();
      }
    });
  }

  Proto.addPages('content', {
    pages: { keywords: keywordsPage, competitors: competitorsPage },
    hydrate: (root, ctx) => { hydrateKeywords(root, ctx); hydrateCompetitors(root, ctx); },
    load: page => (page === 'keywords' ? Proto.get('content/keywords') : page === 'competitors' ? Proto.get('content/competitors') : null)
  });
})();
