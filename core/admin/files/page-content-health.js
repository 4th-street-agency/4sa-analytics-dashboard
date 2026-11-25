/* Content, Site health: technical findings from a weekly crawl of the site, weighted by Search Console impressions,
   and PageSpeed for the pages that earn the most impressions. Reads /admin/api/content/health (ctx.x); Run now
   POSTs ?action=run, which shares the scheduled job's lease. Crawled text (titles, URLs) is escaped everywhere. */
(function () {
  const STYLE = `<style>
    .pg-hl { display: flex; flex-direction: column; gap: 12px; }
    .pg-hl-cell b { display: block; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
    .pg-hl-cell .muted { display: block; font-size: 11.5px; margin-top: 2px; overflow-wrap: anywhere; }
    .pg-hl-open { all: unset; box-sizing: border-box; cursor: pointer; display: block; min-height: 24px; padding: 3px 0; border-radius: 4px; max-width: 100%; }
    .pg-hl-open:hover b { text-decoration: underline; text-underline-offset: 2px; }
    .pg-hl-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-hl-sheet { display: flex; flex-direction: column; gap: 10px; font-size: 13.5px; line-height: 1.5; color: var(--ink-2); }
    .pg-hl-sheet p { margin: 0; overflow-wrap: anywhere; }
    .pg-hl-h { font-size: 15px; font-weight: 650; color: var(--ink); display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
    .pg-hl-h2 { font-weight: 650; color: var(--ink); }
    .pg-hl-pages { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; }
    .pg-hl-pages li { overflow-wrap: anywhere; }
    .pg-hl-pages b { color: var(--ink); font-weight: 600; display: block; }
    .pg-hl-pages .muted { display: block; font-size: 12px; }
    .pg-hl-acts { display: flex; flex-wrap: wrap; gap: 8px; }
    .pg-hl-nav { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 12.5px; color: var(--ink-3); }
    .pg-hl-nav span { flex: 1; }
    .pg-hl-status { font-size: 13px; color: var(--ink-2); margin: 0; }
    .pg-hl-status:empty { display: none; }
    .pg-hl .tbl td .btn[data-hl-mark] { white-space: nowrap; }
    .pg-hl .tbl td .pg-hl-cell { white-space: normal; min-width: 0; }
    .pg-hl .tbl td .pg-hl-cell .muted { overflow-wrap: anywhere; }
    .pg-hl-err { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-hl-err b { color: var(--ink); }
  </style>`;

  const SEV = { high: ['bad', 'High', 0], medium: ['warn', 'Medium', 1], low: ['neutral', 'Low', 2] };
  const n = v => Number(v || 0).toLocaleString('en-US');
  const plural = (v, one, many) => `${n(v)} ${Number(v) === 1 ? one : many || one + 's'}`;
  const tz = () => (globalThis.AdminConfig || {}).timezone;
  const day = iso => { try { return iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz() }) : ''; } catch (err) { return ''; } };
  // A URL on this site reads as its path, decoded (%20 is a space) and cut in the middle when it is long, so the start
  // (which page) and the end (which query) both stay. The whole address is in the cell's title.
  const URL_SHOWN = 64;
  const decoded = v => { try { return decodeURIComponent(v); } catch (err) { return v; } };
  const middle = (v, max) => (v.length <= max ? v : `${v.slice(0, Math.ceil((max - 1) * 0.6))}\u2026${v.slice(v.length - Math.floor((max - 1) * 0.4))}`);
  const shortUrl = u => { try { const x = new URL(u); return middle(decoded((x.pathname + x.search) || '/'), URL_SHOWN); } catch (err) { return middle(decoded(String(u || '')), URL_SHOWN); } };
  // Why each kind matters and the fix, one sentence each. The kinds are the seven in server/health.ts.
  const WHY = {
    'broken-page': ['A page that answers with an error sends visitors and search engines to a dead end, and the page drops out of search.', 'Restore the page, or redirect its address to the closest live page.'],
    'noindex-with-traffic': ['The page tells search engines to leave it out, yet it earned impressions, so it may be losing traffic by mistake.', 'Remove the noindex setting if the page should be found, or mark it as intended if it should stay hidden.'],
    'missing-title': ['Without a title, search results show a guess, which usually earns fewer clicks.', 'Write a title of about 50 to 60 characters that names the page.'],
    'long-title': ['A long title is cut off in search results, so the end of it is never read.', 'Shorten the title to about 60 characters and put the main words first.'],
    'duplicate-title': ['Pages that share a title compete with each other and are hard to tell apart in search results.', 'Give each page its own title that says what is different about it.'],
    'missing-meta-description': ['Without a description, search results show a random snippet of the page.', 'Write a description of about 150 characters that says what the page offers.'],
    'missing-alt-text': ['Images with no alt attribute are invisible to screen readers and to image search.', 'Add short alt text that describes each image, or an empty alt for a decorative one.']
  };
  const whyOf = k => WHY[k] || ['This is a technical finding from the weekly crawl.', 'Open the page and fix what the finding says.'];
  const copyBtn = (c, text) => (c.copyBtn ? c.copyBtn(text) : `<button type="button" class="btn" data-copy="${c.esc(text)}">${c.icon ? c.icon('copy', '') : ''}Copy prompt for Claude</button>`);
  const siteName = () => String((globalThis.AdminConfig || {}).domain || 'the site');
  // Proto.detailSheet when the shell has it; until then a Done only sheet with its own Previous and Next.
  function detailSheet(opts) {
    if (Proto.detailSheet) return Proto.detailSheet(opts);
    const { opener, title, items, render, onShow } = opts;
    let i = opts.index || 0;
    const s = Proto.sheet({ opener, title, saveLabel: 'Done', rerender: false, onSave: () => true });
    s.host.querySelector('.fx-foot .quiet').hidden = true;
    const show = k => {
      i = Math.max(0, Math.min(items.length - 1, k));
      s.body.innerHTML = `<div class="pg-hl-nav"><span>${i + 1} of ${items.length}</span><button type="button" class="btn" data-dn="-1"${i === 0 ? ' disabled' : ''}>Previous</button><button type="button" class="btn" data-dn="1"${i === items.length - 1 ? ' disabled' : ''}>Next</button></div>${render(items[i], i)}`;
      if (Proto.hydrate) Proto.hydrate(s.body);
      if (onShow) onShow(s.body, items[i], i);
    };
    s.body.addEventListener('click', e => { const b = e.target.closest('[data-dn]'); if (b) show(i + Number(b.dataset.dn)); });
    show(i);
    return { body: s.body, close: s.close, go: show };
  }
  function issueSheet(opener, list, index) {
    const c = Proto.c;
    const sh = detailSheet({ opener, title: 'Site issue', items: list, index,
      render: i => {
        const sev = SEV[i.severity] || SEV.low, [why, fix] = whyOf(i.kind), sub = detailText(i);
        const same = list.filter(o => o.kind === i.kind);
        return `<div class="pg-hl-sheet"><p class="pg-hl-h">${c.esc(i.label)} ${c.pill(sev[0], sev[1])}</p>
          <p>${c.esc(why)}</p><p><strong>Fix.</strong> ${c.esc(fix)}</p>
          <p class="pg-hl-h2">${same.length > 1 ? `The ${n(same.length)} pages with this issue` : 'The page'}</p>
          <ul class="pg-hl-pages">${same.slice(0, 25).map(o => `<li title="${c.esc(decoded(o.url))}"><b>${c.esc(shortUrl(o.url))}</b>${detailText(o) ? `<span class="muted">${c.esc(detailText(o))}</span>` : ''}</li>`).join('')}${same.length > 25 ? `<li class="muted">and ${n(same.length - 25)} more</li>` : ''}</ul>
          <div class="pg-hl-acts">${copyBtn(c, brief(i, same))}${markBtn(c, i, 'ignore')}</div></div>`;
      } });
    return sh;
  }
  function brief(i, same) {
    const [why, fix] = whyOf(i.kind);
    return `Fix the site health issue "${i.label}" on ${siteName()}. ${why} ${fix} ${same.length > 1 ? 'Pages:' : 'Page:'} ${same.slice(0, 25).map(o => decoded(o.url)).join(', ')}. Make the change in the site code, then list the files you changed.`;
  }
  const api = () => ((globalThis.AdminConfig || {}).api || '/admin/api');

  // Before the migration (or before this route is deployed) the server answers 503 with a message that says which.
  // Proto.get gives only the status, so the message is read once more here.
  async function load() {
    try { return await Proto.get('content/health'); }
    catch (err) {
      if (!err || err.status !== 503) throw err;
      try { const r = await fetch(`${api()}/content/health`, { credentials: 'same-origin', headers: { accept: 'application/json' } }); const b = await r.json(); return { ok: false, notReady: true, message: String((b && b.message) || '') }; }
      catch (e) { throw err; }
    }
  }

  function detailText(i) {
    const d = i.detail || {};
    switch (i.kind) {
      case 'broken-page': return d.statusCode ? `Answers ${d.statusCode}` : '';
      case 'noindex-with-traffic': return d.robots ? `Robots: ${String(d.robots)}` : '';
      case 'long-title': return d.title ? `${String(d.title)} (${n(d.length)} characters)` : '';
      case 'duplicate-title': return Array.isArray(d.sharedWith) && d.sharedWith.length ? `Same title as ${d.sharedWith.slice(0, 3).map(shortUrl).join(', ')}${d.sharedWith.length > 3 ? ` and ${n(d.sharedWith.length - 3)} more` : ''}` : '';
      case 'missing-alt-text': return d.images ? `${n(d.missingAlt)} of ${plural(d.images, 'image')} ${Number(d.missingAlt) === 1 ? 'has' : 'have'} no alt attribute at all (an empty alt is fine for a decorative image)` : '';
      default: return '';
    }
  }

  function issuesTable(c, list) {
    return c.table({ max: 25, cols: [{ label: 'Issue' }, { label: 'Severity' }, { label: 'Impressions, 28 days', num: true }, { label: 'First seen' }, { label: 'Intended?' }],
      rows: list.map((i, k) => {
        const sev = SEV[i.severity] || SEV.low, sub = detailText(i);
        return [
          { html: `<button type="button" class="pg-hl-open" data-hl-open="${k}" aria-haspopup="dialog"><span class="pg-hl-cell" title="${c.esc(decoded(i.url))}"><b>${c.esc(i.label)}</b><span class="muted">${c.esc(shortUrl(i.url))}${sub ? '. ' + c.esc(sub) : ''}</span></span></button>`, sort: i.label },
          { html: c.pill(sev[0], sev[1]), sort: 2 - sev[2] },
          i.impressions == null ? { html: '<span class="muted">Not counted</span>', sort: -1 } : i.impressions,
          { html: c.esc(day(i.firstSeen)), sort: i.firstSeen || '' },
          { html: markBtn(c, i, 'ignore'), sort: 0 }
        ];
      }) });
  }
  // Mark as intended (a page that is noindex on purpose) or bring it back. Kept on the server, so it holds for the next crawl.
  function markBtn(c, i, action) {
    const label = action === 'ignore' ? 'Mark as intended' : 'Restore';
    return `<button type="button" class="btn quiet" data-hl-mark="${action}" data-kind="${c.esc(i.kind)}" data-url="${c.esc(i.url)}" aria-label="${c.esc(`${label}: ${i.label}, ${shortUrl(i.url)}`)}">${label}</button>`;
  }
  function ignoredCard(c, list) {
    return c.card({ title: 'Marked as intended', icon: 'check', right: plural(list.length, 'finding'),
      body: c.muted('These are left out of the counts. A page that is noindex on purpose belongs here.') + c.table({ cols: [{ label: 'Issue' }, { label: 'Marked' }, { label: 'Action' }],
        rows: list.map(i => [{ html: `<span class="pg-hl-cell" title="${c.esc(decoded(i.url))}"><b>${c.esc(i.label)}</b><span class="muted">${c.esc(shortUrl(i.url))}</span></span>`, sort: i.label },
          { html: c.esc(`${day(i.ignored && i.ignored.at)}${i.ignored && i.ignored.by ? ', ' + i.ignored.by : ''}`), sort: (i.ignored && i.ignored.at) || '' },
          { html: markBtn(c, i, 'restore'), sort: 0 }]) }) });
  }

  const score = (c, s) => !s ? { html: '<span class="muted">Not measured</span>', sort: -1 }
    : s.performance == null ? { html: '<span class="muted">No answer</span>', sort: -1 }
    : { html: c.esc(String(s.performance)), sort: s.performance };
  const pathOnly = u => { try { return new URL(u).pathname.replace(/\/+$/, '') || '/'; } catch (err) { return shortUrl(u); } };
  function speedTable(c, rows) {
    return c.table({ cols: [{ label: 'Page' }, { label: 'Mobile', num: true }, { label: 'Desktop', num: true }, { label: 'Largest paint, mobile', num: true }, { label: 'Blocking time, mobile', num: true }],
      rows: rows.map(r => [
        { html: `<span class="pg-hl-cell"><b>${c.pageLink(pathOnly(r.url))}</b>${r.mobile && r.mobile.takenAt ? `<span class="muted">Measured ${c.esc(day(r.mobile.takenAt))}</span>` : ''}${[r.mobile, r.desktop].filter(s => s && s.performance == null && s.error).map(s => `<span class="muted">${c.esc(s.error)}</span>`).filter((v, i, a) => a.indexOf(v) === i).join('')}</span>`, sort: r.url },
        score(c, r.mobile), score(c, r.desktop),
        r.mobile && r.mobile.lcpMs != null ? { html: `${(r.mobile.lcpMs / 1000).toFixed(1)} s`, sort: r.mobile.lcpMs } : { html: '<span class="muted">None</span>', sort: -1 },
        r.mobile && r.mobile.tbtMs != null ? { html: `${n(r.mobile.tbtMs)} ms`, sort: r.mobile.tbtMs } : { html: '<span class="muted">None</span>', sort: -1 }
      ]) });
  }

  function healthPage({ c, x }) {
    if (!x) {
      const status = Proto.loadError('content', 'health');
      if (status === 503) return STYLE + `<div class="pg-stub" data-stub="content/health">${c.card({ body: c.locked({ title: 'Site health needs a database update', body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) })}</div>`;
      return STYLE + `<div class="card err"><div class="errmsg"><span>Could not load site health.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
    }
    if (x.notReady) return STYLE + `<div class="pg-stub" data-stub="content/health">${c.card({ body: c.locked({ title: 'Site health is not available yet', body: c.esc(x.message || 'Run the database migration (INSTALL.md step 3), then reload this page.'), level: 2 }) })}</div>`;
    if (!x.configured) {
      return STYLE + `<div class="pg-hl">${c.hl('Find the technical problems that cost this site search traffic, starting with the pages that earn it.')}${c.card({ body: c.locked({ title: 'Turn on site health', level: 2, action: c.setup('monid', 'Set up Monid'), body:
        'Once a week the site is crawled through Firecrawl, up to 150 pages, and checked for broken pages, pages hidden from search, missing or repeated titles, missing descriptions and images without alt text. A problem on a page that earns Search Console impressions ranks higher. PageSpeed scores come with it. Add <code>MONID_API_KEY</code> in your hosting settings, then redeploy. <code>FIRECRAWL_API_KEY</code> is optional, to crawl on your own Firecrawl account instead.' }) })}</div>`;
    }
    const counts = x.counts || { open: 0, high: 0 }, issues = Array.isArray(x.issues) ? x.issues : [], speed = Array.isArray(x.pagespeed) ? x.pagespeed : [];
    const busy = !!x.running || !!x.crawling;
    const run = c.btn(busy ? 'Checking' : 'Run now', { kind: 'primary', attrs: `type="button" data-hl-run${busy ? ' aria-disabled="true"' : ''}` });
    const line = busy ? 'Checking the site now. This page shows the new findings when the check is done.'
      : x.lastCrawlAt ? `<strong>${plural(counts.open, 'open issue')}</strong>${counts.high ? `, <strong>${n(counts.high)} high</strong>` : ''}. Last checked ${c.esc(day(x.lastCrawlAt))}${x.pagesCrawled != null ? `, ${plural(x.pagesCrawled, 'page')} crawled` : ''}.`
      : 'Not checked yet. The first check runs with the next scheduled run, or now with Run now.';
    const parts = [c.hl(line, 'Highlights', run), '<p class="pg-hl-status" role="status" aria-live="polite"></p>'];
    if (x.error) parts.push(c.card({ title: 'The last check failed', icon: 'bolt', body: `<div class="pg-hl-err"><b>${c.esc(x.error)}</b><span>Findings from earlier checks stay as they were until a check succeeds.</span></div>` }));
    parts.push(c.tiles([
      c.tile({ label: 'Open issues', icon: 'search', value: Number(counts.open) || 0 }),
      c.tile({ label: 'High severity', icon: 'flame', value: Number(counts.high) || 0 }),
      c.tile({ label: 'Pages crawled', icon: 'page', value: x.pagesCrawled == null ? 'Not yet' : Number(x.pagesCrawled) }),
      c.tile({ label: 'Mobile performance', icon: 'bolt', value: x.mobilePerformance == null ? 'Not measured' : Number(x.mobilePerformance), unit: x.mobilePerformance == null ? '' : 'of 100' })
    ]));
    parts.push(c.card({ title: 'Open issues', icon: 'search', right: x.resolved ? `${n(x.resolved)} fixed in 28 days` : '',
      body: issues.length ? issuesTable(c, issues) : c.empty(x.lastCrawlAt ? 'No open issues. The last check found nothing to fix.' : 'Nothing checked yet.') }));
    const ignored = Array.isArray(x.ignored) ? x.ignored : [];
    if (ignored.length) parts.push(ignoredCard(c, ignored));
    parts.push(c.card({ title: 'Page speed', icon: 'bolt', body: speed.length ? speedTable(c, speed) : c.empty('No PageSpeed scores yet. They come with the next check.') }));
    const fixed = Array.isArray(x.fixed) ? x.fixed : [];
    if (fixed.length) parts.push(c.card({ title: 'Fixed lately', icon: 'check', body: c.table({ cols: [{ label: 'Issue' }, { label: 'Fixed' }],
      rows: fixed.map(i => [{ html: `<span class="pg-hl-cell"><b>${c.esc(i.label)}</b><span class="muted">${c.esc(shortUrl(i.url))}</span></span>`, sort: i.label }, { html: c.esc(day(i.resolvedAt)), sort: i.resolvedAt || '' }]) }) }));
    return STYLE + `<div class="pg-hl">${parts.join('')}</div>`;
  }

  // Run now: one batch at a time, while the server says there is more, then the page reads its answer again.
  async function runNow(pg, b) {
    if (b.getAttribute('aria-disabled') === 'true') return;
    const st = pg.querySelector('.pg-hl-status');
    b.setAttribute('aria-disabled', 'true'); b.textContent = 'Checking';
    st.textContent = 'Checking the site. A crawl of up to 150 pages can take a few minutes.';
    let r, rounds = 0;
    do { r = await Proto.write('POST', 'content/health?action=run', {}); rounds++; } while (r.ok && r.body && r.body.more && rounds < 6 && document.contains(b));
    if (!document.contains(b)) return;
    if (!r.ok) { b.removeAttribute('aria-disabled'); b.textContent = 'Run now'; st.textContent = r.message || 'Could not run it. Try again.'; return; }
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }

  async function markIssue(pg, b) {
    if (b.getAttribute('aria-disabled') === 'true') return;
    const st = pg.querySelector('.pg-hl-status');
    b.setAttribute('aria-disabled', 'true');
    const r = await Proto.write('POST', `content/health?action=${b.dataset.hlMark}`, { kind: b.dataset.kind, url: b.dataset.url });
    if (!document.contains(b)) return;
    if (!r.ok) { b.removeAttribute('aria-disabled'); if (st) st.textContent = r.message || 'Could not save that. Try again.'; return; }
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }

  // Mark as intended from inside the sheet.
  if (globalThis.document) document.addEventListener('click', async e => {
    const m = e.target.closest && e.target.closest('.pg-hl-sheet [data-hl-mark]');
    if (!m || m.getAttribute('aria-disabled') === 'true') return;
    m.setAttribute('aria-disabled', 'true');
    const r = await Proto.write('POST', `content/health?action=${m.dataset.hlMark}`, { kind: m.dataset.kind, url: m.dataset.url });
    if (!r.ok) { m.removeAttribute('aria-disabled'); return; }
    const sheetClose = document.querySelector('.fx-host [data-close]'); if (sheetClose) sheetClose.click();
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });

  Proto.addPages('content', {
    pages: { health: healthPage },
    load: page => (page === 'health' ? load() : null),
    hydrate(root, ctx) {
      const pg = root.querySelector('.pg-hl');
      if (!pg || pg.dataset.hlReady) return;
      pg.dataset.hlReady = '1';
      pg.addEventListener('click', e => {
        const b = e.target.closest('[data-hl-run]'); if (b) { runNow(pg, b); return; }
        const o = e.target.closest('[data-hl-open]');
        if (o) { const list = (ctx && ctx.x && Array.isArray(ctx.x.issues)) ? ctx.x.issues : []; if (list[Number(o.dataset.hlOpen)]) issueSheet(o, list, Number(o.dataset.hlOpen)); return; }
        const m = e.target.closest('[data-hl-mark]'); if (m) markIssue(pg, m);
      });
    }
  });
})();
