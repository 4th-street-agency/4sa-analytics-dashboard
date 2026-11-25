/* Traffic: summary, Sources, Pages, Funnels, Audience, read from ctx.d.traffic. A card whose field is missing is left out.
   Local helpers (candidates for proto-components.js): share() for percent bars with a delta,
   goal() for a funnel completion bullet that does not say "lead", wrap() for the scoped page wrapper. */
(function () {
  const STYLE = `<style>
.pg-traffic { display: flex; flex-direction: column; gap: 12px; }
.pg-traffic .segwrap { overflow-x: auto; scrollbar-width: none; margin: 12px 0 2px; }
.pg-traffic .segwrap::-webkit-scrollbar { display: none; }
.pg-traffic .fname { font-size: 13px; font-weight: 600; color: var(--ink); margin-top: 8px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.pg-traffic .goal .big2 small { margin-left: 1px; }
.pg-traffic .goal { margin-top: 14px; }
.pg-traffic .goal-top { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
.pg-traffic .goal-top .big2 { margin-top: 0; line-height: 1; }
.pg-traffic .goal .bullet { margin: 12px 0 16px; }
.pg-traffic .fmeta { margin-top: 14px; }
.pg-traffic .flist.h { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); align-items: stretch; }
.pg-traffic .flist { display: flex; flex-direction: column; gap: 4px; margin: 10px -10px 0; }
.pg-traffic .fpick { display: grid; grid-template-columns: 1fr auto; gap: 4px 10px; align-items: center; width: 100%; text-align: left; border: 0; background: transparent; font: inherit; color: var(--ink); padding: 10px; border-radius: 10px; cursor: pointer; transition: background-color .15s, transform .1s; }
.pg-traffic .fpick:hover { background: color-mix(in oklch, var(--ink) 5%, transparent); }
.pg-traffic .fpick:active { transform: scale(.985); }
.pg-traffic .fpick.on { background: var(--raised); }
.pg-traffic .fpick b { font-size: 13.5px; font-weight: 600; min-width: 0; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.pg-traffic .fpick { grid-template-columns: minmax(0, 1fr) auto; }
.pg-traffic .fpick .meta { grid-column: 1 / -1; display: flex; gap: 4px 6px; align-items: center; flex-wrap: wrap; font-variant-numeric: tabular-nums; color: var(--ink-3); font-size: 12px; }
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
.pg-traffic .fitem { display: flex; flex-direction: column; border-radius: 10px; transition: background-color .15s; }
.pg-traffic .fitem.on { background: var(--raised); }
.pg-traffic .fitem .fpick.on { background: transparent; }
.pg-traffic .fitem > .fpick:not(button) { cursor: default; }
.pg-traffic .fitem > .fpick:not(button):hover { background: transparent; }
.pg-traffic .fact { display: flex; gap: 8px; padding: 4px 4px 6px; margin-top: auto; }
.pg-traffic .fpick:focus-visible, .pg-traffic .fact .btn:focus-visible, .pg-traffic details.more > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.pg-traffic .sub-note { margin-top: 12px; }
@media (prefers-reduced-motion: reduce) { .pg-traffic .fpick, .pg-traffic details.more > summary svg { transition: none; } .pg-traffic .fpick:active { transform: none; } }
.pg-traffic .fact .btn { padding: 4px 10px; font-size: 12.5px; min-height: 28px; }
@container (max-width: 720px) { .pg-traffic .fact .btn { min-height: 36px; padding: 6px 12px; } }
.pg-traffic .lab .r .btn { font-size: 12.5px; padding: 4px 9px; color: var(--ink-2); }
.pg-traffic .fempty { display: flex; flex-direction: column; align-items: center; gap: 10px; padding-bottom: 8px; }
.pg-traffic .fempty .empty { padding-bottom: 0; }
/* Funnel editor (the shared sheet, outside .pg-traffic) */
.fx .fe-top { display: grid; grid-template-columns: minmax(0, 1fr) 150px; gap: 12px 16px; align-items: start; }
.fx .fe-pct { position: relative; }
.fx .fe-pct input { padding-right: 28px; text-align: right; }
.fx .fe-pct > span { position: absolute; right: 11px; top: 50%; transform: translateY(-50%); color: var(--ink-3); font-size: 13px; pointer-events: none; }
.fx .fe-help { font-size: 12.5px; color: var(--ink-3); margin-top: 6px; line-height: 1.4; }
.fx .fe-cols, .fx .fe-step { display: grid; grid-template-columns: 26px 158px minmax(0, 1fr) 82px 92px; gap: 8px; align-items: center; }
.fx .fe-cols { font-size: 11.5px; font-weight: 600; color: var(--ink-3); padding: 0 8px 6px; }
.fx .fe-cols span:first-child { grid-column: 2; }
.fx .fe-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.fx .fe-step { padding: 8px; border-radius: 14px; background: var(--raised); }
.fx .fe-no { width: 24px; height: 24px; border-radius: 12px; display: grid; place-items: center; font-size: 12px; font-weight: 650; background: var(--card); color: var(--ink-2); font-variant-numeric: tabular-nums; }
.fx .fe-val { display: grid; grid-template-columns: minmax(0, 1fr) 118px; gap: 8px; min-width: 0; }
.fx .fe-val.one { grid-template-columns: minmax(0, 1fr); }
.fx .fe-step select, .fx .fe-step input[type=text], .fx .fe-step input[type=number] { padding: 0 10px; }
.fx .fe-step .fe-pct input { padding-right: 24px; }
.fx .fe-first { font-size: 12.5px; color: var(--ink-3); padding-left: 2px; }
.fx .fe-combo { position: relative; min-width: 0; }
.fx .fe-combo input { width: 100%; }
.fx .fe-pop.up { top: auto; bottom: calc(100% + 4px); }
@container (max-width: 480px) { .fx .fe-val { grid-template-columns: minmax(0, 1fr); } .fx .fe-pop { width: 100% !important; } }
.fx .fe-pop { position: absolute; z-index: 5; left: 0; top: calc(100% + 4px); width: max(100%, 320px); background: var(--card); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow-lift); padding: 4px; }
.fx .fe-list { list-style: none; margin: 0; padding: 0; max-height: 248px; overflow: auto; overscroll-behavior: contain; }
.fx .fe-list li { display: flex; gap: 10px; align-items: baseline; padding: 7px 10px; border-radius: 8px; font-size: 13px; cursor: pointer; overflow-wrap: anywhere; }
.fx .fe-list li:hover, .fx .fe-list li[aria-selected=true] { background: var(--raised); }
.fx .fe-list li.sec { font-weight: 600; }
.fx .fe-list li .n { margin-left: auto; flex: none; color: var(--ink-3); font-size: 12px; font-weight: 500; }
.fx .fe-lnote { font-size: 12px; color: var(--ink-3); padding: 6px 10px 4px; }
.fx .fe-lnote:empty { display: none; }
.fx .fe-tgl { display: none; font-size: 12px; color: var(--ink-3); }
.fx .fe-act { display: flex; gap: 2px; justify-content: flex-end; }
.fx .fe-add { align-self: flex-start; margin-top: 10px; }
.fx .fe-add:disabled { opacity: .5; cursor: default; }
.fx .fe-del { color: var(--bad); }
@container (max-width: 720px) {
  .fx .fe-top { grid-template-columns: 1fr; }
  .fx .fe-cols { display: none; }
  .fx .fe-step { grid-template-columns: 26px minmax(0, 1fr); }
  .fx .fe-step > :not(.fe-no) { grid-column: 2; }
  .fx .fe-val { grid-template-columns: minmax(0, 1fr); }
  .fx .fe-tg { display: flex; align-items: center; gap: 8px; }
  .fx .fe-tg .fe-pct { width: 96px; }
  .fx .fe-tgl { display: inline; }
  .fx .fe-act { justify-content: flex-start; }
  .fx .fe-step:first-child .fe-tg { display: none; }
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
    return `<div class="goal"><div class="goal-top"><div class="big2">${r}<small>%</small></div>${r >= t ? c.pill('good', '\u2713 On target') : c.pill('warn', `\u25BC Under ${t}% target`)}</div><div class="muted">finished all ${f.steps.length} steps. Target ${t}%.</div><div class="bullet"><b style="width:${Math.min(r / scale * 100, 100).toFixed(1)}%"></b><em style="left:${Math.min(t / scale * 100, 100).toFixed(1)}%"></em></div></div>`;
  }
  // The pinned funnel card on Traffic: its name and whether it is on target, then the half funnel.
  function pinnedBody(c, f) {
    const r = rate(f.steps[f.steps.length - 1][1], f.steps[0][1]);
    return `<div class="tg-top"><p class="tg-name">${c.esc(f.name)}</p>${r >= f.target ? c.pill('good', '✓ On target') : c.pill('warn', `▼ Under ${f.target}% target`)}</div>${c.halfFunnel(f.steps, { h: 170, big: true })}`;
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
  // Funnels come from the data (traffic.funnels): the seeded default plus any the team saved. Each carries its id and,
  // from the live server, stepDefs (the saved definition), which the editor below needs.
  const store = Proto.funnelStore = { list: [], selected: null };
  function sync(d) {
    const all = (d.traffic && Array.isArray(d.traffic.funnels)) ? d.traffic.funnels : [];
    store.list = all.map((f, i) => ({
      id: f.id != null ? String(f.id) : 'f' + i, saved: f.id != null, index: i, name: f.name, target: f.target, pinned: !!f.pinned,
      defs: Array.isArray(f.stepDefs) ? f.stepDefs : null, steps: f.steps.map((st, j) => ({ tgt: j ? st[2] : undefined }))
    }));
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
  Proto.pinnedFunnel = d => { const list = sync(d); const f = list.find(x => x.pinned) || list[0]; return f ? { id: f.id, name: f.name, target: f.target, steps: stepsOf(d, f) } : null; };

  // Suggested step targets: this funnel's own step rates, scaled by one factor so they multiply to the overall target.
  function suggest(rows, target) {
    const rates = rows.slice(1).map((r, i) => Math.max(r[1] / (rows[i][1] || 1), 0.01));
    const k = Math.pow((target / 100) / rates.reduce((a, b) => a * b, 1), 1 / rates.length);
    return rates.map(r => Math.min(99, Math.max(1, Math.round(r * k * 100))));
  }

  // ---------- Funnel editor: New funnel, Edit and Delete ----------
  // Shown only to people the server allows (canEditFunnels on /admin/api/me; the rule lives in core/server/permissions.ts).
  // Today that is everyone signed in. If /me says no, the page shows funnels read only. The server checks every write.
  const canEdit = ctx => {
    const m = ctx && ctx.me;
    if (m && typeof m.canEditFunnels === 'boolean') return m.canEditFunnels;
    const n = Proto.meNow && Proto.meNow(); // the shell's ctx.me carries only email and people, so read the last /me answer
    return !!(n && n.canEditFunnels);
  };
  const EVENTS = [['lead_form_submitted', 'Sent the form'], ['lead_phone_clicked', 'Tapped the phone number'], ['lead_email_clicked', 'Tapped an email link'], ['any_lead', 'Became a lead (any kind)']];
  const MIN_STEPS = 2, MAX_STEPS = 6, NAME_MAX = 80;
  const ICON = { up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>', remove: '<path d="M6 6l12 12M18 6L6 18"/>' };
  let feSeq = 0;

  // Editor rows are { kind: 'any' | 'page' | 'event', value, match, tgt }. 'any' is the saved page step "*" (any page).
  const fromDef = s => s.kind === 'event' ? { kind: 'event', value: s.value, tgt: s.tgt }
    : s.value === '*' ? { kind: 'any', tgt: s.tgt } : { kind: 'page', value: s.value, match: s.match === 'starts' ? 'starts' : 'is', tgt: s.tgt };
  const toDef = (s, i) => {
    const o = s.kind === 'event' ? { kind: 'event', value: s.value } : s.kind === 'any' ? { kind: 'page', value: '*' } : { kind: 'page', value: String(s.value || '').trim(), match: s.match === 'starts' ? 'starts' : 'is' };
    if (i && s.tgt !== '' && s.tgt != null) o.tgt = Number(s.tgt);
    return o;
  };
  const sameStep = (a, b) => a.kind === b.kind && String(a.value || '').trim() === String(b.value || '').trim() && (a.kind !== 'page' || a.match === b.match);

  // Suggested step targets need this funnel's counted steps, so they show while the steps match what is saved.
  // A new funnel, or one whose steps changed, gets its suggestions from the traffic once it is saved.
  function suggestionsFor(d, f, rows, target) {
    if (!f || !f.defs || !d || !d.traffic || !Array.isArray(d.traffic.funnels)) return null;
    const saved = f.defs.map(fromDef), counted = d.traffic.funnels[f.index] && d.traffic.funnels[f.index].steps;
    if (saved.length !== rows.length || !saved.every((s, i) => sameStep(s, rows[i]))) return null;
    if (!counted || counted.length !== rows.length || !(counted[0][1] > 0)) return null;
    return suggest(counted.map(s => [s[0], s[1]]), target > 0 && target <= 100 ? target : f.target);
  }

  function stepHtml(c, uid, steps, i, sug) {
    const st = steps[i], id = `fe${uid}-s${i}`, no = i + 1, last = steps.length - 1;
    const opt = (v, l, cur) => `<option value="${c.esc(v)}"${v === cur ? ' selected' : ''}>${c.esc(l)}</option>`;
    const kinds = (i === 0 ? [['any', 'Visited any page']] : []).concat([['page', 'Viewed a page'], ['event', 'Became a lead']]);
    const kind = `<div class="fe-kind"><label class="sr-only" for="${id}-kind">Step ${no} type</label><select id="${id}-kind" data-f="kind">${kinds.map(([v, l]) => opt(v, l, st.kind)).join('')}</select></div>`;
    const val = st.kind === 'page'
      ? `<div class="fe-val"><div class="fe-combo"><label class="sr-only" for="${id}-value">Step ${no} page path</label><input id="${id}-value" data-f="value" type="text" value="${c.esc(st.value || '')}" placeholder="Pick or type a page" maxlength="300" spellcheck="false" autocapitalize="off" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"><div class="fe-pop" hidden><ul class="fe-list" id="${id}-list" role="listbox" aria-label="Pages on this site"></ul><p class="fe-lnote"></p></div></div><label class="sr-only" for="${id}-match">Step ${no} match</label><select id="${id}-match" data-f="match">${opt('is', 'Is exactly', st.match)}${opt('starts', 'Starts with', st.match)}</select></div>`
      : st.kind === 'event'
        ? `<div class="fe-val one"><label class="sr-only" for="${id}-value">Step ${no} lead event</label><select id="${id}-value" data-f="value">${EVENTS.map(([v, l]) => opt(v, l, st.value)).join('')}</select></div>`
        : `<div class="fe-val one"><span class="fe-first">Every visitor starts here</span></div>`;
    const tg = i === 0 ? `<div class="fe-tg"><span class="fe-first">Start</span></div>`
      : `<div class="fe-tg"><span class="fe-tgl" aria-hidden="true">Step target</span><div class="fe-pct"><label class="sr-only" for="${id}-tgt">Step ${no} target, percent who go on from step ${i}</label><input id="${id}-tgt" data-f="tgt" type="number" inputmode="numeric" min="1" max="100" step="1" value="${st.tgt != null && st.tgt !== '' ? c.esc(String(st.tgt)) : ''}" placeholder="${sug && sug[i - 1] ? sug[i - 1] : 'Auto'}" aria-describedby="fe${uid}-tghelp"><span aria-hidden="true">%</span></div></div>`;
    // "Any page" only makes sense first, so it does not move, and nothing moves above it.
    const upOff = i === 0 || (i === 1 && steps[0].kind === 'any'), downOff = i === last || st.kind === 'any';
    const btn = (act, label, off) => `<button type="button" class="mini" data-act="${act}" data-i="${i}" id="${id}-${act}" aria-label="${label}"${off ? ' disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICON[act]}</svg></button>`;
    return `<li class="fe-step" data-i="${i}"><span class="fe-no" aria-hidden="true">${no}</span>${kind}${val}${tg}<div class="fe-act">${btn('up', `Move step ${no} up`, upOff)}${btn('down', `Move step ${no} down`, downOff)}${btn('remove', `Remove step ${no}`, steps.length <= MIN_STEPS)}</div></li>`;
  }

  // The same rules as core/server/funnels.ts, so most mistakes are caught before a round trip.
  function checkEditor(name, targetEl, steps, tgtEls) {
    if (!name) return { message: 'Give the funnel a name.', field: 'name' };
    if (name.length > NAME_MAX) return { message: `Keep the name to ${NAME_MAX} characters or fewer.`, field: 'name' };
    const t = Math.round(Number(targetEl.value) * 10) / 10;
    if (targetEl.validity.badInput || targetEl.value === '' || !isFinite(t)) return { message: 'Set an overall target, as a percent.', field: 'target' };
    if (!(t > 0 && t <= 100)) return { message: 'The overall target must be above 0% and at most 100%.', field: 'target' };
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i], n = i + 1, v = String(s.value || '').trim();
      if (s.kind === 'page') {
        if (!v) return { message: `Step ${n}: enter a page path, for example /contact.`, field: `steps.${i}.value` };
        if (!v.startsWith('/')) return { message: `Step ${n}: a page path starts with /, for example /contact.`, field: `steps.${i}.value` };
        if (/[\s?#]/.test(v)) return { message: `Step ${n}: use the path only, with no spaces, ? or #.`, field: `steps.${i}.value` };
      }
      const te = tgtEls[i];
      if (i && te && (te.validity.badInput || (te.value !== '' && !(Number.isInteger(+te.value) && +te.value >= 1 && +te.value <= 100)))) {
        return { message: `Step ${n}: the step target is a whole percent from 1 to 100, or blank for the suggested one.`, field: `steps.${i}.tgt` };
      }
      if (i && sameStep(steps[i - 1], s)) return { message: `Step ${n} is the same as step ${i}. Change it or remove it.`, field: `steps.${i}.value` };
    }
    return null;
  }

  // After a save or delete: fetch the period again, draw the page, and put focus where the person expects it.
  async function refresh(focusSel) {
    const st = Proto.state || {};
    try { Proto.dropCache(); await Proto.load(st.p, st.range, { force: true }); }
    catch (err) { window.dispatchEvent(new HashChangeEvent('hashchange')); return; } // the shell's own loading, error and sign-in paths
    Proto.rerender();
    const el = focusSel && [...document.querySelectorAll(focusSel)].find(x => x.getClientRects().length);
    if (el) el.focus();
  }

  function openEditor(opener, d, f) {
    const c = Proto.c, uid = ++feSeq, isNew = !f;
    const state = { steps: f && f.defs ? f.defs.map(fromDef) : [{ kind: 'any' }, { kind: 'page', value: '', match: 'is', tgt: '' }] };
    let saving = false;
    const s = Proto.sheet({ opener, title: isNew ? 'New funnel' : 'Edit funnel', saveLabel: isNew ? 'Create funnel' : 'Save changes', rerender: false, onSave: ({ err }) => {
      if (saving) return false;
      const name = nameEl.value.trim().replace(/\s+/g, ' ');
      const problem = checkEditor(name, targetEl, state.steps, state.steps.map((_, i) => body.querySelector(`#fe${uid}-s${i}-tgt`)));
      if (problem) { err(problem.message, fieldEl(problem.field)); return false; }
      const payload = { name, target: Math.round(Number(targetEl.value) * 10) / 10, steps: state.steps.map(toDef) };
      saving = true; busy(true);
      Proto.saveFunnel(payload, isNew ? null : f.id).then(r => {
        saving = false; busy(false);
        if (!r.ok) { err(r.message || 'Could not save. Try again.', fieldEl(r.field)); return; }
        const id = r.funnel && r.funnel.id ? String(r.funnel.id) : (f && f.id);
        if (id) store.selected = id;
        s.close();
        refresh(id ? `[data-funnel-pick="${CSS.escape(id)}"], [data-funnel-edit="${CSS.escape(id)}"]` : '[data-funnel-new]');
      });
      return false;
    } });
    const body = s.body, save = s.host.querySelector('[data-save]'), saveText = save.textContent;
    const busy = on => { save.textContent = on ? 'Saving' : saveText; if (on) save.setAttribute('aria-disabled', 'true'); else save.removeAttribute('aria-disabled'); live.textContent = on ? 'Saving the funnel.' : ''; };
    body.innerHTML = `<div><div class="fe-top">
        <div><label class="fl" for="fe${uid}-name">Name</label><input id="fe${uid}-name" type="text" maxlength="${NAME_MAX}" autocomplete="off" value="${f ? c.esc(f.name) : ''}" placeholder="Visit to form"></div>
        <div><label class="fl" for="fe${uid}-target">Overall target</label><div class="fe-pct"><input id="fe${uid}-target" type="number" inputmode="decimal" min="0.1" max="100" step="0.1" value="${f ? c.esc(String(f.target)) : ''}" aria-describedby="fe${uid}-thelp"><span aria-hidden="true">%</span></div></div>
      </div>
      <p class="fe-help" id="fe${uid}-thelp">The overall target is the share of visitors at step 1 who finish every step.</p></div>
      <div class="fx-sec"><h3 id="fe${uid}-sh">Steps</h3><p>2 to 6 steps, in order. A visitor counts at a step once they have done every step before it, in the period on screen.</p>
        <div class="fe-cols" aria-hidden="true"><span>Type</span><span>Page or lead event</span><span>Target</span></div>
        <ol class="fe-steps" aria-labelledby="fe${uid}-sh"></ol>
        <button type="button" class="btn quiet fe-add" data-act="add" id="fe${uid}-add">${c.icon('plus', '')}Add step</button>
        <p class="fe-help" id="fe${uid}-tghelp"></p></div>
      <p class="sr-only" aria-live="polite" id="fe${uid}-live"></p>`;
    const nameEl = body.querySelector(`#fe${uid}-name`), targetEl = body.querySelector(`#fe${uid}-target`), list = body.querySelector('.fe-steps');
    const addBtn = body.querySelector(`#fe${uid}-add`), help = body.querySelector(`#fe${uid}-tghelp`), live = body.querySelector(`#fe${uid}-live`);
    const say = t => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = t; }); };
    const fieldEl = field => {
      if (field === 'name') return nameEl;
      if (field === 'target') return targetEl;
      const m = /^steps\.(\d+)\.(\w+)$/.exec(field || '');
      if (m) return body.querySelector(`#fe${uid}-s${m[1]}-${m[2]}`) || body.querySelector(`#fe${uid}-s${m[1]}-kind`);
      return field === 'steps' ? (addBtn.disabled ? body.querySelector(`#fe${uid}-s0-kind`) : addBtn) : null;
    };
    const sug = () => suggestionsFor(d, f, state.steps, Number(targetEl.value));
    function draw(focusSel) {
      const g = sug();
      Proto.redraw(list, state.steps.map((_, i) => stepHtml(c, uid, state.steps, i, g)).join(''), { hydrate: false });
      addBtn.disabled = state.steps.length >= MAX_STEPS;
      help.textContent = (g ? 'Leave a step target blank to use the suggested one shown, worked out from this funnel\'s own traffic in the period on screen.'
        : 'Leave a step target blank to use a suggested one. Suggestions are worked out from the site\'s traffic once the funnel is saved.') +
        (addBtn.disabled ? ' 6 steps is the most a funnel can have.' : '');
      if (focusSel) { const el = body.querySelector(focusSel); if (el) el.focus(); }
    }
    const hint = () => { const g = sug(); state.steps.forEach((_, i) => { const el = i && body.querySelector(`#fe${uid}-s${i}-tgt`); if (el) el.placeholder = g && g[i - 1] ? g[i - 1] : 'Auto'; }); };
    const rowOf = el => { const li = el.closest('.fe-step'); return li ? +li.dataset.i : -1; };
    const sel = (i, part) => `#fe${uid}-s${i}-${part}`;

    // Page picker. Each page path field is a combobox over the site's sitemap (Proto.sitePages), with one
    // "any page in" option per section that sets Starts with. A path the sitemap does not list can still be typed.
    const PICK_MAX = 60;
    let site = null;
    (Proto.sitePages ? Proto.sitePages() : Promise.resolve({ paths: [], from: null })).then(r => {
      site = r;
      const open = body.querySelector('[role=combobox][aria-expanded=true]');
      if (open) fill(open);
    });
    const popOf = input => input.parentNode.querySelector('.fe-pop');
    function pickable(q) {
      const all = site ? site.paths : [], count = {};
      all.forEach(p => { const m = /^\/([^/]+)\/./.exec(p); if (m) count[m[1]] = (count[m[1]] || 0) + 1; });
      const secs = Object.keys(count).filter(k => count[k] > 1).sort().map(k => ({ value: `/${k}/`, match: 'starts', label: `Any page in /${k}/`, n: `${count[k]} pages` }));
      const s = q.trim().toLowerCase(), hit = o => !s || o.value.toLowerCase().includes(s) || (o.label && o.label.toLowerCase().includes(s));
      // Matches that start with what was typed come first, then sections, then top-level pages, then deeper ones,
      // so the pages a journey usually runs through (/pricing, /contact) are not pushed out by a long blog.
      const rank = o => (s && o.value.toLowerCase().startsWith(s) ? 0 : 4) + (o.match === 'starts' ? 0 : o.value.split('/').filter(Boolean).length > 1 ? 2 : 1);
      return secs.filter(hit).concat(all.map(p => ({ value: p, match: 'is', label: p })).filter(hit)).sort((a, b) => rank(a) - rank(b));
    }
    function fill(input) {
      const pop = popOf(input), ul = pop.querySelector('ul'), note = pop.querySelector('.fe-lnote');
      const opts = site ? pickable(input.value) : [], shown = opts.slice(0, PICK_MAX);
      input.__opts = shown; input.__active = -1;
      ul.innerHTML = shown.map((o, k) => `<li role="option" id="${ul.id}-o${k}" data-k="${k}" aria-selected="false"${o.match === 'starts' ? ' class="sec"' : ''}><span>${c.esc(o.label)}</span>${o.n ? `<span class="n">${c.esc(o.n)}</span>` : ''}</li>`).join('');
      note.textContent = !site ? 'Loading the pages in your sitemap.'
        : !site.paths.length ? 'No sitemap found, so type the path, for example /contact.'
        : !opts.length ? 'No page in the sitemap matches. Keep typing to use this path as it is.'
        : opts.length > shown.length ? `Showing ${shown.length} of ${opts.length}. Type to narrow the list.` : '';
      input.removeAttribute('aria-activedescendant');
      pop.hidden = false; input.setAttribute('aria-expanded', 'true');
      place(input, pop, ul);
    }
    // The sheet body scrolls, so the list opens on whichever side of the field has more room and fits that room.
    function place(input, pop, ul) {
      const box = body.getBoundingClientRect(), f = input.getBoundingClientRect();
      const below = box.bottom - f.bottom - 12, above = f.top - box.top - 12, up = below < 200 && above > below;
      pop.classList.toggle('up', up);
      const extra = pop.offsetHeight - ul.offsetHeight;
      ul.style.maxHeight = Math.max(96, Math.min(248, (up ? above : below) - extra)) + 'px';
    }
    function shut(input) {
      if (!input || input.getAttribute('aria-expanded') !== 'true') return;
      popOf(input).hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
    }
    function move(input, by) {
      const n = (input.__opts || []).length;
      if (!n) return;
      const ul = popOf(input).querySelector('ul'), k = input.__active < 0 ? (by > 0 ? 0 : n - 1) : (input.__active + by + n) % n;
      ul.querySelectorAll('[aria-selected=true]').forEach(li => li.setAttribute('aria-selected', 'false'));
      const li = ul.querySelector(`[data-k="${k}"]`);
      li.setAttribute('aria-selected', 'true'); li.scrollIntoView({ block: 'nearest' });
      input.__active = k; input.setAttribute('aria-activedescendant', li.id);
    }
    function pick(input, k) {
      const o = (input.__opts || [])[k], i = rowOf(input);
      if (!o || i < 0) return;
      input.value = o.value;
      input.dispatchEvent(new Event('input', { bubbles: true })); // the editor's own handler stores it and clears an error
      const m = body.querySelector(sel(i, 'match'));
      if (m && m.value !== o.match) { m.value = o.match; m.dispatchEvent(new Event('change', { bubbles: true })); }
      shut(input); hint();
      say(o.match === 'starts' ? `Step ${i + 1}: any page in ${o.value}.` : `Step ${i + 1}: ${o.value}.`);
    }
    const isCombo = el => el && el.getAttribute && el.getAttribute('role') === 'combobox' && body.contains(el);
    body.addEventListener('input', e => { if (isCombo(e.target) && e.isTrusted) fill(e.target); });
    body.addEventListener('click', e => { if (isCombo(e.target) && e.target.getAttribute('aria-expanded') !== 'true') fill(e.target); });
    body.addEventListener('focusout', e => { if (isCombo(e.target) && !popOf(e.target).contains(e.relatedTarget)) shut(e.target); });
    body.addEventListener('pointerdown', e => { if (e.target.closest('.fe-list li')) e.preventDefault(); }); // keep focus in the field
    body.addEventListener('click', e => {
      const li = e.target.closest('.fe-list li');
      if (li) pick(li.closest('.fe-combo').querySelector('[role=combobox]'), +li.dataset.k);
    });
    // The sheet answers Escape and the editor answers Enter on document, so the picker listens on window, first.
    const onPickKey = e => {
      if (!body.isConnected) { window.removeEventListener('keydown', onPickKey, true); return; }
      const input = e.target;
      if (!isCombo(input)) return;
      const open = input.getAttribute('aria-expanded') === 'true';
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { stop(); if (!open) fill(input); move(input, e.key === 'ArrowDown' ? 1 : -1); }
      else if (e.key === 'Enter' && open && input.__active >= 0) { stop(); pick(input, input.__active); }
      else if (e.key === 'Escape' && open) { stop(); shut(input); }
      else if (e.key === 'Tab') shut(input);
    };
    window.addEventListener('keydown', onPickKey, true);

    // The message goes once its field is being fixed. Capture runs before the sheet clears aria-invalid on the field.
    const errEl = s.host.querySelector('.fx-foot .err');
    body.addEventListener('input', e => { if (errEl && e.target.getAttribute('aria-invalid') === 'true') errEl.textContent = ''; }, true);
    body.addEventListener('input', e => {
      if (e.target === targetEl) { hint(); return; }
      const fld = e.target.dataset && e.target.dataset.f, i = rowOf(e.target);
      if (!fld || i < 0 || fld === 'kind') return;
      state.steps[i][fld] = e.target.value;
    });
    body.addEventListener('change', e => {
      const fld = e.target.dataset && e.target.dataset.f, i = rowOf(e.target);
      if (i < 0 || !fld) return;
      if (fld !== 'kind') { state.steps[i][fld] = e.target.value; if (fld === 'match' || fld === 'value') hint(); return; }
      const k = e.target.value, tgt = state.steps[i].tgt;
      state.steps[i] = k === 'page' ? { kind: 'page', value: '', match: 'is', tgt } : k === 'event' ? { kind: 'event', value: EVENTS[0][0], tgt } : { kind: 'any' };
      draw(sel(i, 'kind'));
    });
    body.addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      const act = b.dataset.act, n = state.steps.length;
      if (act === 'add') {
        if (n >= MAX_STEPS) return;
        state.steps.push({ kind: 'page', value: '', match: 'is', tgt: '' });
        draw(sel(n, 'kind')); say(`Step ${n + 1} added. The funnel has ${n + 1} steps.`);
        return;
      }
      const i = +b.dataset.i;
      if (act === 'remove') {
        if (n <= MIN_STEPS) return;
        state.steps.splice(i, 1);
        draw(sel(Math.min(i, n - 2), 'kind')); say(`Step ${i + 1} removed. The funnel has ${n - 1} steps.`);
        return;
      }
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= n) return;
      [state.steps[i], state.steps[j]] = [state.steps[j], state.steps[i]];
      draw(null);
      const same = body.querySelector(sel(j, act)), other = body.querySelector(sel(j, act === 'up' ? 'down' : 'up'));
      (same && !same.disabled ? same : other && !other.disabled ? other : body.querySelector(sel(j, 'kind'))).focus();
      say(`Step ${i + 1} moved ${act}. It is now step ${j + 1}.`);
    });
    // Enter in a text or number field saves, as in a form.
    body.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input[type=text], input[type=number]')) { e.preventDefault(); save.click(); } });
    draw(null);
  }

  function confirmDelete(opener, f) {
    if (!f) return;
    const c = Proto.c;
    let busy = false;
    const s = Proto.sheet({ opener, title: 'Delete funnel', saveLabel: 'Delete funnel', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      busy = true; save.textContent = 'Deleting'; save.setAttribute('aria-disabled', 'true');
      Proto.deleteFunnel(f.id).then(r => {
        busy = false; save.textContent = 'Delete funnel'; save.removeAttribute('aria-disabled');
        if (!r.ok && r.status !== 404) { err(r.message || 'Could not delete. Try again.'); return; }
        if (store.selected === f.id) store.selected = null;
        s.close();
        refresh('[data-funnel-new]');
      });
      return false;
    } });
    const save = s.host.querySelector('[data-save]'), cancel = s.host.querySelector('.fx-foot [data-close]');
    s.host.querySelector('.fx').classList.add('fx-small');
    save.classList.remove('primary'); save.classList.add('danger');
    s.body.innerHTML = `<p style="font-size:14px;line-height:1.5">Delete <strong>${c.esc(f.name)}</strong>? Its counts come from the visits, so no visit data is lost.${f.pinned ? ' It is the pinned funnel, so the oldest funnel left takes its place on the Target cards.' : ''}</p>`;
    // Start on Cancel, so Enter right after opening does not delete.
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => { if (cancel && s.host.isConnected) cancel.focus({ preventScroll: true }); })));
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
      const fun = pf ? c.card({ title: 'Pinned funnel', icon: 'cursor', go: 'traffic/funnels' + (pf.id ? `?funnel=${encodeURIComponent(pf.id)}` : ''), link: 'Funnels', body: none || !pf.steps[0][1] ? `<div class="fname">${c.esc(pf.name)}</div>${c.empty(NONE)}` : pinnedBody(c, pf) }) : '';
      const lists = [];
      if (T.sources) lists.push(c.card({ title: 'Top sources', icon: 'traffic', go: 'traffic/sources', link: 'Sources', body: any(T.sources) ? c.list(T.sources.slice().sort((a, b) => b[1] - a[1]).filter(s => s[1] > 0).slice(0, 4).map(s => [s[0], s[1], plural(s[2] || 0, 'lead')])) : c.empty(NONE) }));
      if (T.pages) lists.push(c.card({ title: 'Top pages', icon: 'eye', go: 'traffic/pages', link: 'Pages', body: byViews.length ? c.list(byViews.slice(0, 4).map(p => [{ html: c.pageLink(p[0]) }, p[1], `views, from ${plural(p[2] || 0, 'visitor')}`])) : c.empty(NONE) }));
      if (T.devices && T.deviceVisitors) lists.push(c.card({ title: 'Devices', icon: 'device', go: 'traffic/audience', link: 'Audience', body: none ? c.empty(NONE) : share(c, deviceRows(T, d.label)) }));
      return wrap([
        c.hl(hl),
        c.tiles(tiles),
        chart && fun ? c.row('21 stack-mid', chart, fun) : (chart || fun) ? c.row('1', chart || fun) : '',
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
          rows: rows.slice().sort((a, b) => b[1] - a[1]).map(([n, v, e, l]) => [n, v, pctCell(e), l, pctCell(rate(l, v))]), sort: 1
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
          c.note(`Channels follow Google's default channel groups, worked out from the referring site and each link's UTM tags. <strong>AI answers</strong> is our own addition, for visits from ChatGPT, Perplexity, Gemini and other assistants, kept apart from ordinary referrals.`)
        ]);
      },

      pages({ d, c }) {
        const P = list0((d.traffic || {}).pages);
        if (!P.some(r => r[1] > 0)) return wrap([c.hl('No page views recorded yet.'), c.card({ title: 'Pages', icon: 'eye', right: d.label, body: c.empty('No page views recorded yet.') })]);
        const most = P.slice().sort((a, b) => b[1] - a[1])[0];
        const leads = P.slice().sort((a, b) => b[5] - a[5])[0];
        const leaky = P.filter(r => r[1] > 0).sort((a, b) => b[4] - a[4])[0];
        const time = t => ({ html: c.esc(t), sort: secs(t) }), pg = r => ({ html: c.pageLink(r[0]), sort: r[0] });
        const all = {
          cols: [{ label: 'Page', strong: true }, { label: 'Views', num: true, bar: true }, { label: 'Visitors', num: true }, { label: 'Average time', num: true }, { label: 'Exit rate', num: true }, { label: 'Leads', num: true }],
          rows: P.slice().sort((a, b) => b[1] - a[1]).map(r => [pg(r), r[1], r[2], time(r[3]), pctCell(r[4]), r[5]]), sort: 1
        };
        const entry = {
          cols: [{ label: 'Page', strong: true }, { label: 'Entries', num: true, bar: true }, { label: 'Views', num: true }, { label: 'Average time', num: true }, { label: 'Exit rate', num: true }, { label: 'Leads', num: true }],
          rows: P.slice().sort((a, b) => b[6] - a[6]).map(r => [pg(r), r[6], r[1], time(r[3]), pctCell(r[4]), r[5]]), sort: 1
        };
        const exit = {
          cols: [{ label: 'Page', strong: true }, { label: 'Exits', num: true, bar: true }, { label: 'Views', num: true }, { label: 'Exit rate', num: true }, { label: 'Average time', num: true }, { label: 'Leads', num: true }],
          rows: P.slice().sort((a, b) => b[7] - a[7]).map(r => [pg(r), r[7], r[1], pctCell(r[4]), time(r[3]), r[5]]), sort: 1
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

      funnels(ctx) {
        const { d, c } = ctx, edit = canEdit(ctx);
        const newBtn = edit ? `<button type="button" class="btn quiet" data-funnel-new>${c.icon('plus', '')}New funnel</button>` : '';
        const head = { title: 'Funnels', icon: 'cursor', right: newBtn };
        if (!sync(d).length) return wrap([c.card({ ...head, body: c.empty(edit ? 'No funnels are set up yet. Add one with New funnel.' : 'No funnels are set up yet.') })]);
        const F = store.list.map(f => ({ ...f, rows: stepsOf(d, f) }));
        const done = f => rate(f.rows[f.rows.length - 1][1], f.rows[0][1]);
        // Edit and Delete sit under each saved funnel, for people who can edit, and only for funnels the server can change.
        const actions = f => edit && f.saved && f.defs ? `<div class="fact"><button type="button" class="btn quiet" data-funnel-edit="${c.esc(f.id)}" aria-label="Edit ${c.esc(f.name)}">Edit</button><button type="button" class="btn quiet fe-del" data-funnel-del="${c.esc(f.id)}" aria-label="Delete ${c.esc(f.name)}">Delete</button></div>` : '';
        if (!F.some(f => f.rows[0][1] > 0)) {
          // No visits yet: the saved funnels are still listed, so the team can set them up before traffic arrives.
          const quiet = `<div class="flist h">${F.map(f => `<div class="fitem"><div class="fpick"><b title="${c.esc(f.name)}">${c.esc(f.name)}</b><span class="meta">${f.rows.length} steps, target ${f.target}%${f.pinned ? ' ' + c.pill('acc', 'Pinned') : ''}</span></div>${actions(f)}</div>`).join('')}</div>`;
          return wrap([c.hl(NONE), c.card({ ...head, body: c.empty('No visits recorded yet. Funnels fill in as visitors come in.') + quiet })]);
        }
        const pinned = F.find(x => x.pinned) || F[0];
        // A link to one funnel (?funnel=) picks it, once.
        const want = Proto.takeQuery ? Proto.takeQuery('funnel') : '';
        if (want && F.some(x => String(x.id) === want)) store.selected = F.find(x => String(x.id) === want).id;
        const sel = F.find(x => x.id === store.selected) || pinned;
        const w = worstStep({ steps: sel.rows }), rateSel = done(sel);
        const list = `<div class="flist">${F.map(f => {
          const r = done(f), on = f.id === sel.id;
          return `<div class="fitem${on ? ' on' : ''}"><button type="button" class="fpick${on ? ' on' : ''}" data-funnel-pick="${c.esc(f.id)}" aria-pressed="${on}"><b title="${c.esc(f.name)}">${c.esc(f.name)}</b><span class="rate">${r}%</span><span class="meta">${f.rows.length} steps, target ${f.target}% ${r >= f.target ? c.pill('good', 'On target') : c.pill('warn', 'Under target')}${f.pinned ? c.pill('acc', 'Pinned') : ''}</span></button>${actions(f)}</div>`;
        }).join('')}</div>`;
        const pane = `<div class="fname">${c.esc(sel.name)}${sel.pinned ? c.pill('acc', 'Pinned') : ''}</div>${goal(c, { steps: sel.rows, target: sel.target })}${c.halfFunnel(sel.rows, { h: 170, big: true })}
          <p class="muted fmeta">Counts every visitor, in step order. A step with no target of its own is judged against one suggested from this site's traffic.</p>`;
        return wrap([
          c.hl(`<strong>${c.esc(sel.name)}</strong> finished at <strong>${rateSel}%</strong> against a ${sel.target}% target.` + (w ? ` The biggest drop is from <strong>${c.esc(w.from.toLowerCase())}</strong> to <strong>${c.esc(w.to.toLowerCase())}</strong>: ${w.r}% continued, target ${w.t}%.` : rateSel >= sel.target ? ' Every step is on target.' : ` No single step is under its own target, but the funnel as a whole is under its ${sel.target}% target.`)),
          c.card({ ...head, body: list.replace('class="flist"', 'class="flist h"') }),
          c.row('1',
            c.card({ title: 'Steps', icon: 'pulse', body: pane })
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
        if (phone) hl.push(`<strong>${c.esc(phone[1])}%</strong> of visitors were on a ${c.esc(String(phone[0]).toLowerCase())}.`);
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
        if (Array.isArray(T.browsers) && T.browsers.length) parts.push(`<details class="more"><summary>Show browsers ${c.icon('chevR', '')}</summary>${c.row('11', c.card({ title: 'Browsers', icon: 'eye', right: d.label, body: share(c, T.browsers.map(([n, p]) => [n, p, `About ${count(p)} visitors`])) }))}</details>`);
        return wrap(parts);
      }
    },

    // Menu badge: saved funnels under their target, new and edited ones included (the same rule as the Funnels page).
    badges({ d }) {
      return { funnels: sync(d).filter(f => { const r = stepsOf(d, f); return r[0][1] > 0 && rate(r[r.length - 1][1], r[0][1]) < f.target; }).length };
    },

    hydrate(root, ctx) {
      root.querySelectorAll('[data-funnel-pick]').forEach(p => p.addEventListener('click', () => { store.selected = p.dataset.funnelPick; Proto.rerender(); }));
      if (!canEdit(ctx)) return;
      const d = ctx && ctx.d;
      root.querySelectorAll('[data-funnel-new]').forEach(b => b.addEventListener('click', () => openEditor(b, d, null)));
      root.querySelectorAll('[data-funnel-edit]').forEach(b => b.addEventListener('click', () => openEditor(b, d, store.list.find(f => f.id === b.dataset.funnelEdit))));
      root.querySelectorAll('[data-funnel-del]').forEach(b => b.addEventListener('click', () => confirmDelete(b, store.list.find(f => f.id === b.dataset.funnelDel))));
    }
  });
})();
