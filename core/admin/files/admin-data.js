/* The live data layer. Replaces the prototype's SAMPLE Proto.data(p).

   Proto.load(p, range, { force })   fetches /admin/api/data?p=N (or ?from=&to=), caches the answer per period, resolves to it.
   Proto.data(p)                     synchronous getter: the loaded object for that period (null until it has loaded).
   Proto.me()  Proto.status()        /admin/api/me and /admin/api/status.
   Proto.login(email)  Proto.logout()
   Proto.meNow()                     the last /me answer (null before it), so pages can read canEditFunnels and canApproveReview.
   Proto.env()                       this deploy, from /me: 'production', 'preview' or 'development'. Data and status
                                     are read for it, so a Preview shows its own events (production until /me answers).
   Proto.sitePages()                 the site's own pages from its sitemap, for the funnel editor's page picker.
                                     Resolves once per page load to { paths, from } (from: the sitemap that listed them,
                                     null when none was found); never rejects.
   Proto.showInternal()  Proto.setShowInternal(on)
                                     whether this viewer counts internal traffic (the team's and the client's own
                                     visits) in the figures. Off by default; kept per browser. Changing it drops the cache.
   Proto.deviceInternal()  Proto.setDeviceInternal(on)  Proto.tagDevice()
                                     the tracker's device tag on this site (localStorage _4sa_i, '1' or '0').
                                     tagDevice() runs at sign-in and tags the browser unless it was cleared on purpose.
   Proto.saveFunnel(f, id)  Proto.deleteFunnel(id)  Proto.setLeadRemoved(id, removed, note)
                                     POST or PUT /admin/api/funnels (?id= to edit), DELETE ?id=. Resolve to
                                     { ok, status, message, field, funnel, body }; they never reject.
   Proto.leadEntries({ p, range, status })  Proto.leadEntry(id)  Proto.deleteLeadEntry(id)
                                     GET /admin/api/lead-entries: the form entries of a period (status 'accepted', 'blocked' or
                                     'test', or none for all) through Proto.get, and one entry with its message, read fresh. Both
                                     reject with an HttpError. DELETE ?id= resolves like Proto.write.
   Proto.entryCleanupText(v)         the warning for leads.entryCleanup or status.cron.entries, or '' for null.
   Proto.prompts({ force })  Proto.promptsNow()  Proto.promptsFresh()  Proto.promptsError()
                                     /admin/api/prompts, the target prompts (kept for 30 seconds). prompts() rejects
                                     like load(); promptsNow() is the last answer, or null after a failure, whose
                                     HTTP status promptsError() gives (503 means the migration has not run).
   Proto.promptDetail(id)            one prompt and its checks. Rejects with an HttpError.
   Proto.savePrompt(p, id)  Proto.deletePrompt(id)  Proto.runPrompt(id)  Proto.savePromptSettings(s)
                                     the target prompt writes, resolving like saveFunnel. Each one drops the cache.
   Proto.saveSite({ domain, brands, country })
                                     Your site, from Settings, Connections: the same write as savePromptSettings (PUT
                                     prompts?action=settings), with only the fields given. Drops the prompts and status caches.
   Proto.suggestPrompts()            POST /admin/api/prompts?action=suggest: questions read from the site's own pages, to
                                     pick from. Resolves like saveFunnel; adds nothing, so the cache stays.
   Proto.get(path, { force })        GET /admin/api/<path> (for example 'content/search?days=90'), kept 30 seconds per path.
                                     Rejects with an HttpError, like load().
   Proto.write(method, path, body)   POST, PUT or DELETE /admin/api/<path> as JSON. Resolves to { ok, status, message,
                                     field, body } and never rejects. Drops every cached get under the same first two
                                     path segments, so 'content/suggestions?id=3' drops 'content/suggestions'.
   Proto.peek(path)                  the last cached get answer for that path, of any age, or null. For menu badges.
   Proto.addPages(group, { summary, pages, hydrate, load, badges })
                                     adds page builders to a group; several files may add to one group, and every
                                     hydrate they give runs. badges(ctx) => { pageId: count } sets menu badges; every
                                     one given to the group is merged. load(page) returns the data promise for a page the same
                                     call adds (null for none). The app awaits it, passes the answer as ctx.x, and
                                     after a failure ctx.x is null and Proto.loadError(group, page) is the HTTP status
                                     (503 means the migration has not run, or the route is not built yet).
   Proto.heatmaps({ path, device, labels })  GET /admin/api/heatmaps for the period on screen (Proto.state), a page path and a
                                     device (desktop, tablet or mobile), through Proto.get. labels adds &labels=1, so the server
                                     names each control from the live page; only the Heatmaps page asks. Rejects with an HttpError.
   Proto.abTests()  Proto.abTest(id) GET /admin/api/ab (the list) and ab?id= (one test with its results), through Proto.get.
   Proto.saveAbTest(t, id)  Proto.abAction(id, action, body)  Proto.deleteAbTest(id)
                                     POST ab (a new draft) or PUT ab?id= (a draft edited), POST ab?id=&action=start|stop|winner,
                                     DELETE ab?id=. Resolve like Proto.write and drop the cached ab reads.
   Proto.board()  Proto.approvePage(pr, path, approved)
                                     GET review?action=board (read fresh) and POST review?action=approve { pr, path, approved }
                                     (path '' for a site-wide change with no page). The board is page-review-board.js's.
   Proto.changes(pr, path)  Proto.moveCard(body)
                                     GET review?action=changes&pr=<pr>[&path=<path>] (read fresh): what changed on one page of a
                                     pull request, its commits and its files. POST review?action=move { pr, head, to, note?,
                                     commentIds? }: a card moved to another lane. moveCard resolves like Proto.write.
   Failures reject with an HttpError: status 401 means signed out, 0 means the network failed.

   Endpoint shapes follow docs/mvp-contract.md. Where the contract is open, this file accepts the likely forms and
   turns them into one shape (see me() and status() below). */
