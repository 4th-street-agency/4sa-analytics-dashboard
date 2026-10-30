/* Content, Search Console: clicks, impressions, queries and pages from the site's own Search Console, through Connect
   Search Console on the site's own Google OAuth app. Reads GET /admin/api/content/search?days=28|90|365 (core/server/gsc.ts)
   as ctx.x; the range is in the URL (#/content/search?days=90), so the page loader reads it from Proto.query.
     not set up      a locked card that names GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET and what else it needs
     not connected   the same card with Connect Search Console (a link to /admin/api/google/connect)
     connected       highlights, the range, Sync now, four tiles, clicks by day, devices, queries, pages, movers, and Disconnect
   A grant or sync that fails shows Google's message above the figures; a failed read shows the server's own message.
   After Connect, Google sends the person back here, with ?google=<reason> when it did not finish. */
(function () {
  const API = (globalThis.AdminConfig && globalThis.AdminConfig.api) || '/admin/api';
  const DAYS = ['28', '90', '365'];
  const daysOf = q => (DAYS.includes(String((q || {}).days)) ? String(q.days) : '28');

  // Local styles. Only proto.css tokens, scoped under .pg-gsc.
  const STYLE = `<style>
    .pg-gsc { display: flex; flex-direction: column; gap: 12px; }
    .pg-gsc .tbl td.k-id, .pg-gsc .pg-gsc-wrap { overflow-wrap: anywhere; word-break: break-word; }
    .pg-gsc .hl .hl-act { max-width: 100%; }
    .pg-gsc-fresh { font-size: 12.5px; color: var(--ink-3); margin: 0; line-height: 1.45; }
    .pg-gsc-sync { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; }
    .pg-gsc-sync .pg-gsc-fresh { flex: 1 1 260px; }
    .pg-gsc-sync-msg { flex: 1 0 100%; font-size: 13px; color: var(--ink-2); margin: 0; overflow-wrap: anywhere; }
    .pg-gsc-sync-msg:empty { display: none; }
    .pg-gsc-alert p { font-size: 13.5px; line-height: 1.5; color: var(--ink-2); margin: 0 0 10px; overflow-wrap: anywhere; }
    .pg-gsc-foot { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; }
    .pg-gsc-foot span { flex: 1 1 260px; }
    .pg-gsc code { font-size: 12px; overflow-wrap: anywhere; }
    .pg-gsc a.btn { text-decoration: none; }
    @container (max-width: 560px) { .pg-gsc .hl { flex-direction: column; } .pg-gsc .hl .hl-act { align-self: flex-start; } }
  </style>`;

  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const one = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const pct = r => one(Math.round(Number(r || 0) * 1000) / 10) + '%';
  const path = u => String(u).replace(/^https?:\/\/[^/]+/i, '') || '/';
  const ago = iso => (Proto.ago ? Proto.ago(iso) : '');
  const day = iso => (Proto.fmtDay ? Proto.fmtDay(iso) : iso);

  // Deltas: clicks and impressions in percent, CTR in points, position in places (lower is better, so a drop is up).
  const pctDelta = (cur, prev) => {
    if (!prev) return null;
    const d = Math.round((cur - prev) / prev * 100);
    return d > 0 ? ['up', `Up ${fmt(d)}%`] : d < 0 ? ['down', `Down ${fmt(-d)}%`] : ['flat', 'No change'];
  };
  const ptsDelta = (cur, prev, prevImp) => {
    if (!prevImp) return null;
    const d = Math.round((cur - prev) * 1000) / 10;
    return d > 0 ? ['up', `Up ${one(d)} pts`] : d < 0 ? ['down', `Down ${one(-d)} pts`] : ['flat', 'No change'];
  };
  const posDelta = (cur, prev) => {
    if (cur == null || prev == null) return null;
    const d = Math.round((prev - cur) * 10) / 10;
    return d > 0 ? ['up', `Up ${one(d)} places`] : d < 0 ? ['down', `Down ${one(-d)} places`] : ['flat', 'No change'];
  };

  // The server's message for a failed read, kept by the loader below.
  let failMsg = '';
  // A message to show once after a write, such as a Disconnect that did not go through.
  let flash = '';
  const REASONS = {
    state: 'That Connect link expired or was started in another session, so nothing was connected. Select Connect Search Console again.',
    denied: 'The Google sign in was cancelled, so nothing was connected.',
    failed: 'Google did not finish the sign in, so nothing was connected. Select Connect Search Console again.',
    notoken: 'Google did not give lasting access. Remove this app under Third party access in the Google account, then connect again.'
  };

  function failed(c) {
    const err = Proto.loadError('content', 'search');
    const msg = failMsg || (err === 503 ? 'Run the database migration (INSTALL.md step 3), then reload this page.' : '');
    // pg-stub marks a page that cannot show its data (the Workstream 0 checks look for it).
    const body = err === 503
      ? c.card({ body: c.locked({ title: 'Search Console is not available', body: c.esc(msg), level: 2 }) })
      : `<div class="card err"><div class="errmsg"><span>Could not load Search Console.${msg ? ' ' + c.esc(msg) : ''}</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
    return `<div class="pg-stub" data-stub="content/search">${body}</div>`;
  }

  function locked(c, x) {
    const need = 'It needs three things: <code>GOOGLE_OAUTH_CLIENT_ID</code> and <code>GOOGLE_OAUTH_CLIENT_SECRET</code> from the site\'s own Google OAuth app, that app set to "In production" (a "Testing" app loses access after 7 days), and a Google user with access to the site\'s Search Console property, who selects Connect.';
    const action = x.configured
      ? `<a class="btn primary" href="${c.esc(API)}/google/connect">${c.icon('search', '')}Connect Search Console</a>`
      : '<p>Add both settings in the hosting settings, then redeploy.</p>';
    return c.card({ body: c.locked({ title: 'Connect Search Console', level: 2, action,
      body: `See the clicks, impressions, queries and pages Google search sends to this site, from its own Search Console. ${need}` }) });
  }

  function alertCard(c, x) {
    if (!x.error) return '';
    const again = x.configured ? `<a class="btn" href="${c.esc(API)}/google/connect">Connect again</a>` : '';
    return `<div class="pg-gsc-alert" role="alert">${c.card({ title: 'Search Console needs attention', icon: 'lock', body: `<p>${c.esc(x.error)}</p>${again}` })}</div>`;
  }

  function freshLine(x) {
    const range = x.from && x.to ? `${day(x.from)} to ${day(x.to)}. ` : '';
    const sync = x.lastSyncAt ? `Last synced ${ago(x.lastSyncAt)}.` : 'Not synced yet.';
    return `${range}Google's final figures, about 3 days behind. ${sync}${x.syncing ? ' The 16 month backfill continues with the next run.' : ''}`;
  }

  // The freshness line with Sync now: one batch of the daily sync, under its lease, so a second click while one runs
  // does nothing on the server and says so here.
  function syncRow(c, x) {
    return `<div class="pg-gsc-sync"><p class="pg-gsc-fresh">${c.esc(freshLine(x))}</p>${c.btn('Sync now', { icon: 'pulse', attrs: 'type="button" data-gsc-sync' })}<p class="pg-gsc-sync-msg" role="status" aria-live="polite"></p></div>`;
  }

  function footer(c, x) {
    const who = x.property ? `Reads <strong class="pg-gsc-wrap">${c.esc(x.property)}</strong>. ` : '';
    return c.note(`<div class="pg-gsc-foot"><span>${who}Position is weighted by impressions. A query Google keeps private counts in the totals but is not listed. Disconnect removes the stored Google access; the data already synced stays.</span>${c.btn('Disconnect', { kind: 'quiet', attrs: 'type="button" data-gsc-disconnect' })}</div>`);
  }

  // Bars for the chart: days up to 60, weeks beyond (the last week ends on the last day).
  function bars(c, x) {
    const by = Array.isArray(x.byDay) ? x.byDay : [];
    if (by.length <= 60) return { unit: 'day', body: c.bars({ series: by, unit: 'day', noun: 'click', end: x.to }) };
    const n = Math.ceil(by.length / 7), weeks = Array(n).fill(0);
    by.forEach((v, i) => { weeks[n - 1 - Math.floor((by.length - 1 - i) / 7)] += v; });
    return { unit: 'week', body: c.bars({ series: weeks, unit: 'week', noun: 'click', end: x.to }) };
  }

  function queriesTable(c, list) {
    if (!list.length) return c.empty('No queries in this range yet.');
    return c.table({ sort: 2, cols: [{ label: 'Query', strong: true }, { label: 'Clicks', num: true }, { label: 'Impressions', num: true, bar: true }, { label: 'CTR', num: true }, { label: 'Position', num: true }, { label: 'Change', num: true }],
      rows: list.map(([q, cl, im, ctr, pos, ch]) => [q, cl, im, { html: pct(ctr), sort: ctr }, { html: one(pos), sort: pos },
        ch == null ? { html: '<span class="muted">New</span>', sort: -1e6 } : { html: c.delta(ch > 0 ? ['up', `Up ${one(ch)}`] : ch < 0 ? ['down', `Down ${one(-ch)}`] : ['flat', 'Same']), sort: ch }]) });
  }
  function pagesTable(c, list) {
    if (!list.length) return c.empty('No pages in this range yet.');
    return c.table({ sort: 2, cols: [{ label: 'Page', strong: true }, { label: 'Clicks', num: true }, { label: 'Impressions', num: true, bar: true }, { label: 'CTR', num: true }, { label: 'Position', num: true }],
      rows: list.map(([p, cl, im, ctr, pos]) => [{ html: c.esc(path(p)), sort: path(p) }, cl, im, { html: pct(ctr), sort: ctr }, { html: pos == null ? '' : one(pos), sort: pos == null ? 0 : pos }]) });
  }
  function moversTable(c, list, up) {
    if (!list.length) return c.empty(up ? 'No query moved up by enough to show.' : 'No query moved down by enough to show.');
    return c.table({ cols: [{ label: 'Query', strong: true }, { label: 'Before', num: true }, { label: 'Now', num: true }, { label: 'Impressions', num: true }],
      rows: list.map(([q, before, now, im]) => [q, { html: one(before), sort: before }, { html: one(now), sort: now }, im]) });
  }

  function searchPage({ c, x, query }) {
    if (!x) return STYLE + `<div class="pg-gsc">${failed(c)}</div>`;
    const parts = [];
    const reason = REASONS[(query || {}).google];
    if (flash) { parts.push(`<div role="status">${c.note(c.esc(flash))}</div>`); flash = ''; }
    if (reason) parts.push(`<div role="status">${c.note(c.esc(reason))}</div>`);
    if (!x.configured || !x.connected) {
      parts.push(locked(c, x));
      if (x.error && x.configured) parts.push(c.note(c.esc(x.error)));
      return STYLE + `<div class="pg-gsc">${parts.join('')}</div>`;
    }
    const T = x.totals || { clicks: 0, impressions: 0, ctr: 0, position: null, prev: {} }, P = T.prev || {};
    const days = Number(x.days) || 28, seg = c.seg('gsc-days', DAYS.map(d => [d, `${d} days`]), String(days));
    parts.push(alertCard(c, x));
    if (!T.impressions) {
      const line = x.lastSyncAt ? `No search data for ${c.esc(x.property || 'this property')} in the last ${fmt(days)} days yet.`
        : 'Connected. The first sync runs with the next daily run and backfills 16 months of Search Console data.';
      parts.push(c.hl(line, 'Highlights', seg));
      parts.push(syncRow(c, x));
      parts.push(c.card({ body: c.empty('No clicks or impressions yet. A new site can take a few weeks to show up in Google search.') }));
      parts.push(footer(c, x));
      return STYLE + `<div class="pg-gsc">${parts.join('')}</div>`;
    }
    const d = pctDelta(T.clicks, P.clicks);
    const vs = !d ? '' : d[0] === 'flat' ? `, about the same as the ${fmt(days)} days before` : `, ${d[1].toLowerCase()} from the ${fmt(days)} days before`;
    const line = `<strong>${fmt(T.clicks)} ${T.clicks === 1 ? 'click' : 'clicks'}</strong> from Google search in the last ${fmt(days)} days${vs}, from ${fmt(T.impressions)} impressions.${T.position != null ? ` Average position <strong>${one(T.position)}</strong>.` : ''}`;
    parts.push(c.hl(line, 'Highlights', seg));
    parts.push(syncRow(c, x));
    parts.push(c.tiles([
      c.tile({ label: 'Clicks', icon: 'cursor', value: T.clicks, delta: pctDelta(T.clicks, P.clicks) }),
      c.tile({ label: 'Impressions', icon: 'eye', value: T.impressions, delta: pctDelta(T.impressions, P.impressions) }),
      c.tile({ label: 'CTR', icon: 'pulse', value: Math.round(T.ctr * 1000) / 10, unit: '%', delta: ptsDelta(T.ctr, P.ctr || 0, P.impressions) }),
      c.tile({ label: 'Average position', icon: 'rank', value: T.position == null ? 'None yet' : Math.round(T.position * 10) / 10, delta: posDelta(T.position, P.position) })
    ]));
    const chart = bars(c, x), devices = Array.isArray(x.devices) ? x.devices : [];
    const devName = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Other';
    parts.push(c.row('21',
      `<div class="pg-gsc-chart">${c.card({ title: `Clicks ${c.byUnit(chart.unit)}`, icon: 'cursor', right: `${fmt(days)} days`, body: chart.body })}</div>`,
      c.card({ title: 'Devices', icon: 'device', right: 'Clicks', body: devices.length ? c.list(devices.map(([n, cl, im]) => [devName(n), cl, `${fmt(im)} impressions`])) : c.empty('No devices yet.') })));
    parts.push(c.card({ title: 'Queries', icon: 'search', right: 'Top 100 by impressions', body: queriesTable(c, Array.isArray(x.queries) ? x.queries : []) }));
    parts.push(c.card({ title: 'Pages', icon: 'page', right: 'Top 100 by impressions', body: pagesTable(c, Array.isArray(x.pages) ? x.pages : []) }));
    const M = x.movers || {};
    parts.push(c.row('11',
      c.card({ title: 'Moved up', icon: 'rank', right: 'Average position', body: moversTable(c, Array.isArray(M.up) ? M.up : [], true) }),
      c.card({ title: 'Moved down', icon: 'rank', right: 'Average position', body: moversTable(c, Array.isArray(M.down) ? M.down : [], false) })));
    parts.push(c.muted(`Movers compare the last ${fmt(days)} days with the ${fmt(days)} before, for queries with at least 50 impressions in both.`));
    parts.push(footer(c, x));
    return STYLE + `<div class="pg-gsc">${parts.join('')}</div>`;
  }

  function hydrate(root, ctx) {
    if (ctx.group !== 'content' || ctx.page !== 'search' || !ctx.x) return;
    // The chart's dates end on the last day of Search Console data (its end, x.to), which the app reads on a page with no period.
    const seg = root.querySelector('.lseg[data-seg="gsc-days"]');
    if (seg) seg.addEventListener('segchange', e => { if (e.detail && DAYS.includes(String(e.detail.value))) Proto.navigate(`content/search?days=${e.detail.value}`); });
    const sync = root.querySelector('[data-gsc-sync]');
    if (sync) sync.addEventListener('click', async () => {
      const msg = root.querySelector('.pg-gsc-sync-msg');
      const first = !sync.dataset.running;
      if (first) { sync.dataset.running = '1'; sync.lastChild.textContent = 'Syncing'; if (msg) msg.textContent = 'Syncing with Search Console. This can take a few minutes.'; }
      const r = await Proto.write('POST', 'content/search?action=sync', {});
      // A second click while the first runs: the server says a sync is already running, and the first carries on.
      if (!first) { if (msg && !r.ok) msg.textContent = r.message || 'A sync is already running.'; return; }
      delete sync.dataset.running;
      if (!r.ok) { sync.lastChild.textContent = 'Sync now'; if (msg) msg.textContent = r.message || 'Could not sync. Try again.'; return; }
      flash = r.body && r.body.more ? 'Synced a batch. More is left: the daily run carries on, or select Sync now again.' : 'Synced. The figures below are up to date.';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    const off = root.querySelector('[data-gsc-disconnect]');
    if (off) off.addEventListener('click', () => Proto.confirm({
      opener: off, title: 'Disconnect Search Console?', confirmLabel: 'Disconnect',
      text: 'The stored Google access is removed and Google is asked to revoke it. The data already synced stays, and the daily sync stops until someone connects again.',
      onConfirm: async () => {
        const r = await Proto.write('DELETE', 'content/search?grant=1');
        if (!r.ok) flash = `Could not disconnect. ${r.message || 'Try again.'}`;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      }
    }));
  }

  // The page's read. A failed read other than signed out also fetches the server's message once, so the page can
  // say what is wrong (before the migration, say), then fails as Proto.get did.
  function read(path) {
    failMsg = '';
    return Proto.get(path).catch(async err => {
      if (err && err.status !== 401 && err.status !== 0) {
        try {
          const r = await fetch(`${API}/${path}`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
          const b = await r.json();
          failMsg = b && typeof b.message === 'string' ? b.message.slice(0, 300) : '';
        } catch (e) { failMsg = ''; }
      }
      throw err;
    });
  }

  Proto.addPages('content', {
    pages: { search: searchPage },
    hydrate,
    load: page => (page === 'search' ? read(`content/search?days=${daysOf(Proto.query)}`) : null)
  });
})();
