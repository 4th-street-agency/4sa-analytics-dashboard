/* Content, Site health: technical findings from a weekly crawl of the site, weighted by Search Console impressions,
   and PageSpeed for the pages that earn the most impressions. Reads /admin/api/content/health (ctx.x); Run now
   POSTs ?action=run, which shares the scheduled job's lease. Crawled text (titles, URLs) is escaped everywhere. */
(function () {
  const STYLE = `<style>
    .pg-hl { display: flex; flex-direction: column; gap: 12px; }
    .pg-hl-cell b { display: block; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
    .pg-hl-cell .muted { display: block; font-size: 11.5px; margin-top: 2px; overflow-wrap: anywhere; }
    .pg-hl-status { font-size: 13px; color: var(--ink-2); margin: 0; }
    .pg-hl-status:empty { display: none; }
    .pg-hl-err { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-hl-err b { color: var(--ink); }
  </style>`;

  const SEV = { high: ['bad', 'High', 0], medium: ['warn', 'Medium', 1], low: ['neutral', 'Low', 2] };
  const n = v => Number(v || 0).toLocaleString('en-US');
  const plural = (v, one, many) => `${n(v)} ${Number(v) === 1 ? one : many || one + 's'}`;
  const tz = () => (globalThis.AdminConfig || {}).timezone;
  const day = iso => { try { return iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz() }) : ''; } catch (err) { return ''; } };
  // A URL on this site reads as its path; anything else stays whole.
  const shortUrl = u => { try { const x = new URL(u); return (x.pathname + x.search) || '/'; } catch (err) { return String(u || ''); } };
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
      case 'missing-alt-text': return d.images ? `${n(d.missingAlt)} of ${plural(d.images, 'image')}` : '';
      default: return '';
    }
  }

  function issuesTable(c, list) {
    return c.table({ max: 25, cols: [{ label: 'Issue' }, { label: 'Severity' }, { label: 'Impressions, 28 days', num: true }, { label: 'First seen' }],
      rows: list.map(i => {
        const sev = SEV[i.severity] || SEV.low, sub = detailText(i);
        return [
          { html: `<span class="pg-hl-cell"><b>${c.esc(i.label)}</b><span class="muted">${c.esc(shortUrl(i.url))}${sub ? '. ' + c.esc(sub) : ''}</span></span>`, sort: i.label },
          { html: c.pill(sev[0], sev[1]), sort: 2 - sev[2] },
          i.impressions == null ? { html: '<span class="muted">Not counted</span>', sort: -1 } : i.impressions,
          { html: c.esc(day(i.firstSeen)), sort: i.firstSeen || '' }
        ];
      }) });
  }

  const score = (c, s) => !s ? { html: '<span class="muted">Not measured</span>', sort: -1 }
    : s.performance == null ? { html: `<span class="pg-hl-cell"><span class="muted">No answer</span>${s.error ? `<span class="muted">${c.esc(s.error)}</span>` : ''}</span>`, sort: -1 }
    : { html: c.esc(String(s.performance)), sort: s.performance };
  function speedTable(c, rows) {
    return c.table({ cols: [{ label: 'Page' }, { label: 'Mobile', num: true }, { label: 'Desktop', num: true }, { label: 'Largest paint, mobile', num: true }, { label: 'Blocking time, mobile', num: true }],
      rows: rows.map(r => [
        { html: `<span class="pg-hl-cell"><b>${c.esc(shortUrl(r.url))}</b>${r.mobile && r.mobile.takenAt ? `<span class="muted">Measured ${c.esc(day(r.mobile.takenAt))}</span>` : ''}</span>`, sort: r.url },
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
    parts.push(c.card({ title: 'Page speed', icon: 'bolt', body: speed.length ? speedTable(c, speed) : c.empty('No PageSpeed scores yet. They come with the next check.') }));
    const fixed = Array.isArray(x.fixed) ? x.fixed : [];
    if (fixed.length) parts.push(c.card({ title: 'Fixed lately', icon: 'check', body: c.table({ cols: [{ label: 'Issue' }, { label: 'Fixed' }],
      rows: fixed.map(i => [{ html: `<span class="pg-hl-cell"><b>${c.esc(i.label)}</b><span class="muted">${c.esc(shortUrl(i.url))}</span></span>`, sort: i.label }, { html: c.esc(day(i.resolvedAt)), sort: i.resolvedAt || '' }]) }) }));
    parts.push(c.note('Severity is higher when the page earned impressions in the latest 28 days of Search Console data, so the problems that cost traffic come first. A fixed issue is marked fixed on the next check, not deleted. The check runs every week, and PageSpeed measures the 10 pages with the most impressions, or the home page. A measurement that failed shows as No answer, never as a score.'));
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

  Proto.addPages('content', {
    pages: { health: healthPage },
    load: page => (page === 'health' ? load() : null),
    hydrate(root) {
      const pg = root.querySelector('.pg-hl');
      if (!pg || pg.dataset.hlReady) return;
      pg.dataset.hlReady = '1';
      pg.addEventListener('click', e => { const b = e.target.closest('[data-hl-run]'); if (b) runNow(pg, b); });
    }
  });
})();
