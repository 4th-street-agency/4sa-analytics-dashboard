/* Optimize: the summary page of the Optimize group. One card per page (Heatmaps, A/B tests), as on Content.
   Reads GET /admin/api/heatmaps for the period on screen and GET /admin/api/ab (core/server/heat.ts, core/server/ab.ts)
   through Proto.heatmaps and Proto.abTests. ctx.x is { heat, ab, heatErr, abErr }: one read can fail while the other
   answers, and each card says so in its own words. Both failing gives ctx.x null and Proto.loadError the status.
   Heatmaps (page-heatmaps.js) and A/B tests (page-ab.js) add their pages to the same group.
   Proto.opt holds the few helpers the three files share. */
(function () {
  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many || one + 's'}`;
  // A share (0 to 1) as a whole percent; under 1% but above 0 says "under 1%".
  const pct = v => { const n = Number(v) || 0; return n > 0 && n < 0.005 ? 'under 1%' : `${Math.round(n * 100)}%`; };
  const MIGRATE = 'Run the database migration (INSTALL.md step 3), then reload this page.';
  // The 503 card every Optimize page shows before the migration, in the wording the other modules use.
  const migrateCard = (c, title) => c.card({ body: c.locked({ title, body: MIGRATE, level: 2 }) });
  const errCard = what => `<div class="card err"><div class="errmsg"><span>Could not load ${what}.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
  Proto.opt = { fmt, plural, pct, MIGRATE, migrateCard, errCard };

  function failed(c) {
    return `<div class="pg-op">${Proto.loadError('optimize', '') === 503 ? migrateCard(c, 'Optimize needs a database update') : errCard('the Optimize summary')}</div>`;
  }

  function heatBody(c, heat, err) {
    if (err === 503) return `<p>Needs a database update. ${MIGRATE}</p>`;
    if (!heat) return '<p>Could not load the heatmap figures. Open the page to try again.</p>';
    const pages = Array.isArray(heat.pages) ? heat.pages : [];
    if (!pages.length) return '<p>No clicks recorded in this period yet. They arrive with the next visits, once the site runs the current tracker.</p>';
    const total = pages.reduce((a, p) => a + (Number(p.clicks) || 0), 0), top = pages[0];
    return `<p class="big">${fmt(total)}</p><p>${total === 1 ? 'click' : 'clicks'} on ${plural(pages.length, 'page')} in this period. Most clicked: <code>${c.esc(top.path)}</code>, ${plural(top.clicks, 'click')}.</p>`;
  }

  function abBody(c, ab, err) {
    if (err === 503) return `<p>Needs a database update. ${MIGRATE}</p>`;
    if (!ab) return '<p>Could not load the tests. Open the page to try again.</p>';
    const tests = Array.isArray(ab.tests) ? ab.tests : [];
    if (!tests.length) return '<p>No tests yet. A test splits the visitors of one page between it and a second version, and counts the leads each one brings.</p>';
    const by = st => tests.filter(t => t.status === st).length, running = tests.filter(t => t.status === 'running');
    const rest = [by('draft') ? plural(by('draft'), 'draft') : '', by('stopped') + by('won') ? `${fmt(by('stopped') + by('won'))} finished` : ''].filter(Boolean).join(', ');
    const lead = running.find(t => t.leader && t.leader.pBest != null);
    const leadLine = lead ? `<p>Leading on <code>${c.esc(lead.controlPath)}</code>: ${c.esc(lead.leader.label)}, ${pct(lead.leader.pBest)} likely to be best.</p>` : '';
    return `<p class="big">${fmt(running.length)}</p><p>${running.length === 1 ? 'test' : 'tests'} running, of ${fmt(ab.maxRunning || 5)} at once${rest ? `. ${c.esc(rest)}` : ''}.</p>${leadLine}`;
  }

  function summaryPage({ c, x }) {
    if (!x || typeof x !== 'object') return failed(c);
    const cards = [
      c.card({ title: 'Heatmaps', icon: 'cursor', go: 'optimize/heatmaps', link: 'Open', cls: 'pg-op-area', body: heatBody(c, x.heat, x.heatErr) }),
      c.card({ title: 'A/B tests', icon: 'improve', go: 'optimize/ab', link: 'Open', cls: 'pg-op-area', body: abBody(c, x.ab, x.abErr) })
    ];
    return `<div class="pg-op">${c.row('11', ...cards)}${c.muted('Heatmaps record where people click and how far they scroll, never what they type. A/B tests count leads from each test\'s own start, so the period above changes only the heatmap figures.')}</div>`;
  }

  // Both reads at once. A 401 from either goes back to sign in; both failing fails the page with the first status.
  function load(page) {
    if (page) return null;
    return Promise.allSettled([Proto.heatmaps({}), Proto.abTests()]).then(([h, a]) => {
      const st = r => (r.status === 'rejected' ? (r.reason && r.reason.status) || 0 : 0);
      if (st(h) === 401 || st(a) === 401) throw h.status === 'rejected' && st(h) === 401 ? h.reason : a.reason;
      if (h.status === 'rejected' && a.status === 'rejected') throw h.reason;
      return { heat: h.status === 'fulfilled' ? h.value : null, ab: a.status === 'fulfilled' ? a.value : null, heatErr: st(h), abErr: st(a) };
    });
  }

  Proto.addPages('optimize', { summary: summaryPage, load });
})();
