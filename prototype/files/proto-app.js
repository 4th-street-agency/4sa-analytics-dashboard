/* App shell: menu tree, router, page transitions, period control, chart and table hydration, sheets. */
(function () {
  const P = window.Proto, c = P.c;
  const TREE = [
    { id: 'summary', icon: 'sum', label: 'Summary' },
    { id: 'leads', icon: 'leads', label: 'Leads', kids: [['all', 'All leads', 'acc'], ['forms', 'Forms'], ['calls', 'Calls'], ['emails', 'Emails']] },
    { id: 'traffic', icon: 'traffic', label: 'Traffic', kids: [['sources', 'Sources'], ['pages', 'Pages'], ['funnels', 'Funnels', 'warn'], ['audience', 'Audience']] },
    { id: 'search', icon: 'search', label: 'Search', kids: [['google', 'Google search'], ['paid', 'Paid keywords'], ['speed', 'Page speed', 'warn'], ['research', 'Keyword research']] },
    { id: 'ai', icon: 'ai', label: 'AI search', kids: [['referrals', 'AI referrals'], ['crawlers', 'AI crawlers'], ['reads', 'Pages AI reads']] },
    // Site. Hidden pages are routable but not in the menu; their third field is the menu page they sit under (crumb and highlight).
    { id: 'site', icon: 'site', label: 'Site', kids: [['map', 'Sitemap'], ['feedback', 'Feedback', 'acc']], hidden: [['page', 'Page', 'map']] },
    { id: 'improve', icon: 'improve', label: 'Improve', kids: [['ideas', 'Ideas', 'acc'], ['tests', 'Tests', 'good'], ['heatmaps', 'Heatmaps'], ['recordings', 'Recordings']] },
    'sep',
    { id: 'settings', icon: 'gear', label: 'Settings', kids: [['people', 'People'], ['connections', 'Connections'], ['agents', 'Agent access'], ['digest', 'Email digest'], ['data', 'Data']] }
  ];
  // One access level (Isaac, 2026-10-21): everyone signed in sees every page, all the data and every action.
  const GROUPS = TREE.filter(n => n !== 'sep');
  const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
  const YDAY = '2026-10-20', PRESETS = [7, 28, 90];
  // role is always 'team' (full access). It stays in ctx only so page modules that still read it keep their full view.
  const state = { p: 28, range: null, role: 'team', group: 'summary', page: null, missing: false };
  // Read only for pages: Proto.state.p is the period in days (custom ranges included), .range is {from, to} or null.
  P.state = state;
  const $ = s => document.querySelector(s);
  const app = $('#app'), tree = $('#tree'), content = $('#content'), side = $('#side'), main = $('#main'), menuBtn = $('#menu');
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
    const icon = c.icon(n.icon, 'ic');
    if (!n.kids) return `<div class="grp" data-grp="${n.id}"><a class="item" data-nav="${n.id}" data-tip="${n.label}" href="#/${n.id}">${icon}<span class="lbl">${n.label}</span></a></div>`;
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

  const pagesOf = g => (g.kids || []).concat(g.hidden || []);
  const hiddenOf = (group, page) => { const g = GROUPS.find(n => n.id === group); return g && page ? (g.hidden || []).find(x => x[0] === page) || null : null; };
  function titleOf(group, page) {
    const g = GROUPS.find(n => n.id === group); if (!g) return 'Not found';
    if (!page) return g.label;
    const k = pagesOf(g).find(x => x[0] === page); return k ? k[1] : 'Not found';
  }

  // Router. The URL holds the page and the period: #/leads?p=7, #/leads?p=45 or #/leads?from=2026-09-06&to=2026-10-20.
  function parse() {
    const raw = location.hash.replace(/^#\/?/, ''), qi = raw.indexOf('?');
    const path = (qi < 0 ? raw : raw.slice(0, qi)).replace(/\/+$/, ''), qs = qi < 0 ? '' : raw.slice(qi + 1);
    const query = Object.fromEntries(new URLSearchParams(qs));
    const parts = path ? path.split('/') : [];
    const group = parts[0] || 'summary', page = parts[1] || null;
    const g = GROUPS.find(n => n.id === group);
    const missing = !g || parts.length > 2 || (page !== null && !pagesOf(g).some(k => k[0] === page));
    return { group: missing ? null : group, page: missing ? null : page, missing, query };
  }
  const isoOk = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(new Date(s + 'T12:00:00')) && new Date(s + 'T12:00:00').toISOString().slice(0, 10) === s;
  const daysBetween = (a, z) => Math.round((new Date(z + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5) + 1;
  function periodFrom(q) {
    if (isoOk(q.from) && isoOk(q.to) && q.to <= YDAY) { const n = daysBetween(q.from, q.to); if (n >= 1 && n <= 365) return { p: n, range: { from: q.from, to: q.to } }; }
    if (/^\d{1,3}$/.test(q.p || '') && +q.p >= 1 && +q.p <= 365) return { p: +q.p, range: null };
    return null;
  }
  const periodParams = () => state.range ? { from: state.range.from, to: state.range.to } : { p: String(state.p) };
  // A hash for a path that may carry its own query; the current period is added unless the path sets one.
  function hrefFor(path) {
    const qi = path.indexOf('?'), base = (qi < 0 ? path : path.slice(0, qi)).replace(/^#?\/?/, ''), sp = new URLSearchParams(qi < 0 ? '' : path.slice(qi + 1));
    if (!sp.has('p') && !sp.has('from')) Object.entries(periodParams()).forEach(([k, v]) => sp.set(k, v));
    return '#/' + base + '?' + sp.toString();
  }
  function currentPath() {
    const base = state.missing ? location.hash.replace(/^#\/?/, '').split('?')[0] : (state.page ? state.group + '/' + state.page : state.group);
    const sp = new URLSearchParams(); Object.entries(P.query || {}).forEach(([k, v]) => { if (!['p', 'from', 'to'].includes(k)) sp.set(k, v); });
    const q = sp.toString(); return base + (q ? '?' + q : '');
  }
  const navigate = path => { location.hash = hrefFor(path); };
  P.navigate = navigate;

  let prev = null;
  function route() {
    const r = parse();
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
    const first = !prev; prev = r;
    setPeriodUI();
    if (pChanged && !first) P.growBars = true;
    render(dir, { top: !samePage });
    P.growBars = false;
    const want = hrefFor(currentPath());
    if (location.hash !== want) history.replaceState(null, '', want);
    if (!first && !samePage) focusTitle();
  }
  window.addEventListener('hashchange', route);
  content.addEventListener('click', e => {
    const go = e.target.closest('[data-go]');
    if (go && !e.target.closest('button:not([data-go]), a, [data-seg], .tbl th, input, select, textarea, label')) navigate(go.dataset.go);
  });
  content.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-go]')) { e.preventDefault(); navigate(e.target.dataset.go); } });

  // Menu badges, counted from the data at render. A page module may export badges(ctx) => { pageId: count } to override.
  const speedGrade = ([, score, , lcp, inp, cls]) => (score < 50 || lcp > 4 || inp > 500 || cls > 0.25) ? 'Poor' : (score < 90 || lcp > 2.5 || inp > 200 || cls > 0.1) ? 'Needs work' : 'Good';
  function badgeCounts(ctx) {
    const d = ctx.d, out = {}, safe = (k, fn) => { try { out[k] = fn(); } catch (err) { /* leave the badge hidden */ } };
    safe('leads/all', () => d.leads.total);
    safe('traffic/funnels', () => {
      const all = d.traffic.funnels, st = P.funnelStore;
      const list = st && st.list ? st.list.filter(f => f.sample !== undefined && !f.edited).map(f => all[f.sample]).filter(Boolean) : all;
      return list.filter(f => { const s = f.steps; return s.length > 1 && s[s.length - 1][1] / (s[0][1] || 1) * 100 < f.target; }).length;
    });
    safe('search/speed', () => d.search.speed.filter(r => speedGrade(r) !== 'Good').length);
    safe('improve/ideas', () => d.improve.ideas.length);
    safe('improve/tests', () => {
      const T = P.testStore || { added: [], over: {} }, over = T.over || {};
      const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'test';
      const all = (T.added || []).concat(d.improve.tests.map(t => ({ ...t, id: t.id || 'seed-' + slug(t.name) })));
      return all.map(t => own(over, t.id) ? { ...t, ...over[t.id] } : own(over, t.name) ? { ...t, ...over[t.name] } : t).filter(t => t.status === 'Running').length;
    });
    GROUPS.forEach(g => {
      const mod = own(P.pages, g.id) ? P.pages[g.id] : null;
      if (mod && typeof mod.badges === 'function') { try { Object.entries(mod.badges(ctx) || {}).forEach(([k, v]) => { out[g.id + '/' + k] = v; }); } catch (err) { console.error(err); } }
    });
    return out;
  }

  const MONTH = { month: 'short', day: 'numeric' };
  const fmtDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', MONTH);
  function periodRange() {
    if (state.range) return state.range;
    const a = new Date(YDAY + 'T12:00:00'); a.setDate(a.getDate() - (state.p - 1));
    return { from: a.toISOString().slice(0, 10), to: YDAY };
  }

  function render(dir, { top = false } = {}) {
    const { group, page, missing } = state;
    const restore = content.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    const navKey = missing ? null : page ? group + '/' + page : group;
    tree.querySelectorAll('.item').forEach(x => x.classList.remove('on', 'parent-on'));
    tree.querySelectorAll('[aria-current]').forEach(x => x.removeAttribute('aria-current'));
    tree.querySelectorAll('a[data-nav]').forEach(a => { a.href = hrefFor(a.dataset.nav); });
    const sel = navKey && tree.querySelector(`a[data-nav="${navKey}"]`);
    if (sel) { sel.setAttribute('aria-current', 'page'); sel.closest('.item').classList.add('on'); }
    const hid = hiddenOf(group, page), under = hid && hid[2] && tree.querySelector(`a[data-nav="${group}/${hid[2]}"]`);
    if (under) under.closest('.item').classList.add('on');
    tree.querySelectorAll('.grp.open').forEach(x => { if (x.dataset.grp !== group && !x.dataset.user) x.classList.remove('open'); });
    const g = group && tree.querySelector(`[data-grp="${group}"]`);
    if (g) { if (page) g.querySelector('.item').classList.add('parent-on'); if (g.querySelector('.kids')) g.classList.add('open'); }
    syncMenu();

    const crumb = $('#crumb');
    const back = hid && hid[2] ? [group + '/' + hid[2], titleOf(group, hid[2])] : [group, titleOf(group)];
    if (page) crumb.outerHTML = `<a class="crumb" id="crumb" href="${hrefFor(back[0])}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>${back[1]}</a>`;
    else crumb.outerHTML = `<div class="crumb" id="crumb">Ohio Video Walls</div>`;
    // A hidden page may name itself from its query (the Site page detail shows the page's own title).
    const modT = !missing && own(P.pages, group) ? P.pages[group] : null;
    let pageTitle = titleOf(group, page);
    if (hid && modT && typeof modT.title === 'function') { try { pageTitle = modT.title({ page, query: P.query || {}, d: P.data(state.p), role: state.role }) || pageTitle; } catch (err) { console.error(err); } }
    $('#title').textContent = missing ? 'Not found' : group === 'summary' ? 'Summary' : pageTitle;
    document.title = `${$('#title').textContent}, analytics dashboard prototype`;

    P.periodEnd = state.range ? state.range.to : YDAY;
    const ctx = { p: state.p, d: P.data(state.p), c, role: state.role, group, page, query: P.query || {} };
    const counts = badgeCounts(ctx);
    tree.querySelectorAll('[data-badge]').forEach(b => { const v = counts[b.dataset.badge]; b.hidden = !v; b.textContent = v ? c.fmt(v) : ''; });
    // Timeless pages hide the period: Settings, Not found, and the Site pages without period numbers.
    const timeless = group === 'settings' || missing || (group === 'site' && !['map', 'page'].includes(page));
    $('#period').hidden = timeless; $('.fresh').hidden = timeless;
    const r = periodRange(), days = `${state.p} ${state.p === 1 ? 'day' : 'days'}`;
    const when = !state.range && PRESETS.includes(state.p) ? 'Through yesterday' : r.from === r.to ? fmtDay(r.from) : `${fmtDay(r.from)} to ${fmtDay(r.to)}`;
    $('.fresh').textContent = `${when}. Changes are against the ${days} before. Updated 4 min ago.`;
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
    content.className = dir === 'first' ? '' : 'in-' + dir;
    if (top) main.scrollTop = 0;
    hydrate(content);
    if (mod && typeof mod.hydrate === 'function') { try { mod.hydrate(content, ctx); } catch (err) { console.error(err); } }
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
  P.sheet = ({ opener, title, saveLabel, onSave, rerender = true }) => {
    const n = ++uid, host = document.createElement('div');
    host.className = 'fx-host';
    host.innerHTML = `<div class="fx-scrim"></div><div class="fx-wrap"><div class="fx" role="dialog" aria-modal="true" aria-labelledby="fx-h-${n}">
      <div class="fx-head"><h2 id="fx-h-${n}">${c.esc(title)}</h2><button type="button" class="mini" data-close aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="fx-body"></div>
      <div class="fx-foot"><span class="err" id="fx-err-${n}" aria-live="polite"></span><button type="button" class="btn quiet" data-close>Cancel</button><button type="button" class="btn primary" data-save>${c.esc(saveLabel)}</button></div></div></div>`;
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
    const restoreFocus = () => {
      const el = back();
      if (el && !el.closest('.fx-host:not(:last-child)') && !(el.closest('.fx-host') && el.closest('.fx-host').classList.contains('fx-closing'))) { el.focus({ preventScroll: true }); return; }
      if (parentHost && parentHost.__restore) { parentHost.__restore(); return; }
      const topSheet = sheets[sheets.length - 1];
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
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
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
      if (focusBack) restoreFocus();
    }
    host.__close = close;
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', fit, true); window.addEventListener('resize', fit);
    host.querySelector('.fx-scrim').addEventListener('click', () => close());
    host.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => close()));
    save.addEventListener('click', () => {
      if (busy || closing) return; // a double click never saves twice
      busy = true; save.setAttribute('aria-disabled', 'true');
      errEl.textContent = ''; invalid.forEach(clearInvalid); invalid = [];
      let ok = false;
      try { ok = onSave({ err }); }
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
    root.querySelectorAll('.tblwrap').forEach(w => { if (once(w, 'wrapReady')) { wrapRO.observe(w); const t = w.querySelector('table'); if (t) wrapRO.observe(t); } syncWrap(w); });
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
    gl.innerHTML = Array.from({ length: Math.round(top / step) + 1 }, (_, k) => { const v = k * step, y = 100 - v / top * 100; return `<i class="${k ? '' : 'base'}" style="top:${y.toFixed(2)}%"></i><span style="top:${y.toFixed(2)}%">${c.fmt(v)}</span>`; }).join('');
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
      tip.innerHTML = `<b>${c.fmt(totals[i])}</b> ${plural(totals[i], noun)}${parts}<div class="muted" style="font-size:11.5px">${when(i)}</div>`;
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
    const b = !state.range && PRESETS.includes(state.p) ? per.querySelector(`button[data-p="${state.p}"]`) : per.querySelector('button[data-p="c"]');
    markSeg(per, b); requestAnimationFrame(() => moveThumb(per, b));
  }
  per.addEventListener('keydown', e => segKeys(per, e));
  per.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.p === 'c') { customRange(b); return; }
    state.p = +b.dataset.p; state.range = null; navigate(currentPath());
  });
  function customRange(btn) {
    const iso = d => d.toISOString().slice(0, 10), r0 = periodRange();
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

  // Page controls (prototype only)
  const root = document.documentElement;
  const pick = (sel, b) => document.querySelectorAll(sel + ' button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
  document.querySelectorAll('#brand button').forEach(b => b.onclick = () => { pick('#brand', b); root.style.setProperty('--h', b.dataset.h); root.style.setProperty('--accent', b.dataset.c); });
  document.querySelectorAll('#mode button').forEach(b => b.onclick = () => { pick('#mode', b); app.classList.toggle('dark', b.dataset.m === 'dark'); });
  document.querySelectorAll('#width button').forEach(b => b.onclick = () => { pick('#width', b); $('#frame').style.maxWidth = b.dataset.w; closeDrawer(false); });

  syncInert();
  route();
})();
