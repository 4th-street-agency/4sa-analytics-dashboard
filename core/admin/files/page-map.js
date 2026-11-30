/* Page map: every live page of the site on one canvas, from GET /admin/api/page-map (core/server/page-map.ts) as
   ctx.x. A group header card per section and a 240px card per page, which can be dragged into place; the places and
   the view are kept in this browser (localStorage, per site). Pan and zoom are Proto.maps.panZoom (proto-map.js), with
   the wheel panning and Cmd or Ctrl with the wheel zooming toward the cursor, 0.2x to 2.4x.
   Groups: Home for "/", the configured groups (AdminConfig.pageMap.groups, see INSTALL.md), Pages for a top-level page
   with nothing under it, then one group per first path segment, title-cased, then Redirects for old URLs the URL map
   retires or redirects. A card opens a sheet with its numbers, top queries, open issues, the URL map's row and the live
   page. The toolbar has search (path, title, decision and note), zoom, 100%, Fit, Reset layout, and Import URL map
   (Replace and Remove once one is imported). Only dashboard CSS variables, so dark mode follows.
   Review (GET and POST /admin/api/review, core/server/review.ts): when that route answers, a card also shows its open
   comment count and its review status, the sheet gets a Review section (status, the sign-off switch, the page's open
   comments with Resolve), and the toolbar gets "Not yet approved" and "Open items". The open items and the approver's
   name come from AdminConfig.review. When the route answers 401, 503 or anything but a good 200, none of this shows
   and the map is exactly as it was. The state is read again every 30 seconds and when the window takes focus, only
   while this page is open.
   Review queue (GET ?action=queue, POST ?action=approve and ?action=handoff on the same route, core/server/review-queue.ts):
   when the queue has rows, a "Waiting for review" strip tops the page with one row per queued page (kind, state, open
   comments, approval, "Open to comment"), a queued page that is not live gets a card in the "Waiting for review" group,
   a live page with a queued change gets the flag "Change waiting for review", and the sheet of a queued page shows its
   queue details, the approval switch and the comments, the ones left on the review site labelled. */
