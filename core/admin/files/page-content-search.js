/* Content, Search Console: clicks, impressions, queries and pages from the site's own Search Console, through Connect
   Search Console on the site's own Google OAuth app. Reads GET /admin/api/content/search?days=28|90|365 (core/server/gsc.ts)
   as ctx.x; the range is in the URL (#/content/search?days=90), so the page loader reads it from Proto.query.
     not set up      a locked card that names GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET and what else it needs
     not connected   the same card with Connect Search Console (a link to /admin/api/google/connect)
     connected       highlights, the range, Sync now, four tiles, clicks by day, devices, queries, pages, movers, and Disconnect
   Sync now is disabled while its request runs, so a double click sends one; a sync the daily run already holds answers
   with the server's lease message. A grant or sync that fails shows Google's message once, above the figures, with the remedy that fits it first: Turn on
   the Search Console API (x.fix, a link to Google's console) when the API is off in the Cloud project, else Connect
   again for a token or permission problem (x.reconnect). Connect again stays as a second action whenever there is an
   error. While there is one, the highlights and the empty state say no data has come yet because of it, never that the
   first sync is on its way or that a new site takes weeks. A failed read shows the server's own message.
   When the Google user can see properties but none is Your site (x.properties), the card offers them: one property is
   one click (Use it, and with Your site still this address also set Your site to its domain), several open a picker.
   Proto.pickSearchProperty and Proto.useSearchProperty are the same controls for Settings, Connections.
   After Connect, Google sends the person back here, with ?google=<reason> when it did not finish. */
