/* Traffic: summary, Sources, Pages, Funnels, Audience. All figures SAMPLE, read from ctx.d.traffic.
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
.pg-traffic .fpick b { font-size: 13.5px; font-weight: 600; }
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
@container (max-width: 720px) {
  .pg-traffic .flist { margin: 10px -6px 0; }
  .pg-traffic .fpick { padding: 10px 8px; border-radius: 8px; }
}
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
  // Saved funnels as definitions. The two SAMPLE funnels keep their figures from ctx.d until edited;
  // a new or edited funnel is counted from its definition with estimate() (SAMPLE, from the pages table).
  const EVENTS = [['lead_form_submitted', 'Sent the form'], ['lead_phone_clicked', 'Tapped the phone number'], ['lead_email_clicked', 'Tapped an email link'], ['cta_clicked', 'Clicked a quote button'], ['any_lead', 'Became a lead (any kind)']];
  const TRACK = [['utm_source', 'UTM source'], ['utm_medium', 'UTM medium'], ['utm_campaign', 'UTM campaign'], ['utm_term', 'UTM keyword'], ['channel', 'Channel'], ['device', 'Device'], ['landing', 'Landing page'], ['country', 'Country']];
  const store = Proto.funnelStore = Proto.funnelStore || {
    list: [
      { id: 'f0', sample: 0, name: 'Display to lead', target: 3, pinned: true, by: 'visitors', within: '7d', order: 'strict', from: 'all', campaign: '', track: ['utm_source', 'utm_campaign', 'channel'],
        steps: [{ kind: 'page', value: '*', match: 'is' }, { kind: 'page', value: '/displays', match: 'starts', tgt: 45 }, { kind: 'page', value: '/contact', match: 'is', tgt: 30 }, { kind: 'event', value: 'lead_form_submitted', tgt: 30 }] },
      { id: 'f1', sample: 1, name: 'Services to contact', target: 5, pinned: false, by: 'visitors', within: '7d', order: 'strict', from: 'all', campaign: '', track: ['channel'],
        steps: [{ kind: 'page', value: '/rentals', match: 'is' }, { kind: 'page', value: '/contact', match: 'is', tgt: 25 }, { kind: 'event', value: 'lead_form_submitted', tgt: 35 }] }
    ],
    selected: null
  };
  const stepName = st => st.kind === 'event' ? (EVENTS.find(e => e[0] === st.value) || [, st.value])[1]
    : st.value === '*' ? 'Visited the site' : `Viewed ${st.value}${st.match === 'starts' ? ' pages' : ''}`;
  function estimate(d, f) {
    const T = d.traffic, L = d.leads;
    const ev = { lead_form_submitted: L.forms, lead_phone_clicked: L.calls, lead_email_clicked: L.emails, cta_clicked: Math.round(L.total * 1.6), any_lead: L.total };
    const scope = { all: 1, organic: 0.5, paid: 0.26, direct: 0.16, ai: 0.04, social: 0.05 }[f.from] || 1;
    let prev = null;
    return f.steps.map((st, i) => {
      let raw = st.kind === 'event' ? ev[st.value] || 0 : st.value === '*' ? T.visitors : ((T.pages.find(r => r[0] === st.value) || [])[2] || Math.round(T.visitors * 0.05));
      raw = Math.round(raw * scope * (f.by === 'sessions' ? 1.25 : 1) * (f.order === 'any' ? 1.1 : 1));
      const count = prev === null ? raw : Math.min(raw, Math.round(prev * 0.85));
      prev = count;
      return [stepName(st), count, i ? st.tgt : undefined];
    });
  }
  const stepsOf = (d, f) => {
    if (f.sample !== undefined && !f.edited) {
      const src = d.traffic.funnels[f.sample];
      return src.steps.map((s, i) => [s[0], s[1], i ? (f.steps[i] && f.steps[i].tgt) : undefined]);
    }
    return estimate(d, f);
  };
  // The pinned funnel, for the Target cards on Summary and Leads.
  Proto.pinnedFunnel = d => { const f = store.list.find(x => x.pinned) || store.list[0]; return { name: f.name, target: f.target, steps: stepsOf(d, f) }; };

  // Suggested step targets: this funnel's own step rates, scaled by one factor so they multiply to the overall target.
  function suggest(rows, target) {
    const rates = rows.slice(1).map((r, i) => Math.max(r[1] / (rows[i][1] || 1), 0.01));
    const k = Math.pow((target / 100) / rates.reduce((a, b) => a * b, 1), 1 / rates.length);
    return rates.map(r => Math.min(99, Math.max(1, Math.round(r * k * 100))));
  }

  const deviceRows = (T, label) => T.devices.map(([name, pct, delta]) => [name, pct, `About ${Math.round(T.visitors * pct / 100).toLocaleString('en-US')} visitors`, [delta[0], `${delta[1]} vs the ${label} before`]]);


  const WITHIN = { '1h': '1 hour', '1d': '1 day', '7d': '7 days', '30d': '30 days' };
  const I = (p) => `<svg viewBox="0 0 24 24">${p}</svg>`;
  const UP = I('<path d="M6 15l6-6 6 6"/>'), DOWN = I('<path d="M6 9l6 6 6-6"/>'), X = I('<path d="M6 6l12 12M18 6L6 18"/>');

  function openEditor(ctx, existing, opener) {
    const { d, c } = ctx;
    const f = existing ? JSON.parse(JSON.stringify(existing)) : { id: 'n' + Date.now(), name: '', target: 3, pinned: false, by: 'visitors', within: '7d', order: 'strict', from: 'all', campaign: '', track: ['utm_source', 'utm_campaign', 'channel'],
      steps: [{ kind: 'page', value: '*', match: 'is' }, { kind: 'page', value: '/contact', match: 'is' }, { kind: 'event', value: 'lead_form_submitted' }] };
    const pages = [['*', 'Any page (visited the site)']].concat(d.traffic.pages.map(r => [r[0], r[0]]));
    const opt = (list, v) => list.map(([k, l]) => `<option value="${c.esc(k)}"${k === v ? ' selected' : ''}>${c.esc(l)}</option>`).join('');

    let body;
    const sheet = Proto.sheet({ opener, title: existing ? 'Edit funnel' : 'New funnel', saveLabel: existing ? 'Save changes' : 'Save funnel', onSave: ({ err }) => {
      sync();
      if (!f.name.trim()) { err('Give the funnel a name.'); body.querySelector('#fx-name').focus(); return false; }
      if (f.steps.length < 2) { err('A funnel needs at least 2 steps.'); return false; }
      f.name = f.name.trim(); f.edited = true;
      if (f.pinned) store.list.forEach(x => { x.pinned = false; });
      const at = store.list.findIndex(x => x.id === f.id);
      if (at >= 0) store.list[at] = f; else store.list.push(f);
      if (!store.list.some(x => x.pinned)) store.list[0].pinned = true;
      store.selected = f.id;
      return true;
    } });
    body = sheet.body;

    function draw() {
      const rows = estimate(d, f);
      const sug = rows.length > 1 ? suggest(rows, f.target) : [];
      rows.forEach((r, i) => { if (i) r[2] = f.steps[i].tgt || sug[i - 1]; });
      const stepRows = f.steps.map((st, i) => `<div class="fx-step" data-i="${i}">
          <span class="no">${i + 1}</span>
          <select class="kind" aria-label="Step ${i + 1} kind">${opt([['page', 'Page'], ['event', 'Event']], st.kind)}</select>
          <select class="val" aria-label="Step ${i + 1} ${st.kind}">${st.kind === 'page' ? opt(pages, st.value) : opt(EVENTS, st.value)}</select>
          ${st.kind === 'page' && st.value !== '*' ? `<select class="match" aria-label="Step ${i + 1} match">${opt([['is', 'This page'], ['starts', 'Starts with']], st.match)}</select>` : '<span></span>'}
          ${i ? `<label class="tg${st.tgt ? ' set' : ''}" title="${st.tgt ? 'Set by you' : 'Suggested from your traffic'}"><input type="number" min="1" max="100" step="1" value="${st.tgt || sug[i - 1]}" aria-label="Step ${i + 1} target, percent who continue">% ${st.tgt ? 'set' : 'sugg.'}</label>` : '<span class="first">Starts here</span>'}
          <span class="mv"><button class="mini" data-up ${i ? '' : 'disabled'} aria-label="Move step ${i + 1} up">${UP}</button><button class="mini" data-down ${i < f.steps.length - 1 ? '' : 'disabled'} aria-label="Move step ${i + 1} down">${DOWN}</button></span>
          <button class="mini" data-del ${f.steps.length > 2 ? '' : 'disabled'} aria-label="Remove step ${i + 1}">${X}</button>
        </div>`).join('');
      body.innerHTML = `
        <div class="fx-sec"><label class="fl" for="fx-name">Name</label><input id="fx-name" type="text" value="${c.esc(f.name)}" placeholder="For example, Rentals to quote" maxlength="60"></div>
        <div class="fx-sec"><h3>Steps</h3><p>2 to 6 steps, from the first page to the last action. Each later step's target is the share who continue from the step before. Suggested targets come from this site's own traffic and multiply to the overall target.</p>
          <div class="fx-steps">${stepRows}</div>
          <div style="margin-top:10px">${c.btn(f.steps.length < 6 ? 'Add step' : 'Six steps is the most', { icon: 'plus', kind: 'quiet', attrs: `data-add ${f.steps.length < 6 ? '' : 'disabled'}` })}</div></div>
        <div class="fx-sec grid2">
          <div><label class="fl" for="fx-target">Conversion target, first step to last</label><input id="fx-target" type="number" min="0.1" max="100" step="0.1" value="${f.target}"></div>
          <div><label class="fl" for="fx-within">Must finish within</label><select id="fx-within">${opt(Object.entries(WITHIN), f.within)}</select></div>
          <div><label class="fl">Count</label>${c.seg('fxby', [['visitors', 'Visitors'], ['sessions', 'Sessions']], f.by)}</div>
          <div><label class="fl">Step order</label>${c.seg('fxorder', [['strict', 'In order'], ['any', 'Any order']], f.order)}</div>
        </div>
        <div class="fx-sec"><h3>Who to count</h3><p>Leave on every visitor, or narrow the funnel to one channel or campaign.</p>
          <div class="grid2"><div><label class="fl" for="fx-from">Visitors from</label><select id="fx-from">${opt([['all', 'Every channel'], ['organic', 'Organic Search'], ['paid', 'Paid Search'], ['direct', 'Direct'], ['ai', 'AI answers'], ['social', 'Organic Social']], f.from)}</select></div>
          <div><label class="fl" for="fx-camp">UTM campaign contains</label><input id="fx-camp" type="text" value="${c.esc(f.campaign)}" placeholder="Optional, for example fall-rentals"></div></div></div>
        <div class="fx-sec"><h3>Also track</h3><p>Each one adds a breakdown under the funnel, so you can see which source, campaign or keyword finishes it.</p>
          <div class="chips">${TRACK.map(([k, l]) => `<button class="chip" data-track="${k}" aria-pressed="${f.track.includes(k)}">${l}</button>`).join('')}</div></div>
        <div class="fx-sec"><div class="switch"><span>Show on the Target card<small>Pins this funnel to Summary and Leads. Only one funnel can be pinned.</small></span><button class="tog" role="switch" data-pin aria-checked="${f.pinned}" aria-label="Show on the Target card"></button></div></div>
        ${existing ? `<div class="fx-sec"><button class="btn danger" data-role="team" data-delete>Delete this funnel</button></div>` : ''}
        <div class="fx-sec fx-prev"><div class="lab"><span>Preview</span><span class="r">Last ${d.label}, sample data</span></div>${c.funnelShape(rows)}</div>`;
      Proto.hydrate(body);
    }
    draw();

    const sync = () => {
      const name = body.querySelector('#fx-name'); if (name) f.name = name.value;
      const t = body.querySelector('#fx-target'); if (t) f.target = Math.max(0.1, Math.min(100, parseFloat(t.value) || f.target));
      f.within = body.querySelector('#fx-within').value; f.from = body.querySelector('#fx-from').value; f.campaign = body.querySelector('#fx-camp').value.trim();
    };
    body.addEventListener('input', e => { if (e.target.matches('#fx-name, #fx-camp')) sync(); });
    body.addEventListener('change', e => {
      if (e.target.matches('#fx-name, #fx-camp')) { sync(); return; } // text fields never redraw, so typing is never lost
      const id = e.target.id, row = e.target.closest('.fx-step'), ri = row ? row.dataset.i : null, cls = e.target.className;
      if (row) {
        const st = f.steps[+row.dataset.i];
        if (e.target.matches('.kind')) { st.kind = e.target.value; st.value = st.kind === 'page' ? '/contact' : 'lead_form_submitted'; st.match = 'is'; }
        if (e.target.matches('.val')) st.value = e.target.value;
        if (e.target.matches('.match')) st.match = e.target.value;
        if (e.target.matches('.tg input')) st.tgt = Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 0)) || undefined;
      }
      sync(); draw();
      const back = id ? body.querySelector('#' + id) : ri !== null ? body.querySelector(`.fx-step[data-i="${ri}"] .${cls.split(' ')[0]}`) : null;
      if (back) back.focus();
    });
    body.addEventListener('segchange', e => { e.stopPropagation(); if (e.detail.name === 'fxby') f.by = e.detail.value; if (e.detail.name === 'fxorder') f.order = e.detail.value; sync(); draw(); });
    body.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      const row = b.closest('.fx-step'), i = row ? +row.dataset.i : -1;
      if (b.matches('[data-up]')) [f.steps[i - 1], f.steps[i]] = [f.steps[i], f.steps[i - 1]];
      else if (b.matches('[data-down]')) [f.steps[i + 1], f.steps[i]] = [f.steps[i], f.steps[i + 1]];
      else if (b.matches('[data-del]')) f.steps.splice(i, 1);
      else if (b.matches('[data-add]')) f.steps.push({ kind: 'event', value: 'any_lead' });
      else if (b.matches('[data-track]')) { const k = b.dataset.track; f.track = f.track.includes(k) ? f.track.filter(x => x !== k) : f.track.concat(k); }
      else if (b.matches('[data-pin]')) f.pinned = !f.pinned;
      else if (b.matches('[data-delete]')) {
        if (store.list.length < 2) { sheet.host.querySelector('.err').textContent = 'Keep at least one funnel. Make a new one before deleting this one.'; return; }
        Proto.confirm({ opener: b, title: `Delete ${f.name}?`, confirmLabel: 'Delete funnel', text: 'It disappears from the dashboard. The visits it counted stay in your data, so a new funnel with the same steps shows the same numbers.',
          onConfirm: () => { store.list = store.list.filter(x => x.id !== f.id); if (!store.list.some(x => x.pinned)) store.list[0].pinned = true; store.selected = null; sheet.close(); } });
        return;
      }
      else return;
      f.steps.forEach((st, k) => { if (!k) delete st.tgt; });
      sync(); draw();
      const again = b.matches('[data-track]') ? body.querySelector(`[data-track="${b.dataset.track}"]`) : b.matches('[data-pin]') ? body.querySelector('[data-pin]') : null;
      if (again) again.focus();
    });

  }

  Proto.register('traffic', {
    summary({ d, c }) {
      const T = d.traffic, pf = Proto.pinnedFunnel(d), f = { name: pf.name, target: pf.target, steps: pf.steps, pinned: true };
      const exitTop = T.pages.slice().sort((a, b) => b[7] - a[7])[0];
      const byViews = T.pages.slice().sort((a, b) => b[1] - a[1]);
      return wrap([
        c.hl(`<strong>${c.fmt(T.visitors)} visitors</strong> came in the last ${d.label}, ${vsPrev(T.dVisitors, d.label)}. <strong>${T.engaged}%</strong> of visits were engaged. Most people leave from <strong>${pageName(exitTop[0])}</strong>, with ${plural(exitTop[7], 'exit')}.`),
        c.tiles([
          c.tile({ label: 'Visitors', icon: 'users', value: T.visitors, delta: T.dVisitors, spark: T.byDay }),
          c.tile({ label: 'Sessions', icon: 'pulse', value: T.sessions, delta: T.dSessions, spark: T.sessionsByDay }),
          c.tile({ label: 'Engaged rate', icon: 'eye', value: T.engaged, unit: '%', delta: T.dEngaged }),
          c.tile({ label: 'Average time', icon: 'clock', value: T.avgTime, delta: T.dAvgTime })
        ]),
        c.row('21',
          c.card({ title: 'Visitors by day', icon: 'users', right: d.label, body: c.bars({ series: T.byDay, unit: d.unit, noun: 'visitor' }) }),
          c.card({ title: 'Pinned funnel', icon: 'cursor', go: 'traffic/funnels', link: 'Funnels', body: `<div class="fname">${c.esc(f.name)}</div>${c.funnelShape(f.steps)}` })
        ),
        c.row('111',
          c.card({ title: 'Top sources', icon: 'traffic', go: 'traffic/sources', link: 'Sources', body: c.list(T.sources.slice(0, 4).map(s => [s[0], s[1], plural(s[2], 'lead')])) }),
          c.card({ title: 'Top pages', icon: 'eye', go: 'traffic/pages', link: 'Pages', body: c.list(byViews.slice(0, 4).map(p => [p[0], p[1], `views, from ${plural(p[2], 'visitor')}`])) }),
          c.card({ title: 'Devices', icon: 'device', go: 'traffic/audience', link: 'Audience', body: share(c, deviceRows(T, d.label)) })
        )
      ]);
    },

    pages: {
      sources({ d, c }) {
        const T = d.traffic;
        const top = T.channels.slice().sort((a, b) => b[1] - a[1])[0];
        const best = T.channels.filter(r => r[1] > 0).sort((a, b) => rate(b[3], b[1]) - rate(a[3], a[1]))[0];
        const withEngaged = rows => ({
          cols: [{ label: 'Channel', strong: true }, { label: 'Visitors', num: true, bar: true }, { label: 'Engaged rate', num: true }, { label: 'Leads', num: true }, { label: 'Conversion rate', num: true }],
          rows: rows.map(([n, v, e, l]) => [n, v, pctCell(e), l, pctCell(rate(l, v))]), sort: 1
        });
        const plain = (label, rows) => ({
          cols: [{ label, strong: true }, { label: 'Visitors', num: true, bar: true }, { label: 'Leads', num: true }, { label: 'Conversion rate', num: true }],
          rows: rows.slice().sort((a, b) => b[1] - a[1]).map(([n, v, l]) => [n, v, l, pctCell(rate(l, v))]), sort: 1
        });
        const panes = [
          ['channel', 'Channel', withEngaged(T.channels)],
          ['source', 'Source', plain('Source', T.sources)],
          ['medium', 'Medium', plain('Medium', T.mediums)],
          ['campaign', 'Campaign', plain('Campaign', T.campaigns)],
          ['referrer', 'Referrer', plain('Referrer', T.referrers)]
        ];
        return wrap([
          c.hl(`<strong>${c.esc(top[0])}</strong> brought the most visitors, <strong>${c.fmt(top[1])}</strong>. <strong>${c.esc(best[0])}</strong> turned the largest share of its visitors into leads, <strong>${rate(best[3], best[1])}%</strong>.`),
          c.card({ title: 'Where visitors came from', icon: 'traffic', right: d.label, body:
            `<div class="segwrap">${c.seg('dim', panes.map(p => [p[0], p[1]]), 'channel')}</div>` +
            panes.map(([val, , t]) => `<div data-pane="dim:${val}"${val === 'channel' ? '' : ' hidden'}>${c.table(t)}</div>`).join('') +
            `<p class="muted" style="margin-top:10px">Conversion rate is leads divided by visitors. Engaged rate is shown for channels only.</p>` }),
          c.note(`Channels follow Google's default channel groups, rebuilt here from the referring site and the UTM tags on each link. We add one more channel, <strong>AI answers</strong>, for visits that come from ChatGPT, Perplexity, Gemini and other AI assistants, so they do not get mixed in with ordinary referrals.`)
        ]);
      },

      pages({ d, c }) {
        const T = d.traffic, P = T.pages;
        const most = P.slice().sort((a, b) => b[1] - a[1])[0];
        const leads = P.slice().sort((a, b) => b[5] - a[5])[0];
        const leaky = P.slice().sort((a, b) => b[4] - a[4])[0];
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
          c.hl(`${most[0] === '/' ? 'The home page' : `<strong>${c.esc(most[0])}</strong>`} got the most views, <strong>${c.fmt(most[1])}</strong>. <strong>${c.esc(leads[0])}</strong> brought the most leads, <strong>${c.fmt(leads[5])}</strong>. <strong>${c.esc(leaky[0])}</strong> has the highest exit rate: <strong>${leaky[4]}%</strong> of visits to it end there.`),
          c.card({ title: 'Pages', icon: 'eye', right: d.label, body:
            `<div class="segwrap">${c.seg('view', [['all', 'All pages'], ['entry', 'Entry pages'], ['exit', 'Exit pages']], 'all')}</div>` +
            `<div data-pane="view:all">${c.table(all)}</div><div data-pane="view:entry" hidden>${c.table(entry)}</div><div data-pane="view:exit" hidden>${c.table(exit)}</div>` +
            `<p class="muted" style="margin-top:10px">Entry pages are where a visit starts. Exit pages are where it ends. Exit rate is the share of visits to a page that end on it.</p>` })
        ]);
      },

      funnels({ d, c }) {
        const F = store.list.map(f => ({ ...f, rows: stepsOf(d, f) }));
        const pinned = F.find(x => x.pinned) || F[0];
        const sel = F.find(x => x.id === store.selected) || pinned;
        const done = f => rate(f.rows[f.rows.length - 1][1], f.rows[0][1]);
        const w = worstStep({ steps: sel.rows });
        const list = `<div class="flist">${F.map(f => {
          const r = done(f);
          return `<button class="fpick${f.id === sel.id ? ' on' : ''}" data-funnel-pick="${f.id}"><b>${c.esc(f.name)}</b><span class="rate">${r}%</span><span class="meta">${f.rows.length} steps, target ${f.target}% ${r >= f.target ? c.pill('good', 'On target') : c.pill('warn', 'Under target')}${f.pinned ? c.pill('acc', 'Pinned') : ''}</span></button>`;
        }).join('')}</div>`;
        const tracked = sel.track.length ? `Broken down by ${sel.track.map(t => (TRACK.find(x => x[0] === t) || [, t])[1]).join(', ')}.` : '';
        const scope = { all: 'every visitor', organic: 'Organic Search visitors', paid: 'Paid Search visitors', direct: 'Direct visitors', ai: 'visitors from AI answers', social: 'social visitors' }[sel.from];
        const pane = `<div class="fname">${c.esc(sel.name)}${sel.pinned ? c.pill('acc', 'Pinned to Target card') : ''}</div>${goal(c, { steps: sel.rows, target: sel.target })}${c.funnelShape(sel.rows)}
          <p class="muted fmeta">Counts ${sel.by}, ${scope}${sel.campaign ? ` in campaigns containing "${c.esc(sel.campaign)}"` : ''}, steps ${sel.order === 'strict' ? 'in order' : 'in any order'} within ${WITHIN[sel.within]}. ${tracked}</p>`;
        return wrap([
          c.hl(`<strong>${c.esc(sel.name)}</strong> finished at <strong>${done(sel)}%</strong> against a ${sel.target}% target.` + (w ? ` The biggest drop is from <strong>${c.esc(w.from.toLowerCase())}</strong> to <strong>${c.esc(w.to.toLowerCase())}</strong>: ${w.r}% continued, target ${w.t}%.` : ' Every step is on target.')),
          c.card({ title: 'Saved funnels', icon: 'cursor', right: c.btn('New funnel', { team: true, icon: 'plus', kind: 'quiet', attrs: 'data-fx="new"' }), body: list.replace('class="flist"', 'class="flist h"') }),
          c.row('1',
            c.card({ title: 'Steps', icon: 'pulse', right: c.btn('Edit', { team: true, kind: 'quiet', attrs: `data-fx="edit" data-fid="${sel.id}"` }), body: pane +
              c.muted(`<span style="display:block;margin-top:12px">Each step gets a suggested target from this site's own traffic. Your 4th Street team can change any step target when editing a funnel.</span>`) })
          )
        ]);
      },

      audience({ d, c }) {
        const T = d.traffic;
        const known = T.countries.reduce((a, r) => a + r[1], 0), other = Math.max(0, T.visitors - known);
        const countries = T.countries.concat(other ? [['Other countries', other]] : []);
        const big = T.countries.filter(r => rate(r[1], T.visitors) >= 5);
        const lead = T.countries[0], phone = T.devices[0];
        const nv = T.newVsReturning;
        const count = pct => Math.round(T.visitors * pct / 100).toLocaleString('en-US');
        return wrap([
          c.hl(`<strong>${phone[1]}%</strong> of visitors were on a ${phone[0].toLowerCase()}. <strong>${nv[0][1]}%</strong> were new to the site. Most came from ${/^United/.test(lead[0]) ? 'the ' : ''}<strong>${c.esc(lead[0])}</strong>, ${Math.round(rate(lead[1], T.visitors))}% of all visitors.`),
          c.row('11',
            c.card({ title: 'Devices', icon: 'device', right: d.label, body: share(c, deviceRows(T, d.label)) }),
            c.card({ title: 'New vs returning', icon: 'users', right: d.label, body:
              `<div class="big2">${nv[0][1]}<small>% new</small></div><div class="split">${nv.map(r => `<i style="width:${r[1]}%"></i>`).join('')}</div>` +
              `<div class="splitkey">${nv.map(r => `<span><em></em>${c.esc(r[0])}, about ${count(r[1])}</span>`).join('')}</div>` })
          ),
          c.card({ title: 'Countries', icon: 'users', right: d.label, body:
            c.table({ cols: [{ label: 'Country', strong: true }, { label: 'Visitors', num: true, bar: true }, { label: 'Share', num: true }], rows: countries.map(r => [r[0], r[1], pctCell(rate(r[1], T.visitors))]), sort: 1 }) +
            c.muted(`<span style="display:block;margin-top:10px">${big.length >= 2 ? 'A map shows here because 2 or more countries each bring 5% or more of visitors.' : `A map shows here once 2 or more countries each bring 5% or more of visitors. Right now only ${(n => (/^United/.test(n) ? 'the ' : '') + c.esc(n))(big[0] ? big[0][0] : lead[0])} does.`}</span>`) }),
          `<details class="more"><summary>More ${c.icon('chevR', '')}</summary>${c.row('11', c.card({ title: 'Browsers', icon: 'eye', right: d.label, body: share(c, T.browsers.map(([n, p]) => [n, p, `About ${count(p)} visitors`])) }))}</details>`
        ]);
      }
    },

    hydrate(root, ctx) {
      root.querySelectorAll('[data-funnel-pick]').forEach(p => p.addEventListener('click', () => { store.selected = p.dataset.funnelPick; Proto.rerender(); }));
      root.querySelectorAll('[data-fx]').forEach(b => b.addEventListener('click', e => {
        e.stopPropagation();
        const f = b.dataset.fx === 'edit' ? store.list.find(x => x.id === b.dataset.fid) : null;
        openEditor(ctx, f, b);
      }));
    }
  });
})();
