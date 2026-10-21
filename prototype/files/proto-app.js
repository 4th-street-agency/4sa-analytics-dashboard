/* App shell: menu tree, router, page transitions, period control, chart and table hydration. */
(function () {
  const P = window.Proto, c = P.c;
  const TREE = [
    { id: 'summary', icon: 'sum', label: 'Summary' },
    { id: 'leads', icon: 'leads', label: 'Leads', kids: [['all', 'All leads', ['acc', 'n:leads']], ['forms', 'Forms'], ['calls', 'Calls'], ['emails', 'Emails']] },
    { id: 'traffic', icon: 'traffic', label: 'Traffic', kids: [['sources', 'Sources'], ['pages', 'Pages'], ['funnels', 'Funnels', ['warn', '1']], ['audience', 'Audience']] },
    { id: 'search', icon: 'search', label: 'Search', kids: [['google', 'Google search'], ['paid', 'Paid keywords'], ['speed', 'Page speed', ['warn', '4']], ['research', 'Keyword research']] },
    { id: 'ai', icon: 'ai', label: 'AI search', kids: [['referrals', 'AI referrals'], ['crawlers', 'AI crawlers'], ['reads', 'Pages AI reads']] },
    { id: 'improve', icon: 'improve', label: 'Improve', kids: [['ideas', 'Ideas', ['acc', '5']], ['tests', 'Tests', ['good', '2']], ['heatmaps', 'Heatmaps'], ['recordings', 'Recordings']] },
    'sep',
    { id: 'settings', icon: 'gear', label: 'Settings', kids: [['people', 'People'], ['connections', 'Connections'], ['agents', 'Agent access'], ['digest', 'Email digest'], ['data', 'Data']] }
  ];
  const ORDER = ['summary', 'leads', 'traffic', 'search', 'ai', 'improve', 'settings'];
  const state = { p: 28, role: 'team', group: 'summary', page: null };
  const $ = s => document.querySelector(s);
  const app = $('#app'), tree = $('#tree'), content = $('#content');

  // Menu
  const chev = '<span class="chevbtn" data-chev aria-label="Open or close"><svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></span>';
  const badge = b => b ? `<span class="badge ${b[0]}" ${b[1] === 'n:leads' ? 'data-leadcount' : ''}>${b[1] === 'n:leads' ? '' : b[1]}</span>` : '';
  tree.innerHTML = TREE.map(n => {
    if (n === 'sep') return '<div class="sep"></div>';
    const head = `<div class="item" data-nav="${n.id}" data-tip="${n.label}">${c.icon(n.icon, 'ic')}<span class="lbl">${n.label}</span>${n.kids ? chev : ''}</div>`;
    if (!n.kids) return `<div class="grp" data-grp="${n.id}">${head}</div>`;
    return `<div class="grp" data-grp="${n.id}">${head}<div class="kids"><div><ul>${n.kids.map(([id, l, b]) => `<li><div class="item" data-nav="${n.id}/${id}"><span class="lbl">${l}</span>${badge(b)}</div></li>`).join('')}</ul></div></div></div>`;
  }).join('');
  tree.addEventListener('click', e => {
    const it = e.target.closest('.item'); if (!it) return;
    const grp = it.closest('.grp');
    if (e.target.closest('[data-chev]')) { if (app.classList.contains('rail')) app.classList.remove('rail'); grp.classList.toggle('open'); grp.dataset.user = grp.classList.contains('open') ? '1' : ''; return; }
    if (app.classList.contains('rail') && grp.querySelector('.kids')) app.classList.remove('rail');
    location.hash = '#/' + it.dataset.nav;
    app.classList.remove('drawer');
  });
  $('#collapse').onclick = () => app.classList.toggle('rail');
  $('#menu').onclick = () => app.classList.add('drawer');
  $('#scrim').onclick = () => app.classList.remove('drawer');

  function titleOf(group, page) {
    const g = TREE.find(n => n && n.id === group); if (!g) return 'Not found';
    if (!page) return g.label;
    const k = (g.kids || []).find(x => x[0] === page); return k ? k[1] : 'Not found';
  }

  // Router
  function parse() {
    const h = location.hash.replace(/^#\/?/, '').split('?')[0];
    const [group, page] = h.split('/');
    return { group: ORDER.includes(group) ? group : 'summary', page: page || null };
  }
  let prev = null;
  function route() {
    const r = parse();
    let dir = prev ? 'x' : 'first';
    if (prev) {
      if (prev.group === r.group) dir = (!prev.page && r.page) ? 'r' : (prev.page && !r.page) ? 'l' : 'x';
      else if (r.group === 'summary') dir = 'l';
      else if (prev.group === 'summary') dir = 'r';
    }
    state.group = r.group; state.page = r.page; prev = r;
    render(dir);
  }
  window.addEventListener('hashchange', route);
  content.addEventListener('click', e => {
    const go = e.target.closest('[data-go]');
    if (go && !e.target.closest('button:not([data-go]), a, [data-seg], .tbl th')) location.hash = '#/' + go.dataset.go;
  });
  content.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-go]')) location.hash = '#/' + e.target.dataset.go; });

  function render(dir) {
    const { group, page } = state;
    tree.querySelectorAll('.item').forEach(x => x.classList.remove('on', 'parent-on'));
    const sel = tree.querySelector(`[data-nav="${page ? group + '/' + page : group}"]`); if (sel) sel.classList.add('on');
    tree.querySelectorAll('.grp.open').forEach(x => { if (x.dataset.grp !== group && !x.dataset.user) x.classList.remove('open'); });
    const g = tree.querySelector(`[data-grp="${group}"]`);
    if (g) { if (page) g.querySelector('.item').classList.add('parent-on'); if (g.querySelector('.kids')) g.classList.add('open'); }

    const crumb = $('#crumb');
    if (page) crumb.outerHTML = `<a class="crumb" id="crumb" href="#/${group}"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>${titleOf(group)}</a>`;
    else crumb.outerHTML = `<div class="crumb" id="crumb">${group === 'summary' ? 'Ohio Video Walls' : 'Ohio Video Walls'}</div>`;
    $('#title').textContent = group === 'summary' ? 'Summary' : titleOf(group, page);

    const ctx = { p: state.p, d: P.data(state.p), c, role: state.role, group, page };
    tree.querySelectorAll('[data-leadcount]').forEach(b => b.textContent = ctx.d.leads.total);
    const timeless = group === 'settings';
    $('#period').hidden = timeless; document.querySelector('.fresh').hidden = timeless;
    document.querySelector('.fresh').textContent = `Through yesterday. Changes are against the ${ctx.d.label} before. Updated 4 min ago.`;
    const mod = P.pages[group];
    let html;
    try {
      const fn = !mod ? null : page ? (mod.pages && mod.pages[page]) : mod.summary;
      html = fn ? fn(ctx) : `<div class="notbuilt">This page is not built yet.</div>`;
    } catch (err) { html = `<div class="notbuilt">This page failed to render: ${c.esc(err.message)}</div>`; console.error(err); }
    content.className = ''; void content.offsetWidth;
    content.innerHTML = html;
    content.className = dir === 'first' ? '' : 'in-' + dir;
    $('#main').scrollTop = 0;
    hydrate(content);
    if (mod && mod.hydrate) { try { mod.hydrate(content, ctx); } catch (err) { console.error(err); } }
  }
  P.rerender = () => render('x');

  // A modal sheet anchored to the control that opened it. Escape and the scrim close it, Tab stays inside,
  // and focus returns to the opener. On a phone it rises from the bottom. onSave returns true to close.
  P.sheet = ({ opener, title, saveLabel, onSave }) => {
    const host = document.createElement('div');
    host.innerHTML = `<div class="fx-scrim"></div><div class="fx-wrap"><div class="fx" role="dialog" aria-modal="true" aria-label="${c.esc(title)}">
      <div class="fx-head"><h2>${c.esc(title)}</h2><button class="mini" data-close aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="fx-body"></div>
      <div class="fx-foot"><span class="err" aria-live="polite"></span><button class="btn quiet" data-close>Cancel</button><button class="btn primary" data-save>${c.esc(saveLabel)}</button></div></div></div>`;
    app.appendChild(host);
    const dlg = host.querySelector('.fx'), body = host.querySelector('.fx-body'), errEl = host.querySelector('.err');
    if (opener) { const o = opener.getBoundingClientRect(), r = dlg.getBoundingClientRect(); dlg.style.transformOrigin = `${o.left + o.width / 2 - r.left}px ${o.top - r.top}px`; }
    const onKey = e => {
      if (app.lastElementChild !== host) return; // only the top sheet answers the keyboard
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key === 'Tab') {
        const els = [...dlg.querySelectorAll('button:not([disabled]), input, select, textarea')].filter(x => x.offsetParent);
        const a = els[0], z = els[els.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    };
    function close() { host.classList.remove('fx-open'); document.removeEventListener('keydown', onKey, true); setTimeout(() => host.remove(), 260); if (opener) opener.focus(); }
    document.addEventListener('keydown', onKey, true);
    host.querySelector('.fx-scrim').addEventListener('click', close);
    host.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    host.querySelector('[data-save]').addEventListener('click', () => { errEl.textContent = ''; if (onSave({ err: m => { errEl.textContent = m; } })) { close(); render('x'); } });
    requestAnimationFrame(() => requestAnimationFrame(() => { host.classList.add('fx-open'); const f = body.querySelector('input, select, textarea'); if (f) f.focus(); }));
    return { host, body, close };
  };
  P.confirm = ({ opener, title, text, confirmLabel, onConfirm }) => {
    const s = P.sheet({ opener, title, saveLabel: confirmLabel, onSave: () => { onConfirm(); return true; } });
    s.body.innerHTML = `<p style="font-size:14px;line-height:1.5">${text}</p>`;
    s.host.querySelector('.fx').classList.add('fx-small');
    return s;
  };

  // Hydration helpers used by every page
  function hydrate(root) {
    root.querySelectorAll('[data-chart]').forEach(drawChart);
    root.querySelectorAll('.lseg').forEach(initSeg);
    root.querySelectorAll('table[data-sortable]').forEach(initSort);
    root.querySelectorAll('[data-showmore]').forEach(b => b.onclick = () => { b.previousElementSibling.querySelectorAll('tr[data-more]').forEach(tr => tr.hidden = false); b.remove(); });
    root.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', async e => {
      e.stopPropagation();
      const label = b.innerHTML;
      try { await navigator.clipboard.writeText(b.dataset.copy); b.classList.add('done'); b.innerHTML = c.icon('check', '') + 'Copied'; }
      catch { b.innerHTML = 'Copy blocked here'; }
      setTimeout(() => { b.classList.remove('done'); b.innerHTML = label; }, 1600);
    }));
  }
  P.hydrate = hydrate;

  const MONTH = { month: 'short', day: 'numeric' };
  function bucketDate(end, unit, i, n) {
    const d = new Date(end + 'T12:00:00'); d.setDate(d.getDate() - (n - 1 - i) * (unit === 'week' ? 7 : 1)); return d;
  }
  function drawChart(el) {
    const data = JSON.parse(el.dataset.chart), unit = el.dataset.unit, noun = el.dataset.noun, end = el.dataset.end;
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
    const xl = el.querySelector('.xl');
    if (unit === 'hour') xl.innerHTML = ['12 AM', '6 AM', '12 PM', '6 PM', '11 PM'].map(s => `<span>${s}</span>`).join('');
    else { const idx = n <= 7 ? [0, Math.floor((n - 1) / 2), n - 1] : [0, Math.round((n - 1) / 3), Math.round(2 * (n - 1) / 3), n - 1]; xl.innerHTML = idx.map(i => `<span>${bucketDate(end, unit, i, n).toLocaleDateString('en-US', MONTH)}</span>`).join(''); }
    const tip = el.querySelector('.tip');
    el.addEventListener('pointermove', e => {
      const r = el.getBoundingClientRect(), br0 = bars.getBoundingClientRect(); const i = Math.min(n - 1, Math.max(0, Math.floor((e.clientX - br0.left) / br0.width * n)));
      bs.forEach((b, j) => b.classList.toggle('dim', j !== i));
      const br = bs[i].getBoundingClientRect();
      const when = unit === 'hour' ? (i === 0 ? '12 AM' : i < 12 ? i + ' AM' : i === 12 ? '12 PM' : (i - 12) + ' PM') : (unit === 'week' ? 'Week of ' : '') + bucketDate(end, unit, i, n).toLocaleDateString('en-US', MONTH);
      const parts = stack.length > 1 ? stack.map(s => `<div class="muted" style="font-size:11.5px">${c.esc(s.name)}: ${s.values[i]}</div>`).join('') : '';
      tip.innerHTML = `<b>${c.fmt(totals[i])}</b> ${totals[i] === 1 ? noun : noun + 's'}${parts}<div class="muted" style="font-size:11.5px">${when}</div>`;
      tip.style.left = Math.min(Math.max(br.left - r.left + br.width / 2, 50), r.width - 50) + 'px'; tip.classList.add('show');
    });
    el.addEventListener('pointerleave', () => { tip.classList.remove('show'); bs.forEach(b => b.classList.remove('dim')); });
  }
  function moveThumb(seg, btn, instant) {
    const th = seg.querySelector('.thumb'); if (!th || !btn) return;
    if (instant) th.style.transition = 'none';
    th.style.left = btn.offsetLeft + 'px'; th.style.width = btn.offsetWidth + 'px';
    if (instant) requestAnimationFrame(() => th.style.transition = '');
  }
  function initSeg(seg) {
    const name = seg.dataset.seg;
    const scope = seg.closest('.card') || seg.parentElement;
    const show = val => scope.querySelectorAll(`[data-pane^="${name}:"]`).forEach(p => p.hidden = p.dataset.pane !== `${name}:${val}`);
    const on = seg.querySelector('button.on') || seg.querySelector('button');
    on.classList.add('on'); requestAnimationFrame(() => moveThumb(seg, on, true)); show(on.dataset.val);
    seg.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return; e.stopPropagation();
      seg.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); moveThumb(seg, b); show(b.dataset.val);
      seg.dispatchEvent(new CustomEvent('segchange', { bubbles: true, detail: { name, value: b.dataset.val } }));
      scope.querySelectorAll('[data-pane]:not([hidden]) [data-chart]').forEach(ch => { if (!ch.dataset.drawn) { ch.dataset.drawn = 1; drawChart(ch); } });
    });
  }
  function initSort(t) {
    t.querySelectorAll('th').forEach(th => th.addEventListener('click', e => {
      e.stopPropagation();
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
  per.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.p === 'c') { customRange(b); return; }
    per.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); moveThumb(per, b);
    state.p = +b.dataset.p; P.growBars = true; render('x'); P.growBars = false;
  });
  function customRange(btn) {
    const yday = '2026-10-20', iso = d => d.toISOString().slice(0, 10);
    const start0 = new Date(yday + 'T12:00:00'); start0.setDate(start0.getDate() - (state.p - 1));
    const s = P.sheet({ opener: btn, title: 'Custom range', saveLabel: 'Apply', onSave: ({ err }) => {
      const a = s.body.querySelector('#cr-a').value, z = s.body.querySelector('#cr-z').value;
      if (!a || !z) { err('Pick a start and an end date.'); return false; }
      if (z > yday) { err('The range ends yesterday at the latest, so every day in it is complete.'); return false; }
      const days = Math.round((new Date(z) - new Date(a)) / 864e5) + 1;
      if (days < 2) { err('The end date must be after the start date.'); return false; }
      if (days > 365) { err(`That is ${days} days. A range can be 365 days at most.`); return false; }
      per.querySelectorAll('button').forEach(x => x.classList.remove('on')); btn.classList.add('on'); moveThumb(per, btn);
      state.p = days; P.growBars = true; setTimeout(() => { P.growBars = false; }, 0);
      return true;
    } });
    s.host.querySelector('.fx').classList.add('fx-small');
    s.body.innerHTML = `<div class="grid2"><div><label class="fl" for="cr-a">From</label><input id="cr-a" type="date" value="${iso(start0)}" max="${yday}"></div><div><label class="fl" for="cr-z">To</label><input id="cr-z" type="date" value="${yday}" max="${yday}"></div></div><p class="muted" style="margin-top:10px">Up to 365 days, ending yesterday at the latest. Changes compare with the same number of days just before.</p>`;
  }
  requestAnimationFrame(() => moveThumb(per, per.querySelector('.on'), true));
  new ResizeObserver(() => moveThumb(per, per.querySelector('.on'), true)).observe(per);

  // Page controls (prototype only)
  const root = document.documentElement;
  document.querySelectorAll('#brand button').forEach(b => b.onclick = () => { document.querySelectorAll('#brand button').forEach(x => x.classList.remove('on')); b.classList.add('on'); root.style.setProperty('--h', b.dataset.h); root.style.setProperty('--accent', b.dataset.c); });
  document.querySelectorAll('#mode button').forEach(b => b.onclick = () => { document.querySelectorAll('#mode button').forEach(x => x.classList.remove('on')); b.classList.add('on'); app.classList.toggle('dark', b.dataset.m === 'dark'); });
  document.querySelectorAll('#width button').forEach(b => b.onclick = () => { document.querySelectorAll('#width button').forEach(x => x.classList.remove('on')); b.classList.add('on'); $('#frame').style.maxWidth = b.dataset.w; app.classList.remove('drawer'); });
  document.querySelectorAll('#role button').forEach(b => b.onclick = () => { document.querySelectorAll('#role button').forEach(x => x.classList.remove('on')); b.classList.add('on'); state.role = b.dataset.r; app.classList.toggle('role-client', state.role === 'client'); $('#who').innerHTML = state.role === 'client' ? '<b>Grant</b>grant@ohiovideowalls.com' : '<b>Isaac</b>isaac@4thstreetagency.com'; $('#avatar').textContent = state.role === 'client' ? 'GA' : 'IW'; tree.querySelector('[data-grp="settings"]').hidden = false; render('x'); });

  route();
})();