(function (G) {
  const P = G.Proto = G.Proto || {};
  const API = (G.AdminConfig && G.AdminConfig.api) || '/admin/api';
  const TTL = 60 * 1000; // a cached period is reused for a minute, then fetched again
  const cache = new Map();
  let current = null;

  class HttpError extends Error { constructor(status) { super('HTTP ' + status); this.status = status; } }
  P.HttpError = HttpError;

  async function getJson(url) {
    let r;
    try { r = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } }); }
    catch (err) { throw new HttpError(0); }
    if (!r.ok) throw new HttpError(r.status);
    try { return await r.json(); } catch (err) { throw new HttpError(502); }
  }

  // Storage can be blocked (private windows, strict settings). Every read and write falls back quietly.
  const store = {
    get: k => { try { return G.localStorage.getItem(k); } catch (err) { return null; } },
    set: (k, v) => { try { G.localStorage.setItem(k, v); } catch (err) { /* not kept */ } }
  };
  const SHOW_KEY = '_4sa_admin_internal', DEVICE_KEY = '_4sa_i';
  P.showInternal = () => store.get(SHOW_KEY) === '1';
  P.setShowInternal = on => { store.set(SHOW_KEY, on ? '1' : '0'); P.dropCache(); };
  P.deviceInternal = () => store.get(DEVICE_KEY) === '1';
  P.setDeviceInternal = on => store.set(DEVICE_KEY, on ? '1' : '0');
  P.tagDevice = () => { if (store.get(DEVICE_KEY) !== '0') store.set(DEVICE_KEY, '1'); };

  const keyOf = P.keyOf = (p, range) => (range ? `from=${range.from}&to=${range.to}` : `p=${p}`) + (P.showInternal() ? '&internal=1' : '');
  const day = s => String(s || '').slice(0, 10);
  const daysBetween = (a, z) => Math.round((new Date(z + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5) + 1;
  const MONTH = { month: 'short', day: 'numeric' };

  // Fill in the small fields every page module reads, from meta, so the server only has to send meta.
  function normalize(d, p, range) {
    const m = d.meta = d.meta || {};
    const from = day(m.from), to = day(m.to);
    const n = from && to ? daysBetween(from, to) : (range ? daysBetween(range.from, range.to) : p);
    d.p = d.p || n;
    d.label = d.label || `${d.p} ${d.p === 1 ? 'day' : 'days'}`;
    d.unit = d.unit || m.unit || (d.p > 60 ? 'week' : 'day');
    d.buckets = d.buckets || m.buckets || (d.unit === 'week' ? Math.ceil(d.p / 7) : d.p);
    d.end = d.end || to || (range ? range.to : '');
    // The lead log carries a printable time when the server sends only a timestamp.
    const L = d.leads;
    if (L && Array.isArray(L.log)) L.log.forEach(r => {
      if (!r.when && r.t) {
        try { r.when = new Date(r.t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: (G.AdminConfig || {}).timezone }); } catch (err) { r.when = String(r.t); }
      }
      r.when = r.when || '';
    });
    return d;
  }

  P.normalize = normalize;
  P.cached = (p, range) => { const e = cache.get(keyOf(p, range)); return e && Date.now() - e.at < TTL ? e.d : null; };
  P.load = async (p, range, { force = false } = {}) => {
    const key = keyOf(p, range);
    if (!force) { const hit = P.cached(p, range); if (hit) { current = hit; return hit; } }
    const d = normalize(await getJson(`${API}/data?${key}${envQ('&')}`), p, range);
    cache.set(key, { d, at: Date.now() });
    current = d;
    return d;
  };
  P.data = p => {
    const e = typeof p === 'number' ? [...cache.entries()].reverse().find(([k]) => k === keyOf(p)) : null;
    return e ? e[1].d : current;
  };
  P.dropCache = () => { cache.clear(); current = null; statusCache = null; promptsCache = null; gets.clear(); };

  // /admin/api/me: signed in when the answer is ok and carries an email. Accepts { email }, { signedIn, email } and { user: { email } }.
  // People who can sign in may come back as me.people (strings or [email, ...] rows).
  let lastMe = null;
  // Production is the default on the server, so only another deploy adds env to the query.
  const ENVS = ['production', 'preview', 'development'];
  const envQ = sep => lastMe && lastMe.env && lastMe.env !== 'production' ? `${sep}env=${lastMe.env}` : '';
  P.me = async () => {
    let b;
    try { b = await getJson(`${API}/me`); }
    catch (err) { if (err.status === 401 || err.status === 403) return { signedIn: false }; throw err; }
    b = b || {};
    const email = b.email || (b.user && b.user.email) || '';
    const signedIn = b.signedIn !== undefined ? !!b.signedIn : !!email;
    lastMe = { signedIn, email, env: ENVS.includes(b.env) ? b.env : 'production', people: Array.isArray(b.people) ? b.people : null, canEditFunnels: signedIn && b.canEditFunnels === true, sessionDays: Number(b.sessionDays) || 30, reviewSite: signedIn && b.reviewSite === true, canApproveReview: signedIn && b.canApproveReview === true };
    return lastMe;
  };
  P.meNow = () => lastMe;
  P.env = () => (lastMe && lastMe.env) || 'production';

  // /admin/api/status: tracking with the last event time, the database, email. Accepted forms:
  //   { tracking: { ok|connected|status, lastEventAt }, database: {...}, email: {...}, people?: [...] }
  //   { lastEventAt, database: true, email: true }   or   { connections: [{ name, status, detail }] }
  let statusCache = null;
  const cleanupOf = v => v && typeof v === 'object' ? { lastOk: typeof v.lastOk === 'string' ? v.lastOk : null } : null;
  const okOf = v => v === true || /^(ok|connected|up|ready|configured|on|live)$/i.test(String((v && typeof v === 'object') ? (v.status || (v.ok === false ? '' : v.ok === true || v.connected === true ? 'ok' : '')) : v));
  const detailOf = v => v && typeof v === 'object' ? (v.detail || v.note || v.message || '') : '';
  function normStatus(b) {
    b = b || {};
    const rows = [];
    if (Array.isArray(b.connections)) b.connections.forEach(x => { const r = Array.isArray(x) ? { name: x[0], status: x[1], detail: x[2] } : x; rows.push({ key: String(r.name || '').toLowerCase(), name: r.name, ok: okOf(r.status), state: r.status, detail: r.detail || '' }); });
    else {
      const t = b.tracking, last = (t && typeof t === 'object' && (t.lastEventAt || t.lastEvent)) || b.lastEventAt || null;
      rows.push({ key: 'tracking', name: 'Tracking', ok: t === undefined ? !!last : okOf(t), lastEventAt: last, detail: detailOf(t) });
      rows.push({ key: 'database', name: 'Database', ok: okOf(b.database), detail: detailOf(b.database) });
      rows.push({ key: 'email', name: 'Email', ok: okOf(b.email), detail: detailOf(b.email) });
      if (b.timezone && typeof b.timezone === 'object') rows.push({ key: 'timezone', name: 'Time zone', ok: okOf(b.timezone), detail: detailOf(b.timezone) });
      if (b.internal && typeof b.internal === 'object') rows.push({ key: 'internal', name: 'Internal traffic', ok: okOf(b.internal), detail: detailOf(b.internal), rules: Number(b.internal.rules) || 0 });
      // Monid: the spend on the shared ledger against the cap, and the wallet balance, as numbers for the meter; what it
      // turns on comes from its module row.
      const num = v => typeof v === 'number' && isFinite(v) ? v : null;
      const monidMod = Array.isArray(b.modules) ? b.modules.find(m => m && m.key === 'monid') : null;
      if (b.monid && typeof b.monid === 'object') rows.push({ key: 'monid', name: 'Monid', ok: okOf(b.monid), detail: detailOf(b.monid), configured: !!b.monid.configured,
        spent: num(b.monid.spentMonth), cap: num(b.monid.cap), balance: num(b.monid.balance), uses: monidMod && typeof monidMod.uses === 'string' ? monidMod.uses : '',
        // Keyword data and site crawls run through Monid and have no row of their own: their last failure is on this one.
        problem: monidMod && monidMod.ok === false && typeof monidMod.detail === 'string' ? monidMod.detail.replace(/^Set\.\s*/, '') : '' });
      // One row per optional module (core/server/keys.ts). A module that already has its own row (Monid) keeps that one.
      if (Array.isArray(b.modules)) b.modules.forEach(m => {
        if (!m || typeof m !== 'object' || typeof m.key !== 'string' || rows.some(r => r.key === m.key)) return;
        const row = { key: m.key, name: String(m.name || m.key), ok: m.ok === true, detail: typeof m.detail === 'string' ? m.detail : '', module: true,
          configured: m.configured === true, set: m.set === true, settings: typeof m.settings === 'string' ? m.settings : '', uses: typeof m.uses === 'string' ? m.uses : '' };
        // Search Console also says who connected it, the property, the last good sync, and the fix for its error.
        // A server that does not say connected (before 0.8.0) is connected when it is configured, so a Connected row
        // never offers Connect.
        if (m.key === 'google') Object.assign(row, { connected: typeof m.connected === 'boolean' ? m.connected : m.configured === true, property: typeof m.property === 'string' ? m.property : null,
          account: typeof m.account === 'string' ? m.account : null, lastSyncAt: typeof m.lastSyncAt === 'string' ? m.lastSyncAt : null,
          fix: m.fix && typeof m.fix.url === 'string' && typeof m.fix.text === 'string' ? { text: m.fix.text, url: m.fix.url } : null, reconnect: m.reconnect === true,
          properties: Array.isArray(m.properties) ? m.properties.filter(x => typeof x === 'string') : [], siteFromHost: m.siteFromHost === true });
        rows.push(row);
      });
      // The scheduled jobs (CRON_SECRET), from a server that reports them.
      if (b.cron && typeof b.cron === 'object') rows.push({ key: 'cron', name: 'Scheduled jobs', ok: b.cron.ok === true, set: b.cron.set === true,
        lastRunAt: typeof b.cron.lastRunAt === 'string' ? b.cron.lastRunAt : null, detail: '', entries: cleanupOf(b.cron.entries) });
    }
    // Your site: the domain, brand names and country every connection looks for. null from an older server.
    const st = b.site && typeof b.site === 'object' && typeof b.site.domain === 'string' ? b.site : null;
    const site = st ? { ok: st.ok !== false, domain: st.domain, domainFrom: String(st.domainFrom || ''), brands: Array.isArray(st.brands) ? st.brands.filter(x => typeof x === 'string') : [], country: typeof st.country === 'string' ? st.country : 'US' } : null;
    return { connections: rows, people: Array.isArray(b.people) ? b.people : null, site };
  }
  P.status = async ({ force = false } = {}) => {
    if (!force && statusCache && Date.now() - statusCache.at < 30000) return statusCache.s;
    const s = normStatus(await getJson(`${API}/status${envQ('?')}`));
    statusCache = { s, at: Date.now() };
    return s;
  };
  P.statusNow = () => statusCache ? statusCache.s : null;

  async function post(path, body) {
    try { const r = await fetch(`${API}/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { ok: r.ok, status: r.status }; }
    catch (err) { return { ok: false, status: 0 }; }
  }
  // next is the page the review site's gate sent this person from; the server checks it and uses it on the review site only.
  P.login = (email, next) => post('login', next ? { email, next } : { email });
  // all: true signs this person out of every browser, not only this one.
  P.logout = async (all = false) => { const r = await post(all ? 'logout?all=1' : 'logout'); P.dropCache(); lastMe = null; return r; };

  // Funnel writes. The answer carries the server's message and the field it names, for the editor to show.
  async function send(method, path, body, what = 'funnels') {
    let r;
    try {
      r = await fetch(`${API}/${path}`, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (err) { return { ok: false, status: 0, message: 'Could not reach the server. Check the connection and try again.' }; }
    let b = {};
    try { b = await r.json(); } catch (err) { /* no body */ }
    b = b && typeof b === 'object' ? b : {};
    const fallback = r.status === 401 ? 'You are signed out. Sign in again to save.' : r.status === 403 ? `You cannot change ${what}.` : 'Could not save. Try again.';
    return { ok: r.ok && b.ok !== false, status: r.status, message: typeof b.message === 'string' ? b.message : (r.ok ? '' : fallback), field: typeof b.field === 'string' ? b.field : '', funnel: b.funnel || null, body: b };
  }
  // The sitemap: AdminConfig.sitemap when set, else the Sitemap lines in robots.txt, else /sitemap.xml and
  // /sitemap-index.xml. Sitemap indexes are followed. Every <loc> becomes a path on this host, so a Preview
  // reads its own copy and nothing is fetched from another origin.
  const SITEMAP_FILES = 12, SITEMAP_PATHS = 5000;
  let pages = null;
  P.sitePages = () => pages || (pages = (async () => {
    const text = async u => { try { const r = await fetch(u, { credentials: 'same-origin' }); return r.ok ? await r.text() : null; } catch (err) { return null; } };
    const pathOf = loc => { try { return new URL(String(loc).trim(), G.location.origin).pathname; } catch (err) { return null; } };
    const cfg = G.AdminConfig && G.AdminConfig.sitemap;
    let start = cfg ? [].concat(cfg) : [];
    if (!start.length) { const robots = await text('/robots.txt'); start = robots ? [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map(m => m[1]) : []; }
    if (!start.length) start = ['/sitemap.xml', '/sitemap-index.xml'];
    const queue = start.map(pathOf).filter(Boolean), seen = new Set(), found = new Set();
    let from = null;
    while (queue.length && seen.size < SITEMAP_FILES && found.size < SITEMAP_PATHS) {
      const u = queue.shift();
      if (seen.has(u)) continue;
      seen.add(u);
      const xml = await text(u);
      const doc = xml && new DOMParser().parseFromString(xml, 'application/xml');
      if (!doc || doc.getElementsByTagName('parsererror').length) continue;
      const locs = tag => [...doc.getElementsByTagNameNS('*', tag)].map(el => { const l = el.getElementsByTagNameNS('*', 'loc')[0]; return l ? pathOf(l.textContent) : null; }).filter(Boolean);
      locs('sitemap').forEach(p => queue.push(p));
      const urls = locs('url');
      if (urls.length && !from) from = u;
      for (const p of urls) { if (found.size >= SITEMAP_PATHS) break; found.add(p); }
    }
    return { paths: [...found].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })), from };
  })());

  P.saveFunnel = (f, id) => id ? send('PUT', `funnels?id=${encodeURIComponent(id)}`, f) : send('POST', 'funnels', f);
  P.deleteFunnel = id => send('DELETE', `funnels?id=${encodeURIComponent(id)}`);
  // Leave a lead out of the figures (removed: true, with an optional note) or count it again (removed: false).
  P.setLeadRemoved = (id, removed, note) => send('PUT', `leads?id=${encodeURIComponent(id)}`, note ? { removed, note } : { removed }, 'leads');
  // Target prompts. A failed read keeps its status, so the page can tell a missing migration from a network error.
  let promptsCache = null;
  P.prompts = async ({ force = false } = {}) => {
    if (!force && P.promptsFresh()) return promptsCache.v;
    try { const v = await getJson(`${API}/prompts`); promptsCache = { v, at: Date.now(), err: 0 }; return v; }
    catch (err) { promptsCache = { v: null, at: Date.now(), err: err.status || 0 }; throw err; }
  };
  P.promptsFresh = () => !!promptsCache && !!promptsCache.v && Date.now() - promptsCache.at < 30000;
  P.promptsNow = () => promptsCache ? promptsCache.v : null;
  P.promptsError = () => promptsCache ? promptsCache.err : 0;
  P.promptDetail = id => getJson(`${API}/prompts?id=${encodeURIComponent(id)}`);
  const dropPrompts = r => r.then(x => { promptsCache = null; return x; });
  P.savePrompt = (p, id) => dropPrompts(id ? send('PUT', `prompts?id=${encodeURIComponent(id)}`, p, 'target prompts') : send('POST', 'prompts', p, 'target prompts'));
  P.deletePrompt = id => dropPrompts(send('DELETE', `prompts?id=${encodeURIComponent(id)}`, undefined, 'target prompts'));
  P.runPrompt = id => dropPrompts(send('POST', `prompts?id=${encodeURIComponent(id)}&action=run`, undefined, 'target prompts'));
  P.savePromptSettings = st => dropPrompts(send('PUT', 'prompts?action=settings', st, 'target prompts'));
  P.saveSite = st => dropPrompts(send('PUT', 'prompts?action=settings', st, 'Your site')).then(r => { statusCache = null; return r; });
  // Suggest prompts: one paid call that adds nothing, so the cache stays. The page adds the ones picked with savePrompt.
  P.suggestPrompts = () => send('POST', 'prompts?action=suggest', undefined, 'target prompts');
  P.fmtDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', MONTH);

  // ---------- Reads and writes for the pages that have their own endpoint (Content, AI audit) ----------
  const gets = new Map(); // path -> { v, at } or { p } while in flight
  const GET_TTL = 30 * 1000;
  const clean = path => String(path || '').replace(/^\/+/, '');
  const scopeOf = path => clean(path).split('?')[0].split('/').filter(Boolean).slice(0, 2).join('/');
  P.get = (path, { force = false } = {}) => {
    const key = clean(path), e = gets.get(key);
    if (!force && e && e.p) return e.p;
    if (!force && e && Date.now() - e.at < GET_TTL) return Promise.resolve(e.v);
    const p = getJson(`${API}/${key}`).then(v => { gets.set(key, { v, at: Date.now() }); return v; }, err => { if (gets.get(key) === entry) gets.delete(key); throw err; });
    const entry = { p, v: e ? e.v : null, at: 0 };
    gets.set(key, entry);
    return p;
  };
  P.peek = path => { const e = gets.get(clean(path)); return e && e.v != null ? e.v : null; };
  P.dropGets = scope => { if (!scope) { gets.clear(); return; } for (const k of [...gets.keys()]) if (scopeOf(k) === scope) gets.delete(k); };
  P.write = async (method, path, body) => {
    if (!['POST', 'PUT', 'DELETE'].includes(method)) return { ok: false, status: 0, message: 'Use POST, PUT or DELETE.', field: '', body: {} };
    const r = await send(method, clean(path), body, 'this');
    P.dropGets(scopeOf(path));
    return { ok: r.ok, status: r.status, message: r.message, field: r.field, body: r.body || {} };
  };

  // ---------- Optimize: heatmaps and A/B tests (core/server/heat.ts, core/server/ab.ts) ----------
  // The heatmap reads the period on screen, as the data read does; A/B tests count from each test's own start.
  const periodQ = () => { const s = P.state; return s && s.range ? `from=${s.range.from}&to=${s.range.to}` : `p=${(s && s.p) || 28}`; };
  P.heatmaps = ({ path, device, labels } = {}) => P.get(`heatmaps?${periodQ()}${path ? `&path=${encodeURIComponent(path)}` : ''}${device ? `&device=${encodeURIComponent(device)}` : ''}${labels ? '&labels=1' : ''}${envQ('&')}`);
  P.abTests = () => P.get('ab');
  P.abTest = id => P.get(`ab?id=${encodeURIComponent(id)}`);
  P.saveAbTest = (t, id) => (id ? P.write('PUT', `ab?id=${encodeURIComponent(id)}`, t) : P.write('POST', 'ab', t));
  P.abAction = (id, action, body) => P.write('POST', `ab?id=${encodeURIComponent(id)}&action=${encodeURIComponent(action)}`, body);
  P.deleteAbTest = id => P.write('DELETE', `ab?id=${encodeURIComponent(id)}`);

  // ---------- Form entries (core/server/lead-entries.ts) ----------
  P.leadEntries = ({ p, range, status } = {}) => P.get(`lead-entries?${range ? `from=${range.from}&to=${range.to}` : `p=${p || 28}`}${status ? `&status=${encodeURIComponent(status)}` : ''}${envQ('&')}`);
  P.leadEntry = id => P.get(`lead-entries?id=${encodeURIComponent(id)}${envQ('&')}`, { force: true });
  P.deleteLeadEntry = id => P.write('DELETE', `lead-entries?id=${encodeURIComponent(id)}`);
  // leads.entryCleanup and status.cron.entries in words: null is nothing to say. The day is in the site's time zone.
  P.entryCleanupText = v => {
    const w = cleanupOf(v);
    if (!w) return '';
    const at = w.lastOk ? new Date(w.lastOk) : null, known = at && !isNaN(at);
    let on = 'never';
    if (known) { try { on = at.toLocaleDateString('en-US', { ...MONTH, timeZone: (G.AdminConfig || {}).timezone }); } catch (err) { on = at.toLocaleDateString('en-US', MONTH); } }
    return `Old form entries are not being deleted. Last clean run: ${on}.`;
  };

  // ---------- Review board (core/server/review-queue.ts) ----------
  // The board: { ok, cards, site, reviewUrl }, read fresh each time. approvePage resolves like Proto.write; path is '' for a
  // site-wide change with no page.
  P.board = () => P.get('review?action=board', { force: true });
  P.approvePage = (pr, path, approved) => P.write('POST', 'review?action=approve', { pr, path, approved: !!approved });
  // What changed: the page part only when a path is given (a site-wide card asks once with none). Read fresh: the answer
  // changes as the review site is rebuilt.
  P.changes = (pr, path) => P.get(`review?action=changes&pr=${encodeURIComponent(pr)}${path ? `&path=${encodeURIComponent(path)}` : ''}`, { force: true });
  P.moveCard = body => P.write('POST', 'review?action=move', body);

  // ---------- Page modules that several files add to ----------
  // Defined here, not in proto-app.js, because the page files run before it. proto-app.js reads P.pageLoader and
  // replaces P.loadError with the real one.
  const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
  const loaders = new Map(); // 'group/page' (or 'group/' for the summary) -> load
  P.pages = P.pages || {};
  P.addPages = (group, def) => {
    def = def || {};
    const mod = own(P.pages, group) ? P.pages[group] : (P.pages[group] = {});
    if (typeof def.summary === 'function') mod.summary = def.summary;
    if (def.pages && typeof def.pages === 'object') mod.pages = Object.assign(own(mod, 'pages') && mod.pages ? mod.pages : {}, def.pages);
    if (typeof def.hydrate === 'function') {
      // The first hydrate on the module (a P.register module has one) stays first, then each added one, in order.
      if (!mod.__hydrates) { mod.__hydrates = typeof mod.hydrate === 'function' ? [mod.hydrate] : []; mod.hydrate = (root, ctx) => mod.__hydrates.forEach(h => { try { h(root, ctx); } catch (err) { console.error(err); } }); }
      mod.__hydrates.push(def.hydrate);
    }
    if (typeof def.badges === 'function') {
      // Menu badges: every badges(ctx) given to the group counts, merged in order (a later file wins on the same page).
      if (!mod.__badges) { mod.__badges = typeof mod.badges === 'function' ? [mod.badges] : []; mod.badges = ctx => Object.assign({}, ...mod.__badges.map(b => { try { return b(ctx) || {}; } catch (err) { console.error(err); return {}; } })); }
      mod.__badges.push(def.badges);
    }
    if (typeof def.load === 'function') {
      if (typeof def.summary === 'function') loaders.set(group + '/', def.load);
      Object.keys(def.pages || {}).forEach(id => loaders.set(group + '/' + id, def.load));
    }
    return mod;
  };
  P.pageLoader = (group, page) => loaders.get(group + '/' + (page || '')) || null;
  P.loadError = () => 0;
})(globalThis);
