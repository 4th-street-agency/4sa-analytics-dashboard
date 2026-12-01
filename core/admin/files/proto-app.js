/* App shell: menu tree, router, page transitions, period control, chart and table hydration, sheets. */
(function () {
  const P = window.Proto, c = P.c;
  const CFG = window.AdminConfig;
  // The pages of this build (docs/mvp-contract.md). AI crawlers, Improve and the Site group are not part of it. Content
  // is the Search Dashboard rollup (docs/superpowers/specs/2026-10-30-search-rollup-design.md).
  const TREE = [
    { id: 'summary', icon: 'sum', label: 'Summary' },
    { id: 'leads', icon: 'leads', label: 'Leads', kids: [['all', 'All leads', 'acc'], ['forms', 'Forms'], ['calls', 'Calls'], ['emails', 'Emails']] },
    { id: 'traffic', icon: 'traffic', label: 'Traffic', kids: [['sources', 'Sources'], ['pages', 'Pages'], ['funnels', 'Funnels', 'warn'], ['audience', 'Audience']] },
    { id: 'ai', icon: 'ai', label: 'AI search', kids: [['referrals', 'AI referrals'], ['prompts', 'Target prompts'], ['map', 'Topic map'], ['audit', 'AI audit']] },
    // The Suggestions badge is the count of open suggestions, from the content module's badges(ctx).
    { id: 'content', icon: 'page', label: 'Content', kids: [['search', 'Search Console'], ['keywords', 'Keywords'], ['map', 'Keyword map'], ['competitors', 'Competitors'], ['health', 'Site health'], ['suggestions', 'Suggestions', 'acc'], ['calendar', 'Calendar']] },
    // Heatmaps and A/B tests (page-optimize.js, page-heatmaps.js, page-ab.js).
    { id: 'optimize', icon: 'improve', label: 'Optimize', kids: [['heatmaps', 'Heatmaps'], ['ab', 'A/B tests']] },
    // Every live page on one canvas (page-map.js). A site page with the id 'page-map' (0.7.0) is left out in its favor.
    { id: 'page-map', icon: 'map', label: 'Page map', kids: [['board', 'Review board']] },
    'sep',
    { id: 'settings', icon: 'gear', label: 'Settings', kids: [['company', 'Company'], ['search-console', 'Search Console'], ['platforms', 'AI platforms'], ['connections', 'Connections'], ['people', 'People']] }
  ];
  const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
  // Site pages: top-level items a site declares in config.js (AdminConfig.pages), listed before the separator. Each one
  // loads its own script on first visit; the script calls Proto.sitePage(id, { mount }). See core/admin/README.md.
  const sameOrigin = s => { try { return typeof s === 'string' && !!s && new URL(s, location.href).origin === location.origin; } catch (err) { return false; } };
  const SITE = new Map();
  (Array.isArray(CFG.pages) ? CFG.pages : []).forEach(sp => {
    const id = sp && sp.id;
    const why = !/^[a-z][a-z0-9-]{0,39}$/.test(typeof id === 'string' ? id : '') ? 'an id of lowercase letters, digits and hyphens'
      : TREE.some(n => n.id === id) || SITE.has(id) ? 'an id no other page uses'
      : !(typeof sp.label === 'string' && sp.label.trim()) ? 'a label'
      : !sameOrigin(sp.script) ? 'a script on this site' : '';
    if (why) { console.warn(`AdminConfig.pages: ${JSON.stringify(id)} is left out. It needs ${why}.`); return; }
    SITE.set(id, { id, label: sp.label.trim(), icon: own(P.ICONS, sp.icon) ? sp.icon : 'page', script: sp.script, full: sp.layout === 'full' });
  });
  TREE.splice(TREE.indexOf('sep'), 0, ...[...SITE.values()].map(sp => ({ id: sp.id, icon: sp.icon, label: sp.label, site: true })));
  const GROUPS = TREE.filter(n => n !== 'sep');
  const siteOf = id => (id && SITE.get(id)) || null;
  const PRESETS = [7, 28, 90];
  // Dates are plain YYYY-MM-DD strings; day math runs in UTC so the browser's own zone never shifts a date.
  const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const todayIn = tz => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); } catch (err) { return new Date().toISOString().slice(0, 10); } };
  const TODAY = todayIn(CFG.timezone), YDAY = addDays(TODAY, -1);
  // Today is the one range that ends on a day still in progress; every other range ends yesterday at the latest.
  const isToday = r => !!r && r.from === TODAY && r.to === TODAY;
  const state = { p: 28, range: null, role: 'team', group: 'summary', page: null, missing: false };
  // Read only for pages: Proto.state.p is the period in days (custom ranges included), .range is {from, to} or null.
  P.state = state;
  const $ = s => document.querySelector(s);
  const app = $('#app'), tree = $('#tree'), content = $('#content'), side = $('#side'), main = $('#main'), menuBtn = $('#menu'), acts = $('#acts');
  const isPhone = () => getComputedStyle(menuBtn).display !== 'none';
  let uid = 0;

  // Focus helpers. A key finds the same control again after a re-render: by id, data-k, its data attributes, or its text.
  const usable = el => el && el.isConnected && !el.disabled && !el.closest('[inert]') && el.getClientRects().length > 0;
  function focusKey(el) {
    if (!el || el === document.body) return () => null;
    let sel = null;
    if (el.id) sel = '#' + CSS.escape(el.id);
    else if (el.dataset && el.dataset.k) sel = `[data-k="${CSS.escape(el.dataset.k)}"]`;
    else {
      const attrs = [...el.attributes].filter(a => a.name.startsWith('data-') && a.name !== 'data-tip');
      if (attrs.length) sel = el.tagName.toLowerCase() + attrs.map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
    }
    const text = (el.textContent || '').trim(), tag = el.tagName, cls = el.className;
    return () => {
      if (usable(el)) return el;
      if (sel) return [...document.querySelectorAll(sel)].find(usable) || null;
      return [...document.querySelectorAll(tag)].find(x => x.className === cls && (x.textContent || '').trim() === text && usable(x)) || null;
    };
  }
  function focusTitle() { $('#title').focus({ preventScroll: true }); }

  // Menu. Every item is a link; a group with sub pages also has its own chevron button.
  const chevSvg = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 9l6 6 6-6"/></svg>';
  tree.innerHTML = TREE.map(n => {
    if (n === 'sep') return '<div class="sep" role="separator"></div>';
    const icon = c.icon(n.icon, 'ic'), label = c.esc(n.label);
    if (!n.kids) return `<div class="grp" data-grp="${n.id}"><a class="item" data-nav="${n.id}" data-tip="${label}" href="#/${n.id}">${icon}<span class="lbl">${label}</span></a></div>`;
    const head = `<div class="item head" data-tip="${n.label}"><a class="ilink" data-nav="${n.id}" href="#/${n.id}">${icon}<span class="lbl">${n.label}</span></a><button type="button" class="chevbtn" data-chev aria-expanded="false" aria-controls="kids-${n.id}" aria-label="${n.label} pages">${chevSvg}</button></div>`;
    const kids = n.kids.map(([id, l, b]) => `<li data-kid="${n.id}/${id}"><a class="item" data-nav="${n.id}/${id}" href="#/${n.id}/${id}"><span class="lbl">${l}</span>${b ? `<span class="badge ${b}" data-badge="${n.id}/${id}" hidden></span>` : ''}</a></li>`).join('');
    return `<div class="grp" data-grp="${n.id}">${head}<div class="kids" id="kids-${n.id}" inert><div><ul>${kids}</ul></div></div></div>`;
  }).join('');
  // Children of a closed group (or of any group while the sidebar is a rail) are inert, so Tab and screen readers skip them.
  function syncMenu() {
    const rail = app.classList.contains('rail') && !isPhone();
    $('#collapse').setAttribute('aria-label', app.classList.contains('rail') ? 'Expand sidebar' : 'Collapse sidebar');
    tree.querySelectorAll('.grp').forEach(g => {
      const kids = g.querySelector('.kids'); if (!kids) return;
      const open = g.classList.contains('open') && !rail;
      kids.inert = !open;
      g.querySelector('[data-chev]').setAttribute('aria-expanded', String(open));
    });
  }
  tree.addEventListener('click', e => {
    const ch = e.target.closest('[data-chev]');
    if (ch) {
      const grp = ch.closest('.grp');
      if (app.classList.contains('rail')) { app.classList.remove('rail'); grp.classList.add('open'); }
      else grp.classList.toggle('open');
      grp.dataset.user = grp.classList.contains('open') ? '1' : '';
      syncMenu(); return;
    }
    const a = e.target.closest('a[data-nav]'); if (!a) return;
    if (app.classList.contains('rail') && a.closest('.grp').querySelector('.kids')) { app.classList.remove('rail'); syncMenu(); }
    if (app.classList.contains('drawer')) closeDrawer(false);
  });
  $('#collapse').onclick = () => { app.classList.toggle('rail'); syncMenu(); };

  // Phone drawer: focus moves in, Tab stays in, Escape and the scrim close it, focus returns to the menu button.
  const sideFocusables = () => [...side.querySelectorAll('a[href], button:not([disabled])')].filter(x => !x.closest('[inert]') && x.getClientRects().length);
  function openDrawer() {
    app.classList.add('drawer'); menuBtn.setAttribute('aria-expanded', 'true'); syncInert();
    const cur = side.querySelector('[aria-current="page"]');
    const f = cur && usable(cur) ? cur : sideFocusables()[0];
    if (f) f.focus({ preventScroll: true });
  }
  function closeDrawer(returnFocus) {
    if (!app.classList.contains('drawer')) return;
    app.classList.remove('drawer'); menuBtn.setAttribute('aria-expanded', 'false'); syncInert();
    if (returnFocus) menuBtn.focus({ preventScroll: true });
  }
  menuBtn.onclick = openDrawer;
  $('#scrim').onclick = () => closeDrawer(true);
  document.addEventListener('keydown', e => {
    if (!app.classList.contains('drawer') || !isPhone() || sheets.length) return;
    if (e.key === 'Escape') { e.preventDefault(); closeDrawer(true); return; }
    if (e.key === 'Tab') {
      const els = sideFocusables(); if (!els.length) return;
      const a = els[0], z = els[els.length - 1], cur = document.activeElement;
      if (!side.contains(cur)) { e.preventDefault(); a.focus(); }
      else if (e.shiftKey && cur === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && cur === z) { e.preventDefault(); a.focus(); }
    }
  });
  // What is inert: the page under an open sheet, the menu under a sheet or off screen on a phone, the page under the drawer.
  function syncInert() {
    const top = sheets[sheets.length - 1], phone = isPhone(), drawer = app.classList.contains('drawer');
    side.inert = !!top || (phone && !drawer);
    main.inert = !!top || (phone && drawer);
    sheets.forEach(h => { h.inert = h !== top; });
  }
  new ResizeObserver(() => { if (!isPhone()) closeDrawer(false); syncInert(); syncMenu(); }).observe($('#frame'));

  function titleOf(group, page) {
    const g = GROUPS.find(n => n.id === group); if (!g) return 'Not found';
    if (!page) return g.label;
    const k = (g.kids || []).find(x => x[0] === page); return k ? k[1] : 'Not found';
  }

  // Router. The URL holds the page and the period: #/leads?p=7, #/leads?p=45 or #/leads?from=2026-09-06&to=2026-10-20.
  function parse() {
    const raw = location.hash.replace(/^#\/?/, ''), qi = raw.indexOf('?');
    const path = (qi < 0 ? raw : raw.slice(0, qi)).replace(/\/+$/, ''), qs = qi < 0 ? '' : raw.slice(qi + 1);
    const query = Object.fromEntries(new URLSearchParams(qs));
    const parts = path ? path.split('/') : [];
    const group = parts[0] || 'summary', page = parts[1] || null;
    const g = GROUPS.find(n => n.id === group);
    const missing = !g || parts.length > 2 || (page !== null && !(g.kids || []).some(k => k[0] === page));
    return { group: missing ? null : group, page: missing ? null : page, missing, query };
  }
  const isoOk = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(new Date(s + 'T12:00:00Z')) && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;
  const daysBetween = (a, z) => Math.round((new Date(z + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5) + 1;
  function periodFrom(q) {
    if (isoOk(q.from) && isoOk(q.to) && (q.to <= YDAY || isToday(q))) { const n = daysBetween(q.from, q.to); if (n >= 1 && n <= 365) return { p: n, range: { from: q.from, to: q.to } }; }
    if (/^\d{1,3}$/.test(q.p || '') && +q.p >= 1 && +q.p <= 365) return { p: +q.p, range: null };
    return null;
  }
  const periodParams = () => state.range ? { from: state.range.from, to: state.range.to } : { p: String(state.p) };
  // A hash for a path that may carry its own query; the current period is added unless the path sets one or is a site page.
  function hrefFor(path) {
    const qi = path.indexOf('?'), base = (qi < 0 ? path : path.slice(0, qi)).replace(/^#?\/?/, ''), sp = new URLSearchParams(qi < 0 ? '' : path.slice(qi + 1));
    if (!siteOf(base.split('/')[0]) && !sp.has('p') && !sp.has('from')) Object.entries(periodParams()).forEach(([k, v]) => sp.set(k, v));
    const q = sp.toString();
    return '#/' + base + (q ? '?' + q : '');
  }
  function currentPath() {
    const base = state.missing ? location.hash.replace(/^#\/?/, '').split('?')[0] : (state.page ? state.group + '/' + state.page : state.group);
    const sp = new URLSearchParams(); Object.entries(P.query || {}).forEach(([k, v]) => { if (!['p', 'from', 'to'].includes(k)) sp.set(k, v); });
    const q = sp.toString(); return base + (q ? '?' + q : '');
  }
  const navigate = path => { location.hash = hrefFor(path); };
  P.navigate = navigate;
  // Reads one key of the address and takes it off, so a link to one item opens it once and a redraw does not open it again.
  P.takeQuery = key => {
    const v = P.query && Object.prototype.hasOwnProperty.call(P.query, key) ? String(P.query[key] || '') : '';
    if (!v) return '';
    delete P.query[key];
    history.replaceState(null, '', hrefFor(currentPath()));
    return v;
  };

  // Who is signed in. Set once at boot from /admin/api/me and cleared on a 401 or Sign out.
  const auth = { signedIn: false, email: '', people: null };
  let prev = null, seq = 0, firstDone = false;
  // Pages that read their own endpoint, not the period's data, so they have no period and no freshness line: Target
  // prompts, the AI audit and every Content page. The Content summary reads content/summary, whose score already
  // holds the engaged-visit part, so it needs no period data either.
  // The Page map reads page-map, whose window is always the 28 days ending yesterday. Its Review board reads review?action=board.
  // A/B tests count from each test's own start, so they have no period either.
  const TIMELESS = new Set(['ai/prompts', 'ai/map', 'ai/audit', 'page-map', 'page-map/board', 'optimize/ab']);
  // Sub pages that keep the period control in their own header, because the page itself reads the period (Heatmaps).
  const PERIOD_KIDS = new Set(['optimize/heatmaps']);
  // The two maps open full size at ?view=canvas: the page fills .main (app.fullpage), with no crossfade and no period.
  // The Page map is always a canvas.
  const CANVAS = new Set(['ai/map', 'content/map']), ALWAYS_CANVAS = new Set(['page-map']);
  const isCanvas = () => !state.missing && (ALWAYS_CANVAS.has(navKeyOf()) || (CANVAS.has(navKeyOf()) && !!P.query && P.query.view === 'canvas'));
  let wasCanvas = false;
  const navKeyOf = () => state.page ? state.group + '/' + state.page : state.group;
  const timelessPage = () => state.group === 'content' || TIMELESS.has(navKeyOf());
  const needsData = () => !state.missing && state.group !== 'settings' && !siteOf(state.group) && !timelessPage();

  // Page loaders (Proto.addPages load): the answer for each page, kept until the next visit asks again. Proto.get keeps
  // each read for 30 seconds, so going back and forth does not refetch. token drops an answer that arrives late.
  const loads = new Map(); // 'group/page' -> { v, err, token }
  let loadToken = 0;
  P.loadError = (group, page) => { const e = loads.get(group + '/' + (page || '')); return e ? e.err : 0; };
  const loadedX = () => { const e = loads.get(state.group + '/' + (state.page || '')); return e ? e.v : null; };
  function startLoad(force) {
    const load = !state.missing && P.pageLoader ? P.pageLoader(state.group, state.page) : null;
    if (!load) return null;
    if (force && P.dropGets) P.dropGets();
    const key = state.group + '/' + (state.page || ''), token = ++loadToken;
    const set = (v, err) => { const e = loads.get(key); if (!e || e.token <= token) loads.set(key, { v, err, token }); };
    let pr;
    try { pr = load(state.page); } catch (err) { console.error(err); pr = Promise.reject(err); }
    if (!pr || typeof pr.then !== 'function') { set(null, 0); return null; }
    // A failure is shown on the page (ctx.x is null); only a 401 goes back to sign in.
    return Promise.resolve(pr).then(v => set(v === undefined ? null : v, 0), err => { if (err && err.status === 401) throw err; set(null, (err && err.status) || 0); });
  }

  // Site page scripts: loaded once each, on the first visit to a page that uses them. A failed load is forgotten, so Retry loads it again.
  const siteMods = {}, siteLoads = {};
  P.sitePage = (id, mod) => {
    if (mod && typeof mod.mount === 'function') siteMods[id] = mod;
    else console.error(`Proto.sitePage("${id}") needs an object with mount(el, ctx).`);
  };
  function loadSite(sp) {
    if (own(siteMods, sp.id)) return Promise.resolve();
    const load = siteLoads[sp.script] || (siteLoads[sp.script] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = sp.script; s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { s.remove(); reject(new Error(`Could not load ${sp.script}.`)); };
      document.head.appendChild(s);
    }));
    return load.then(() => { if (!own(siteMods, sp.id)) throw new Error(`${sp.script} did not call Proto.sitePage("${sp.id}", ...).`); })
      .catch(err => { delete siteLoads[sp.script]; console.error(err.message); throw err; });
  }
  // The mounted site page, if any. Unmounting aborts ctx.signal, then calls the unmount function mount returned.
  let mounted = null;
  function unmountSite() {
    const m = mounted; if (!m) return;
    mounted = null; m.ac.abort();
    if (m.unmount) { try { m.unmount(); } catch (err) { console.error(err); } }
  }
  const siteError = () => `<div class="card err"><div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
  function mountSite(sp) {
    const el = document.createElement('div'), ac = new AbortController();
    el.className = 'site-page'; el.dataset.sitePage = sp.id;
    content.replaceChildren(el);
    mounted = { id: sp.id, full: sp.full, ac, unmount: null };
    const ctx = {
      id: sp.id, me: { email: auth.email, people: auth.people }, api: CFG.api || '/admin/api', config: CFG,
      theme: app.classList.contains('dark') ? 'dark' : 'light', query: Object.assign({}, P.query), signal: ac.signal, navigate,
      // For a 401 from the site's own API route: back to the sign-in card, as the core pages do.
      signedOut: () => { auth.signedIn = false; P.dropCache(); showSignIn(); }
    };
    try {
      const out = siteMods[sp.id].mount(el, ctx);
      if (typeof out === 'function') { if (mounted && mounted.ac === ac) mounted.unmount = out; else out(); }
    } catch (err) {
      console.error(err);
      if (mounted && mounted.ac === ac) unmountSite();
      content.innerHTML = siteError();
    }
  }

  // Proto.onLeave(fn): fn runs once, when the page changes or redraws (the map's listeners, a page's timers).
  const leaves = [];
  P.onLeave = fn => { if (typeof fn === 'function') leaves.push(fn); };
  const runLeaves = () => leaves.splice(0).forEach(fn => { try { fn(); } catch (err) { console.error(err); } });

  function route(opts) {
    const force = !!(opts && opts.force);
    const r = parse();
    runLeaves(); closePopover(false); hideTip();
    closeSheets();
    const per = periodFrom(r.query);
    const pChanged = !!per && (per.p !== state.p || JSON.stringify(per.range) !== JSON.stringify(state.range));
    if (per) { state.p = per.p; state.range = per.range; }
    P.query = r.query;
    const samePage = !!prev && prev.group === r.group && prev.page === r.page && prev.missing === r.missing;
    let dir = prev ? 'x' : 'first';
    if (prev && !samePage && !r.missing && !prev.missing) {
      if (prev.group === r.group) dir = (!prev.page && r.page) ? 'r' : (prev.page && !r.page) ? 'l' : 'x';
      else if (r.group === 'summary') dir = 'l';
      else if (prev.group === 'summary') dir = 'r';
    }
    state.group = r.group; state.page = r.page; state.missing = r.missing;
    const first = !firstDone; prev = r;
    setPeriodUI(); markInternal();
    if (!auth.signedIn) { showSignIn(); return; }
    if (app.classList.contains('signedout')) { app.classList.add('notrans'); app.classList.remove('signedout'); requestAnimationFrame(() => requestAnimationFrame(() => app.classList.remove('notrans'))); }
    const my = ++seq, go = () => {
      if (my !== seq) return;
      firstDone = true;
      if (pChanged && !first) P.growBars = true;
      render(first ? 'first' : dir, { top: !samePage });
      P.growBars = false;
      const want = hrefFor(currentPath());
      if (location.hash !== want) history.replaceState(null, '', want);
      if (!first && !samePage) focusTitle();
    };
    const fail = err => {
      if (my !== seq) return;
      if (err && err.status === 401) { auth.signedIn = false; P.dropCache(); showSignIn(); return; }
      renderChrome(); showSkeleton(true);
    };
    const jobs = [], site = !state.missing && siteOf(state.group);
    if (site && !own(siteMods, site.id)) jobs.push(loadSite(site));
    if (needsData() && (force || !P.cached(state.p, state.range))) jobs.push(P.load(state.p, state.range, { force }));
    else if (needsData()) P.load(state.p, state.range); // a cached period: makes it the current one
    if (state.group === 'settings' && !state.missing) jobs.push(P.status({ force }).catch(err => { if (err.status === 401) throw err; return null; }));
    // AI search reads the target prompts too (the summary tile and the Target prompts page). A failure is shown on the page.
    if (state.group === 'ai' && !state.missing && (force || !P.promptsFresh())) jobs.push(P.prompts({ force }).catch(err => { if (err.status === 401) throw err; return null; }));
    const loading = startLoad(force);
    if (!jobs.length && !loading) { go(); return; }
    const fade = !first && !samePage && !(site && site.full) && !isCanvas() && !wasCanvas;
    if (loading && !jobs.length) {
      // A page loader alone: an answer Proto.get already holds arrives at once, so the skeleton waits a moment.
      const t = setTimeout(() => { if (my === seq) { renderChrome(); showSkeleton(false, fade); } }, 60);
      loading.then(() => { clearTimeout(t); go(); }, err => { clearTimeout(t); fail(err); });
      return;
    }
    if (loading) jobs.push(loading);
    renderChrome(); showSkeleton(false, fade);
    Promise.all(jobs).then(go, fail);
  }
  window.addEventListener('hashchange', () => route());
  content.addEventListener('click', e => {
    const retry = e.target.closest('[data-retry]');
    if (retry) { route({ force: true }); return; }
    const go = e.target.closest('[data-go]');
    if (go && !e.target.closest('button:not([data-go]), a, [data-seg], .tbl th, input, select, textarea, label')) navigate(go.dataset.go);
  });
  content.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-go]')) { e.preventDefault(); navigate(e.target.dataset.go); } });

  // Menu badges, counted from the data at render. A page module may export badges(ctx) => { pageId: count } to override.
  function badgeCounts(ctx) {
    const d = ctx.d, out = {}, safe = (k, fn) => { try { const v = fn(); if (v != null && !isNaN(v)) out[k] = v; } catch (err) { /* leave the badge hidden */ } };
    if (d) safe('leads/all', () => d.leads.total);
    GROUPS.forEach(g => {
      const mod = own(P.pages, g.id) ? P.pages[g.id] : null;
      if (mod && typeof mod.badges === 'function') { try { Object.entries(mod.badges(ctx) || {}).forEach(([k, v]) => { out[g.id + '/' + k] = v; }); } catch (err) { console.error(err); } }
    });
    return out;
  }

  // Axis labels: compact (1.2K, 40K, 1.5M) so they stay on one line in the 30px gutter.
  const AXIS = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  const MONTH = { month: 'short', day: 'numeric' };
  const fmtDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', MONTH);
  function periodRange() {
    if (state.range) return state.range;
    return { from: addDays(YDAY, -(state.p - 1)), to: YDAY };
  }
  const ago = iso => {
    const t = Date.parse(iso); if (isNaN(t)) return '';
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'} ago`;
    const h = Math.round(m / 60); if (h < 48) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
    return `${Math.round(h / 24)} days ago`;
  };
  P.ago = ago;

  // The header: title, crumb, menu state, the period and the freshness line. Runs before the data arrives, so the page never sits blank.
  function renderChrome(d) {
    const { group, page, missing } = state;
    const navKey = missing ? null : page ? group + '/' + page : group;
    tree.querySelectorAll('.item').forEach(x => x.classList.remove('on', 'parent-on'));
    tree.querySelectorAll('[aria-current]').forEach(x => x.removeAttribute('aria-current'));
    tree.querySelectorAll('a[data-nav]').forEach(a => { a.href = hrefFor(a.dataset.nav); });
    const sel = navKey && tree.querySelector(`a[data-nav="${navKey}"]`);
    if (sel) { sel.setAttribute('aria-current', 'page'); sel.closest('.item').classList.add('on'); }
    tree.querySelectorAll('.grp.open').forEach(x => { if (x.dataset.grp !== group && !x.dataset.user) x.classList.remove('open'); });
    const g = group && tree.querySelector(`[data-grp="${group}"]`);
    if (g) { if (page) g.querySelector('.item').classList.add('parent-on'); if (g.querySelector('.kids')) g.classList.add('open'); }
    syncMenu();
    const crumb = $('#crumb');
    if (page) crumb.outerHTML = `<a class="crumb" id="crumb" href="${hrefFor(group)}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>${titleOf(group)}</a>`;
    else crumb.outerHTML = `<div class="crumb" id="crumb">${c.esc(CFG.name)}</div>`;
    $('#title').textContent = missing ? 'Not found' : group === 'summary' ? 'Summary' : titleOf(group, page);
    document.title = `${$('#title').textContent}, ${CFG.name} analytics`;
    const site = !missing && siteOf(group), canvas = isCanvas();
    app.classList.toggle('fullpage', !!(site && site.full) || canvas);
    app.classList.toggle('canvas', canvas);
    const timeless = group === 'settings' || missing || !!site || timelessPage() || canvas;
    const ownPeriod = !!page && PERIOD_KIDS.has(navKey);
    $('#period').hidden = timeless || (!!page && !ownPeriod); $('#fresh').hidden = timeless;
    acts.innerHTML = ''; acts.hidden = true;
    const r = periodRange(), days = `${state.p} ${state.p === 1 ? 'day' : 'days'}`;
    if (d && d.meta) {
      const from = String(d.meta.from || r.from).slice(0, 10), to = String(d.meta.to || r.to).slice(0, 10);
      const preset = !state.range && PRESETS.includes(state.p) && to === YDAY, today = isToday(state.range);
      const when = today ? 'Today so far' : preset ? (page ? `Last ${days}, through yesterday` : 'Through yesterday') : from === to ? fmtDay(from) : `${fmtDay(from)} to ${fmtDay(to)}`;
      const vs = today ? 'Changes are against all of yesterday.' : `Changes are against the ${days} before.`;
      const last = d.meta.lastEventAt ? `Last visit recorded ${ago(d.meta.lastEventAt)}.` : 'No visits recorded yet.';
      const change = page && !ownPeriod ? ` <a href="${hrefFor(group)}">Change the period on ${c.esc(titleOf(group))}</a>` : '';
      $('#fresh').innerHTML = `${c.esc(`${when}. ${vs} ${last}`)}${change}`;
    } else $('#fresh').textContent = '';
    requestAnimationFrame(() => moveThumb(per, per.querySelector('.on'), true));
  }

  // Loading and error states, one card at a time. Loading is a flat gray bar the size of the value, no shimmer.
  const sk = (cls, w) => `<span class="skbar ${cls || ''}"${w ? ` style="width:${w}"` : ''}></span>`;
  function skeletonHtml(failed) {
    // A failed load is one error for the whole page, not the same error on every card.
    if (failed && !(!state.missing && siteOf(state.group))) return `<div class="card err page-err" role="alert"><div class="errmsg"><span><b>Could not load this page.</b> Check the connection, then try again.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
    const wrapCard = (inner, extra) => failed
      ? `<div class="card err ${extra || ''}"><div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`
      : `<div class="card skel ${extra || ''}" aria-hidden="true">${inner}</div>`;
    const hl = wrapCard(`<div class="cbody">${sk('hl')}${sk('hl')}</div>`, 'hl');
    const tile = () => wrapCard(`<div class="lab">${sk('', '70px')}</div>${sk('val')}${sk('', '56px')}`);
    const big = () => wrapCard(`<div class="lab">${sk('', '110px')}</div><div class="cbody">${sk('chart')}</div>`);
    const list = () => wrapCard(`<div class="lab">${sk('', '110px')}</div><div class="cbody">${sk('line')}${sk('line')}${sk('line')}${sk('line', '60%')}</div>`);
    if (!state.missing && siteOf(state.group)) return failed ? siteError() : '<p class="sr-only" role="status">Loading</p>' + wrapCard(`<div class="cbody">${sk('chart')}</div>`, 'site-skel');
    // A page that is always a canvas loads as one card that fills the page.
    if (!state.missing && ALWAYS_CANVAS.has(navKeyOf())) return '<p class="sr-only" role="status">Loading</p>' + wrapCard(`<div class="cbody">${sk('chart')}</div>`, 'site-skel');
    const summaryLike = !state.page && state.group !== 'settings';
    const body = summaryLike
      ? hl + `<div class="tiles">${tile()}${tile()}${tile()}${tile()}</div><div class="row l21">${big()}${list()}</div><div class="row l111">${list()}${list()}${list()}</div>`
      : hl + big() + list();
    return (failed ? '' : '<p class="sr-only" role="status">Loading</p>') + body;
  }
  function showSkeleton(failed, fade) {
    const g = fade && !(mounted && mounted.full) ? ghost() : null;
    unmountSite();
    content.className = ''; content.setAttribute('aria-busy', failed ? 'false' : 'true');
    content.innerHTML = skeletonHtml(failed);
    markEnv(failed);
    if (g) settle(g);
  }

  // Page crossfade. ghost() copies what is on screen now (header and page) into an inert layer; settle() pins
  // that layer to the visible part of the scroller once the new page is in, and it fades out over the new one.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function ghost() {
    if (reduced.matches || !content.firstElementChild) return null;
    main.querySelectorAll('.ghost').forEach(x => x.remove());
    const win = document.createElement('div'), y = main.scrollTop;
    win.className = 'ghost'; win.setAttribute('aria-hidden', 'true'); win.inert = true;
    [$('#top'), content].forEach(el => {
      const copy = el.cloneNode(true);
      copy.removeAttribute('id'); copy.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
      if (el === content) copy.className = 'ghost-page';
      copy.style.cssText = `position:absolute;margin:0;left:${el.offsetLeft}px;width:${el.offsetWidth}px;top:${el.offsetTop - y}px`;
      win.appendChild(copy);
    });
    return win;
  }
  function settle(win) {
    win.style.top = main.scrollTop + 'px'; win.style.height = main.clientHeight + 'px';
    main.appendChild(win);
    // animationend does not fire in a background tab, so a timer clears the layer too.
    const done = () => win.remove(); win.addEventListener('animationend', done, { once: true }); setTimeout(done, 400);
  }

  function render(dir, { top = false } = {}) {
    const { group, page, missing } = state;
    const site = !missing && siteOf(group);
    // A full-layout site page neither crossfades in nor out: it may hold a large canvas.
    const canvas = isCanvas();
    const still = !!(site && site.full) || !!(mounted && mounted.full) || canvas || wasCanvas;
    wasCanvas = canvas;
    runLeaves(); closePopover(false); hideTip();
    const g = top && dir !== 'first' && !still ? ghost() : null;
    const restore = content.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    unmountSite();
    const d = needsData() ? P.data() : null;
    renderChrome(d);
    content.removeAttribute('aria-busy');

    // Charts on a page with a period end on the period's last day. A timeless page (Content, Target prompts, the AI
    // audit) has no period, so its charts end on the day each one carries (c.bars end, data-end).
    P.periodEnd = missing || timelessPage() ? null : d && d.meta && d.meta.to ? String(d.meta.to).slice(0, 10) : state.range ? state.range.to : YDAY;
    const ctx = { p: state.p, d: d || {}, c, role: 'team', group, page, query: P.query || {}, status: P.statusNow(), me: auth, prompts: group === 'ai' ? P.promptsNow() : null, x: missing ? null : loadedX() };
    // Badges counted from the period data change only when it is here; a module's own count (a Content badge from
    // Proto.peek, say) is shown on any page.
    const counts = badgeCounts(ctx);
    tree.querySelectorAll('[data-badge]').forEach(b => {
      const k = b.dataset.badge;
      if (!own(counts, k) && !d) return;
      const v = counts[k]; b.hidden = !v; b.textContent = v ? c.fmt(v) : '';
    });
    if (site) {
      content.className = '';
      if (top) main.scrollTop = 0;
      mountSite(site);
      if (!still && dir !== 'first') { void content.offsetWidth; content.className = 'in-' + dir; }
      if (g) settle(g);
      return;
    }
    const mod = !missing && own(P.pages, group) ? P.pages[group] : null;
    let html;
    if (missing) html = `<div class="notbuilt"><p>There is no page at this address.</p><p><a class="more" href="${hrefFor('summary')}">Go to Summary</a></p></div>`;
    else try {
      const fn = !mod ? null : page ? (own(mod.pages, page) ? mod.pages[page] : null) : mod.summary;
      html = typeof fn === 'function' ? fn(ctx) : `<div class="notbuilt">This page is not built yet.</div>`;
      if (typeof html !== 'string') throw new Error('The page returned no HTML.');
    } catch (err) { html = `<div class="notbuilt">This page failed to render: ${c.esc(err.message)}</div>`; console.error(err); }
    content.className = ''; void content.offsetWidth;
    content.innerHTML = html;
    markEnv(false);
    content.className = dir === 'first' || still ? '' : 'in-' + dir;
    if (top) main.scrollTop = 0;
    if (g) settle(g);
    // Header actions: a module's actions(ctx) fills #acts beside the title (Schedule, Run all now), hydrateActs binds them.
    // They run after the header is drawn, so hydrateActs may also write the freshness line (#fresh) for its page.
    let actsHtml = '';
    if (mod && typeof mod.actions === 'function') { try { actsHtml = mod.actions(ctx) || ''; } catch (err) { console.error(err); } }
    acts.innerHTML = typeof actsHtml === 'string' ? actsHtml : ''; acts.hidden = !acts.innerHTML;
    if (acts.innerHTML) { hydrate(acts); if (typeof mod.hydrateActs === 'function') { try { mod.hydrateActs(acts, ctx); } catch (err) { console.error(err); } } }
    hydrate(content);
    if (mod && typeof mod.hydrate === 'function') { try { mod.hydrate(content, ctx); } catch (err) { console.error(err); } }
    stickNow();
    if (restore) { const el = restore(); if (el) el.focus({ preventScroll: true }); }
  }
  P.rerender = () => render('x');

  // Re-render a container and put focus back on the control with the same id or data-k (pages use this in sheets).
  P.redraw = (container, html, { hydrate: doHydrate = true } = {}) => {
    const a = document.activeElement, inside = a && container.contains(a);
    const sel = inside ? (a.id ? '#' + CSS.escape(a.id) : a.dataset && a.dataset.k ? `[data-k="${CSS.escape(a.dataset.k)}"]` : null) : null;
    const caret = inside && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
    container.innerHTML = html;
    if (doHydrate) hydrate(container);
    if (sel) { const el = container.querySelector(sel); if (el) { el.focus({ preventScroll: true }); if (caret && typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(caret[0], caret[1]); } catch (err) { /* not a text field */ } } } }
  };

  // A modal sheet. Escape and the scrim close it, Tab stays inside, focus returns to the opener (or the page title).
  // It fits the visible part of the app frame, the body scrolls and the header and footer stay put. On a phone it rises
  // from the bottom. onSave({err}) returns true to close; err(message, field) marks the field and focuses it.
  const sheets = [];
  const FOCUSABLE = 'a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';
  function closeSheets() { sheets.slice().reverse().forEach(h => h.__close(false)); }
  P.closeSheets = closeSheets;
  // dirty(), when given, says whether the sheet holds typed changes: then Escape, the scrim, Cancel and Close ask before
  // discarding them.
  // done: a sheet to read, with one Done button and no Cancel. onClose runs once when the sheet closes, however it closes.
  P.sheet = ({ opener, title, saveLabel, onSave, rerender = true, dirty = null, done = false, onClose = null }) => {
    const n = ++uid, host = document.createElement('div');
    host.className = 'fx-host';
    host.innerHTML = `<div class="fx-scrim"></div><div class="fx-wrap"><div class="fx" role="dialog" aria-modal="true" aria-labelledby="fx-h-${n}">
      <div class="fx-head"><h2 id="fx-h-${n}">${c.esc(title)}</h2><button type="button" class="mini" data-close aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="fx-body"></div>
      <div class="fx-foot"><span class="err" id="fx-err-${n}" aria-live="polite"></span>${done ? '' : '<button type="button" class="btn quiet" data-close>Cancel</button>'}<button type="button" class="btn primary" data-save>${c.esc(saveLabel || 'Done')}</button></div></div></div>`;
    app.appendChild(host);
    const wrap = host.querySelector('.fx-wrap'), dlg = host.querySelector('.fx'), body = host.querySelector('.fx-body'), errEl = host.querySelector('.err'), save = host.querySelector('[data-save]');
    const back = focusKey(opener), parentHost = opener && opener.closest ? opener.closest('.fx-host') : null;
    let busy = false, closing = false, invalid = [];
    sheets.push(host); syncInert();
    // Fit the sheet to the part of the app frame that is on screen, so Save is never below the window.
    const fit = () => {
      const r = app.getBoundingClientRect(), vh = window.innerHeight, minH = Math.min(260, r.height);
      const t = Math.min(Math.max(0, -r.top), r.height - minH), b = Math.min(Math.max(0, r.bottom - vh), r.height - t - minH);
      wrap.style.top = t + 'px'; wrap.style.bottom = Math.max(0, b) + 'px';
    };
    fit();
    if (opener) { const o = opener.getBoundingClientRect(), r = dlg.getBoundingClientRect(); dlg.style.transformOrigin = `${o.left + o.width / 2 - r.left}px ${o.top - r.top}px`; }
    // Focus goes back to the opener when it is where focus may go now: inside the sheet that is on top (a sheet opened
    // from inside another one returns into that one), or on the page when no sheet is left open.
    const restoreFocus = () => {
      const el = back(), topSheet = sheets[sheets.length - 1];
      const home = el && el.closest('.fx-host');
      if (el && (home ? home === topSheet : !topSheet)) { el.focus({ preventScroll: true }); return; }
      // The parent sheet closed too: go where it would have sent focus.
      if (parentHost && parentHost.__restore && !sheets.includes(parentHost)) { parentHost.__restore(); return; }
      if (topSheet) { const f = topSheet.querySelector('.fx-body ' + FOCUSABLE) || topSheet.querySelector('[data-save]'); if (f) { f.focus(); return; } }
      focusTitle();
    };
    host.__restore = restoreFocus;
    const clearInvalid = f => {
      f.removeAttribute('aria-invalid');
      const ids = (f.getAttribute('aria-describedby') || '').split(/\s+/).filter(x => x && x !== errEl.id);
      if (ids.length) f.setAttribute('aria-describedby', ids.join(' ')); else f.removeAttribute('aria-describedby');
    };
    const err = (message, field) => {
      errEl.textContent = message;
      if (field && field.setAttribute) {
        field.setAttribute('aria-invalid', 'true');
        const ids = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        if (!ids.includes(errEl.id)) field.setAttribute('aria-describedby', ids.concat(errEl.id).join(' '));
        invalid.push(field); field.addEventListener('input', () => clearInvalid(field), { once: true });
        field.focus();
      }
    };
    const onKey = e => {
      if (sheets[sheets.length - 1] !== host) return; // only the top open sheet answers the keyboard
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
      if (e.key === 'Tab') {
        const els = [...dlg.querySelectorAll(FOCUSABLE)].filter(x => x.getClientRects().length);
        if (!els.length) return;
        const a = els[0], z = els[els.length - 1], cur = document.activeElement;
        if (!dlg.contains(cur)) { e.preventDefault(); (e.shiftKey ? z : a).focus(); }
        else if (e.shiftKey && cur === a) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && cur === z) { e.preventDefault(); a.focus(); }
      }
    };
    function close(focusBack = true) {
      if (closing) return; closing = true;
      host.classList.remove('fx-open'); host.classList.add('fx-closing');
      const i = sheets.indexOf(host); if (i >= 0) sheets.splice(i, 1);
      host.inert = true; syncInert();
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', fit, true); window.removeEventListener('resize', fit);
      setTimeout(() => host.remove(), 260);
      if (onClose) { try { onClose(); } catch (err) { console.error(err); } }
      if (focusBack) restoreFocus();
    }
    host.__close = close;
    // Closing by the person: with typed changes, ask first. Discard closes this sheet; Cancel goes back to it.
    function dismiss() {
      if (closing) return;
      let changed = false; try { changed = !!(dirty && dirty()); } catch (err) { changed = false; }
      if (!changed) { close(); return; }
      const from = dlg.contains(document.activeElement) ? document.activeElement : save;
      P.confirm({ opener: from, title: 'Discard your changes?', confirmLabel: 'Discard', text: 'What you typed here is not saved.', onConfirm: () => close(false) });
    }
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', fit, true); window.addEventListener('resize', fit);
    host.querySelector('.fx-scrim').addEventListener('click', () => dismiss());
    host.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => dismiss()));
    save.addEventListener('click', () => {
      if (busy || closing) return; // a double click never saves twice
      busy = true; save.setAttribute('aria-disabled', 'true');
      errEl.textContent = ''; invalid.forEach(clearInvalid); invalid = [];
      let ok = false;
      try { ok = onSave ? onSave({ err }) : true; }
      finally { busy = false; save.removeAttribute('aria-disabled'); }
      if (ok && !closing) { close(false); if (rerender) render('x'); restoreFocus(); }
    });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (closing) return;
      host.classList.add('fx-open');
      const f = body.querySelector('input, select, textarea') || body.querySelector(FOCUSABLE) || save;
      f.focus({ preventScroll: true });
    }));
    return { host, body, close: () => close() };
  };
  P.confirm = ({ opener, title, text, confirmLabel, onConfirm }) => {
    const s = P.sheet({ opener, title, saveLabel: confirmLabel, onSave: () => { onConfirm(); return true; } });
    s.body.innerHTML = `<p style="font-size:14px;line-height:1.5">${text}</p>`;
    s.host.querySelector('.fx').classList.add('fx-small');
    return s;
  };

  // A detail sheet: one item of a list at a time, read only, with "n of m" and Previous and Next in its head. Left and
  // Right move too, unless focus is in a field. render(item, i) gives the body; onShow(body, item, i) binds it. Escape,
  // the scrim and Done close it, and focus goes back to the opener. title is a string or title(item, i).
  const CHEV_L = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>', CHEV_R = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 6l6 6-6 6"/></svg>';
  P.detailSheet = ({ opener, title, items, index = 0, render: draw, onShow }) => {
    const list = Array.isArray(items) ? items : [], titleOf = k => String(typeof title === 'function' ? title(list[k], k) : title || '');
    let i = Math.min(Math.max(0, +index || 0), Math.max(0, list.length - 1));
    const onKey = e => {
      if (sheets[sheets.length - 1] !== s.host || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault(); go(i + (e.key === 'ArrowRight' ? 1 : -1));
    };
    const s = P.sheet({ opener, title: titleOf(i), saveLabel: 'Done', done: true, rerender: false, onClose: () => document.removeEventListener('keydown', onKey, true) });
    s.host.querySelector('.fx').classList.add('fx-detail');
    const head = s.host.querySelector('.fx-head'), h2 = head.querySelector('h2');
    head.querySelector('[data-close]').insertAdjacentHTML('beforebegin', `<span class="dsh-n" aria-live="polite"></span><button type="button" class="mini" data-prev aria-label="Previous">${CHEV_L}</button><button type="button" class="mini" data-next aria-label="Next">${CHEV_R}</button>`);
    const n = head.querySelector('.dsh-n'), prev = head.querySelector('[data-prev]'), next = head.querySelector('[data-next]');
    function go(k) {
      if (k < 0 || k >= list.length) return;
      const had = document.activeElement;
      i = k; h2.textContent = titleOf(i);
      n.textContent = list.length > 1 ? `${i + 1} of ${list.length}` : '';
      prev.disabled = i === 0; next.disabled = i === list.length - 1;
      prev.hidden = next.hidden = list.length < 2;
      let html = '';
      try { html = draw ? draw(list[i], i) : ''; } catch (err) { console.error(err); html = c.empty('Could not show this.'); }
      P.redraw(s.body, html); s.body.scrollTop = 0;
      if (onShow) { try { onShow(s.body, list[i], i); } catch (err) { console.error(err); } }
      if ((had === prev || had === next) && had.disabled) (had === prev ? next : prev).focus();
    }
    prev.addEventListener('click', () => go(i - 1)); next.addEventListener('click', () => go(i + 1));
    document.addEventListener('keydown', onKey, true);
    go(i);
    return { host: s.host, body: s.body, close: s.close, go, index: () => i };
  };

  // A popover under its opener (Schedule, Run all now, Add): inside the frame at any width, Escape and a click outside
  // close it, focus moves to its first control and back to the opener. Opening it again from the same opener closes it
  // and returns null. It sits right after the opener in the page, so Tab reaches it next.
  let pop = null;
  function closePopover(focusBack) { if (pop) pop.close(focusBack); }
  P.closePopover = () => closePopover(true);
  P.popover = ({ opener, label, html, onOpen }) => {
    if (pop) { const same = pop.opener === opener; closePopover(false); if (same) return null; }
    const el = document.createElement('div');
    el.className = 'pop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', label || 'Options'); el.innerHTML = html || '';
    opener.insertAdjacentElement('afterend', el);
    const place = () => {
      const host = el.offsetParent || main, hr = host.getBoundingClientRect(), o = opener.getBoundingClientRect(), fr = app.getBoundingClientRect();
      const w = Math.min(300, fr.width - 16); el.style.width = w + 'px';
      const left = Math.max(fr.left + 8, Math.min(o.right - w, fr.right - w - 8));
      el.style.left = (left - hr.left + host.scrollLeft - host.clientLeft) + 'px';
      el.style.top = (o.bottom + 8 - hr.top + host.scrollTop - host.clientTop) + 'px';
    };
    place();
    const onKey = e => { if (e.key === 'Escape' && !sheets.length) { e.preventDefault(); e.stopPropagation(); me.close(true); } };
    const onDown = e => { if (!el.contains(e.target) && !opener.contains(e.target)) me.close(false); };
    const me = { el, opener, close(focusBack = true) {
      if (pop !== me) return; pop = null;
      document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true); window.removeEventListener('resize', place);
      el.remove(); opener.setAttribute('aria-expanded', 'false');
      if (focusBack && opener.isConnected) opener.focus({ preventScroll: true });
    } };
    pop = me;
    opener.setAttribute('aria-expanded', 'true');
    document.addEventListener('keydown', onKey, true); document.addEventListener('pointerdown', onDown, true); window.addEventListener('resize', place);
    hydrate(el);
    if (onOpen) { try { onOpen(el); } catch (err) { console.error(err); } }
    const f = el.querySelector('input:checked') || el.querySelector(FOCUSABLE);
    if (f) f.focus({ preventScroll: true });
    return me;
  };

  // Sticky tables: --thh is the header's height (the bands stick under it); --stk lifts them over .main's top padding,
  // which a sticky box otherwise keeps clear, so they stick at the very top of the scroller. The header casts a shadow
  // once it has left its place. Runs after each render and on every scroll of .main.
  function stickNow() {
    const top = main.getBoundingClientRect().top, stk = -(parseFloat(getComputedStyle(main).paddingTop) || 0);
    content.querySelectorAll('.tblwrap.stick').forEach(w => {
      const h = w.querySelector('thead'); if (!h) return;
      w.style.setProperty('--thh', h.offsetHeight + 'px'); w.style.setProperty('--stk', stk + 'px');
      h.classList.toggle('stuck', w.getBoundingClientRect().top < top - 1);
    });
  }
  P.stickNow = stickNow;
  main.addEventListener('scroll', () => { stickNow(); hideTip(); }, { passive: true });
  window.addEventListener('resize', stickNow);

  // Tooltips: any element in the page, the header actions, a sheet or a popover with data-tip (escaped HTML) shows it on
  // pointer and on focus. A shape in a chart or a map follows the pointer. Escape hides it.
  const tipEl = document.createElement('div');
  tipEl.className = 'ptip'; tipEl.setAttribute('role', 'tooltip'); tipEl.setAttribute('aria-hidden', 'true');
  app.appendChild(tipEl);
  const tipScope = '#content, #acts, .fx-host, .pop';
  const tipTarget = t => { const el = t && t.closest ? t.closest('[data-tip]') : null; return el && el.closest(tipScope) && !el.closest('#tree') ? el : null; };
  const follows = el => el instanceof SVGElement && el.tagName !== 'svg';
  function showTip(el, x, y) {
    tipEl.innerHTML = el.getAttribute('data-tip') || '';
    if (!tipEl.innerHTML) { hideTip(); return; }
    const fr = app.getBoundingClientRect(), half = Math.min(150, fr.width / 2 - 8);
    tipEl.style.left = Math.min(Math.max(x, fr.left + half), fr.right - half) + 'px';
    tipEl.style.top = Math.max(y, fr.top + 40) + 'px';
    tipEl.classList.add('show');
  }
  function hideTip() { tipEl.classList.remove('show'); }
  app.addEventListener('pointerover', e => {
    const el = tipTarget(e.target); if (!el) { hideTip(); return; }
    const r = el.getBoundingClientRect();
    showTip(el, follows(el) ? e.clientX : r.left + r.width / 2, follows(el) ? e.clientY : r.top);
  });
  app.addEventListener('pointermove', e => { const el = tipTarget(e.target); if (el && follows(el) && tipEl.classList.contains('show')) { tipEl.style.left = e.clientX + 'px'; tipEl.style.top = e.clientY + 'px'; } });
  app.addEventListener('pointerleave', hideTip);
  app.addEventListener('focusin', e => { const el = tipTarget(e.target); if (!el) { hideTip(); return; } const r = el.getBoundingClientRect(); showTip(el, r.left + r.width / 2, r.top); });
  app.addEventListener('focusout', hideTip);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hideTip(); });
  // Text cut short with an ellipsis or a line clamp shows its full text on hover and focus, as a native title. Only the
  // element under the pointer and its parent are measured, and only when they have no title of their own.
  const fullText = e => {
    for (let el = e.target, i = 0; el && el !== app && i < 2; el = el.parentElement, i++) {
      if (el.nodeType !== 1 || el.hasAttribute('title') || el.dataset.tip) continue;
      const cs = getComputedStyle(el);
      const cut = (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) || (cs.webkitLineClamp !== 'none' && cs.webkitLineClamp && el.scrollHeight > el.clientHeight + 1);
      if (cut) { const t = el.textContent.trim(); if (t) el.title = t; return; }
    }
  };
  app.addEventListener('pointerover', fullText);
  app.addEventListener('focusin', fullText);

  // Hydration helpers used by every page. Each one marks what it bound, so hydrating twice is harmless.
  const once = (el, k) => { if (el.dataset[k]) return false; el.dataset[k] = '1'; return true; };
  const wrapRO = new ResizeObserver(entries => entries.forEach(e => syncWrap(e.target.closest('.tblwrap'))));
  function syncWrap(w) {
    if (!w) return;
    if (w.scrollWidth > w.clientWidth + 1) {
      w.tabIndex = 0; w.setAttribute('role', 'region');
      const t = w.closest('.card') && w.closest('.card').querySelector('.lab > span');
      w.setAttribute('aria-label', `${t ? t.textContent.trim() : 'Table'}, table`);
    } else { w.removeAttribute('tabindex'); w.removeAttribute('role'); w.removeAttribute('aria-label'); }
  }
  function hydrate(root) {
    root.querySelectorAll('[data-chart]').forEach(drawChart);
    root.querySelectorAll('.lseg').forEach(initSeg);
    root.querySelectorAll('table[data-sortable]').forEach(initSort);
    root.querySelectorAll('.tblwrap:not(.stick)').forEach(w => { if (once(w, 'wrapReady')) { wrapRO.observe(w); const t = w.querySelector('table'); if (t) wrapRO.observe(t); } syncWrap(w); });
    root.querySelectorAll('[data-showmore]').forEach(b => b.onclick = () => { b.previousElementSibling.querySelectorAll('tr[data-more]').forEach(tr => tr.hidden = false); b.remove(); });
    root.querySelectorAll('[data-copy]').forEach(b => { if (!once(b, 'copyReady')) return; b.addEventListener('click', async e => {
      e.stopPropagation();
      const label = b.innerHTML;
      try { await navigator.clipboard.writeText(b.dataset.copy); b.classList.add('done'); b.innerHTML = c.icon('check', '') + 'Copied'; }
      catch { b.innerHTML = 'Copy blocked here'; }
      setTimeout(() => { b.classList.remove('done'); b.innerHTML = label; }, 1600);
    }); });
  }
  P.hydrate = hydrate;

  function bucketDate(end, unit, i, n) {
    const d = new Date(end + 'T12:00:00'); d.setDate(d.getDate() - (n - 1 - i) * (unit === 'week' ? 7 : 1)); return d;
  }
  const hourLabel = i => i === 0 ? '12 AM' : i < 12 ? i + ' AM' : i === 12 ? '12 PM' : (i - 12) + ' PM';
  const plural = (n, noun) => n === 1 ? noun : noun + 's';
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  // Bar chart. The drawn bars are aria-hidden; a visually hidden table carries the numbers. The chart is one tab stop:
  // Left and Right (Home, End) move the highlighted bar and the tooltip, announced through a polite live region.
  function drawChart(el) {
    const data = JSON.parse(el.dataset.chart), unit = el.dataset.unit, noun = el.dataset.noun;
    const end = unit !== 'hour' && P.periodEnd ? P.periodEnd : el.dataset.end;
    const stack = data.stack || [{ name: noun, values: data.series }];
    const n = stack[0].values.length;
    const totals = Array.from({ length: n }, (_, i) => stack.reduce((a, s) => a + (s.values[i] || 0), 0));
    const peak = Math.max(...totals, 1);
    const raw = peak / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    let step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => s >= raw); step = Math.max(1, Math.round(step * 100) / 100);
    if (step % 1) step = Math.ceil(step);
    let top = step * Math.ceil(peak / step); if (top <= peak) top += step;
    const mx = top;
    const gl = el.querySelector('.gl');
    gl.innerHTML = Array.from({ length: Math.round(top / step) + 1 }, (_, k) => { const v = k * step, y = 100 - v / top * 100; return `<i class="${k ? '' : 'base'}" style="top:${y.toFixed(2)}%"></i><span style="top:${y.toFixed(2)}%">${AXIS.format(v)}</span>`; }).join('');
    const bars = el.querySelector('.bars');
    bars.innerHTML = totals.map((t, i) => `<div class="b">${stack.map((s, si) => `<i class="s${si}" style="height:${(s.values[i] / (t || 1) * 100).toFixed(2)}%"></i>`).join('')}</div>`).join('');
    const bs = [...bars.children];
    const setH = () => bs.forEach((b, i) => { b.style.transform = `scaleY(${(totals[i] / mx).toFixed(3)})`; });
    if (P.growBars) requestAnimationFrame(() => requestAnimationFrame(() => { bs.forEach((b, i) => b.style.transitionDelay = Math.min(i * 8, 240) + 'ms'); setH(); }));
    else { bs.forEach(b => b.style.transition = 'none'); setH(); requestAnimationFrame(() => bs.forEach(b => b.style.transition = '')); }
    const when = i => unit === 'hour' ? hourLabel(i) : (unit === 'week' ? 'Week of ' : '') + bucketDate(end, unit, i, n).toLocaleDateString('en-US', MONTH);
    const xl = el.querySelector('.xl');
    if (unit === 'hour') xl.innerHTML = ['12 AM', '6 AM', '12 PM', '6 PM', '11 PM'].map(s => `<span>${s}</span>`).join('');
    else {
      // Axis labels never repeat: one per distinct bucket, at most four.
      const idx = n <= 7 ? [0, Math.floor((n - 1) / 2), n - 1] : [0, Math.round((n - 1) / 3), Math.round(2 * (n - 1) / 3), n - 1];
      const labels = [...new Set([...new Set(idx)].map(i => bucketDate(end, unit, i, n).toLocaleDateString('en-US', MONTH)))];
      xl.innerHTML = labels.map(s => `<span>${s}</span>`).join('');
    }
    // Name, hidden table and live region
    const card = el.closest('.card'), lab = card && card.querySelector('.lab > span');
    if (lab && unit === 'week' && / by day\b/.test(lab.textContent)) lab.lastChild.textContent = lab.lastChild.textContent.replace(/ by day\b/, ' by week');
    const title = lab ? lab.textContent.trim() : `${cap(plural(2, noun))} ${c.byUnit(unit)}`;
    el.setAttribute('role', 'group'); el.setAttribute('aria-label', `${title}, bar chart`); el.tabIndex = 0;
    let sr = el.querySelector(':scope > .chart-sr');
    if (!sr) { sr = document.createElement('div'); sr.className = 'chart-sr sr-only'; el.appendChild(sr); }
    const n0 = ++uid, head = unit === 'hour' ? 'Hour' : unit === 'week' ? 'Week of' : 'Day';
    const rowName = i => unit === 'hour' ? hourLabel(i) : bucketDate(end, unit, i, n).toLocaleDateString('en-US', MONTH);
    sr.innerHTML = `<table class="sr-only"><caption>${c.esc(title)}</caption><thead><tr><th scope="col">${head}</th>${stack.map(s => `<th scope="col">${c.esc(cap(stack.length > 1 ? s.name : plural(2, s.name)))}</th>`).join('')}${stack.length > 1 ? '<th scope="col">Total</th>' : ''}</tr></thead><tbody>${totals.map((t, i) => `<tr><th scope="row">${rowName(i)}</th>${stack.map(s => `<td class="num">${c.fmt(s.values[i] || 0)}</td>`).join('')}${stack.length > 1 ? `<td class="num">${c.fmt(t)}</td>` : ''}</tr>`).join('')}</tbody></table>` +
      `<span class="sr-only" id="chart-hint-${n0}">Use the Left and Right arrow keys to read each bar.</span><span class="sr-only chart-live" aria-live="polite"></span>`;
    el.setAttribute('aria-describedby', `chart-hint-${n0}`);
    const live = sr.querySelector('.chart-live'), tip = el.querySelector('.tip');
    const show = (i, announce) => {
      el.__cur = i;
      bs.forEach((b, j) => b.classList.toggle('dim', j !== i));
      const r = el.getBoundingClientRect(), br = bs[i].getBoundingClientRect();
      const parts = stack.length > 1 ? stack.map(s => `<div class="muted" style="font-size:11.5px">${c.esc(s.name)}: ${c.fmt(s.values[i] || 0)}</div>`).join('') : '';
      tip.innerHTML = `<b>${c.fmt(totals[i])}</b> ${c.esc(plural(totals[i], noun))}${parts}<div class="muted" style="font-size:11.5px">${when(i)}</div>`;
      tip.style.left = Math.min(Math.max(br.left - r.left + br.width / 2, 50), r.width - 50) + 'px'; tip.classList.add('show');
      if (announce) live.textContent = `${when(i)}: ${c.fmt(totals[i])} ${plural(totals[i], noun)}${stack.length > 1 ? ', ' + stack.map(s => `${s.name} ${c.fmt(s.values[i] || 0)}`).join(', ') : ''}.`;
    };
    const hide = () => { tip.classList.remove('show'); bs.forEach(b => b.classList.remove('dim')); };
    el.__chart = { show, hide, n, bars };
    if (!once(el, 'chartBound')) return;
    el.addEventListener('pointermove', e => {
      const ch = el.__chart, br0 = ch.bars.getBoundingClientRect();
      ch.show(Math.min(ch.n - 1, Math.max(0, Math.floor((e.clientX - br0.left) / br0.width * ch.n))), false);
    });
    el.addEventListener('pointerleave', () => { if (document.activeElement !== el) el.__chart.hide(); });
    el.addEventListener('blur', () => { el.__chart.hide(); el.__cur = undefined; });
    el.addEventListener('keydown', e => {
      const ch = el.__chart, cur = el.__cur;
      let i = null;
      if (e.key === 'ArrowRight') i = cur === undefined ? 0 : Math.min(ch.n - 1, cur + 1);
      else if (e.key === 'ArrowLeft') i = cur === undefined ? ch.n - 1 : Math.max(0, cur - 1);
      else if (e.key === 'Home') i = 0;
      else if (e.key === 'End') i = ch.n - 1;
      else if (e.key === 'Escape' && cur !== undefined) { ch.hide(); el.__cur = undefined; e.stopPropagation(); return; }
      if (i === null) return;
      e.preventDefault(); ch.show(i, true);
    });
  }

  // Segmented controls: toggle buttons with aria-pressed, one tab stop, Left and Right (Home, End) move focus,
  // Enter or Space picks. Used by the period control and every c.seg.
  function moveThumb(seg, btn, instant) {
    const th = seg.querySelector('.thumb'); if (!th || !btn) return;
    if (instant) th.style.transition = 'none';
    th.style.left = btn.offsetLeft + 'px'; th.style.width = btn.offsetWidth + 'px';
    if (instant) requestAnimationFrame(() => th.style.transition = '');
  }
  function markSeg(seg, on) {
    seg.querySelectorAll('button').forEach(b => { const is = b === on; b.classList.toggle('on', is); b.setAttribute('aria-pressed', String(is)); b.tabIndex = is ? 0 : -1; });
  }
  function segKeys(seg, e) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const bs = [...seg.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
    const i = bs.indexOf(document.activeElement); if (i < 0) return;
    e.preventDefault(); e.stopPropagation();
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? bs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + bs.length) % bs.length;
    bs.forEach(b => b.tabIndex = -1); bs[j].tabIndex = 0; bs[j].focus();
    if (seg.scrollWidth > seg.clientWidth) bs[j].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function initSeg(seg) {
    if (!once(seg, 'segReady')) return;
    const name = seg.dataset.seg;
    if (!seg.hasAttribute('role')) seg.setAttribute('role', 'group');
    const scope = seg.closest('.card') || seg.parentElement;
    const show = val => scope.querySelectorAll(`[data-pane^="${name}:"]`).forEach(p => p.hidden = p.dataset.pane !== `${name}:${val}`);
    const on = seg.querySelector('button.on') || seg.querySelector('button');
    if (!on) return;
    markSeg(seg, on); requestAnimationFrame(() => moveThumb(seg, on, true)); show(on.dataset.val);
    seg.addEventListener('keydown', e => segKeys(seg, e));
    seg.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return; e.stopPropagation();
      markSeg(seg, b); moveThumb(seg, b); show(b.dataset.val);
      seg.dispatchEvent(new CustomEvent('segchange', { bubbles: true, detail: { name, value: b.dataset.val } }));
      scope.querySelectorAll('[data-pane]:not([hidden]) [data-chart]').forEach(ch => { if (!ch.dataset.drawn) { ch.dataset.drawn = 1; drawChart(ch); } });
    });
  }
  // Sortable tables: a button in each header, aria-sort on the sorted one.
  function initSort(t) {
    if (!once(t, 'sortReady')) return;
    t.querySelectorAll('th').forEach(th => th.addEventListener('click', e => {
      e.stopPropagation();
      if (!th.querySelector('.thb')) return;
      const i = +th.dataset.col, desc = th.getAttribute('aria-sort') !== 'descending';
      t.querySelectorAll('th').forEach(x => x.removeAttribute('aria-sort')); th.setAttribute('aria-sort', desc ? 'descending' : 'ascending');
      const rows = [...t.tBodies[0].rows];
      const val = r => { const v = r.cells[i].dataset.v; const num = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isNaN(num) ? v : num; };
      rows.sort((a, b) => { const x = val(a), y = val(b); return (x > y ? 1 : x < y ? -1 : 0) * (desc ? -1 : 1); });
      rows.forEach(r => t.tBodies[0].appendChild(r));
    }));
  }

  // Period control
  const per = $('#period');
  function setPeriodUI() {
    const b = isToday(state.range) ? per.querySelector('button[data-p="t"]')
      : !state.range && PRESETS.includes(state.p) ? per.querySelector(`button[data-p="${state.p}"]`) : per.querySelector('button[data-p="c"]');
    markSeg(per, b); requestAnimationFrame(() => moveThumb(per, b));
  }
  per.addEventListener('keydown', e => segKeys(per, e));
  per.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.p === 'c') { customRange(b); return; }
    if (b.dataset.p === 't') { state.range = { from: TODAY, to: TODAY }; state.p = 1; navigate(currentPath()); return; }
    state.p = +b.dataset.p; state.range = null; navigate(currentPath());
  });
  function customRange(btn) {
    const iso = d => d.toISOString().slice(0, 10), r0 = isToday(state.range) ? { from: addDays(YDAY, -27), to: YDAY } : periodRange();
    const s = P.sheet({ opener: btn, title: 'Custom range', saveLabel: 'Apply', rerender: false, onSave: ({ err }) => {
      const fa = s.body.querySelector('#cr-a'), fz = s.body.querySelector('#cr-z'), a = fa.value, z = fz.value;
      if (!a) { err('Pick a start date.', fa); return false; }
      if (!z) { err('Pick an end date.', fz); return false; }
      if (z > YDAY) { err('The range ends yesterday at the latest, so every day in it is complete.', fz); return false; }
      const days = daysBetween(a, z);
      if (days < 1) { err('The end date must be on or after the start date.', fz); return false; }
      if (days > 365) { err(`That is ${days} days. A range can be 365 days at most.`, fa); return false; }
      state.range = { from: a, to: z }; state.p = days; navigate(currentPath());
      return true;
    } });
    s.host.querySelector('.fx').classList.add('fx-small');
    s.body.innerHTML = `<div class="grid2"><div><label class="fl" for="cr-a">From</label><input id="cr-a" type="date" value="${r0.from}" max="${YDAY}"></div><div><label class="fl" for="cr-z">To</label><input id="cr-z" type="date" value="${r0.to}" max="${YDAY}"></div></div><p class="muted" style="margin-top:10px">One day up to 365 days, ending yesterday at the latest. Changes compare with the same number of days just before.</p>`;
    void iso;
  }
  requestAnimationFrame(() => moveThumb(per, per.querySelector('.on'), true));
  new ResizeObserver(() => moveThumb(per, per.querySelector('.on'), true)).observe(per);

  // Brand: the accent drives the tinted scale exactly as the prototype's client color did (--accent and --h, the hue).
  const root = document.documentElement;
  function hueOf(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex).trim()); if (!m) return null;
    const h = m[1].length === 3 ? m[1].split('').map(x => x + x).join('') : m[1];
    const lin = i => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const r = lin(0), g = lin(2), b = lin(4);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s2 = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.4285922050 * mm + 0.4505937099 * s2, B = 0.0259040371 * l + 0.7827717662 * mm - 0.8086757660 * s2;
    return (Math.atan2(B, A) * 180 / Math.PI + 360) % 360;
  }
  const hue = hueOf(CFG.accent);
  if (hue !== null) { root.style.setProperty('--accent', CFG.accent); root.style.setProperty('--h', String(Math.round(hue))); }
  const initials = String(CFG.name || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => Array.from(w)[0]).join('').toUpperCase() || 'A';
  // Monogram text: white or near-black, whichever has the higher contrast on the accent (4.5:1 or better for any accent).
  function lum(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex).trim()); if (!m) return null;
    const h = m[1].length === 3 ? m[1].split('').map(x => x + x).join('') : m[1];
    const f = i => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(0) + 0.7152 * f(2) + 0.0722 * f(4);
  }
  const accLum = lum(CFG.accent), NEAR_BLACK = '#111418', blackLum = lum(NEAR_BLACK);
  const logoInk = accLum === null || (1.05 / (accLum + 0.05)) >= ((accLum + 0.05) / (blackLum + 0.05)) ? '#ffffff' : NEAR_BLACK;
  root.style.setProperty('--logo-ink', logoInk);
  const logoInner = CFG.logoUrl ? `<img src="${c.esc(CFG.logoUrl)}" alt="">` : c.esc(initials);
  $('#logo').innerHTML = logoInner; if (CFG.logoUrl) $('#logo').classList.add('has-img');
  $('#brandname').textContent = CFG.name; $('#brandname').title = CFG.name;
  // Light or dark follows the visitor's system setting.
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const syncDark = () => app.classList.toggle('dark', dark.matches);
  syncDark(); if (dark.addEventListener) dark.addEventListener('change', syncDark);

  // The chip says whose events are on screen: Live on production, Preview data or Local data on any other deploy, and
  // Not loaded while the page's data failed to load, so it never claims Live over an error.
  function markEnv(failed) {
    const e = P.env ? P.env() : 'production', chip = $('#live');
    if (!chip) return;
    chip.classList.toggle('off', !!failed);
    if (failed) { chip.classList.remove('pre'); chip.lastChild.textContent = 'Not loaded'; chip.title = 'This page\'s data could not be loaded.'; return; }
    if (e === 'production') { chip.lastChild.textContent = 'Live'; chip.removeAttribute('title'); return; }
    chip.classList.add('pre');
    chip.lastChild.textContent = e === 'preview' ? 'Preview data' : 'Local data';
    chip.title = `This ${e === 'preview' ? 'Preview' : 'local'} deploy shows its own test traffic, not the live site.`;
  }

  // When this viewer counts internal traffic, a second chip says so and links to the switch in Settings.
  function markInternal() {
    const on = !!(P.showInternal && P.showInternal()), live = $('#live');
    let chip = $('#intchip');
    if (!on) { if (chip) chip.remove(); return; }
    if (!chip && live) {
      chip = document.createElement('a');
      chip.id = 'intchip'; chip.className = 'livechip pre';
      chip.textContent = 'Internal included';
      chip.title = 'Figures include internal traffic: the team\'s and the client\'s own visits. Change it in Settings, Connections.';
      live.after(chip);
    }
    if (chip) chip.href = hrefFor('settings/connections');
  }

  // Sidebar footer: who is signed in, and Sign out.
  function fillWho() {
    $('#who').innerHTML = auth.email ? `<b>Signed in</b>${c.esc(auth.email)}` : '<b>Signed in</b>';
    $('#avatar').textContent = (auth.email || 'A').slice(0, 2).toUpperCase();
  }
  $('#signout').onclick = async () => {
    closeSheets(); closeDrawer(false);
    await P.logout();
    auth.signedIn = false; auth.email = ''; auth.people = null;
    showSignIn();
  };

  // Sign-in card. The answer is the same for every address. ?signin=expired (from /admin/api/verify) adds the expired line.
  const SENT = 'If that address can sign in, a link is on its way. It expires in 15 minutes.';
  const EXPIRED = 'That link has expired or was already used. Send a new one.';
  let expiredNote = new URLSearchParams(location.search).get('signin') === 'expired';
  if (expiredNote) { const u = new URL(location.href); u.searchParams.delete('signin'); history.replaceState(null, '', u.pathname + u.search + u.hash); }
  // ?next= is the page the review site's gate sent this person from. It is resolved on this site first, so its dot
  // segments are gone ('/.//x' and '/a/..//x' become '//x'), and kept only when the raw value and what it resolved to are
  // both a plain path (one /, no // or \, no control character, at most 300 characters), and still are after one round
  // of percent decoding, as the server's safeNext checks. Then the resolved path, never the raw value, goes with the
  // email, so the link brings them back to it; anything else is dropped. The server checks it again and uses it only on
  // the review site.
  const plainPath = s => s.length <= 300 && /^\/(?![/\\])/.test(s) && !/[\\\u0000-\u001f\u007f]/.test(s);
  const resolvedHere = s => {
    try { const u = new URL(s, location.origin); return u.origin === location.origin ? u.pathname + u.search + u.hash : null; }
    catch { return null; }
  };
  const signinNext = (() => {
    const v = new URLSearchParams(location.search).get('next') || '';
    if (!plainPath(v)) return '';
    const out = resolvedHere(v);
    if (out === null || !plainPath(out)) return '';
    let once;
    try { once = decodeURIComponent(out); } catch { return ''; }
    const again = plainPath(once) ? resolvedHere(once) : null;
    return again !== null && plainPath(again) ? out : '';
  })();
  // signinNext with _4sa_review=1 added, so the review overlay loads, and _rk=1, which marks the trip. Its query and hash are
  // kept, as the server does. signinNext is already resolved, so the path here is the same path, and it never starts with //.
  // The review site's gate sends a visitor with no good key to /admin/?next=<page>, and Vercel carries the page's own query
  // along, so a page that bounced straight back arrives here with _rk=1 in the address. Sent back once is fair (the key may
  // be one build old); sent back twice is a loop, so the card says what is wrong and stops.
  const LOOP = 'This review site needs a rebuild before this page can open.';
  // _rk=1 can be lost on the way (a platform route may drop the query), so the real signal is a record in sessionStorage:
  // { next, at } written when this card sends a visitor on. Reached again for the same next within 20 seconds, signed in,
  // it is a loop. _rk=1 on its own, with no matching record, is not enough: it can outlive a key change in the address bar.
  const BOUNCE = 'a_review_bounce', BOUNCE_MS = 20000;
  const bounceGet = () => { try { const r = JSON.parse(sessionStorage.getItem(BOUNCE) || 'null'); return r && typeof r.next === 'string' && typeof r.at === 'number' ? r : null; } catch { return null; } };
  const bounceSet = next => { try { sessionStorage.setItem(BOUNCE, JSON.stringify({ next, at: Date.now() })); } catch {} };
  const bounceClear = () => { try { sessionStorage.removeItem(BOUNCE); } catch {} };
  const bounced = next => { const r = bounceGet(); return !!r && r.next === next && Date.now() - r.at >= 0 && Date.now() - r.at < BOUNCE_MS; };
  function reviewLanding(next) {
    const u = new URL(next, location.origin);
    u.searchParams.set('_4sa_review', '1');
    u.searchParams.set('_rk', '1');
    const to = u.pathname + u.search + u.hash;
    return plainPath(u.pathname) && u.origin === location.origin ? to : '/admin/';
  }
  function showSignIn() {
    runLeaves(); closePopover(false); hideTip();
    closeSheets(); closeDrawer(false); unmountSite();
    acts.innerHTML = ''; acts.hidden = true;
    app.classList.add('signedout'); app.classList.remove('fullpage');
    $('#title').textContent = 'Sign in'; document.title = `Sign in, ${CFG.name} analytics`;
    content.className = ''; content.removeAttribute('aria-busy');
    const note = expiredNote ? EXPIRED : ''; expiredNote = false;
    content.innerHTML = `<form class="card signin" id="signin" novalidate>
      <div class="si-brand"><div class="logo${CFG.logoUrl ? ' has-img' : ''}" aria-hidden="true">${logoInner}</div><b>${c.esc(CFG.name)}</b></div>
      <h1 id="si-h" tabindex="-1">Sign in to your analytics</h1>
      <p class="si-sub">We email you a link. No password to remember.</p>
      <label for="si-email">Email address</label>
      <input id="si-email" name="email" type="email" autocomplete="email" inputmode="email" required aria-describedby="si-msg">
      <button type="submit" class="btn primary" id="si-go">Email me a sign-in link</button>
      <p class="si-msg${note ? ' warn' : ''}" id="si-msg" role="status" aria-live="polite">${c.esc(note)}</p></form>`;
    const form = $('#signin'), email = $('#si-email'), msg = $('#si-msg'), go = $('#si-go');
    const say = (t, warn) => { msg.textContent = t; msg.classList.toggle('warn', !!warn); };
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (go.getAttribute('aria-disabled') === 'true') return;
      const v = email.value.trim();
      if (!v || !email.checkValidity()) { say('Enter your email address.', true); email.setAttribute('aria-invalid', 'true'); email.focus(); return; }
      email.removeAttribute('aria-invalid');
      go.setAttribute('aria-disabled', 'true');
      const r = await P.login(v, signinNext);
      go.removeAttribute('aria-disabled');
      if (r.status === 0) say('Could not reach the server. Try again.', true);
      else if (r.status === 429) say('Too many tries. Wait a few minutes and try again.', true);
      else say(SENT, false);
    });
    requestAnimationFrame(() => email.focus({ preventScroll: true }));
  }
  // The sign-in card is also the answer when the first call to /admin/api/me fails for another reason: say so, with Retry.
  function showMeError() {
    unmountSite();
    app.classList.add('signedout'); app.classList.remove('fullpage');
    content.innerHTML = `<div class="card err signin"><div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" id="me-retry">Retry</button></div></div>`;
    $('#me-retry').onclick = boot;
  }

  // The card a signed-in visitor sees when the review site sent them back with _rk=1: no redirect, one sentence.
  function showLoop() {
    unmountSite();
    app.classList.add('signedout'); app.classList.remove('fullpage');
    $('#title').textContent = 'Review site'; document.title = `Review site, ${CFG.name} analytics`;
    content.className = ''; content.removeAttribute('aria-busy');
    content.innerHTML = `<div class="card signin" id="rk-loop"><div class="si-brand"><div class="logo${CFG.logoUrl ? ' has-img' : ''}" aria-hidden="true">${logoInner}</div><b>${c.esc(CFG.name)}</b></div>
      <h1 id="si-h" tabindex="-1">Review site</h1><p class="si-msg warn" id="rk-msg" role="status">${c.esc(LOOP)}</p></div>`;
  }

  async function boot() {
    syncInert();
    let reviewSite = false;
    try { const me = await P.me(); auth.signedIn = me.signedIn; auth.email = me.email; auth.people = me.people; reviewSite = me.reviewSite === true; }
    catch (err) { showMeError(); return; }
    // The review site's gate sends someone whose review pass ran out to /admin/?next=<page>. If they are still signed in
    // they go straight back to the page, with the overlay on. Only on the review site: elsewhere ?next= is ignored here.
    if (auth.signedIn && reviewSite && signinNext) {
      if (bounced(signinNext)) { showLoop(); return; }
      bounceSet(signinNext);
      location.replace(reviewLanding(signinNext)); return;
    }
    // Anything else is a normal visit: the last trip, if any, got where it was going.
    bounceClear();
    // Someone who signs in here is on the team or at the client, so this browser's visits to the site are internal.
    if (auth.signedIn && P.tagDevice) P.tagDevice();
    fillWho(); markEnv();
    route();
  }
  boot();
})();