(function () {
  const API = (globalThis.AdminConfig && globalThis.AdminConfig.api) || '/admin/api';
  const DAYS = ['28', '90', '365'];
  const daysOf = q => (DAYS.includes(String((q || {}).days)) ? String(q.days) : '28');

  // Local styles. Only proto.css tokens, scoped under .pg-gsc.
  const STYLE = `<style>
    .pg-gsc { display: flex; flex-direction: column; gap: 12px; }
    .pg-gsc .tbl td.k-id, .pg-gsc .pg-gsc-wrap { overflow-wrap: anywhere; word-break: break-word; }
    .pg-gsc-fresh { font-size: 12.5px; color: var(--ink-3); margin: 0; line-height: 1.45; }
    .pg-gsc-sync { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; }
    .pg-gsc-sync .pg-gsc-fresh { flex: 1 1 260px; }
    .pg-gsc-sync-msg { flex: 1 0 100%; font-size: 13px; color: var(--ink-2); margin: 0; overflow-wrap: anywhere; }
    .pg-gsc-sync-msg:empty { display: none; }
    .pg-gsc-alert p { font-size: 13.5px; line-height: 1.5; color: var(--ink-2); margin: 0 0 10px; overflow-wrap: anywhere; }
    .pg-gsc code { font-size: 12px; overflow-wrap: anywhere; }
    .pg-gsc a.btn { text-decoration: none; }
    .pg-gsc-acts { display: flex; flex-wrap: wrap; gap: 8px; }
    .pg-gsc .tbl td, .pg-gsc .tbl th { font-variant-numeric: tabular-nums; }
    .pg-gsc .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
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
  // What the Sync now row says once after a sync that failed: the reason itself is in the attention card, said once.
  let syncFlash = '';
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
      : c.setup('google', 'Set up Search Console');
    return c.card({ body: c.locked({ title: 'Connect Search Console', level: 2, action,
      body: `See the clicks, impressions, queries and pages Google search sends to this site, from its own Search Console. ${need}` }) });
  }

  const PICK_STYLE = `
    .fx .pg-gsc-pick { border: 0; margin: 0; padding: 0; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .fx .pg-gsc-pick legend { font-size: 13px; font-weight: 500; margin-bottom: 6px; padding: 0; }
    .fx .pg-gsc-pick label, .fx .pg-gsc-pick-site { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; align-items: start; min-height: 24px; padding: 7px 2px; font-size: 14px; line-height: 1.4; cursor: pointer; overflow-wrap: anywhere; }
    .fx .pg-gsc-pick input, .fx .pg-gsc-pick-site input { width: 18px; height: 18px; margin: 1px 0 0; accent-color: var(--accent); }
  `;
  // Keeping a property the grant can see, with no new Connect; site: true also sets Your site to its domain.
  Proto.useSearchProperty = (property, site) => Proto.write('POST', 'content/search?action=property', { property, site: !!site });
  const domainOf = prop => String(prop).toLowerCase().replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  // The controls for a no-match error: one property is one click, several open the picker.
  Proto.propertyActions = (c, list, siteFromHost) => !list || !list.length ? '' : list.length === 1
    ? `${c.btn(`Use ${list[0]}`, { kind: 'primary', attrs: `type="button" data-gsc-use="${c.esc(list[0])}" data-gsc-site="${siteFromHost ? '1' : ''}"` })}`
    : c.btn('Pick a property', { kind: 'primary', attrs: `type="button" data-gsc-pick data-gsc-list="${c.esc(list.join('\n'))}" data-gsc-site="${siteFromHost ? '1' : ''}"` });
  Proto.propertyNote = (list, siteFromHost) => list && list.length === 1 && siteFromHost ? `Use ${list[0]} also sets Your site to ${domainOf(list[0])}.` : '';
  // The picker: one radio per property, and whether to set Your site to its domain (ticked while Your site is still this
  // address). Resolves to the write's answer, or null when cancelled.
  Proto.pickSearchProperty = (opener, list, siteFromHost) => new Promise(resolve => {
    const c = Proto.c;
    let busy = false, done = false;
    const sh = Proto.sheet({ opener, title: 'Pick the Search Console property', saveLabel: 'Use this property', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const on = sh.body.querySelector('input[name="gsc-prop"]:checked');
      if (!on) { err('Pick a property.', sh.body.querySelector('input[name="gsc-prop"]')); return false; }
      busy = true;
      Proto.useSearchProperty(on.value, sh.body.querySelector('#gsc-site').checked).then(r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not keep that property. Try again.', on); return; }
        done = true; sh.close(); resolve(r);
      });
      return false;
    } });
    // Its own styles, since the picker also opens on Settings, where this page's are not loaded.
    sh.body.innerHTML = `<style>${PICK_STYLE}</style><fieldset class="pg-gsc-pick"><legend>Properties this Google user can see</legend>${list.map((x, i) => `<label><input type="radio" name="gsc-prop" value="${c.esc(x)}"${i === 0 ? ' checked' : ''}><span>${c.esc(x)}</span></label>`).join('')}</fieldset>
      <label class="pg-gsc-pick-site"><input type="checkbox" id="gsc-site"${siteFromHost ? ' checked' : ''}><span>Also set Your site to this property's domain, so AI answer checks look for it</span></label>`;
    sh.host.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => { if (!done) resolve(null); }));
  });
  // Clicks on those controls, wherever they are (this page or Settings). onDone(message) draws the page again.
  Proto.onPropertyClick = async (b, onDone) => {
    if (b.matches('[data-gsc-use]')) {
      b.setAttribute('aria-disabled', 'true');
      const r = await Proto.useSearchProperty(b.dataset.gscUse, b.dataset.gscSite === '1');
      onDone(r.ok ? `Using ${r.body.property}.${b.dataset.gscSite === '1' ? ` Your site is now ${r.body.domain}.` : ''} Select Sync now to pull its data.` : (r.message || 'Could not keep that property. Try again.'));
      return;
    }
    const list = String(b.dataset.gscList || '').split('\n').filter(Boolean);
    const r = await Proto.pickSearchProperty(b, list, b.dataset.gscSite === '1');
    if (r) onDone(`Using ${r.body.property}. Select Sync now to pull its data.`);
  };

  // The remedy that fits the error comes first. Connect again is always there while an error is stored, as the way out
  // when the first remedy does not clear it.
  function alertCard(c, x) {
    if (!x.error) return '';
    const list = Array.isArray(x.properties) ? x.properties : [];
    if (list.length) {
      const pick = Proto.propertyActions(c, list, !!x.siteFromHost);
      const note = Proto.propertyNote(list, !!x.siteFromHost);
      const again = x.configured ? `<a class="btn" href="${c.esc(API)}/google/connect" data-gsc-reconnect>Connect again</a>` : '';
      return `<div class="pg-gsc-alert" role="alert">${c.card({ title: 'Pick the property to read', icon: 'lock',
        body: `<p>${c.esc(x.error)}</p>${note ? `<p>${c.esc(note)}</p>` : ''}<div class="pg-gsc-acts">${pick}<a class="btn" href="#/settings/connections?setup=site" data-gsc-site-link>Set your site</a>${again}</div>` })}</div>`;
    }
    const fix = x.fix && x.fix.url ? x.fix : null;
    const again = x.configured ? `<a class="btn${!fix && x.reconnect ? ' primary' : ''}" href="${c.esc(API)}/google/connect" data-gsc-reconnect>Connect again</a>` : '';
    const turnOn = fix ? `<a class="btn primary" href="${c.esc(fix.url)}" target="_blank" rel="noopener noreferrer" data-gsc-fix>Turn on the Search Console API<span class="sr-only"> (opens Google Cloud in a new tab)</span></a>` : '';
    const acts = fix || x.reconnect ? turnOn + again : again;
    return `<div class="pg-gsc-alert" role="alert">${c.card({ title: fix ? 'Turn on the Search Console API' : 'Search Console needs attention', icon: 'lock',
      body: `<p>${c.esc(fix ? fix.text : x.error)}</p><div class="pg-gsc-acts">${acts}</div>` })}</div>`;
  }

  function freshLine(x) {
    const range = x.from && x.to ? `${day(x.from)} to ${day(x.to)}. ` : '';
    const sync = x.lastSyncAt ? `Last synced ${ago(x.lastSyncAt)}.` : 'Not synced yet.';
    return `${range}Google's final figures, about 3 days behind. ${sync}${x.syncing ? ' The 16 month backfill continues with the next run.' : ''}`;
  }

  // The freshness line with Sync now: one batch of the daily sync, under its lease, so a second click while one runs
  // does nothing on the server and says so here.
  function syncRow(c, x) {
    const said = syncFlash; syncFlash = '';
    return `<div class="pg-gsc-sync"><p class="pg-gsc-fresh">${c.esc(freshLine(x))}</p>${c.btn('Sync now', { icon: 'pulse', attrs: 'type="button" data-gsc-sync' })}<p class="pg-gsc-sync-msg" role="status" aria-live="polite">${c.esc(said)}</p></div>`;
  }

  // Bars for the chart: days up to 60, weeks beyond (the last week ends on the last day).
  function bars(c, x) {
    const by = Array.isArray(x.byDay) ? x.byDay : [];
    if (by.length <= 60) return { unit: 'day', body: c.bars({ series: by, unit: 'day', noun: 'click', end: x.to }) };
    const n = Math.ceil(by.length / 7), weeks = Array(n).fill(0);
    by.forEach((v, i) => { weeks[n - 1 - Math.floor((by.length - 1 - i) / 7)] += v; });
    return { unit: 'week', body: c.bars({ series: weeks, unit: 'week', noun: 'click', end: x.to }) };
  }

  // The position change: positive means the position number got smaller (moved up). No earlier data reads as New.
  function changeCell(c, ch) {
    return ch == null ? { html: '<span class="muted">New</span>', sort: -1e6 }
      : { html: c.delta(ch > 0 ? ['up', `Up ${one(ch)}`] : ch < 0 ? ['down', `Down ${one(-ch)}`] : ['flat', 'Same']), sort: ch };
  }
  // A query opens its own card (page-content-map.js).
  const queryCell = (c, q, row) => ({ html: `<button type="button" class="itemlink" data-gsc-q="${c.esc(q)}" data-gsc-row="${c.esc(JSON.stringify(row))}" aria-haspopup="dialog">${c.esc(q)}</button>`, sort: q });
  function queriesTable(c, list) {
    if (!list.length) return c.empty('No queries in this range yet.');
    return c.table({ sort: 2, cols: [{ label: 'Query', strong: true }, { label: 'Clicks', num: true }, { label: 'Impressions', num: true, bar: true }, { label: 'CTR', num: true }, { label: 'Position', num: true }, { label: 'Change', num: true }],
      rows: list.map(([q, cl, im, ctr, pos, ch]) => [queryCell(c, q, { clicks: cl, impressions: im, ctr, position: pos }), cl, im, { html: pct(ctr), sort: ctr }, { html: one(pos), sort: pos }, changeCell(c, ch)]) });
  }
  function pagesTable(c, list) {
    if (!list.length) return c.empty('No pages in this range yet.');
    // The server sends no earlier position for pages, so a Change column would read New on every row: it shows only when a row has one.
    const moved = list.some(r => r[5] != null);
    const cols = [{ label: 'Page', strong: true }, { label: 'Clicks', num: true }, { label: 'Impressions', num: true, bar: true }, { label: 'CTR', num: true }, { label: 'Position', num: true }];
    if (moved) cols.push({ label: 'Change', num: true });
    return c.table({ sort: 2, cols,
      rows: list.map(([p, cl, im, ctr, pos, ch]) => [{ html: c.pageLink(path(p)), sort: path(p) }, cl, im, { html: pct(ctr), sort: ctr }, { html: pos == null ? '' : one(pos), sort: pos == null ? 0 : pos }].concat(moved ? [changeCell(c, ch)] : [])) });
  }
  function moversTable(c, list, up) {
    if (!list.length) return c.empty(up ? 'No query moved up by enough to show.' : 'No query moved down by enough to show.');
    return c.table({ cols: [{ label: 'Query', strong: true }, { label: 'Before', num: true }, { label: 'Now', num: true }, { label: 'Impressions', num: true }],
      rows: list.map(([q, before, now, im]) => [queryCell(c, q, { impressions: im, position: now, before }), { html: one(before), sort: before }, { html: one(now), sort: now }, im]) });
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
      // With an error stored, the reason there is no data is that error, not a sync still to come or a new site.
      const line = x.error ? 'No search data yet: Search Console has not answered a sync. What to do is above.'
        : x.lastSyncAt ? `No search data for ${c.esc(x.property || 'this property')} in the last ${fmt(days)} days yet.`
        : 'Connected. The first sync runs with the next daily run and backfills 16 months of Search Console data.';
      parts.push(c.hl(line, 'Highlights', seg));
      parts.push(syncRow(c, x));
      parts.push(c.card({ body: c.empty(x.error ? 'Nothing to show until a sync finishes.' : 'No clicks or impressions yet. A new site can take a few weeks to show up in Google search.') }));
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
    return STYLE + `<div class="pg-gsc">${parts.join('')}</div>`;
  }

  function hydrate(root, ctx) {
    if (ctx.group !== 'content' || ctx.page !== 'search' || !ctx.x) return;
    // The chart's dates end on the last day of Search Console data (its end, x.to), which the app reads on a page with no period.
    const seg = root.querySelector('.lseg[data-seg="gsc-days"]');
    if (seg) seg.addEventListener('segchange', e => { if (e.detail && DAYS.includes(String(e.detail.value))) Proto.navigate(`content/search?days=${e.detail.value}`); });
    const pg = root.querySelector('.pg-gsc');
    if (pg && !pg.dataset.qReady) {
      pg.dataset.qReady = '1';
      pg.addEventListener('click', e => {
        const b = e.target.closest('[data-gsc-q]'); if (!b) return;
        let row = {}; try { row = JSON.parse(b.dataset.gscRow); } catch (err) { /* the numbers are left out */ }
        Proto.openQuery(b, b.dataset.gscQ, row);
      });
    }
    const sync = root.querySelector('[data-gsc-sync]');
    if (sync) sync.addEventListener('click', async () => {
      // One request at a time: the button is disabled while its sync runs, as Run now is, so a double click sends one.
      if (sync.getAttribute('aria-disabled') === 'true') return;
      const msg = root.querySelector('.pg-gsc-sync-msg');
      sync.setAttribute('aria-disabled', 'true'); sync.lastChild.textContent = 'Syncing';
      if (msg) msg.textContent = 'Syncing with Search Console. This can take a few minutes.';
      const r = await Proto.write('POST', 'content/search?action=sync', {});
      sync.removeAttribute('aria-disabled');
      // A sync Google refused: draw the page again, so the attention card shows the reason, once, with its remedy.
      if (!r.ok && r.status === 502) { syncFlash = 'The sync did not finish. What to do is in the card above.'; window.dispatchEvent(new HashChangeEvent('hashchange')); return; }
      if (!r.ok) { sync.lastChild.textContent = 'Sync now'; if (msg) msg.textContent = r.message || 'Could not sync. Try again.'; return; }
      flash = r.body && r.body.more ? 'Synced a batch. More is left: the daily run carries on, or select Sync now again.' : 'Synced. The figures below are up to date.';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    root.querySelectorAll('[data-gsc-use], [data-gsc-pick]').forEach(b => b.addEventListener('click', () => {
      if (b.getAttribute('aria-disabled') === 'true') return;
      Proto.onPropertyClick(b, said => { flash = said; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    }));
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