(function () {
  const STYLE = `<style>
    .pm { position: relative; }
    .pm-bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 10px 14px; border-bottom: 1px solid var(--line); }
    .pm-search { flex: 1 1 240px; min-width: 0; max-width: 30rem; }
    .pm-search input { width: 100%; box-sizing: border-box; height: 34px; padding: 0 12px; border: 1px solid var(--line-2); border-radius: 10px; background: var(--card); color: var(--ink); font: inherit; font-size: 13px; }
    .pm-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .pm-tools .btn { min-height: 32px; min-width: 32px; padding: 6px 10px; font-size: 12.5px; }
    .pm-tools .btn:focus-visible, .pm-search input:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
    .pm-tools .btn svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; }
    .pm-pct { min-width: 44px; text-align: center; font-size: 12px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
    .pm-sep { width: 1px; align-self: stretch; background: var(--line); margin: 2px 2px; }
    .pm-notes { flex: none; display: flex; flex-direction: column; gap: 4px; padding: 8px 14px; border-bottom: 1px solid var(--line); font-size: 12.5px; line-height: 1.45; color: var(--ink-2); }
    .pm-notes p { margin: 0; overflow-wrap: anywhere; }
    .pm-notes .warn { color: var(--ink); }
    .pm-notes .warn b { color: var(--warn-ink); }
    .pm-notes a { color: var(--ink); font-weight: 600; }
    .pm-stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; background-color: var(--canvas); touch-action: none; cursor: grab; user-select: none; -webkit-user-select: none; overscroll-behavior: none;
      --pm-gs: 24px; --pm-gx: 0px; --pm-gy: 0px; --pm-gr: 1px;
      background-image: radial-gradient(circle, color-mix(in oklch, var(--ink) 16%, transparent) var(--pm-gr), transparent calc(var(--pm-gr) + .3px));
      background-size: var(--pm-gs) var(--pm-gs); background-position: var(--pm-gx) var(--pm-gy); }
    .pm-stage.drag { cursor: grabbing; }
    .pm-world { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
    .pm-head, .pm-card { position: absolute; box-sizing: border-box; width: 240px; border: 1px solid var(--line); border-radius: 12px; transition: transform 160ms ease, box-shadow 160ms ease; }
    .pm-head { display: flex; align-items: baseline; justify-content: space-between; gap: 4px 12px; padding: 11px 12px; background: var(--raised); box-shadow: var(--pill-shadow); cursor: grab; }
    .pm-head h2 { flex: 1 1 auto; min-width: 0; margin: 0; font-size: 12.5px; font-weight: 650; letter-spacing: .06em; text-transform: uppercase; color: var(--ink); overflow-wrap: anywhere; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .pm-head p { flex: none; margin: 0; font-size: 12px; color: var(--ink-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .pm-card { display: flex; flex-direction: column; align-items: stretch; gap: 6px; padding: 11px 12px; background: var(--card); color: var(--ink); font: inherit; text-align: left; cursor: grab; box-shadow: var(--pill-shadow); }
    .pm-card:hover { transform: translateY(-2px); box-shadow: var(--shadow-lift); border-color: var(--line-2); }
    .pm-card:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
    .pm-card.dragging, .pm-head.dragging { z-index: 4; cursor: grabbing; transform: translateY(-4px); box-shadow: var(--shadow-lift); }
    .pm-card[hidden] { display: none; }
    .pm-card.off { border-style: dashed; }
    .pm-path { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12px; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; word-break: break-all; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
    .pm-title { font-size: 12.5px; color: var(--ink-2); line-height: 1.35; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .pm-nums { display: grid; grid-template-columns: minmax(0, .8fr) minmax(0, .8fr) minmax(0, 1.5fr); gap: 2px 8px; font-size: 11.5px; line-height: 1.3; color: var(--ink-3); }
    .pm-nums > span { min-width: 0; white-space: nowrap; }
    .pm-nums b { display: block; font-size: 13.5px; font-weight: 650; color: var(--ink); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; }
    .pm-flags { display: flex; flex-wrap: wrap; gap: 4px; }
    .pm-flags .pill { font-size: 11px; padding: 2px 7px; }
    .pm-mig { font-size: 12px; line-height: 1.4; color: var(--ink-2); border-top: 1px solid var(--line); padding-top: 6px; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
    .pm-mig b { color: var(--ink); font-weight: 650; }
    .pm-hint { position: absolute; left: 14px; bottom: 12px; right: 14px; margin: 0; pointer-events: none; font-size: 11.5px; color: var(--ink-3); }
    .pm-hint span { background: color-mix(in oklch, var(--canvas) 85%, transparent); padding: 2px 6px; border-radius: 6px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .pm-msg { position: absolute; inset: 0; display: grid; place-items: center; padding: 24px; }
    .pm-msg > div { max-width: 30rem; text-align: center; font-size: 14px; line-height: 1.5; color: var(--ink-2); display: flex; flex-direction: column; gap: 12px; align-items: center; }
    .pm-msg .card { width: 100%; text-align: left; }
    .pm-det { display: flex; flex-direction: column; gap: 18px; font-size: 13.5px; line-height: 1.5; }
    .pm-det h3 { margin: 0 0 6px; font-size: 12px; font-weight: 600; color: var(--ink-3); }
    .pm-det p { margin: 0; overflow-wrap: anywhere; }
    .pm-det dl { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 10px 14px; margin: 0; }
    .pm-det dl + p { margin-top: 12px; }
    .pm-det dt { font-size: 12px; color: var(--ink-3); }
    .pm-det dd { margin: 0; font-size: 16px; font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .pm-det ul { list-style: none; margin: 0; padding: 0; }
    .pm-det li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; padding: 8px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
    .pm-det li:first-child { border-top: 0; padding-top: 0; }
    .pm-det li > span:first-child { min-width: 0; flex: 1 1 180px; }
    .pm-det .q { font-variant-numeric: tabular-nums; color: var(--ink-2); font-size: 12.5px; }
    .pm-det .pm-open { align-self: flex-start; }
    .pm-det a:not(.btn) { color: var(--ink); font-weight: 600; }
    .pm-det code { font-size: 12px; overflow-wrap: anywhere; }
    .pm-imp p { margin: 0; font-size: 13.5px; line-height: 1.5; color: var(--ink-2); }
    .pm-imp input[type=file] { font: inherit; font-size: 13px; color: var(--ink); max-width: 100%; }
    .pm-q { flex: none; max-height: 40vh; overflow-y: auto; padding: 12px 14px; border-bottom: 1px solid var(--line); background: var(--raised); }
    .pm-q-h { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0 0 4px; }
    .pm-q-h h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; font-weight: 650; color: var(--ink); }
    .pm-q-site { margin: 0; font-size: 12.5px; line-height: 1.4; color: var(--ink-2); }
    .pm-q-l { list-style: none; margin: 0; padding: 0; }
    .pm-q-r { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 4px 16px; padding: 10px 0; border-top: 1px solid var(--line); }
    .pm-q-r:first-child { border-top: 0; }
    .pm-q-main { min-width: 0; display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; line-height: 1.4; color: var(--ink-2); }
    .pm-q-top { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
    .pm-q-t { min-height: 24px; padding: 0; border: 0; background: none; color: var(--ink); font: inherit; font-size: 13.5px; font-weight: 650; text-align: left; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; overflow-wrap: anywhere; }
    .pm-q-t:focus-visible, .pm-q-r .btn:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
    .pm-q-main p { margin: 0; overflow-wrap: anywhere; }
    .pm-q-meta { display: flex; flex-wrap: wrap; gap: 2px 16px; }
    .pm-q-st.clash { color: var(--warn-ink); }
    .pm-q-r .btn { min-height: 32px; padding: 6px 10px; font-size: 12.5px; }
    .pm-q-say { grid-column: 1 / -1; margin: 0; font-size: 12.5px; line-height: 1.4; color: var(--warn-ink); }
    .pm-q-say:empty { display: none; }
    .pm-det .pm-qs { display: flex; flex-direction: column; gap: 8px; }
    .pm-det .pm-qs h3 { margin: 0; }
    .pm-det .pm-qs .pm-qval { font-size: 12.5px; color: var(--ink-2); overflow-wrap: anywhere; }
    .pm-det .pm-qs .switch { margin: 0; }
    .pm-det .pm-qs .tog:focus-visible, .pm-det .pm-qs .btn:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
    .pm-det .pm-qs .pm-qsay { margin: 0; font-size: 12.5px; line-height: 1.4; color: var(--warn-ink); }
    .pm-det .pm-qs .pm-qsay:empty { display: none; }
    .pm-rcrv { margin: 0; }
    @media (prefers-reduced-motion: reduce) { .pm-card, .pm-head { transition: none; } .pm-card:hover, .pm-card.dragging, .pm-head.dragging { transform: none; } }
    @container (max-width: 720px) {
      .pm-bar { padding: 8px 10px; }
      .pm-search { flex-basis: 100%; max-width: none; }
      .pm-tools { width: 100%; }
      .pm-tools .btn { flex: 1 1 auto; justify-content: center; }
      .pm-sep { display: none; }
      .pm-hint { display: none; }
      .pm-notes { padding: 8px 10px; }
      .pm-q { padding: 10px; }
      .pm-q-r { grid-template-columns: minmax(0, 1fr); }
      .pm-q-r .btn { justify-self: start; }
    }
  </style>`;

  const MIN = 0.2, MAX = 2.4, GRID = 24, CARD_W = 240, GAP = 16, GROUP_GAP = 40, PER_COLUMN = 10, PAD = 24, LAYOUT = 'v1';
  const SOURCE = { sitemap: 'Sitemap', search: 'Search Console', visits: 'Visits', crawl: 'Site health crawl' };
  const fin = v => typeof v === 'number' && isFinite(v);
  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many || one + 's'}`;
  const tz = () => (globalThis.AdminConfig || {}).timezone;
  const day = ymd => { try { return new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (err) { return ymd; } };
  const when = iso => { try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: tz() }); } catch (err) { return ''; } };
  const ICON = {
    out: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12h14"/></svg>',
    in: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"/></svg>'
  };
  let notice = '', focusAfter = '';

  // ---------- Review state ----------
  // What /admin/api/review?action=state last answered. on is false until it answers well, and again after any failure.
  const POLL_MS = 30000, SAVE_FAILED = 'Could not save';
  const REVIEW_LABEL = { draft: 'Draft', in_progress: 'In progress', approved: 'Ready for review', live: 'Live' };
  const REVIEW_KIND = { draft: 'neutral', in_progress: 'warn', approved: 'good', live: 'acc' };
  const RV = { on: false, status: new Map(), signoff: new Map(), counts: new Map(), comments: new Map(), busy: 0 };
  let onlyUnapproved = false;
  // The page key the server uses: lower case, no query, no fragment, no trailing slash, "/" stays "/".
  const keyOf = path => { const k = String(path == null ? '' : path).split('#')[0].split('?')[0].toLowerCase().replace(/\/+$/, ''); return k || '/'; };
  const rows = o => o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o).filter(([, v]) => v && typeof v === 'object') : [];
  function ingest(b) {
    if (!b || typeof b !== 'object' || b.ok === false || !b.status || typeof b.status !== 'object') return false;
    RV.status = new Map(rows(b.status).filter(([, v]) => REVIEW_LABEL[v.status]));
    RV.signoff = new Map(rows(b.signoff));
    RV.counts = new Map(Object.entries(b.counts && typeof b.counts === 'object' ? b.counts : {}).filter(([, n]) => fin(n) && n > 0));
    return true;
  }
  const readState = () => Proto.get('review?action=state', { force: true });
  // Read with the page: never rejects. Any failure leaves the review parts off.
  const reviewLoad = () => readState().then(b => { RV.on = ingest(b); }, () => { RV.on = false; }).then(() => RV.on ? queueLoad() : queueClear());
  const pageApproved = key => { const r = RV.signoff.get(key); return !!(r && r.approved); };
  // A live page is past review, whatever its sign-off switch says. A page in the queue is past it when its queued version is approved.
  const pagePast = key => { const st = RV.status.get(key), q = queued(key); return q ? q.approved : pageApproved(key) || !!(st && st.status === 'live'); };
  const rvCfg = () => { const r = (globalThis.AdminConfig || {}).review; return r && typeof r === 'object' ? r : {}; };
  const approver = () => { const a = rvCfg().approver; return typeof a === 'string' && a.trim() ? a.trim().slice(0, 60) : 'client'; };
  const slugOf = t => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const itemKey = i => '/open-item/' + i.slug;
  function openItems() {
    const list = rvCfg().openItems, seen = new Set();
    return (Array.isArray(list) ? list : []).filter(i => i && typeof i.title === 'string' && slugOf(i.title))
      .map(i => ({ title: i.title.trim(), slug: slugOf(i.title), done: !!i.done })).filter(i => !seen.has(i.slug) && seen.add(i.slug));
  }
  // A saved row beats the config's own done flag.
  const itemOn = i => { const r = RV.signoff.get(itemKey(i)); return r ? !!r.approved : i.done; };
  const itemsLabel = () => { const all = openItems(), left = all.filter(i => !itemOn(i)).length; return left ? `Open items (${left} left)` : 'Open items (all done)'; };
  const stamp = iso => { try { return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz() }); } catch (err) { return ''; } };
  const safeUrl = u => typeof u === 'string' && /^(\/(?!\/)|https?:\/\/)/.test(u) ? u : '';

  // ---------- The review queue ----------
  // What /admin/api/review?action=queue last answered: the open rows (core/server/review-queue.ts QueueRow) by page key, and
  // the review site's last build. Empty until it answers well, and again after any failure.
  const QU = { rows: [], map: new Map(), site: null, say: new Map(), sig: '' };
  const KIND_LABEL = { new: 'New page', changed: 'Change to a live page' };
  const NO_SITE = 'No review site is set for this site yet.';
  const readQueue = () => Proto.get('review?action=queue', { force: true });
  function ingestQueue(b) {
    if (!b || typeof b !== 'object' || b.ok === false || !Array.isArray(b.rows)) return false;
    QU.rows = b.rows.filter(r => r && typeof r === 'object' && typeof r.path === 'string' && r.path && (r.kind === 'new' || r.kind === 'changed') && r.state !== 'shipped' && r.state !== 'removed');
    QU.map = new Map(QU.rows.map(r => [keyOf(r.path), r]));
    QU.site = b.site && typeof b.site === 'object' ? b.site : null;
    return true;
  }
  const queueClear = () => { QU.rows = []; QU.map = new Map(); QU.site = null; };
  const queueLoad = () => readQueue().then(b => { if (!ingestQueue(b)) queueClear(); }, queueClear);
  const queued = key => RV.on ? QU.map.get(key) || null : null;
  const rowTitle = r => String(r.title || r.path);
  const signature = () => QU.rows.map(r => r.kind + ':' + keyOf(r.path)).sort().join('|');
  function ago(iso) {
    const t = new Date(iso).getTime();
    if (!isFinite(t)) return '';
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `${plural(m, 'minute')} ago`;
    if (m < 1440) return `${plural(Math.round(m / 60), 'hour')} ago`;
    if (m < 43200) return `${plural(Math.round(m / 1440), 'day')} ago`;
    return when(iso);
  }
  function siteLine(site) {
    if (!site || !site.sha) return 'Review site not built yet';
    if (site.deployed === false) return `The last review build did not deploy${site.note ? ': ' + site.note : '.'}`;
    return `Review site updated ${site.builtAt ? ago(site.builtAt) : ''}`.trim();
  }
  function stateText(r) {
    if (r.state === 'on_review_site') return 'On the review site';
    if (r.state !== 'clash') return 'Waiting for the review site';
    const why = r.clash && r.clash.reason;
    if (why === 'build') return 'Not on the review site yet: the review site does not build with this page.';
    if (why === 'missing') return 'Not on the review site yet: its branch was not found.';
    const other = r.clash && r.clash.with ? (QU.rows.find(o => o.branch === r.clash.with) || {}).title || r.clash.with : 'the rest of the site';
    return `Not on the review site yet: it changes the same files as ${other}.`;
  }
  const approvalText = r => r.approved ? `Approved by ${r.approvedBy || approver()}` : r.approvedEarlier ? 'Approved an earlier version' : '';
  const commentsText = r => r.openComments > 0 ? plural(r.openComments, 'open comment') : 'No open comments';
  const sayOf = key => QU.say.get(key) || '';
  const setSay = (key, t) => {
    if (t) QU.say.set(key, t); else QU.say.delete(key);
    document.querySelectorAll('[data-qsay]').forEach(n => { if (n.dataset.qsay === key) n.textContent = t; });
  };
  function stripRow(c, r) {
    const key = keyOf(r.path), appr = approvalText(r), title = rowTitle(r);
    return `<li class="pm-q-r" data-pm-q-row="${c.esc(key)}"><div class="pm-q-main">
      <span class="pm-q-top"><button type="button" class="pm-q-t" data-pm-q-title="${c.esc(key)}">${c.esc(title)}</button>${c.pill(r.kind === 'new' ? 'acc' : 'neutral', KIND_LABEL[r.kind])}</span>
      <div class="pm-q-meta"><p class="pm-q-st${r.state === 'clash' ? ' clash' : ''}">${c.esc(stateText(r))}</p><p>${c.esc(commentsText(r))}${appr ? `. ${c.esc(appr)}` : ''}</p></div></div>
      <button type="button" class="btn" data-pm-q-comment="${c.esc(key)}" aria-label="Open to comment: ${c.esc(title)}">Open to comment</button>
      <p class="pm-q-say" role="status" aria-live="polite" data-qsay="${c.esc(key)}">${c.esc(sayOf(key))}</p></li>`;
  }
  function stripHtml(c) {
    if (!RV.on || !QU.rows.length) return '';
    return `<section class="pm-q" data-pm-q aria-labelledby="pm-q-h"><div class="pm-q-h"><h2 id="pm-q-h">Waiting for review ${c.pill('neutral', fmt(QU.rows.length))}</h2><p class="pm-q-site" data-pm-q-site>${c.esc(siteLine(QU.site))}</p></div>
      <ul class="pm-q-l">${QU.rows.map(r => stripRow(c, r)).join('')}</ul></section>`;
  }
  // Queued pages the map does not list yet: a new page that has no card, live or not, of its own.
  function queuedPages(x) {
    const have = new Set(x.pages.map(p => keyOf(p.path)));
    return RV.on ? QU.rows.filter(r => r.kind === 'new' && !have.has(keyOf(r.path))).map(r => ({ path: r.path, title: rowTitle(r), live: false, sources: [], queued: r })) : [];
  }
  function queuedCardHtml(c, p) {
    const r = p.queued, key = keyOf(p.path), appr = approvalText(r);
    const search = [p.path, p.title, r.branch, stateText(r)].join(' ').toLowerCase();
    const pills = [c.pill(r.state === 'clash' ? 'warn' : r.state === 'on_review_site' ? 'good' : 'neutral', r.state === 'clash' ? 'Not on the review site yet' : stateText(r))];
    if (r.openComments > 0) pills.push(c.pill('acc', plural(r.openComments, 'comment')));
    if (appr) pills.push(c.pill(r.approved ? 'good' : 'neutral', appr));
    return `<button type="button" class="pm-card off" data-pm-card="${c.esc(p.path)}" data-pm-key="${c.esc(key)}" data-search="${c.esc(search)}">
      <span class="pm-path">${c.esc(p.path)}</span><span class="pm-title">${c.esc(p.title)}</span><span class="pm-flags">${pills.join('')}</span></button>`;
  }
  // One place opens the review site's copy of a page. The tab opens inside the click, before the request, so no
  // pop-up blocker stops it; the answer then points it at the address.
  const busyHandoff = new Set();
  async function handoff(row) {
    const key = keyOf(row.path);
    if (busyHandoff.has(key)) return;
    busyHandoff.add(key); setSay(key, '');
    const tab = window.open('', '_blank');
    if (tab) { try { tab.opener = null; } catch (err) { /* the tab stays blank until it is sent */ } }
    let r;
    try { r = await Proto.write('POST', 'review?action=handoff', { page: row.path }); } catch (err) { r = { ok: false, status: 0 }; }
    busyHandoff.delete(key);
    const url = r.ok && r.body && typeof r.body.url === 'string' && /^https?:\/\//.test(r.body.url) ? r.body.url : '';
    if (url && tab) { tab.location.href = url; return; }
    if (tab) tab.close();
    if (url) setSay(key, 'The new tab was blocked. Allow pop-ups for this page and try again.');
    else setSay(key, r.status === 409 ? NO_SITE : (r.message || 'Could not open the review site. Try again.'));
  }

  // The status chip and the comment count on a card. Nothing when there is neither.
  function marksOf(c, key) {
    const st = RV.status.get(key), n = RV.counts.get(key) || 0, out = [];
    if (st && REVIEW_LABEL[st.status]) out.push(`<span class="pill ${REVIEW_KIND[st.status]} pm-chip" data-pm-chip>${c.esc(REVIEW_LABEL[st.status])}</span>`);
    if (n > 0) out.push(`<span class="pill acc pm-badge" data-pm-badge>${c.esc(plural(n, 'comment'))}</span>`);
    return out.length ? `<span class="pm-rv" data-pm-rv>${out.join('')}</span>` : '';
  }
  function paintCards(root, c) {
    root.querySelectorAll('.pm-card').forEach(card => {
      const html = marksOf(c, card.dataset.pmKey), cur = card.querySelector('[data-pm-rv]');
      if (!html) { if (cur) cur.remove(); return; }
      if (cur) cur.outerHTML = html; else (card.querySelector('.pm-title') || card.querySelector('.pm-path')).insertAdjacentHTML('afterend', html);
    });
  }
  function reviewTools() {
    return `<span class="pm-sep" aria-hidden="true"></span><button type="button" class="btn" data-pm-unapproved aria-pressed="${onlyUnapproved}">Not yet approved</button>${openItems().length ? `<button type="button" class="btn" data-pm-items>${itemsLabel()}</button>` : ''}`;
  }
  // An optimistic write: apply() first, then the POST. A failure calls revert() and says so through say().
  async function write(action, body, apply, revert, say) {
    RV.busy++; say(''); apply();
    let r;
    try { r = await Proto.write('POST', 'review?action=' + action, body); } catch (err) { r = { ok: false }; }
    RV.busy--;
    if (!r.ok) { revert(); say(SAVE_FAILED); }
    return !!r.ok;
  }
  const setSignoff = (key, approved) => RV.signoff.set(key, { page: key, approved, author: '', created_at: new Date().toISOString() });
  const restore = (map, key, prev) => { if (prev) map.set(key, prev); else map.delete(key); };

  // ---------- The Review section of the sheet ----------
  function commentHtml(c, m) {
    const a = m.anchor && typeof m.anchor === 'object' ? m.anchor : {}, cx = a.ctx && typeof a.ctx === 'object' ? a.ctx : {};
    const quote = a.type === 'text' && a.quote ? `<blockquote class="pm-rcq">${c.esc(a.quote)}</blockquote>` : '';
    const att = (Array.isArray(m.attachments) ? m.attachments : []).map(f => {
      const url = safeUrl(f && f.url), name = String((f && f.filename) || 'File'), type = String((f && f.type) || '');
      if (!url) return '';
      const open = `<span class="sr-only"> (opens in a new tab)</span>`;
      if (/^image\//.test(type)) return `<a class="pm-rca pm-rci" href="${c.esc(url)}" target="_blank" rel="noopener"><img src="${c.esc(url)}" alt="${c.esc(name)}" loading="lazy">${open}</a>`;
      return `<a class="pm-rca pm-rcf" href="${c.esc(url)}" target="_blank" rel="noopener">${/pdf/i.test(type) ? '<span class="pill neutral">PDF</span>' : ''}<span class="pm-rcn">${c.esc(name)}</span>${open}</a>`;
    }).join('');
    const who = m.author ? String(m.author) : 'Someone';
    return `<li class="pm-rc" data-rc="${c.esc(m.id)}"><div class="pm-rch"><b>${c.esc(who)}</b><span>${c.esc(stamp(m.created_at))}</span></div>`
      + `${m.onReview ? '<p class="pm-rcrv"><span class="pill acc" data-rc-review>On the review site</span></p>' : ''}${cx.heading ? `<p class="pm-rcw">In: ${c.esc(cx.heading)}</p>` : ''}${quote}<p class="pm-rcb">${c.esc(m.body == null ? '' : m.body)}</p>${att ? `<div class="pm-rcat">${att}</div>` : ''}`
      + `<button type="button" class="btn" data-rv-resolve="${c.esc(m.id)}" aria-label="Resolve comment from ${c.esc(who)}">Resolve</button></li>`;
  }
  const commentsHtml = (c, list) => list === 'error' ? '<p class="muted">Could not load the comments.</p>' : !list ? '<p class="muted">Loading comments.</p>'
    : list.length ? `<ul class="pm-rcl">${list.map(m => commentHtml(c, m)).join('')}</ul>` : '<p class="muted">No open comments.</p>';
  function reviewSection(c, p) {
    if (!RV.on) return '';
    const key = keyOf(p.path), st = RV.status.get(key), cur = st ? st.status : '';
    // A page that is not live has no status or sign-off of its own: its approval is the queue's, and only its comments show.
    const head = `<h3 tabindex="-1" data-rv-head>Open comments</h3><div data-rv-comments>${commentsHtml(c, RV.comments.get(key))}</div>
      <p class="pm-rve" role="status" aria-live="polite" data-rv-note="comments"></p>`;
    if (p.queued) return `<div class="pm-rvs" data-rv="${c.esc(key)}">${head}</div>`;
    const opts = (cur ? '' : '<option value="" selected disabled>Not set</option>') + Object.keys(REVIEW_LABEL).map(v => `<option value="${v}"${v === cur ? ' selected' : ''}>${REVIEW_LABEL[v]}</option>`).join('');
    return `<div class="pm-rvs" data-rv="${c.esc(key)}"><h3>Review</h3>
      <div class="pm-rvf"><label class="fl" for="pm-rv-st">Status</label><select id="pm-rv-st" data-rv-status>${opts}</select></div>
      <p class="pm-rve" role="status" aria-live="polite" data-rv-note="status"></p>
      <div class="switch"><span id="pm-rv-apl">Approved by ${c.esc(approver())}</span><button type="button" class="tog" role="switch" aria-checked="${pageApproved(key)}" aria-labelledby="pm-rv-apl" data-rv-approve></button></div>
      <p class="pm-rve" role="status" aria-live="polite" data-rv-note="approve"></p>
      ${head}</div>`;
  }

  // ---------- Groups ----------
  const titleCase = s => { let t = s; try { t = decodeURIComponent(s); } catch (err) { /* as is */ } return t.split(/[-_\s]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || s; };
  // Search Console figures cover the same window as Content > Search Console, which ends on its newest day (about 3 days
  // behind), so the line says which days they are when they differ from the views and leads window.
  function searchLine(c, x, w) {
    const s = x.search || {};
    if (s.from && s.to) return s.from === w.from && s.to === w.to ? '' : ` Search Console figures are ${c.esc(day(s.from))} to ${c.esc(day(s.to))}, as on Content, Search Console.`;
    return s.through && s.through < w.to ? ` Search Console data runs through ${c.esc(day(s.through))}.` : '';
  }

  function configGroups() {
    const pm = (globalThis.AdminConfig || {}).pageMap;
    const list = pm && Array.isArray(pm.groups) ? pm.groups : [];
    return list.filter(g => g && typeof g.label === 'string' && g.label.trim() && Array.isArray(g.match))
      .map(g => ({ label: g.label.trim().slice(0, 40), match: g.match.filter(m => typeof m === 'string' && m.startsWith('/')).map(m => m.toLowerCase()) }))
      .filter(g => g.match.length);
  }
  // A prefix matches itself and what is under it; "/" matches only the home page; a prefix ending in "/" only what is under it.
  const hits = (path, m) => { const p = path.toLowerCase(); return m === '/' ? p === '/' : m.endsWith('/') ? p.startsWith(m) : p === m || p.startsWith(m + '/'); };
  /** [{ label, pages }] in the map's order. See the top of this file. */
  function groupsOf(pages) {
    const custom = configGroups(), by = new Map(), seg = p => (p.split('/')[1] || '').toLowerCase();
    const add = (label, p) => { if (!by.has(label)) by.set(label, []); by.get(label).push(p); };
    const rest = [];
    for (const p of pages) {
      if (p.migration && p.migration.redirect) { add('Redirects', p); continue; }
      const g = custom.find(g => g.match.some(m => hits(p.path, m)));
      if (g) add(g.label, p);
      else if (p.path === '/') add('Home', p);
      else rest.push(p);
    }
    const count = new Map();
    rest.forEach(p => count.set(seg(p.path), (count.get(seg(p.path)) || 0) + 1));
    const sections = new Set();
    for (const p of rest) {
      const s = seg(p.path);
      if (count.get(s) >= 2) { const l = titleCase(s); sections.add(l); add(l, p); } else add('Pages', p);
    }
    const order = ['Home', ...custom.map(g => g.label), 'Pages', ...[...sections].sort((a, b) => a.localeCompare(b)), 'Redirects'];
    return [...new Set(order)].filter(l => by.has(l)).map(label => ({ label, pages: by.get(label) }));
  }

  // ---------- What a card says ----------
  const decisionPill = (c, m) => m && m.label ? c.pill(m.redirect ? 'warn' : m.decision === 'review' ? 'acc' : 'neutral', m.label) : '';
  function migLine(c, p) {
    const m = p.migration, inc = p.incoming || [];
    const parts = [];
    if (m) {
      const to = m.target ? `${m.code ? m.code + ' ' : ''}to <code>${c.esc(m.target)}</code>${m.target && !m.targetLive ? ' (not live)' : ''}` : '';
      const note = m.reason || m.notes || '';
      parts.push(`<b>${c.esc(m.label || 'In the URL map')}</b>${to ? ' ' + to : ''}${note ? `. ${c.esc(note.length > 90 ? note.slice(0, 88).trimEnd() + '...' : note)}` : ''}`);
    }
    if (inc.length) {
      const more = inc.length - 1 + (p.incomingMore || 0);
      parts.push(`Was <code>${c.esc(inc[0].from)}</code>${inc[0].code ? ', ' + c.esc(inc[0].code) : inc[0].label ? ', ' + c.esc(inc[0].label.toLowerCase()) : ''}${more ? ` and ${plural(more, 'more')}` : ''}`);
    }
    return parts.length ? `<span class="pm-mig">${parts.join('<br>')}</span>` : '';
  }
  function flags(c, x, p) {
    const out = [];
    if (!p.live) out.push(c.pill('neutral', 'Not live'));
    if (p.status != null && p.status >= 400) out.push(c.pill('bad', `Status ${p.status}`));
    else if (p.status != null && p.status >= 300) out.push(c.pill('neutral', `Status ${p.status}`));
    if (p.issues && p.issues.count) out.push(c.pill('warn', plural(p.issues.count, 'issue')));
    else if (p.sources.includes('crawl')) out.push(c.pill('good', 'OK'));
    if (p.notInSitemap) out.push(c.pill('neutral', 'Not in sitemap'));
    if (p.cited && p.cited.answers) out.push(c.pill('acc', 'Cited by AI'));
    if (queued(keyOf(p.path))) out.push(c.pill('acc', 'Change waiting for review'));
    return out.length ? `<span class="pm-flags">${out.join('')}</span>` : '';
  }
  function cardHtml(c, x, p) {
    if (p.queued) return queuedCardHtml(c, p);
    const nums = `<span class="pm-nums"><span><b>${fmt(p.views)}</b>${p.views === 1 ? 'view' : 'views'}</span><span><b>${fmt(p.leads)}</b>${p.leads === 1 ? 'lead' : 'leads'}</span><span><b>${fmt(p.clicks)}</b>search ${p.clicks === 1 ? 'click' : 'clicks'}</span></span>`;
    const search = [p.path, p.title || '', p.migration ? [p.migration.decision, p.migration.label, p.migration.reason, p.migration.notes, p.migration.target].join(' ') : '', (p.incoming || []).map(i => i.from).join(' ')].join(' ').toLowerCase();
    const key = keyOf(p.path);
    return `<button type="button" class="pm-card${p.live ? '' : ' off'}" data-pm-card="${c.esc(p.path)}" data-pm-key="${c.esc(key)}" data-search="${c.esc(search)}">
      <span class="pm-path">${c.esc(p.path)}</span>${p.title ? `<span class="pm-title">${c.esc(p.title)}</span>` : ''}${RV.on ? marksOf(c, key) : ''}${nums}${flags(c, x, p)}${migLine(c, p)}</button>`;
  }

  // ---------- The page ----------
  function stateMsg(c, html) { return `${STYLE}<div class="mp-cv pm" data-pm-state><div class="pm-stage"><div class="pm-msg"><div>${html}</div></div></div></div>`; }
  function blocked(c, x) {
    if (Array.isArray(x)) return stateMsg(c, c.card({ body: c.locked({ title: 'An older page map route answered', level: 2, body: 'This site still has its own <code>/admin/api/page-map</code> route file from before the Page map was part of the dashboard. Remove it, and the site page entry with the id <code>page-map</code> in the dashboard config, then deploy.' }) }));
    if (!x || typeof x !== 'object' || !Array.isArray(x.pages)) {
      if (Proto.loadError('page-map', '') === 503) return stateMsg(c, c.card({ body: c.locked({ title: 'The page map needs a database update', level: 2, body: 'Run the database migration (INSTALL.md step 3), then reload this page.' }) }));
      return stateMsg(c, `<p>Could not load the page map.</p><button type="button" class="btn" data-retry>Retry</button>`);
    }
    return '';
  }
  function notes(c, x, said) {
    const out = said ? [`<p class="warn"><b>${c.esc(said)}</b></p>`] : [];
    if (x.site && !x.site.ok) out.push(`<p class="warn"><b>The sitemap was not read.</b> ${c.esc(x.site.message || '')} <a href="#/settings/connections?setup=site" data-setup="site">Set Your site</a></p>`);
    else if (x.sitemap && !x.sitemap.ok) out.push(`<p class="warn"><b>The sitemap could not be read.</b> ${c.esc(x.sitemap.error || '')} Pages from Search Console, visits and the site health crawl still show, and nothing is marked as missing from the sitemap.</p>`);
    else if (x.sitemap && x.sitemap.capped) out.push(`<p>The sitemap lists more pages than the map reads. The first ${fmt(x.sitemap.count)} are on it.</p>`);
    if (x.truncated) out.push(`<p>${plural(x.truncated, 'more page')} ${x.truncated === 1 ? 'is' : 'are'} left off. The map shows ${fmt(x.pages.length)}: the URL map's rows and the pages with the most visits and clicks.</p>`);
    const w = x.window || {};
    const search = searchLine(c, x, w);
    out.push(`<p>Numbers are the ${fmt(w.days || 28)} days from ${c.esc(day(w.from))} to ${c.esc(day(w.to))}.${search}${x.map ? ` URL map of ${plural(x.map.rows, 'row')} imported ${c.esc(when(x.map.importedAt))}${x.map.importedBy ? ' by ' + c.esc(x.map.importedBy) : ''}.` : ''}</p>`);
    return `<div class="pm-notes">${out.join('')}</div>`;
  }
  function summaryLine(x) {
    const k = x.counts || {}, bits = [plural(k.pages || 0, 'live page')];
    if (k.notInSitemap) bits.push(`${fmt(k.notInSitemap)} not in the sitemap`);
    if (k.withIssues) bits.push(`${fmt(k.withIssues)} with open issues`);
    if (k.notLive) bits.push(`${fmt(k.notLive)} in the URL map not live`);
    return bits.join(', ') + '.';
  }
  function page(ctx) {
    const c = ctx.c, x = ctx.x, stop = blocked(c, x);
    if (stop) return stop;
    const waiting = queuedPages(x), groups = groupsOf(x.pages);
    if (waiting.length) groups.unshift({ label: 'Waiting for review', pages: waiting });
    QU.sig = signature();
    const world = groups.map(g => `<div class="pm-head" data-pm-group="${c.esc(g.label)}"><h2>${c.esc(g.label)}</h2><p><span data-pm-n>${fmt(g.pages.length)}</span> <span data-pm-noun>${g.pages.length === 1 ? 'page' : 'pages'}</span></p></div>`
      + g.pages.map(p => cardHtml(c, x, p).replace('<button ', `<button data-pm-in="${c.esc(g.label)}" `)).join('')).join('');
    const empty = !x.pages.length && !waiting.length;
    const tools = `<div class="pm-tools" role="group" aria-label="Page map view">
      <button type="button" class="btn" data-pm-z="out" aria-label="Zoom out">${ICON.out}</button><span class="pm-pct" data-pm-pct aria-live="polite">100%</span><button type="button" class="btn" data-pm-z="in" aria-label="Zoom in">${ICON.in}</button>
      <button type="button" class="btn" data-pm-z="100">100%</button><button type="button" class="btn" data-pm-z="fit">Fit</button><button type="button" class="btn" data-pm-reset>Reset layout</button>${RV.on ? reviewTools() : ''}
      <span class="pm-sep" aria-hidden="true"></span>
      <button type="button" class="btn" data-pm-import>${x.map ? 'Replace URL map' : 'Import URL map'}</button>${x.map ? '<button type="button" class="btn danger" data-pm-remove>Remove URL map</button>' : ''}</div>`;
    const said = notice, status = said || summaryLine(x);
    notice = '';
    return `${STYLE}<div class="mp-cv pm" data-pm>
      ${stripHtml(c)}
      <div class="pm-bar"><div class="pm-search"><label class="sr-only" for="pm-q">Search pages</label><input id="pm-q" type="search" autocomplete="off" spellcheck="false" placeholder="Search path, title, decision or note" value="${c.esc((ctx.query && ctx.query.q) || '')}"></div>${tools}</div>
      ${notes(c, x, said)}
      <p class="sr-only" role="status" aria-live="polite" data-pm-status>${c.esc(status)}</p>
      <div class="pm-stage" data-pm-stage>${empty
        ? `<div class="pm-msg"><div><p>No pages yet. The map lists the pages in the sitemap, in Search Console, in recorded visits and in the site health crawl, and the rows of an imported URL map.</p></div></div>`
        : `<div class="pm-world" data-pm-world>${world}</div><p class="pm-hint"><span>Drag empty space to pan. Scroll to move, Shift and scroll to go sideways, Cmd or Ctrl and scroll to zoom. Drag a card to place it, or focus it and use the arrow keys.</span></p>`}</div>
    </div>`;
  }

  // ---------- The sheet ----------
  // The queue's part of the sheet: what is queued, where it stands, the way to the review site and the approval.
  function queueSection(c, r) {
    const key = keyOf(r.path), appr = approvalText(r);
    const rows = [['Kind', KIND_LABEL[r.kind]], ['State', stateText(r)], ['Branch', r.branch], r.note ? ['Note', r.note] : null, ['Open comments', String(r.openComments || 0)], appr ? ['Approval', appr] : null,
      r.addedBy ? ['Added by', r.addedBy] : null].filter(Boolean);
    return `<div class="pm-qs" data-qv="${c.esc(key)}"><h3>Waiting for review</h3>
      <ul>${rows.map(([k, v]) => `<li><span>${c.esc(k)}</span><span class="pm-qval">${k === 'Branch' ? `<code>${c.esc(v)}</code>` : c.esc(v)}</span></li>`).join('')}</ul>
      <button type="button" class="btn pm-open" data-qv-comment aria-label="Open to comment: ${c.esc(rowTitle(r))}">Open to comment</button>
      <p class="pm-qsay" role="status" aria-live="polite" data-qsay="${c.esc(key)}">${c.esc(sayOf(key))}</p>
      <div class="switch"><span id="pm-qv-apl">Approved by ${c.esc(approver())}</span><button type="button" class="tog" role="switch" aria-checked="${!!r.approved}" aria-labelledby="pm-qv-apl" data-qv-approve></button></div>
      <p class="pm-rve" role="status" aria-live="polite" data-qv-note></p></div>`;
  }
  function detail(c, x, p) {
    const domain = (x.site && x.site.domain) || (globalThis.AdminConfig || {}).domain || '';
    // The page opens with the review marker (the comment overlay loads only from here) and the no-track flag. Served
    // from the site's own domain, it stays on this host, the one whose sign-in set the a_review cookie.
    const bare = s => String(s).toLowerCase().replace(/^www\./, '');
    const here = globalThis.location || {};
    const origin = domain && here.hostname && bare(here.hostname) === bare(domain) ? here.origin : `https://${domain}`;
    const live = p.live && domain ? `<a class="btn pm-open" href="${c.esc(origin + p.path + (p.path.includes('?') ? '&' : '?') + '_4sa_review=1&_4sa_nt=1')}" target="_blank" rel="noopener">Open the page to comment</a>` : '';
    if (p.queued) return `<div class="pm-det">${p.title ? `<p>${c.esc(p.title)}</p>` : ''}${queueSection(c, p.queued)}${reviewSection(c, p)}</div>`;
    const w = x.window || {};
    const nums = [['Views', fmt(p.views)], ['Leads', fmt(p.leads)], ['Search clicks', fmt(p.clicks)], ['Impressions', fmt(p.impressions)],
      ['Average position', fin(p.position) ? p.position.toFixed(1) : 'None'], ['Last status', p.status != null ? String(p.status) : 'Not crawled'],
      ['AI answers citing it', fmt(p.cited ? p.cited.answers : 0)]].map(([k, v]) => `<div><dt>${k}</dt><dd>${c.esc(v)}</dd></div>`).join('');
    const parts = [`${p.title ? `<p>${c.esc(p.title)}</p>` : ''}${live}`,
      `<div><dl>${nums}</dl><p class="muted">The ${fmt(w.days || 28)} days from ${c.esc(day(w.from))} to ${c.esc(day(w.to))}.${searchLine(c, x, w)}</p></div>`];
    const row = queued(keyOf(p.path));
    if (row) parts.push(queueSection(c, row));
    if (RV.on) parts.push(reviewSection(c, p));
    const found = p.sources.map(s => SOURCE[s] || s);
    parts.push(`<div><h3>Found in</h3><p>${found.length ? c.esc(found.join(', ')) + '.' : 'None of the lists: this row is only in the URL map, so the page is not live.'}${p.notInSitemap ? ' Not in the sitemap, so search engines may not find it.' : ''}</p></div>`);
    parts.push(`<div><h3>Top Search Console queries</h3>${p.queries && p.queries.length
      ? `<ul>${p.queries.map(q => `<li><span>${c.esc(q.query)}</span><span class="q">${plural(q.clicks, 'click')}, ${plural(q.impressions, 'impression')}${fin(q.position) ? `, position ${q.position.toFixed(1)}` : ''}</span></li>`).join('')}</ul>`
      : `<p class="muted">${x.search && x.search.connected ? 'No queries for this page in these 28 days.' : 'Search Console is not connected.'}</p>`}</div>`);
    const items = (p.issues && p.issues.items) || [];
    parts.push(`<div><h3>Open site health issues</h3>${items.length
      ? `<ul>${items.map(i => `<li><span>${c.esc(i.label)}</span>${c.pill(i.severity === 'high' ? 'bad' : i.severity === 'medium' ? 'warn' : 'neutral', i.severity === 'high' ? 'High' : i.severity === 'medium' ? 'Medium' : 'Low')}</li>`).join('')}</ul><p><a href="#/content/health">Open Site health</a></p>`
      : `<p class="muted">${p.sources.includes('crawl') ? 'None open.' : 'The site health crawl has not read this page.'}</p>`}</div>`);
    if (p.cited && p.cited.answers) parts.push(`<div><h3>Cited in the latest AI answers to</h3><ul>${p.cited.prompts.map(t => `<li><span>${c.esc(t)}</span></li>`).join('')}</ul></div>`);
    const m = p.migration;
    if (m) {
      const rows = [['Decision', m.label || 'None'], ['Old URL', m.oldUrl], m.target ? ['Goes to', m.target + (m.code ? ` (${m.code})` : '') + (m.targetLive ? '' : ', not live')] : null,
        m.reason ? ['Reason', m.reason] : null, m.notes ? ['Notes', m.notes] : null, m.statusCode ? ['Status code', m.statusCode] : null, m.liveStatus ? ['Live status', m.liveStatus] : null,
        m.hasClicks ? ['Has clicks', m.hasClicks] : null, m.hasBacklinks ? ['Has backlinks', m.hasBacklinks] : null].filter(Boolean);
      parts.push(`<div><h3>URL map</h3><ul>${rows.map(([k, v]) => `<li><span>${c.esc(k)}</span><span class="q">${c.esc(v)}</span></li>`).join('')}</ul></div>`);
    }
    if (p.incoming && p.incoming.length) parts.push(`<div><h3>Sent here by the URL map</h3><ul>${p.incoming.map(i => `<li><span><code>${c.esc(i.from)}</code></span><span class="q">${c.esc([i.label, i.code].filter(Boolean).join(', '))}</span></li>`).join('')}</ul>${p.incomingMore ? `<p class="muted">And ${plural(p.incomingMore, 'more')}.</p>` : ''}</div>`);
    return `<div class="pm-det">${parts.join('')}</div>`;
  }

  // ---------- Import and remove ----------
  const MAX_BYTES = 1000000;
  const redraw = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  function openImport(opener, x) {
    let busy = false, file = null;
    const has = !!x.map;
    const s = Proto.sheet({ opener, title: has ? 'Replace the URL map' : 'Import a URL map', saveLabel: has ? 'Replace URL map' : 'Import URL map', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const input = s.body.querySelector('#pm-file');
      if (!file) { err('Choose a CSV file.', input); return false; }
      if (file.size > MAX_BYTES) { err('The file is larger than 1 MB. Split it, or leave out columns the map does not use.', input); return false; }
      busy = true;
      file.text().then(csv => Proto.write('POST', 'page-map?action=import', { csv, name: file.name })).then(r => {
        busy = false;
        if (!r.ok) { err(r.status === 503 ? 'The page map needs the database migration first.' : (r.message || 'Could not import it. Try again.'), input); return; }
        const b = r.body || {};
        notice = `Imported ${plural(b.rows || 0, 'row')}.${b.duplicates ? ` ${plural(b.duplicates, 'repeated old URL')} left out.` : ''}${b.skipped ? ` ${plural(b.skipped, 'row')} without an old URL left out.` : ''}`;
        s.close(); redraw();
      }, () => { busy = false; err('The file could not be read. Try again.', input); });
      return false;
    } });
    s.body.innerHTML = `<div class="pm-imp"><p>A CSV file with one row per old address and a header line. The map reads <code>old_url</code> (required), <code>new_url</code>, <code>decision</code>, <code>reason</code>, <code>notes</code>, <code>status_code</code>, <code>live_status</code> and <code>redirect_target</code>, and sends a retire or redirect to the Redirects group. Up to 5,000 rows and 1 MB.</p></div>
      <div><label class="fl" for="pm-file">CSV file</label><input id="pm-file" type="file" accept=".csv,text/csv,text/plain"></div>
      ${has ? `<div class="pm-imp"><p>This replaces the URL map of ${plural(x.map.rows, 'row')} imported ${c0().esc(when(x.map.importedAt))}.</p></div>` : ''}`;
    s.body.querySelector('#pm-file').addEventListener('change', e => { file = e.target.files && e.target.files[0] || null; });
  }
  const c0 = () => Proto.c;
  function confirmRemove(opener, x) {
    Proto.confirm({ opener, title: 'Remove the URL map?', confirmLabel: 'Remove URL map',
      text: `The ${plural(x.map.rows, 'row')} imported ${c0().esc(when(x.map.importedAt))} are deleted, and the cards lose their migration lines. Import the file again to bring them back.`,
      onConfirm: async () => {
        const r = await Proto.write('DELETE', 'page-map');
        notice = r.ok ? 'Removed the URL map.' : (r.message || 'Could not remove it. Try again.');
        focusAfter = '[data-pm-import]';
        redraw();
      } });
  }

  // ---------- The canvas ----------
  const storeKey = x => `4sa-page-map:${(x.site && x.site.domain) || (globalThis.AdminConfig || {}).domain || 'site'}:${LAYOUT}`;
  const readStore = k => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v && typeof v === 'object' ? v : {}; } catch (err) { return {}; } };
  const writeStore = (k, patch) => { try { localStorage.setItem(k, JSON.stringify(Object.assign(readStore(k), patch))); } catch (err) { /* private window or blocked storage: the layout is not kept */ } };
  const dropStore = k => { try { localStorage.removeItem(k); } catch (err) { /* nothing kept */ } };

  function hydrate(root, ctx) {
    const x = ctx.x, el = root.querySelector('[data-pm]');
    if (!el || blocked(ctx.c, x)) return;
    const c = ctx.c, key = storeKey(x), stage = el.querySelector('[data-pm-stage]'), world = el.querySelector('[data-pm-world]');
    const statusEl = el.querySelector('[data-pm-status]'), pctEl = el.querySelector('[data-pm-pct]'), search = el.querySelector('#pm-q');
    const ac = new AbortController(), on = { signal: ac.signal };
    if (Proto.onLeave) Proto.onLeave(() => ac.abort());
    const byPath = new Map(x.pages.concat(queuedPages(x)).map(p => [p.path, p]));
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-pm-import], [data-pm-remove]');
      if (!b) return;
      if (b.matches('[data-pm-import]')) openImport(b, x); else confirmRemove(b, x);
    }, on);
    if (focusAfter) { const f = el.querySelector(focusAfter); focusAfter = ''; if (f) setTimeout(() => f.focus({ preventScroll: true }), 0); }
    if (!world) return;

    const objs = [...world.querySelectorAll('.pm-head, .pm-card')];
    const idOf = n => n.dataset.pmGroup != null ? 'g:' + n.dataset.pmGroup : 'p:' + n.dataset.pmCard;
    const pos = new Map();
    const place = (n, px, py) => { pos.set(n, [px, py]); n.style.left = Math.round(px) + 'px'; n.style.top = Math.round(py) + 'px'; };
    // The tidy layout: one column per group, a new column after every PER_COLUMN cards, the header over the first.
    function layout() {
      let colX = PAD;
      world.querySelectorAll('.pm-head').forEach(h => {
        const label = h.dataset.pmGroup, cards = objs.filter(n => n.dataset.pmIn === label);
        place(h, colX, PAD);
        const top = PAD + h.offsetHeight + GAP;
        let y = top, inCol = 0;
        cards.forEach(n => {
          if (inCol === PER_COLUMN) { colX += CARD_W + GAP; y = top; inCol = 0; }
          place(n, colX, y); y += n.offsetHeight + GAP; inCol++;
        });
        colX += CARD_W + GROUP_GAP;
      });
    }
    layout();
    const saved = readStore(key);
    if (saved.pos && typeof saved.pos === 'object') objs.forEach(n => { const v = saved.pos[idOf(n)]; if (Array.isArray(v) && fin(v[0]) && fin(v[1])) place(n, v[0], v[1]); });
    const savePositions = () => { const out = {}; objs.forEach(n => { const v = pos.get(n); if (v) out[idOf(n)] = [Math.round(v[0]), Math.round(v[1])]; }); writeStore(key, { pos: out }); };

    // The dot grid sits on the map, not the screen: it pans with the cards, and its gap is the map step times the zoom,
    // so the dots spread apart as you zoom in (24px at 100%, 58px at 240%) and the gap shows the scale. Zoomed out the
    // step doubles (48, 96 map px) so the dots stay at least 12px apart, and the dots grow a little as you zoom in.
    const grid = v => {
      let step = GRID;
      while (step * v.k < 12) step *= 2;
      const gs = step * v.k, mod = n => ((n - gs / 2) % gs + gs) % gs;
      stage.style.setProperty('--pm-gs', gs.toFixed(2) + 'px');
      stage.style.setProperty('--pm-gx', mod(v.tx).toFixed(2) + 'px');
      stage.style.setProperty('--pm-gy', mod(v.ty).toFixed(2) + 'px');
      stage.style.setProperty('--pm-gr', Math.min(1.5, Math.max(0.8, v.k)).toFixed(2) + 'px');
    };
    const pz = Proto.maps.panZoom(stage, {
      min: MIN, max: MAX, wheel: 'pan', signal: ac.signal,
      apply: v => { world.style.transform = `translate(${v.tx.toFixed(1)}px, ${v.ty.toFixed(1)}px) scale(${v.k.toFixed(4)})`; pctEl.textContent = Math.round(v.k * 100) + '%'; grid(v); },
      onChange: v => writeStore(key, { view: { k: v.k, tx: v.tx, ty: v.ty } }),
      // A press on a card or a group header drags it; anywhere else pans.
      grab: e => {
        const n = e.target.closest && e.target.closest('.pm-card, .pm-head');
        if (!n || !world.contains(n)) return null;
        const start = pos.get(n) || [0, 0];
        let dx = 0, dy = 0;
        return {
          move: (mx, my, moved) => { dx += mx; dy += my; if (moved >= 5) n.classList.add('dragging'); place(n, start[0] + dx, start[1] + dy); },
          end: moved => { n.classList.remove('dragging'); if (moved) savePositions(); else place(n, start[0], start[1]); }
        };
      },
      // Pointer capture sends the click to the stage, so a press that did not move opens the card under it.
      onClick: e => { const hit = document.elementFromPoint(e.clientX, e.clientY), card = hit && hit.closest('.pm-card'); if (card && world.contains(card)) open(card); }
    });
    const view = pz.view;

    function bounds() {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      objs.forEach(n => { if (n.hidden) return; const v = pos.get(n); if (!v) return; x0 = Math.min(x0, v[0]); y0 = Math.min(y0, v[1]); x1 = Math.max(x1, v[0] + n.offsetWidth); y1 = Math.max(y1, v[1] + n.offsetHeight); });
      return isFinite(x0) ? { x0, y0, x1, y1 } : null;
    }
    const fit = () => {
      const b = bounds(); if (!b) return;
      const W = stage.clientWidth, H = stage.clientHeight, pad = 48;
      const k = Math.max(MIN, Math.min(1, (W - pad) / (b.x1 - b.x0), (H - pad) / (b.y1 - b.y0)));
      pz.set(k, Math.max(pad / 2, (W - (b.x1 - b.x0) * k) / 2) - b.x0 * k, pad / 2 - b.y0 * k);
    };
    const at100 = () => { const b = bounds(); if (!b) return; pz.set(1, 24 - b.x0, 24 - b.y0); };
    if (saved.view && fin(saved.view.k) && fin(saved.view.tx) && fin(saved.view.ty)) { view.k = Math.min(MAX, Math.max(MIN, saved.view.k)); view.tx = saved.view.tx; view.ty = saved.view.ty; pz.apply(); }
    else {
      const b = bounds(), W = stage.clientWidth;
      const k = W < 640 ? 0.75 : b ? Math.min(1, Math.max(0.3, (W - 72) / (b.x1 - b.x0))) : 1;
      view.k = k; view.tx = b ? 24 - b.x0 * k : 0; view.ty = b ? 24 - b.y0 * k : 0; pz.apply();
    }

    // Search: hides the cards that do not match and counts what is left in each group.
    const cards = objs.filter(n => n.classList.contains('pm-card'));
    const filter = () => {
      const q = search.value.trim().toLowerCase();
      const unapproved = RV.on && onlyUnapproved;
      cards.forEach(n => { n.hidden = (!!q && !(n.dataset.search || '').includes(q)) || (unapproved && pagePast(n.dataset.pmKey)); });
      world.querySelectorAll('.pm-head').forEach(h => {
        const n = cards.filter(cd => cd.dataset.pmIn === h.dataset.pmGroup && !cd.hidden).length;
        h.querySelector('[data-pm-n]').textContent = fmt(n); h.querySelector('[data-pm-noun]').textContent = n === 1 ? 'page' : 'pages';
      });
      const shown = cards.filter(n => !n.hidden).length;
      statusEl.textContent = q || unapproved ? `${plural(shown, 'page')} of ${fmt(cards.length)} match.` : summaryLine(x);
    };
    search.addEventListener('input', filter, on);
    if (search.value || (RV.on && onlyUnapproved)) filter();

    // Review: the toolbar's two buttons, the sheet's Review section, and the state read again every 30 seconds.
    const sheetOpen = () => !!document.querySelector('.fx-host:not(.fx-closing)');
    // A card's marks can change its height. While no place is saved the tidy layout runs again, so cards never overlap.
    const repaint = () => { paintCards(el, c); if (!readStore(key).pos && !search.value && !(RV.on && onlyUnapproved)) layout(); };
    const itemsBtn = () => el.querySelector('[data-pm-items]');
    const itemsRefresh = () => { const b = itemsBtn(); if (b) b.textContent = itemsLabel(); };
    function rvOff() {
      RV.on = false; RV.comments.clear();
      el.querySelectorAll('[data-pm-rv], [data-pm-q]').forEach(n => n.remove());
      queueClear();
      const first = el.querySelector('[data-pm-unapproved]');
      if (first && first.previousElementSibling && first.previousElementSibling.matches('.pm-sep')) first.previousElementSibling.remove();
      el.querySelectorAll('[data-pm-unapproved], [data-pm-items]').forEach(n => n.remove());
      document.querySelectorAll('.fx-host [data-rv]').forEach(n => n.remove());
      filter();
    }
    if (RV.on) {
      el.addEventListener('click', e => {
        const f = e.target.closest('[data-pm-unapproved]');
        if (f) { onlyUnapproved = !onlyUnapproved; f.setAttribute('aria-pressed', String(onlyUnapproved)); filter(); return; }
        const i = e.target.closest('[data-pm-items]');
        if (i) { openItemsSheet(i); return; }
        const t = e.target.closest('[data-pm-q-title]');
        if (t) { const card = cards.find(n => n.dataset.pmKey === t.dataset.pmQTitle); if (card) open(card); return; }
        const q = e.target.closest('[data-pm-q-comment]'), row = q && QU.map.get(q.dataset.pmQComment);
        if (row) handoff(row);
      }, on);
      let polling = false;
      const poll = async () => {
        if (!RV.on || polling) return;
        polling = true;
        try {
          const [b, qb] = await Promise.all([readState(), readQueue().catch(() => null)]);
          if (!RV.busy && ingest(b)) { repaint(); itemsRefresh(); if (onlyUnapproved && !sheetOpen()) filter(); }
          if (!RV.busy && qb && ingestQueue(qb)) repaintQueue();
        } catch (err) { if (err && [401, 403, 404, 503].includes(err.status)) rvOff(); }
        polling = false;
      };
      const timer = setInterval(poll, POLL_MS);
      window.addEventListener('focus', poll, on);
      ac.signal.addEventListener('abort', () => clearInterval(timer));
    }
    // The strip is drawn again from the queue. Cards of new pages and flags on live ones change only with a new draw of the
    // page, so a queue with other pages in it waits for the sheet to close, then draws the page again.
    function repaintQueue() {
      if (QU.sig !== signature()) { if (!sheetOpen()) redraw(); return; }
      const cur = el.querySelector('[data-pm-q]'), html = stripHtml(c);
      if (!html || !cur) return;
      if (cur.contains(document.activeElement)) return;
      const t = document.createElement('div'); t.innerHTML = html;
      if (t.firstElementChild.outerHTML !== cur.outerHTML) cur.replaceWith(t.firstElementChild);
    }
    function openItemsSheet(opener) {
      const items = openItems(), s = Proto.sheet({ opener, title: 'Open items', saveLabel: 'Done', done: true, rerender: false });
      const li = (i, n) => `<li><label class="pm-oit${itemOn(i) ? ' done' : ''}"><input type="checkbox" data-oi="${n}"${itemOn(i) ? ' checked' : ''}><span>${c.esc(i.title)}</span></label></li>`;
      s.body.innerHTML = `<div class="pm-oi"><p class="muted">Tick an item when it is done. Everyone with this dashboard sees the ticks.</p><ul class="pm-oil">${items.map(li).join('')}</ul><p class="pm-rve" role="status" aria-live="polite" data-oi-note></p></div>`;
      const note = s.body.querySelector('[data-oi-note]');
      s.body.addEventListener('change', e => {
        const box = e.target.closest('input[data-oi]'), item = box && items[+box.dataset.oi];
        if (!item) return;
        const k = itemKey(item), prev = RV.signoff.get(k), want = box.checked, row = box.closest('.pm-oit');
        write('signoff', { page: k, approved: want }, () => { setSignoff(k, want); row.classList.toggle('done', want); itemsRefresh(); },
          () => { restore(RV.signoff, k, prev); box.checked = !want; row.classList.toggle('done', !want); itemsRefresh(); }, t => { note.textContent = t; });
      });
    }
    // Binds the Review section of the sheet that just showed a page.
    function bindReview(body, p) {
      const sec = body.querySelector('[data-rv]');
      if (!sec) return;
      const pk = sec.dataset.rv, sel = sec.querySelector('[data-rv-status]'), sw = sec.querySelector('[data-rv-approve]'), qrow = queued(pk), box = sec.querySelector('[data-rv-comments]'), head = sec.querySelector('[data-rv-head]');
      const say = name => t => { const n = sec.querySelector(`[data-rv-note="${name}"]`); if (n) n.textContent = t; };
      const draw = () => {
        if (!sec.isConnected) return;
        const l = RV.comments.get(pk);
        box.innerHTML = commentsHtml(c, l);
        head.textContent = Array.isArray(l) ? `Open comments (${fmt(l.length)})` : 'Open comments';
      };
      draw();
      // A queued page shows every open comment on it, the live ones and the ones left on the review site, each labelled.
      Proto.get(qrow ? 'review' : 'review?page=' + encodeURIComponent(p.path), { force: true }).then(r => {
        if (!r || r.ok === false || !Array.isArray(r.comments)) throw new Error('bad answer');
        const list = r.comments.filter(m => m && typeof m === 'object' && m.id != null && (!qrow || keyOf(m.page) === pk));
        if (!RV.busy) { RV.comments.set(pk, list); if (!qrow && (RV.counts.get(pk) || 0) !== list.length) { if (list.length) RV.counts.set(pk, list.length); else RV.counts.delete(pk); repaint(); } }
      }, () => { if (!Array.isArray(RV.comments.get(pk))) RV.comments.set(pk, 'error'); }).then(draw);
      if (sel) sel.addEventListener('change', () => {
        const prev = RV.status.get(pk), v = sel.value;
        write('status', { page: p.path, status: v }, () => { RV.status.set(pk, { page: pk, status: v, author: '', created_at: new Date().toISOString() }); repaint(); },
          () => { restore(RV.status, pk, prev); repaint(); sel.value = prev ? prev.status : ''; }, say('status'));
      });
      if (sw) sw.addEventListener('click', () => {
        const prev = RV.signoff.get(pk), want = !pageApproved(pk);
        write('signoff', { page: p.path, approved: want }, () => { setSignoff(pk, want); sw.setAttribute('aria-checked', String(want)); },
          () => { restore(RV.signoff, pk, prev); sw.setAttribute('aria-checked', String(!want)); }, say('approve'));
      });
      sec.addEventListener('click', e => {
        const b = e.target.closest('[data-rv-resolve]');
        if (!b) return;
        const id = b.dataset.rvResolve, before = RV.comments.get(pk), n0 = RV.counts.get(pk) || 0;
        if (!Array.isArray(before)) return;
        const at = before.findIndex(m => String(m.id) === id), after = before.filter(m => String(m.id) !== id);
        write('resolve', { id }, () => {
          RV.comments.set(pk, after); const n = Math.max(0, n0 - 1); if (n) RV.counts.set(pk, n); else RV.counts.delete(pk);
          repaint(); draw();
          const next = sec.querySelectorAll('[data-rv-resolve]')[Math.min(at, after.length - 1)];
          (next || head).focus({ preventScroll: true });
        }, () => { RV.comments.set(pk, before); if (n0) RV.counts.set(pk, n0); repaint(); draw(); }, say('comments'));
      });
    }

    // Binds the queue part of the sheet: the way to the review site and the approval switch, which writes to the queue row.
    function bindQueue(body) {
      const sec = body.querySelector('[data-qv]');
      if (!sec) return;
      const k = sec.dataset.qv, first = QU.map.get(k), cur = () => QU.map.get(k) || first, sw = sec.querySelector('[data-qv-approve]'), note = sec.querySelector('[data-qv-note]');
      if (!first) return;
      sec.querySelector('[data-qv-comment]').addEventListener('click', () => handoff(cur()));
      sw.addEventListener('click', () => {
        const row = cur(), prev = { approved: row.approved, earlier: row.approvedEarlier, by: row.approvedBy }, want = !row.approved;
        write('approve', { path: row.path, approved: want }, () => { row.approved = want; row.approvedEarlier = false; if (!want) row.approvedBy = null; sw.setAttribute('aria-checked', String(want)); },
          () => { row.approved = prev.approved; row.approvedEarlier = prev.earlier; row.approvedBy = prev.by; sw.setAttribute('aria-checked', String(prev.approved)); }, t => { note.textContent = t; })
          .then(() => readQueue().then(b => { if (ingestQueue(b)) repaintQueue(); }, () => { /* the strip keeps what it shows */ }));
      });
    }

    // The sheet: Previous and Next walk the cards that are showing, in map order.
    function open(card) {
      const list = cards.filter(n => !n.hidden || n === card), items = list.map(n => byPath.get(n.dataset.pmCard)).filter(Boolean);
      const i = Math.max(0, items.findIndex(p => p.path === card.dataset.pmCard));
      Proto.detailSheet({ opener: card, title: p => p.path, items, index: i, render: p => detail(c, x, p), onShow: (body, p) => { if (RV.on) { bindQueue(body); bindReview(body, p); } } });
    }
    // A link to one page (?page=) opens its card, once. A page the map does not have says so.
    const want = Proto.takeQuery ? Proto.takeQuery('page') : '';
    if (want) setTimeout(() => {
      if (!el.isConnected) return;
      const card = cards.find(n => keyOf(n.dataset.pmCard) === keyOf(want));
      if (card) { card.focus({ preventScroll: true }); open(card); return; }
      const s = Proto.sheet({ opener: search, title: want, saveLabel: 'Done', done: true, rerender: false });
      s.body.innerHTML = `<p class="muted">This page is not on the page map. It may have been renamed or removed since.</p>`;
    }, 0);
    // Enter or Space on a focused card (a click with no pointer).
    world.addEventListener('click', e => { const card = e.target.closest('.pm-card'); if (card && e.detail === 0) open(card); }, on);
    // A card that takes focus off screen is brought into view.
    world.addEventListener('focusin', e => {
      const n = e.target.closest('.pm-card'); if (!n) return;
      const r = n.getBoundingClientRect(), s = stage.getBoundingClientRect();
      if (r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom) return;
      const v = pos.get(n) || [0, 0];
      pz.set(view.k, s.width / 2 - (v[0] + n.offsetWidth / 2) * view.k, Math.min(24, s.height / 2 - (v[1] + n.offsetHeight / 2) * view.k));
    }, on);
    // Arrow keys move a focused card (Shift for larger steps), the keyboard's way to place it.
    world.addEventListener('keydown', e => {
      const n = e.target.closest('.pm-card');
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!n || !d || e.altKey || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      const step = e.shiftKey ? 64 : 16, v = pos.get(n) || [0, 0];
      place(n, v[0] + d[0] * step, v[1] + d[1] * step); savePositions();
    }, on);
    el.querySelector('.pm-tools').addEventListener('click', e => {
      const z = e.target.closest('[data-pm-z]');
      if (z) { ({ in: () => pz.zoomBy(1.2), out: () => pz.zoomBy(1 / 1.2), 100: at100, fit })[z.dataset.pmZ](); return; }
      const r = e.target.closest('[data-pm-reset]');
      if (r) Proto.confirm({ opener: r, title: 'Reset the layout?', confirmLabel: 'Reset layout', text: 'Every card goes back to its group\'s column, and the view fits the map. Only this browser keeps a layout.',
        onConfirm: () => { search.value = ''; filter(); dropStore(key); layout(); fit(); savePositions(); } });
    }, on);
    // Keys for the view, unless typing or a sheet is open: + and - zoom, 0 is 100% and F fits.
    document.addEventListener('keydown', e => {
      const t = e.target;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.fx-host:not(.fx-closing)')) return;
      if (t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) return;
      const act = { '+': () => pz.zoomBy(1.2), '=': () => pz.zoomBy(1.2), '-': () => pz.zoomBy(1 / 1.2), _: () => pz.zoomBy(1 / 1.2), 0: at100, f: fit, F: fit }[e.key];
      if (act) { e.preventDefault(); act(); }
    }, on);
  }

  // The review state is read with the map, so the first draw already has the counts and chips; a review failure never fails the map.
  Proto.addPages('page-map', { summary: page, hydrate, load: () => Promise.all([Proto.get('page-map'), reviewLoad()]).then(r => r[0]) });
  Proto.pageMapGroups = groupsOf;
})();
