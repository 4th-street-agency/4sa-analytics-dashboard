/* Traffic: summary, Sources, Pages, Funnels, Audience, read from ctx.d.traffic. A card whose field is missing is left out.
   Local helpers (candidates for proto-components.js): share() for percent bars with a delta,
   goal() for a funnel completion bullet that does not say "lead", wrap() for the scoped page wrapper. */
(function () {
  const STYLE = `<style>
.pg-traffic { display: flex; flex-direction: column; gap: 12px; }
.pg-traffic .segwrap { overflow-x: auto; scrollbar-width: none; margin: 12px 0 2px; }
.pg-traffic .segwrap::-webkit-scrollbar { display: none; }
.pg-traffic .fname { font-size: 13px; font-weight: 600; color: var(--ink); margin-top: 8px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.pg-traffic .goal .big2 small { margin-left: 2px; }
.pg-traffic .fmeta { margin-top: 14px; }
.pg-traffic .flist.h { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
.pg-traffic .flist { display: flex; flex-direction: column; gap: 4px; margin: 10px -10px 0; }
.pg-traffic .fpick { display: grid; grid-template-columns: 1fr auto; gap: 4px 10px; align-items: center; width: 100%; text-align: left; border: 0; background: transparent; font: inherit; color: var(--ink); padding: 10px; border-radius: 10px; cursor: pointer; transition: background-color .15s, transform .1s; }
.pg-traffic .fpick:hover { background: color-mix(in oklch, var(--ink) 5%, transparent); }
.pg-traffic .fpick:active { transform: scale(.985); }
.pg-traffic .fpick.on { background: var(--raised); }
.pg-traffic .fpick b { font-size: 13.5px; font-weight: 600; min-width: 0; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.pg-traffic .fpick { grid-template-columns: minmax(0, 1fr) auto; }
.pg-traffic .fpick .meta { grid-column: 1 / -1; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; color: var(--ink-3); font-size: 12px; }
.pg-traffic .fpick .rate { font-size: 13px; font-weight: 650; font-variant-numeric: tabular-nums; }
.pg-traffic .share .sub { margin-top: 0; }
.pg-traffic .split { display: flex; height: 22px; border-radius: 6px; overflow: hidden; margin-top: 14px; gap: 2px; }
.pg-traffic .split i { display: block; height: 100%; background: var(--accent); }
.pg-traffic .split i + i { background: var(--acc-3); }
.pg-traffic .splitkey { display: flex; justify-content: space-between; gap: 10px; margin-top: 10px; font-size: 13px; }
.pg-traffic .splitkey span { display: inline-flex; align-items: center; gap: 6px; }
.pg-traffic .splitkey em { width: 9px; height: 9px; border-radius: 3px; background: var(--accent); display: inline-block; }
.pg-traffic .splitkey span + span em { background: var(--acc-3); }
.pg-traffic details.more > summary { list-style: none; display: inline-flex; align-items: center; gap: 4px; cursor: pointer; font-size: 13px; font-weight: 600; color: var(--acc-ink); padding: 4px 2px; border-radius: 8px; }
.pg-traffic details.more > summary::-webkit-details-marker { display: none; }
.pg-traffic details.more > summary svg { width: 13px; height: 13px; stroke: currentColor; fill: none; stroke-width: 2.2; transition: transform .3s var(--spring); }
.pg-traffic details.more[open] > summary svg { transform: rotate(90deg); }
.pg-traffic details.more > .row { margin-top: 10px; }
</style>`;

  const wrap = parts => `${STYLE}<div class="pg-traffic">${parts.join('')}</div>`;
  const plural = (n, word) => `${n.toLocaleString('en-US')} ${n === 1 ? word : word + 's'}`;
  const rate = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
  const pctCell = v => ({ html: `${v}%`, sort: v });
  const secs = t => { const m = /(\d+)m\s*(\d+)s/.exec(t); return m ? +m[1] * 60 + +m[2] : 0; };
  const pageName = pg => pg === '/' ? 'the home page' : pg;
  const vsPrev = (pair, label) => pair[0] === 'flat' ? `about the same as the ${label} before` : `${pair[1].toLowerCase()} from the ${label} before`;

  // Percent rows with an inline bar on a 0 to 100 scale and an optional colored delta.
  function share(c, rows) {
    return `<div class="rows share">${rows.map(([name, pct, sub, delta]) => `<div class="r"><span>${c.esc(name)}</span><b>${pct}%</b><div class="bar"><i style="transform:scaleX(${(pct / 100).toFixed(3)})"></i></div>${sub || delta ? `<div class="sub">${delta ? c.delta(delta) + ' ' : ''}${sub ? c.esc(sub) : ''}</div>` : ''}</div>`).join('')}</div>`;
  }
  // Funnel completion against its overall target.
  function goal(c, f) {
    const first = f.steps[0][1], last = f.steps[f.steps.length - 1][1];
    const r = rate(last, first), t = f.target, scale = Math.max(t * 1.33, r * 1.05);
    return `<div class="goal"><div class="big2">${r}<small>%</small></div><div class="muted">finished all ${f.steps.length} steps. Target ${t}%.</div><div class="bullet"><b style="width:${Math.min(r / scale * 100, 100).toFixed(1)}%"></b><em style="left:${Math.min(t / scale * 100, 100).toFixed(1)}%"></em></div>${r >= t ? c.pill('good', 'On target') : c.pill('warn', 'Under target')}</div>`;
  }
  // The step with the largest gap below its target.
  function worstStep(f) {
    let worst = null;
    f.steps.forEach((s, i) => {
      if (!i || !s[2]) return;
      const r = Math.round(s[1] / (f.steps[i - 1][1] || 1) * 100), gap = s[2] - r;
      if (gap > 0 && (!worst || gap > worst.gap)) worst = { from: f.steps[i - 1][0], to: s[0], r, t: s[2], gap };
    });
    return worst;
  }
  // Funnels come from the data: the default funnels the site is seeded with. Creating and editing funnels is not part of the MVP.
  const store = Proto.funnelStore = { list: [], selected: null };
  function sync(d) {
    const all = (d.traffic && Array.isArray(d.traffic.funnels)) ? d.traffic.funnels : [];
    store.list = all.map((f, i) => ({ id: 'f' + i, index: i, name: f.name, target: f.target, pinned: !!f.pinned, steps: f.steps.map((st, j) => ({ tgt: j ? st[2] : undefined })) }));
    if (store.list.length && !store.list.some(f => f.pinned)) store.list[0].pinned = true;
    if (!store.list.some(f => f.id === store.selected)) store.selected = null;
    return store.list;
  }
  // Step rows [name, count, targetPct]. A step with no target of its own is judged against the suggestion, so every step has one.
  const stepsOf = (d, f) => {
    const rows = d.traffic.funnels[f.index].steps.map(s => [s[0], s[1]]);
    const sug = rows.length > 1 ? suggest(rows, f.target) : [];
    return rows.map((r, i) => [r[0], r[1], i ? ((f.steps[i] && f.steps[i].tgt) || sug[i - 1]) : undefined]);
  };
  // The pinned funnel, for the Target cards on Summary and Leads. null when the site has no funnels.
  Proto.pinnedFunnel = d => { const list = sync(d); const f = list.find(x => x.pinned) || list[0]; return f ? { name: f.name, target: f.target, steps: stepsOf(d, f) } : null; };

  // Suggested step targets: this funnel's own step rates, scaled by one factor so they multiply to the overall target.
  function suggest(rows, target) {
    const rates = rows.slice(1).map((r, i) => Math.max(r[1] / (rows[i][1] || 1), 0.01));
    const k = Math.pow((target / 100) / rates.reduce((a, b) => a * b, 1), 1 / rates.length);
    return rates.map(r => Math.min(99, Math.max(1, Math.round(r * k * 100))));
  }

  const deviceRows = (T, label) => T.devices.map(([name, pct, delta]) => [name, pct, `About ${(T.deviceVisitors.find(x => x[0] === name) || [0, 0])[1].toLocaleString('en-US')} visitors`, [delta[0], `${delta[1]} vs the ${label} before`]]);


  const NONE = 'No visits recorded yet.';
  const list0 = a => Array.isArray(a) ? a : [];
  const any = (rows, i = 1) => list0(rows).some(r => r[i] > 0);

  Proto.register('traffic', {
    summary({ d, c }) {
      const T = d.traffic;
      if (!T) return wrap([c.card({ body: c.empty('No traffic data yet.') })]);
      const pf = list0(T.funnels).length ? Proto.pinnedFunnel(d) : null;
      const pages = list0(T.pages), byViews = pages.filter(r => r[1] > 0).sort((a, b) => b[1] - a[1]);
      const exitTop = pages.filter(r => r[7] > 0).sort((a, b) => b[7] - a[7])[0];
      const none = !T.visitors;
      const hl = none ? NONE
        : `<strong>${c.fmt(T.visitors)} ${T.visitors === 1 ? 'visitor' : 'visitors'}</strong> came in the last ${d.label}${T.dVisitors ? ', ' + vsPrev(T.dVisitors, d.label) : ''}.` +
          (T.engaged != null ? ` <strong>${T.engaged}%</strong> of visits were engaged.` : '') +
          (exitTop ? ` Most people leave from <strong>${c.esc(pageName(exitTop[0]))}</strong>, with ${plural(exitTop[7], 'exit')}.` : '');
      const tiles = [c.tile({ label: 'Visitors', icon: 'users', value: T.visitors || 0, delta: T.dVisitors, spark: T.byDay })];
      if (T.sessions != null) tiles.push(c.tile({ label: 'Sessions', icon: 'pulse', value: T.sessions, delta: T.dSessions, spark: T.sessionsByDay }));
      if (T.engaged != null) tiles.push(c.tile({ label: 'Engaged rate', icon: 'eye', value: T.engaged, unit: '%', delta: T.dEngaged }));
      if (T.avgTime != null) tiles.push(c.tile({ label: 'Average time', icon: 'clock', value: none ? '0s' : T.avgTime, delta: T.dAvgTime }));
      const chart = Array.isArray(T.byDay) ? c.card({ title: `Visitors ${c.byUnit(d.unit)}`, icon: 'users', right: d.label, body: none ? c.empty(NONE) : c.bars({ series: T.byDay, unit: d.unit, noun: 'visitor' }) }) : '';
      const fun = pf ? c.card({ title: 'Pinned funnel', icon: 'cursor', go: 'traffic/funnels', link: 'Funnels', body: `<div class="fname">${c.esc(pf.name)}</div>${none || !pf.steps[0][1] ? c.empty(NONE) : c.funnelShape(pf.steps)}` }) : '';
      const lists = [];
      if (T.sources) lists.push(c.card({ title: 'Top sources', icon: 'traffic', go: 'traffic/sources', link: 'Sources', body: any(T.sources) ? c.list(T.sources.slice().sort((a, b) => b[1] - a[1]).filter(s => s[1] > 0).slice(0, 4).map(s => [s[0], s[1], plural(s[2] || 0, 'lead')])) : c.empty(NONE) }));
      if (T.pages) lists.push(c.card({ title: 'Top pages', icon: 'eye', go: 'traffic/pages', link: 'Pages', body: byViews.length ? c.list(byViews.slice(0, 4).map(p => [p[0], p[1], `views, from ${plural(p[2] || 0, 'visitor')}`])) : c.empty(NONE) }));
      if (T.devices && T.deviceVisitors) lists.push(c.card({ title: 'Devices', icon: 'device', go: 'traffic/audience', link: 'Audience', body: none ? c.empty(NONE) : share(c, deviceRows(T, d.label)) }));
      return wrap([
        c.hl(hl),
        c.tiles(tiles),
        chart && fun ? c.row('21', chart, fun) : (chart || fun) ? c.row('1', chart || fun) : '',
        lists.length === 3 ? c.row('111', ...lists) : lists.length === 2 ? c.row('11', ...lists) : lists.length ? c.row('1', lists[0]) : ''
      ]);
    },

    pages: {
      sources({ d, c }) {
        const T = d.traffic || {};
        const channels = list0(T.channels);
        if (!any(channels)) return wrap([c.hl(NONE), c.card({ title: 'Where visitors came from', icon: 'traffic', right: d.label, body: c.empty(NONE) })]);
        const top = channels.slice().sort((a, b) => b[1] - a[1])[0];
        const best = channels.filter(r => r[1] > 0).sort((a, b) => rate(b[3], b[1]) - rate(a[3], a[1]))[0];
        const withEngaged = rows => ({
          cols: [{ label: 'Channel', strong: true }, { label: 'Visitors', num: true, bar: true }, { label: 'Engaged rate', num: true }, { label: 'Leads', num: true }, { label: 'Conversion rate', num: true }],
          rows: rows.map(([n, v, e, l]) => [n, v, pctCell(e), l, pctCell(rate(l, v))]), sort: 1
        });
        const plain = (label, rows) => ({
          cols: [{ label, strong: true }, { label: 'Visitors', num: true, bar: true }, { label: 'Leads', num: true }, { label: 'Conversion rate', num: true }],
          rows: rows.slice().sort((a, b) => b[1] - a[1]).map(([n, v, l]) => [n, v, l, pctCell(rate(l, v))]), sort: 1
        });
        const panes = [['channel', 'Channel', withEngaged(channels)]];
        [['source', 'Source', 'sources'], ['medium', 'Medium', 'mediums'], ['campaign', 'Campaign', 'campaigns'], ['referrer', 'Referrer', 'referrers']]
          .forEach(([val, label, key]) => { if (Array.isArray(T[key])) panes.push([val, label, plain(label, T[key])]); });
        const table = t => t.rows.length ? c.table(t) : c.empty(`No ${t.cols[0].label.toLowerCase()} data in this period.`);
        return wrap([
          c.hl(`<strong>${c.esc(top[0])}</strong> brought the most visitors, <strong>${c.fmt(top[1])}</strong>.` + (best ? ` <strong>${c.esc(best[0])}</strong> turned the largest share of its visitors into leads, <strong>${rate(best[3], best[1])}%</strong>.` : '')),
          c.card({ title: 'Where visitors came from', icon: 'traffic', right: d.label, body:
            (panes.length > 1 ? `<div class="segwrap">${c.seg('dim', panes.map(p => [p[0], p[1]]), 'channel')}</div>` : '') +
            panes.map(([val, , t]) => `<div data-pane="dim:${val}"${val === 'channel' ? '' : ' hidden'}>${table(t)}</div>`).join('') +
            `<p class="muted" style="margin-top:10px">Conversion rate is leads divided by visitors. Engaged rate is shown for channels only.</p>` }),
          c.note(`Channels follow Google's default channel groups, rebuilt here from the referring site and the UTM tags on each link. We add one more channel, <strong>AI answers</strong>, for visits that come from ChatGPT, Perplexity, Gemini and other AI assistants, so they do not get mixed in with ordinary referrals.`)
        ]);
      },

      pages({ d, c }) {
        const P = list0((d.traffic || {}).pages);
        if (!P.some(r => r[1] > 0)) return wrap([c.hl('No page views recorded yet.'), c.card({ title: 'Pages', icon: 'eye', right: d.label, body: c.empty('No page views recorded yet.') })]);
        const most = P.slice().sort((a, b) => b[1] - a[1])[0];
        const leads = P.slice().sort((a, b) => b[5] - a[5])[0];
        const leaky = P.filter(r => r[1] > 0).sort((a, b) => b[4] - a[4])[0];
        const time = t => ({ html: t, sort: secs(t) });
        const all = {
          cols: [{ label: 'Page', strong: true }, { label: 'Views', num: true, bar: true }, { label: 'Visitors', num: true }, { label: 'Average time', num: true }, { label: 'Exit rate', num: true }, { label: 'Leads', num: true }],
          rows: P.slice().sort((a, b) => b[1] - a[1]).map(r => [r[0], r[1], r[2], time(r[3]), pctCell(r[4]), r[5]]), sort: 1
        };
        const entry = {
          cols: [{ label: 'Page', strong: true }, { label: 'Entries', num: true, bar: true }, { label: 'Views', num: true }, { label: 'Average time', num: true }, { label: 'Exit rate', num: true }, { label: 'Leads', num: true }],
          rows: P.slice().sort((a, b) => b[6] - a[6]).map(r => [r[0], r[6], r[1], time(r[3]), pctCell(r[4]), r[5]]), sort: 1
        };
        const exit = {
          cols: [{ label: 'Page', strong: true }, { label: 'Exits', num: true, bar: true }, { label: 'Views', num: true }, { label: 'Exit rate', num: true }, { label: 'Average time', num: true }, { label: 'Leads', num: true }],
          rows: P.slice().sort((a, b) => b[7] - a[7]).map(r => [r[0], r[7], r[1], pctCell(r[4]), time(r[3]), r[5]]), sort: 1
        };
        return wrap([
          c.hl(`${most[0] === '/' ? 'The home page' : `<strong>${c.esc(most[0])}</strong>`} got the most views, <strong>${c.fmt(most[1])}</strong>.` +
            (leads && leads[5] > 0 ? ` <strong>${c.esc(leads[0])}</strong> brought the most leads, <strong>${c.fmt(leads[5])}</strong>.` : ' No page has brought a lead yet.') +
            (leaky ? ` <strong>${c.esc(leaky[0])}</strong> has the highest exit rate: <strong>${leaky[4]}%</strong> of visits to it end there.` : '')),
          c.card({ title: 'Pages', icon: 'eye', right: d.label, body:
            `<div class="segwrap">${c.seg('view', [['all', 'All pages'], ['entry', 'Entry pages'], ['exit', 'Exit pages']], 'all')}</div>` +
            `<div data-pane="view:all">${c.table(all)}</div><div data-pane="view:entry" hidden>${c.table(entry)}</div><div data-pane="view:exit" hidden>${c.table(exit)}</div>` +
            `<p class="muted" style="margin-top:10px">Entry pages are where a visit starts. Exit pages are where it ends. Exit rate is the share of visits to a page that end on it.</p>` })
        ]);
      },

      funnels({ d, c }) {
        if (!sync(d).length) return wrap([c.card({ title: 'Funnels', icon: 'cursor', body: c.empty('No funnels are set up yet.') })]);
        const F = store.list.map(f => ({ ...f, rows: stepsOf(d, f) }));
        if (!F.some(f => f.rows[0][1] > 0)) return wrap([c.hl(NONE), c.card({ title: 'Funnels', icon: 'cursor', body: c.empty('No visits recorded yet. Funnels fill in as visitors come in.') })]);
        const pinned = F.find(x => x.pinned) || F[0];
        const sel = F.find(x => x.id === store.selected) || pinned;
        const done = f => rate(f.rows[f.rows.length - 1][1], f.rows[0][1]);
        const w = worstStep({ steps: sel.rows }), rateSel = done(sel);
        const list = `<div class="flist">${F.map(f => {
          const r = done(f);
          return `<button class="fpick${f.id === sel.id ? ' on' : ''}" data-funnel-pick="${f.id}"><b title="${c.esc(f.name)}">${c.esc(f.name)}</b><span class="rate">${r}%</span><span class="meta">${f.rows.length} steps, target ${f.target}% ${r >= f.target ? c.pill('good', 'On target') : c.pill('warn', 'Under target')}${f.pinned ? c.pill('acc', 'Pinned') : ''}</span></button>`;
        }).join('')}</div>`;
        const pane = `<div class="fname">${c.esc(sel.name)}${sel.pinned ? c.pill('acc', 'Pinned to Target card') : ''}</div>${goal(c, { steps: sel.rows, target: sel.target })}${c.funnelShape(sel.rows)}
          <p class="muted fmeta">Counts visitors, every visitor, steps in order.</p>`;
        return wrap([
          c.hl(`<strong>${c.esc(sel.name)}</strong> finished at <strong>${rateSel}%</strong> against a ${sel.target}% target.` + (w ? ` The biggest drop is from <strong>${c.esc(w.from.toLowerCase())}</strong> to <strong>${c.esc(w.to.toLowerCase())}</strong>: ${w.r}% continued, target ${w.t}%.` : rateSel >= sel.target ? ' Every step is on target.' : ` No single step is under its own target, but the funnel as a whole is under its ${sel.target}% target.`)),
          c.card({ title: 'Funnels', icon: 'cursor', body: list.replace('class="flist"', 'class="flist h"') }),
          c.row('1',
            c.card({ title: 'Steps', icon: 'pulse', body: pane +
              c.muted(`<span style="display:block;margin-top:12px">Each step gets a suggested target from this site's own traffic.</span>`) })
          )
        ]);
      },

      audience({ d, c }) {
        const T = d.traffic || {};
        if (!T.visitors) return wrap([c.hl(NONE), c.card({ title: 'Audience', icon: 'users', right: d.label, body: c.empty(NONE) })]);
        const cards = [];
        const devices = Array.isArray(T.devices) && Array.isArray(T.deviceVisitors) ? T.devices : null;
        const nv = Array.isArray(T.newVsReturning) && T.newVsReturning.length ? T.newVsReturning : null;
        const countries = list0(T.countries);
        const known = countries.reduce((a, r) => a + r[1], 0), other = Math.max(0, T.visitors - known);
        const rows = countries.concat(other ? [['Other countries', other]] : []);
        const big = countries.filter(r => rate(r[1], T.visitors) >= 5);
        const lead = countries[0], phone = devices && devices[0];
        const count = pct => Math.round(T.visitors * pct / 100).toLocaleString('en-US');
        const hl = [];
        if (phone) hl.push(`<strong>${phone[1]}%</strong> of visitors were on a ${phone[0].toLowerCase()}.`);
        if (nv) hl.push(`<strong>${nv[0][1]}%</strong> were new to the site.`);
        if (lead && lead[1] > 0) hl.push(`Most came from ${/^United/.test(lead[0]) ? 'the ' : ''}<strong>${c.esc(lead[0])}</strong>, ${Math.round(rate(lead[1], T.visitors))}% of all visitors.`);
        const top = [];
        if (devices) top.push(c.card({ title: 'Devices', icon: 'device', right: d.label, body: share(c, deviceRows(T, d.label)) }));
        if (nv) top.push(c.card({ title: 'New vs returning', icon: 'users', right: d.label, body:
          `<div class="big2">${nv[0][1]}<small>% new</small></div><div class="split">${nv.map(r => `<i style="width:${r[1]}%"></i>`).join('')}</div>` +
          `<div class="splitkey">${nv.map(r => `<span><em></em>${c.esc(r[0])}, about ${count(r[1])}</span>`).join('')}</div>` }));
        const parts = [hl.length ? c.hl(hl.join(' ')) : ''];
        if (top.length === 2) parts.push(c.row('11', ...top)); else if (top.length) parts.push(c.row('1', top[0]));
        if (countries.length) parts.push(c.card({ title: 'Countries', icon: 'users', right: d.label, body:
          c.table({ cols: [{ label: 'Country', strong: true }, { label: 'Visitors', num: true, bar: true }, { label: 'Share', num: true }], rows: rows.map(r => [r[0], r[1], pctCell(rate(r[1], T.visitors))]), sort: 1 }) +
          c.muted(`<span style="display:block;margin-top:10px">${big.length >= 2 ? 'A map shows here because 2 or more countries each bring 5% or more of visitors.' : `A map shows here once 2 or more countries each bring 5% or more of visitors. Right now only ${(n => (/^United/.test(n) ? 'the ' : '') + c.esc(n))(big[0] ? big[0][0] : lead[0])} does.`}</span>`) }));
        if (Array.isArray(T.browsers) && T.browsers.length) parts.push(`<details class="more"><summary>More ${c.icon('chevR', '')}</summary>${c.row('11', c.card({ title: 'Browsers', icon: 'eye', right: d.label, body: share(c, T.browsers.map(([n, p]) => [n, p, `About ${count(p)} visitors`])) }))}</details>`);
        return wrap(parts);
      }
    },

    // Menu badge: saved funnels under their target, new and edited ones included (the same rule as the Funnels page).
    badges({ d }) {
      return { funnels: sync(d).filter(f => { const r = stepsOf(d, f); return r[0][1] > 0 && rate(r[r.length - 1][1], r[0][1]) < f.target; }).length };
    },

    hydrate(root) {
      root.querySelectorAll('[data-funnel-pick]').forEach(p => p.addEventListener('click', () => { store.selected = p.dataset.funnelPick; Proto.rerender(); }));
    }
  });
})();
