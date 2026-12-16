/* Leads: summary, All leads, Forms, Calls, Emails, read from ctx.d. A card whose data field is missing is left out.
   Every lead figure here is counted in proto-data.js from one fixed lead history, so the log, the breakdowns
   and the charts agree. Deltas come from the data as [dir, text] or [dir, text, 'small'] (under 20 events). */
(function () {
  const SMALL = 20; // spec section 2: under 20 events, no change claims and no shares
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const hourName = h => h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`;
  const and = list => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
  const PAGE = 25; // lead log rows per step of Show more

  // The highest value and every name that shares it, so a tie is never reported as one winner.
  function peak(rows) {
    const max = Math.max(0, ...rows.map(r => r[1]));
    return { max, names: max ? rows.filter(r => r[1] === max).map(r => r[0]) : [] };
  }
  // Busiest weekday (day buckets) or busiest week (week buckets), with ties named or called even.
  function busiest(d, series, noun) {
    const n = series.length, end = new Date(d.end + 'T12:00:00');
    const dateOf = i => { const x = new Date(end); x.setDate(x.getDate() - (n - 1 - i) * (d.unit === 'week' ? 7 : 1)); return x; };
    const week = d.unit === 'week';
    const rows = week
      ? series.map((v, i) => [dateOf(i).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), v])
      : DAYS.map((name, wd) => [name, series.reduce((a, v, i) => a + (dateOf(i).getDay() === wd ? v : 0), 0)]);
    const { max, names } = peak(rows), label = week ? 'Busiest week' : 'Busiest day', short = s => week ? s : s.slice(0, 3);
    const what = week ? 'weeks' : 'days';
    if (!max) return { label, value: 'None', unit: '', phrase: '' };
    if (names.length === 1) return { label, value: short(names[0]), unit: plural(max, noun), phrase: week ? `The busiest week ended <strong>${names[0]}</strong>.` : `The busiest day was <strong>${names[0]}</strong>.` };
    if (names.length === 2) return { label, value: 'Tie', unit: `${short(names[0])} and ${short(names[1])}, ${max} each`, phrase: `<strong>${and(names)}</strong> tied as the busiest ${what}, with ${plural(max, noun)} each.` };
    return { label, value: 'Even', unit: `no single busiest ${week ? 'week' : 'day'}`, phrase: `Taps were spread evenly, with no single busiest ${week ? 'week' : 'day'}.` };
  }
  // A share only when the base is 20 or more; otherwise the plain count.
  const shareOr = (v, total, of) => total >= SMALL ? `${pct(v, total)}% of ${of}` : `${v.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;

  // The pinned funnel (page-traffic.js defines Proto.pinnedFunnel; the node smoke test falls back to the data).
  function pinned(d) {
    if (!d.traffic || !Array.isArray(d.traffic.funnels) || !d.traffic.funnels.length) return null;
    if (Proto.pinnedFunnel) return Proto.pinnedFunnel(d);
    const f = d.traffic.funnels.find(x => x.pinned) || d.traffic.funnels[0];
    return { name: f.name, target: f.target, steps: f.steps };
  }
  // Target card body: the pinned funnel's completion (first step to last, the same figure as Funnels) against its own target.
  function targetCard(c, f) {
    const steps = f.steps, first = steps[0][1], last = steps[steps.length - 1][1];
    if (!first) return c.empty('No visits recorded yet.');
    const rate = first ? Math.round(last / first * 1000) / 10 : 0;
    return c.target({ rate, target: f.target, name: f.name, steps });
  }

  const TYPE = { Form: ['acc', 'Form'], Call: ['neutral', 'Call'], Email: ['neutral', 'Email'] };
  const NOUN = { Form: ['form submit', 'form submits'], Call: ['phone click', 'phone clicks'], Email: ['email click', 'email clicks'] };
  // The lead kinds a site counts (d.leads.kinds, from ANALYTICS_LEAD_KINDS; all three when missing). The others are
  // still recorded and shown on their own pages as clicks, but are not leads.
  const KINDS = [
    { kind: 'form', type: 'Form', key: 'forms', name: 'Form submits', icon: 'form', page: 'leads/forms', what: 'a form submit' },
    { kind: 'call', type: 'Call', key: 'calls', name: 'Phone clicks', icon: 'phone', page: 'leads/calls', what: 'a tap on the phone number' },
    { kind: 'email', type: 'Email', key: 'emails', name: 'Email clicks', icon: 'mail', page: 'leads/emails', what: 'a tap on an email link' }
  ];
  // Lead rate change in points, flagged as a small sample under 20 leads in either period (as the server does for counts).
  const rateDelta = L => {
    if (typeof L.ratePrev !== 'number') return null;
    const diff = Math.round((L.rate - L.ratePrev) * 10) / 10;
    const pair = !diff ? ['flat', 'Flat'] : [diff > 0 ? 'up' : 'down', `${diff > 0 ? 'Up' : 'Down'} ${Math.abs(diff)} pts`];
    return L.total < SMALL || !L.prev || L.prev.total < SMALL ? pair.concat('small') : pair;
  };
  const isCounted = (L, kind) => !Array.isArray(L.kinds) || L.kinds.includes(kind);
  const countedOf = L => KINDS.filter(k => isCounted(L, k.kind));
  // "3 form submits, 2 phone clicks and 1 email click" for the counted kinds; '' when only one kind counts.
  const breakdown = (L, ks) => ks.length > 1 ? and(ks.map(k => plural(L[k.key], NOUN[k.type][0], NOUN[k.type][1]))) : '';
  // Under the Leads summary when a kind is left out: where those clicks are.
  const notCountedNote = (c, L) => {
    const out = KINDS.filter(k => !isCounted(L, k.kind));
    if (!out.length) return '';
    const only = countedOf(L).map(k => NOUN[k.type][1]);
    const links = out.map((k, i) => `<a href="#/${k.page}">${i ? k.name.toLowerCase() : k.name}</a>`);
    return c.note(`On this site only ${and(only)} count as leads. ${and(links)} are still recorded, and not counted as leads.`);
  };
  const STYLE = `<style>
    .pg-leads-log .lseg, .pg-leads-entries .lseg { margin-top: 10px; max-width: 100%; overflow-x: auto; }
    .pg-leads-count { margin-top: 10px; }
    .pg-leads .tiles .v { overflow-wrap: break-word; }
    @container (max-width: 480px) { .pg-leads .tiles.n3 .v { font-size: 18px; } }
    .pg-leads .rows .r > span { min-width: 0; overflow-wrap: anywhere; }
    .pg-leads .lead-x { min-height: 28px; padding: 4px 10px; font-size: 12.5px; white-space: nowrap; color: var(--ink-2); }
    .pg-leads .lead-x[data-lead-remove]:hover:not(:disabled) { color: var(--bad); }
    .pg-leads .chart + .legend { margin-top: 14px; }
    .pg-leads .chart ~ .muted { margin-top: 10px; }
    .pg-leads .big2 + .muted { margin-top: 2px; }
    .pg-leads .big2 + .muted + .rows { margin-top: 12px; }
    .pg-leads .le-n { display: inline-block; vertical-align: top; max-width: 260px; overflow-wrap: anywhere; } .pg-leads .le-n .itemlink { font-weight: 600; }
    @container (min-width: 640px) { .pg-leads .le-n { min-width: 130px; } .pg-leads-log:has(.le-n) td.strong .itemlink { min-width: 64px; } }
    .le-who { font-size: 15px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
    .le-msg { font-size: 14px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
    .le-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; align-items: baseline; font-size: 13px; margin: 0; }
    .le-kv.qa { grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); }
    .le-kv dt { color: var(--ink-3); overflow-wrap: anywhere; } .le-kv dd { margin: 0; overflow-wrap: anywhere; }
    .fx [data-entry-body] { display: flex; flex-direction: column; gap: 18px; min-width: 0; }
    @container (max-width: 240px) { .pg-leads .tiles .v:not(.num) small { display: block; margin: 5px 0 0; } }
  </style>`;
  // Every Leads page opens with the warning when form entries are past their 90 days and not being deleted.
  const cleanupNote = (c, L) => { const t = Proto.entryCleanupText(L.entryCleanup); return t ? `<div class="note" data-entry-cleanup>${c.pill('warn', 'Needs attention')} <span>${c.esc(t)}</span></div>` : ''; };
  const wrap = (c, L, parts) => `${STYLE}<div class="pg-leads" style="display:flex;flex-direction:column;gap:12px;min-width:0">${cleanupNote(c, L)}${parts.join('')}</div>`;

  // Calls and Emails share one shape.
  function clicksPage({ d, c }, kind) {
    const L = d.leads, isCall = kind === 'call';
    const total = isCall ? L.calls : L.emails, series = isCall ? L.callsByDay : L.emailsByDay, dPair = isCall ? L.dCalls : L.dEmails;
    const noun = isCall ? 'phone click' : 'email click', link = isCall ? 'tel:' : 'mailto:';
    const pages = ((isCall ? L.callPages : L.emailPages) || []).filter(r => r[1] > 0).sort((x, y) => y[1] - x[1]);
    const b = busiest(d, series, 'click');
    const tiles = [c.tile({ label: isCall ? 'Phone clicks' : 'Email clicks', icon: isCall ? 'phone' : 'mail', value: total, delta: dPair, spark: series })];
    let side, hoursLine = '';
    if (isCall) {
      tiles.push(total >= SMALL
        ? c.tile({ label: 'From phones', icon: 'device', value: L.callsFromPhones || 0, unit: '%' })
        : c.tile({ label: 'From phones', icon: 'device', value: L.callsPhone || 0, unit: `of ${total}` }));
      tiles.push(c.tile({ label: b.label, icon: 'clock', value: b.value, unit: b.unit }));
      const hours = L.callsByHour || new Array(24).fill(0), hp = peak(hours.map((v, h) => [hourName(h), v]));
      const first = hours.findIndex(v => v > 0), last = 23 - hours.slice().reverse().findIndex(v => v > 0);
      const hTile = !hp.max ? ['None', ''] : hp.names.length === 1 ? [hp.names[0].split(' ')[0], hp.names[0].split(' ')[1]] : hp.names.length === 2 ? ['Tie', `${hp.names[0]} and ${hp.names[1]}`] : ['Even', 'no single busiest hour'];
      tiles.push(c.tile({ label: 'Busiest hour', icon: 'clock', value: hTile[0], unit: hTile[1] }));
      hoursLine = !total ? 'No taps in this period.'
        : `Taps came between ${hourName(first)} and ${hourName(last)}. ` + (hp.names.length === 1 ? `Busiest at ${hp.names[0]}.` : hp.names.length === 2 ? `${hp.names[0]} and ${hp.names[1]} tied as the busiest hour.` : 'No single hour stands out.');
      side = c.card({ title: 'Clicks by hour', icon: 'clock', right: 'All days', body: total ? c.bars({ series: hours, unit: 'hour', noun, short: true }) + c.muted(hoursLine) : c.empty('No phone clicks recorded yet.') });
    } else {
      const addrs = L.emailAddresses || [];
      const tp = peak(pages);
      tiles.push(c.tile({ label: b.label, icon: 'clock', value: b.value, unit: b.unit }));
      tiles.push(!tp.max ? c.tile({ label: 'Top page', icon: 'eye', value: 'None' })
        : tp.names.length === 1 ? c.tile({ label: 'Top page', icon: 'eye', value: tp.names[0], unit: plural(tp.max, 'click') })
        : c.tile({ label: 'Top page', icon: 'eye', value: 'Tie', unit: `${and(tp.names)}, ${tp.max} each` }));
      side = addrs.length > 1
        ? c.card({ title: 'Which address', icon: 'mail', body: c.list(addrs.map(([a, v]) => [a, v, shareOr(v, total, 'email clicks')])) + (total && total < SMALL ? c.muted(`Shares show once there are ${SMALL} or more email clicks.`) : '') })
        : c.card({ title: 'Address', icon: 'mail', body: c.muted('The site shows one email address, so every click goes to it.') });
    }
    const tp = peak(pages);
    const from = !tp.max ? '' : tp.names.length === 1 ? `Most came from <strong>${c.esc(tp.names[0])}</strong>.` : `<strong>${c.esc(and(tp.names))}</strong> brought the most, ${tp.max} each.`;
    const hl = isCall
      ? (total ? `People tapped your phone number <strong>${plural(total, 'time')}</strong> in the last ${d.label}, ${total >= SMALL ? `<strong>${L.callsFromPhones || 0}%</strong> of them` : `<strong>${L.callsPhone || 0} of ${total}</strong>`} on a phone. ${b.phrase}` : `No one tapped your phone number in the last ${d.label}.`)
      : (total ? `People tapped an email link <strong>${plural(total, 'time')}</strong> in the last ${d.label}. ${from} ${b.phrase}` : `No one tapped an email link in the last ${d.label}.`);
    const notLead = isCounted(L, kind) ? '' : ` ${isCall ? 'Phone' : 'Email'} clicks are not counted as leads on this site.`;
    const showShare = total >= SMALL;
    const cols = [{ label: 'Page', strong: true }, { label: isCall ? 'Phone clicks' : 'Email clicks', num: true, bar: true }].concat(showShare ? [{ label: 'Share', num: true }] : []);
    return wrap(c, L, [
      c.hl(hl + notLead),
      c.tiles(tiles),
      c.row('21',
        c.card({ title: (isCall ? 'Phone clicks ' : 'Email clicks ') + c.byUnit(d.unit), right: d.label, body: total ? c.bars({ series, unit: d.unit, noun }) : c.empty(`No ${noun}s recorded yet.`) }),
        side),
      c.row('1', c.card({ title: isCall ? 'Pages the call came from' : 'Pages the email came from', icon: 'eye', body: pages.length
        ? c.table({ cols, rows: pages.map(([pg, v]) => [{ html: c.pageLink(pg), sort: pg }, v].concat(showShare ? [{ html: pct(v, total) + '%', sort: v }] : [])), sort: 1 }) + (showShare ? '' : c.muted(`<span style="display:block;margin-top:10px">Shares show once there are ${SMALL} or more ${noun}s in the period.</span>`))
        : c.empty(`No ${noun}s in this period.`) })),
      c.note(isCall
        ? `A phone click is a tap on a <b>${link}</b> link, not a completed call. We can see the tap, not whether the call connected or how long it lasted.`
        : `An email click is a tap on a <b>${link}</b> link. It opens the visitor's email app. We cannot see whether they sent the email.`)
    ]);
  }

  // The table's Show all button, as Show 25 more (bound by pageRows).
  const moreBtn = (html, total) => html.replace(/<button class="more" data-showmore>[^<]*<\/button>/, `<button class="more" data-leads-more>Show ${Math.min(PAGE, total - PAGE)} more</button>`);

  // Paging for the lead log and the form entries: 25 rows, then Show more adds 25 at a time. Sorting keeps the same number
  // of rows showing.
  function pageRows(pane) {
    const table = pane.querySelector('table'), btn = pane.querySelector('[data-leads-more]'), note = pane.querySelector('.pg-leads-count');
    if (!table) return;
    const total = +pane.dataset.total, one = pane.dataset.one, many = pane.dataset.many;
    let shown = Math.min(PAGE, total), sorted = false;
    const apply = () => {
      [...table.tBodies[0].rows].forEach((tr, i) => { tr.hidden = i >= shown; });
      if (note) note.textContent = `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${total === 1 ? one : many}${sorted ? '' : ', newest first'}.`;
      if (btn) { const left = total - shown; if (left <= 0) btn.remove(); else btn.textContent = `Show ${Math.min(PAGE, left)} more`; }
    };
    if (btn) btn.addEventListener('click', e => { e.stopPropagation(); const first = table.tBodies[0].rows[shown]; shown = Math.min(total, shown + PAGE); apply(); if (first) { first.tabIndex = -1; first.focus({ preventScroll: true }); } });
    table.addEventListener('click', e => { if (e.target.closest('th')) { sorted = true; setTimeout(apply, 0); } }, true);
    if (note && !note.textContent) apply();
  }

  // ---------- Form entries (GET /admin/api/lead-entries) ----------
  // Who sent a form and what they wrote, on a site that stores entries (d.leads.entries). Every word of an entry was typed
  // by a stranger, the form and rule names included, so it only ever reaches the page through c.esc or a component that
  // escapes. Without entries nothing here is drawn and nothing is asked for.
  const NO_NAME = 'No name given';
  const STATUS = { accepted: ['good', 'Accepted'], blocked_filter: ['warn', 'Blocked'], blocked_turnstile: ['warn', 'Blocked'], test: ['neutral', 'Test'] };
  const BY = { blocked_filter: 'Spam filter', blocked_turnstile: 'Bot check' };
  const TWICE = 'Not matched: this ID was used twice', UNMATCHED = 'No matching lead';
  // Nothing but the rule is stored for a submission the bot check blocked, so its name is not missing, it was never kept.
  const nameOf = e => e.name || (e.status === 'blocked_turnstile' ? 'Name not kept' : NO_NAME);
  const matchNote = e => e.shared ? TWICE : e.status === 'accepted' && !e.matched ? UNMATCHED : '';
  const blockNote = e => BY[e.status] ? BY[e.status] + (e.rule ? ': ' + e.rule : '') : '';
  // A name in a table: the button that opens the entry, with the company beneath it. An empty cell when there is no entry.
  const nameCell = (c, e, when) => !e ? { html: '', sort: '' } : { sort: e.name || '', html:
    `<span class="le-n"><button type="button" class="itemlink" data-entry="${c.esc(e.id)}" aria-haspopup="dialog" aria-label="${c.esc(`${nameOf(e)}, open the form entry from ${when}`)}">${c.esc(nameOf(e))}</button>${e.company ? `<span class="muted" style="display:block;font-size:12px">${c.esc(e.company)}</span>` : ''}</span>` };

  function entryBody(c, e) {
    const kv = (rows, cls = '') => { const r = rows.filter(x => x[1]); return r.length ? `<dl class="le-kv${cls}">${r.map(([k, v]) => `<dt>${c.esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>` : ''; };
    const l = e.lead, bot = e.status === 'blocked_turnstile', t = v => v ? c.esc(v) : '', answers = Array.isArray(e.answers) ? e.answers : [];
    return `<div data-entry-body>
      <div><p class="le-who">${c.esc(nameOf(e))}</p>${e.company ? c.muted(c.esc(e.company)) : ''}</div>
      ${bot ? c.muted('The bot check blocked this. Only the rule is kept, with no name, message or page.')
        : `<section class="fx-sec"><h3>Message</h3>${e.message ? `<div class="le-msg" data-entry-message>${c.esc(e.message)}</div>` : c.muted('No message.')}</section>`}
      ${answers.length ? `<section class="fx-sec"><h3>Answers</h3>${kv(answers.map(a => [a.label, t(a.answer)]), ' qa')}</section>` : ''}
      <section class="fx-sec"><h3>Details</h3>${kv([['Status', c.pill(STATUS[e.status][0], STATUS[e.status][1])], ['Sent', t(e.when)], ['Form', t(e.form)], ['Page', e.page ? c.pageLink(e.page) : ''],
        ['Rule', t(e.rule)], ['Source', l ? t(l.source) : t(matchNote(e))], ['Campaign', l ? t(l.campaign) : ''], ['Device', l ? t(l.device) : ''],
        ['First page', l && l.landing ? c.pageLink(l.landing) : ''], ['Form layout', t(e.layout)], ['Site version', t(e.deployment)]])}</section></div>`;
  }

  // The Form entries card on Forms: every entry of the period, matched or not, so a wrongly blocked person is found. Its list
  // is read when the card is on screen, one filter at a time, because an answer holds the newest 500 only.
  const FILTERS = [['all', 'All'], ['accepted', 'Accepted'], ['blocked', 'Blocked'], ['test', 'Test']];
  let entryFilter = 'all'; // kept while the page redraws, such as after a delete
  const entriesCard = (c, d) => d.leads.entries !== true ? '' : c.row('1', c.card({ title: 'Form entries', icon: 'form', right: d.label, cls: 'pg-leads-entries', body: c.seg('entry', FILTERS, entryFilter) + '<div data-entries></div>' }));

  function entriesTable(c, r) {
    const rows = r.entries, none = entryFilter === 'all' ? 'No form entries in this period.' : `No ${entryFilter} entries in this period.`;
    if (!rows.length) return c.empty(none);
    const under = x => x ? `<span class="muted" style="display:block;font-size:12px;margin-top:2px">${c.esc(x)}</span>` : '';
    return `<div data-entries-pane data-total="${rows.length}" data-one="entry" data-many="entries">${moreBtn(c.table({
      cols: [{ label: 'When' }, { label: 'Name' }, { label: 'Status' }, { label: 'Page', strong: true }],
      rows: rows.map(e => [{ html: c.esc(e.when), sort: e.t }, nameCell(c, e, e.when), { html: c.pill(STATUS[e.status][0], STATUS[e.status][1]) + under(blockNote(e)) + under(matchNote(e)), sort: STATUS[e.status][1] }, e.page ? { html: c.pageLink(e.page), sort: e.page } : { html: '', sort: '' }]),
      max: PAGE
    }), rows.length)}<p class="muted pg-leads-count" aria-live="polite"></p>${r.cut ? c.muted(`Only the newest ${rows.length.toLocaleString('en-US')} are listed. Pick another period to see older ones.`) : ''}</div>`;
  }

  function hydrateEntries(card, ctx) {
    const c = Proto.c, box = card.querySelector('[data-entries]');
    let seq = 0;
    const load = async () => {
      const my = ++seq;
      box.innerHTML = '<p class="muted" role="status" data-entries-load>Loading</p>';
      let html = '', failed = false;
      try { html = entriesTable(c, await Proto.leadEntries({ p: ctx.p, range: (Proto.state || {}).range, status: entryFilter === 'all' ? '' : entryFilter })); }
      catch (err) { failed = true; html = '<div class="errmsg" role="alert"><span>Could not load the form entries.</span><button type="button" class="btn" data-entries-retry>Retry</button></div>'; }
      if (my !== seq || !box.isConnected) return; // a newer filter, or another page
      card.classList.toggle('err', failed);
      box.innerHTML = html;
      Proto.hydrate(box);
      box.querySelectorAll('[data-entries-pane]').forEach(pageRows);
    };
    card.addEventListener('segchange', e => { entryFilter = e.detail.value; load(); });
    card.addEventListener('click', e => {
      if (!e.target.closest('[data-entries-retry]')) return;
      card.querySelector('.lseg button.on').focus({ preventScroll: true });
      load();
    });
    load();
  }

  function openEntry(opener, id) {
    const c = Proto.c;
    const s = Proto.sheet({ opener, title: 'Form entry', saveLabel: 'Done', done: true, rerender: false });
    s.host.querySelector('.fx').classList.add('fx-detail');
    const done = s.host.querySelector('[data-save]');
    let entry = null;
    const load = async () => {
      s.body.innerHTML = '<p class="muted" role="status">Loading</p>';
      try {
        const r = await Proto.leadEntry(id);
        s.body.innerHTML = entryBody(c, r.entry); entry = r.entry;
        if (!s.host.querySelector('[data-entry-delete]')) done.insertAdjacentHTML('beforebegin', c.btn('Delete entry', { kind: 'danger', attrs: 'type="button" data-entry-delete' }));
      } catch (err) {
        const gone = err && err.status === 404;
        s.body.innerHTML = `<div class="card err"><div class="errmsg" role="alert"><span>${gone ? 'This entry was deleted or has expired.' : 'Could not load this entry.'}</span>${gone ? '' : '<button type="button" class="btn" data-entry-retry>Retry</button>'}</div></div>`;
      }
    };
    s.host.addEventListener('click', e => {
      if (e.target.closest('[data-entry-retry]')) { done.focus({ preventScroll: true }); load(); }
      const del = e.target.closest('[data-entry-delete]');
      if (del && entry) confirmDelete(del, entry, s, opener);
    });
    load();
  }

  // Deletes the stored entry for good, after asking. A 404 means it is gone already, which is what was asked for.
  function confirmDelete(btn, entry, sheet, opener) {
    const c = Proto.c, act = opener.closest('tr') && opener.closest('tr').querySelector('[data-lead-remove], [data-lead-restore]');
    const back = act ? [act.dataset.leadRemove ? `[data-lead-remove="${CSS.escape(act.dataset.leadRemove)}"]` : `[data-lead-restore="${CSS.escape(act.dataset.leadRestore)}"]`] : [];
    let busy = false, closed = false;
    sheet.host.querySelector('.fx-foot .err').textContent = '';
    const s = Proto.sheet({ opener: btn, title: 'Delete this entry?', saveLabel: 'Delete entry', rerender: false, onClose: () => { closed = true; }, onSave: ({ err }) => {
      if (busy) return false;
      busy = true; save.textContent = 'Deleting'; save.setAttribute('aria-disabled', 'true');
      Proto.deleteLeadEntry(entry.id).then(r => {
        busy = false; save.textContent = 'Delete entry'; save.removeAttribute('aria-disabled');
        if (!r.ok && r.status !== 404) {
          const why = (r.body && r.body.message) || (r.status && r.status !== 401 ? 'Could not delete it. Try again.' : r.message);
          // The question may have been closed while this was on its way: then the entry says it.
          if (closed) sheet.host.querySelector('.fx-foot .err').textContent = why; else err(why);
          return;
        }
        s.close(); sheet.close();
        refresh(back.concat('.pg-leads-entries .lseg button.on', '[data-lead-remove]', '#title'));
      });
      return false;
    } });
    const save = s.host.querySelector('[data-save]');
    s.host.querySelector('.fx').classList.add('fx-small');
    save.classList.remove('primary'); save.classList.add('danger');
    s.body.innerHTML = `<p style="font-size:14px;line-height:1.5">The name, company, message and answers stored here are deleted for good.${entry.matched ? ' The lead stays in your figures.' : ''} Your inbox and your CRM keep their own copies.</p>`;
  }

  // Leads someone removed (a test, spam, a share click): out of every figure, listed here so they can be restored.
  function removedCard(c, list, named) {
    if (!Array.isArray(list) || !list.length) return '';
    return c.card({ title: 'Removed from leads', icon: 'leads', right: plural(list.length, 'lead'), cls: 'pg-leads-removed', body: c.table({
      cols: [{ label: 'When' }, { label: 'Type' }].concat(named ? [{ label: 'Name' }] : [], { label: 'Page', strong: true }, { label: 'Removed by' }, { label: 'Note' }, { label: 'Restore', srOnly: true }),
      rows: list.map(r => [r.when, { html: c.pill(TYPE[r.type][0], TYPE[r.type][1]), sort: r.type }].concat(named ? [nameCell(c, r.entry, r.when)] : [], r.page, { html: `${c.esc(r.removedBy)}<span class="muted" style="display:block;font-size:12px">${c.esc(r.removedWhen)}</span>`, sort: r.removedBy },
        r.note ? r.note : { html: '', sort: '' },
        { html: `<button type="button" class="btn quiet lead-x" data-lead-restore="${c.esc(r.id)}" aria-label="Restore the ${c.esc(r.type.toLowerCase())} lead from ${c.esc(r.when)}">Restore</button>`, sort: '' }))
    }) + c.muted('These are left out of every lead figure. Restore one to count it again.') });
  }

  // After a remove or restore: fetch the period again, draw the page, and put focus on the nearest control.
  async function refresh(focusSels) {
    const st = Proto.state || {};
    try { Proto.dropCache(); await Proto.load(st.p, st.range, { force: true }); }
    catch (err) { window.dispatchEvent(new HashChangeEvent('hashchange')); return; } // the shell's own loading, error and sign-in paths
    Proto.rerender();
    for (const sel of focusSels) {
      const el = [...document.querySelectorAll(sel)].find(x => x.getClientRects().length && !x.disabled);
      if (el) { el.focus(); return; }
    }
  }

  function confirmRemove(opener, row, named) {
    const c = Proto.c;
    let busy = false;
    const s = Proto.sheet({ opener, title: 'Remove this lead?', saveLabel: 'Remove lead', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const note = s.body.querySelector('#lead-note').value.trim();
      if (note.length > 200) { err('Keep the note to 200 characters.', s.body.querySelector('#lead-note')); return false; }
      busy = true; save.textContent = 'Removing'; save.setAttribute('aria-disabled', 'true');
      Proto.setLeadRemoved(row.id, true, note).then(r => {
        busy = false; save.textContent = 'Remove lead'; save.removeAttribute('aria-disabled');
        if (!r.ok) { err(r.message || 'Could not remove it. Try again.'); return; }
        s.close();
        refresh([`[data-lead-remove]`, '[data-lead-restore]']);
      });
      return false;
    } });
    const save = s.host.querySelector('[data-save]');
    s.host.querySelector('.fx').classList.add('fx-small');
    save.classList.remove('primary'); save.classList.add('danger');
    s.body.innerHTML = `<p style="font-size:14px;line-height:1.5">The ${c.esc(row.type.toLowerCase())} lead from <strong>${c.esc(row.when)}</strong> on ${c.esc(row.page || 'this site')} is left out of every lead figure, for everyone who signs in. The visit stays in Traffic, and you can restore it under Removed from leads.</p>
      <label class="fl" for="lead-note" style="margin-top:12px">Why (optional)</label><input id="lead-note" type="text" maxlength="200" placeholder="For example: a test, spam, or a share button"${named ? ' aria-describedby="lead-note-help"' : ''}>${named ? '<p class="fe-help" id="lead-note-help">Do not type names here. Notes are not deleted after 90 days.</p>' : ''}`;
  }

  Proto.register('leads', {
    summary({ d, c }) {
      const L = d.leads, T = d.traffic || {}, small = !L.dTotal || L.dTotal[2] === 'small', ks = countedOf(L);
      const kinds = ks.map(k => [k.name, L[k.key] - L.prev[k.key]]);
      const change = L.total - L.prev.total;
      const up = kinds.slice().sort((a, b) => b[1] - a[1])[0], down = kinds.slice().sort((a, b) => a[1] - b[1])[0];
      const vs = small
        ? `, against ${plural(L.prev.total, 'lead')} in the ${d.label} before.`
        : change > 0 ? `, up ${change.toLocaleString('en-US')} from the ${d.label} before.${ks.length > 1 && up[1] > 0 ? ` ${up[0]} drove most of it, <strong>up ${up[1].toLocaleString('en-US')}</strong>.` : ''}`
        : change < 0 ? `, down ${(-change).toLocaleString('en-US')} from the ${d.label} before.${ks.length > 1 && down[1] < 0 ? ` ${down[0]} fell the most, down ${(-down[1]).toLocaleString('en-US')}.` : ''}`
        : `, the same as the ${d.label} before.`;
      const srcLeads = (T.sources || []).filter(s => s[2] > 0).sort((a, b) => b[2] - a[2]);
      const pageLeads = (T.pages || []).filter(r => r[5] > 0).sort((a, b) => b[5] - a[5]).map(r => [{ html: c.pageLink(r[0]) }, r[5], r[2] >= SMALL ? `${Math.round(r[5] / r[2] * 1000) / 10}% of its ${plural(r[2], 'visitor')} became a lead` : `${plural(r[2], 'visitor')}`]);
      const phone = ((L.byDevice || []).find(r => r[0] === 'Phone') || ['Phone', 0])[1];
      const deviceHead = L.total >= SMALL
        ? `<div class="big2">${pct(phone, L.total)}%<small>of leads came from phones</small></div>`
        : `<div class="big2">${phone}<small>of ${plural(L.total, 'lead')} came from phones</small></div>`;
      const pf = pinned(d);
      const noLeads = !L.total && !(L.prev && L.prev.total);
      const SERIES = { forms: L.formsByDay, calls: L.callsByDay, emails: L.emailsByDay }, DELTA = { forms: L.dForms, calls: L.dCalls, emails: L.dEmails };
      const stack = ks.length > 1 ? ks.map(k => ({ name: k.name, values: SERIES[k.key] })) : null;
      const leadsChart = c.card({ title: 'Leads ' + c.byUnit(d.unit), right: d.label, body: L.total ? c.bars(Object.assign({ series: L.byDay, unit: d.unit, noun: 'lead' }, stack ? { stack } : {})) : c.empty('No leads recorded yet.') });
      const first = ks[0], rest = ks.slice(1);
      const split = ks.length > 1 ? ` <strong>${plural(L[first.key], `was a ${NOUN[first.type][0]}`, `were ${NOUN[first.type][1]}`)}</strong>${rest.length ? (rest.length > 1 ? ', ' : ' and ') + and(rest.map(k => plural(L[k.key], NOUN[k.type][0], NOUN[k.type][1]))) : ''}.` : '';
      return wrap(c, L, [
        c.hl(noLeads ? `No leads recorded yet in the last ${d.label}. A lead is ${ks.length > 1 ? and(ks.map(k => k.what)).replace(/ and (?=[^,]*$)/, ' or ') : first.what}.` : `You got <strong>${plural(L.total, 'lead')}</strong> in the last ${d.label}${vs}${split}`),
        c.tiles([c.tile({ label: 'Leads', icon: 'leads', value: L.total, delta: L.dTotal, spark: L.byDay })]
          .concat(ks.length > 1 ? ks.map(k => c.tile({ label: k.name, icon: k.icon, value: L[k.key], delta: DELTA[k.key], spark: SERIES[k.key], go: k.page }))
            : typeof L.rate === 'number' ? [c.tile({ label: 'Lead rate', icon: 'traffic', value: L.rate, unit: '% of visitors', delta: rateDelta(L) })] : [])),
        pf ? c.row('21', leadsChart, c.card({ title: 'Target', go: 'traffic/funnels' + (pf.id ? `?funnel=${encodeURIComponent(pf.id)}` : ''), link: 'Funnels', body: targetCard(c, pf) })) : c.row('1', leadsChart),
        c.row('111',
          c.card({ title: 'Where leads came from', icon: 'traffic', go: 'traffic/sources', link: 'Sources', body: srcLeads.length ? c.list(srcLeads.map(s => [s[0], s[2], `${plural(s[1], 'visitor')}, ${shareOr(s[2], L.total, 'leads')}`]), { max: 5 }) : c.empty('No leads in this period.') }),
          c.card({ title: 'Pages that bring leads', icon: 'eye', go: 'traffic/pages', link: 'Pages', body: pageLeads.length ? c.list(pageLeads, { max: 5 }) : c.empty('No leads in this period.') }),
          c.card({ title: 'Leads by device', icon: 'device', body: L.total ? deviceHead + c.list(L.byDevice.map(([n, v]) => [n, v, shareOr(v, L.total, 'leads')])) : c.empty('No leads in this period.') })
        ),
        notCountedNote(c, L)
      ]);
    },

    pages: {
      all({ d, c }) {
        const L = d.leads, log = L.log, named = L.entries === true; // every lead in the period, newest first
        const rm = r => ({ html: `<button type="button" class="btn quiet lead-x" data-lead-remove="${c.esc(r.id || '')}" aria-label="Remove the ${c.esc(r.type.toLowerCase())} lead from ${c.esc(r.when)}"${r.id ? '' : ' disabled'}>Remove</button>`, sort: '' });
        const kw = r => r.keyword ? { html: `${c.esc(r.keyword)}<span class="muted" style="display:block;font-size:12px">${c.esc(r.campaign)}</span>`, sort: r.keyword } : { html: '', sort: '' };
        const tbl = rows => rows.length ? moreBtn(c.table({
          cols: [{ label: 'When' }, { label: 'Type' }].concat(named ? [{ label: 'Name' }] : [], { label: 'Page', strong: true }, { label: 'Source' }, { label: 'Campaign or keyword' }, { label: 'Remove', srOnly: true }),
          rows: rows.map(r => [{ html: c.esc(r.when), sort: r.t }, { html: c.pill(TYPE[r.type][0], TYPE[r.type][1]), sort: r.type }].concat(named ? [nameCell(c, r.entry, r.when)] : [], { html: c.pageLink(r.page), sort: r.page }, r.source, kw(r), rm(r))),
          max: PAGE
        }), rows.length) : c.empty('No leads of this type in this period.');
        const count = (shown, of, nouns) => `Showing ${shown.toLocaleString('en-US')} of ${plural(of, nouns[0], nouns[1])}, newest first.`;
        const pane = (key, rows, nouns) => `<div data-pane="type:${key}" data-total="${rows.length}" data-one="${nouns[0]}" data-many="${nouns[1]}">${tbl(rows)}${rows.length ? `<p class="muted pg-leads-count" aria-live="polite">${count(Math.min(PAGE, rows.length), rows.length, nouns)}</p>` : ''}</div>`;
        const byType = t => log.filter(r => r.type === t), ks = countedOf(L), split = breakdown(L, ks);
        return wrap(c, L, [
          c.hl(`<strong>${plural(L.total, 'lead')}</strong> in the last ${d.label}${split ? ': ' + split : ''}.${log[0] ? ` The newest came in on <strong>${c.esc(log[0].when)}</strong>.` : ''}`),
          c.card({ title: 'Lead log', icon: 'leads', right: d.label, cls: 'pg-leads-log', body: ks.length > 1
            ? c.seg('type', [['all', 'All']].concat(ks.map(k => [k.type, k.type])), 'all') + pane('all', log, ['lead', 'leads']) + ks.map(k => pane(k.type, byType(k.type), NOUN[k.type])).join('')
            : pane('all', log, ['lead', 'leads']) }),
          removedCard(c, L.removed, L.entries === true),
          c.note('Only Google Ads passes the search keyword into the link (utm_term), so only paid leads show one. Google does not pass the keyword for organic searches. The dashboard stores the lead event (when, which page, where the visitor came from)' + (named
            ? '. Names and messages are kept for up to 90 days, then deleted. Email addresses and phone numbers stay in your inbox.'
            : ', not what the visitor typed. Names, emails and messages stay in your inbox.'))
        ]);
      },

      forms({ d, c }) {
        const L = d.leads, F = L.formList || [];
        const started = F.reduce((a, f) => a + f.started, 0), submitted = F.reduce((a, f) => a + f.submitted, 0), failed = F.reduce((a, f) => a + f.failed, 0);
        const rate = pct(submitted, started), left = started - submitted;
        if (!L.forms && !started) return wrap(c, L, [c.hl(`No form submits recorded yet in the last ${d.label}.`), c.card({ title: 'Forms', icon: 'form', right: d.label, body: c.empty('No form submits recorded yet. A submit counts after your server confirms it got the form.') }), entriesCard(c, d)]);
        return wrap(c, L, [
          c.hl(`<strong>${plural(L.forms, 'form submit')}</strong> in the last ${d.label}. ` + (started >= SMALL ? `<strong>${rate}%</strong> of people who started a form sent it` : `<strong>${submitted} of ${started}</strong> people who started a form sent it`) + `, and <strong>${plural(failed, 'submit')}</strong> failed on the server.`),
          c.tiles([
            c.tile({ label: 'Submits', icon: 'form', value: L.forms, delta: L.dForms, spark: L.formsByDay }),
            c.tile({ label: 'Started', icon: 'cursor', value: started }),
            started >= SMALL ? c.tile({ label: 'Start to submit rate', icon: 'check', value: rate, unit: '%' }) : c.tile({ label: 'Start to submit', icon: 'check', value: submitted, unit: `of ${started}` }),
            c.tile({ label: 'Failed submits', icon: 'bolt', value: failed })
          ]),
          c.row('21',
            c.card({ title: 'Submits ' + c.byUnit(d.unit), right: d.label, body: c.bars({ series: L.formsByDay, unit: d.unit, noun: 'submit' }) }),
            c.card({ title: 'Started but not sent', icon: 'form', body: `<div class="big2">${left.toLocaleString('en-US')}<small>${left === 1 ? 'person' : 'people'}</small></div>` +
              c.muted('Began typing in a form and left without sending it.') +
              c.list(F.map(f => [f.name, f.started - f.submitted, f.started >= SMALL ? `${f.page}, ${100 - pct(f.submitted, f.started)}% left` : `${f.page}, ${f.started - f.submitted} of ${f.started} left`])) })
          ),
          c.row('1', c.card({ title: 'By form', icon: 'form', body: c.table({
            cols: [{ label: 'Form', strong: true }, { label: 'Page' }, { label: 'Started', num: true }, { label: 'Submitted', num: true, bar: true }, { label: 'Rate', num: true }],
            rows: F.map(f => [f.name, f.page, f.started, f.submitted, { html: f.started ? pct(f.submitted, f.started) + '%' : 'None', sort: pct(f.submitted, f.started) }]), sort: 3 }) })),
          entriesCard(c, d),
          c.note('A submit counts only after your server confirms it got the form. Clicking the button is not enough, so a submit that errors out shows up under Failed submits instead.')
        ]);
      },

      calls(ctx) { return clicksPage(ctx, 'call'); },
      emails(ctx) { return clicksPage(ctx, 'email'); }
    },

    hydrate(root, ctx) {
      const pg = root.querySelector('.pg-leads');
      if (pg && !pg.dataset.leadActions) {
        pg.dataset.leadActions = '1';
        pg.addEventListener('click', e => {
          const rmBtn = e.target.closest('[data-lead-remove]'), back = e.target.closest('[data-lead-restore]'), who = e.target.closest('[data-entry]');
          if (who) {
            e.stopPropagation();
            openEntry(who, who.dataset.entry);
          } else if (rmBtn) {
            e.stopPropagation();
            const row = ((ctx && ctx.d && ctx.d.leads && ctx.d.leads.log) || []).find(r => r.id === rmBtn.dataset.leadRemove);
            if (row) confirmRemove(rmBtn, row, ctx.d.leads.entries === true);
          } else if (back && back.getAttribute('aria-disabled') !== 'true') {
            e.stopPropagation();
            back.setAttribute('aria-disabled', 'true'); back.textContent = 'Restoring';
            Proto.setLeadRemoved(back.dataset.leadRestore, false).then(r => {
              if (!r.ok) { back.removeAttribute('aria-disabled'); back.textContent = 'Restore'; back.title = r.message || 'Could not restore it. Try again.'; return; }
              refresh(['[data-lead-restore]', '[data-lead-remove]']);
            });
          }
        });
      }
      root.querySelectorAll('.pg-leads-log [data-pane]').forEach(pageRows);
      const entries = root.querySelector('.pg-leads-entries');
      if (entries) { if (!entries.dataset.entriesReady) { entries.dataset.entriesReady = '1'; hydrateEntries(entries, ctx); } } else entryFilter = 'all';
    }
  });
})();
