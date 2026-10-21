/* Leads: summary, All leads, Forms, Calls, Emails. All figures SAMPLE, read from ctx.d.
   Every lead figure here is counted in proto-data.js from one fixed lead history, so the log, the breakdowns
   and the charts agree. Deltas come from the data as [dir, text] or [dir, text, 'small'] (under 20 events). */
(function () {
  const SMALL = 20; // spec section 2: under 20 events, no change claims and no shares
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
  const by = d => d.unit === 'week' ? 'by week' : 'by day';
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
    if (Proto.pinnedFunnel) return Proto.pinnedFunnel(d);
    const f = d.traffic.funnels.find(x => x.pinned) || d.traffic.funnels[0];
    return { name: f.name, target: f.target, steps: f.steps };
  }
  // Target card body, the same as on Summary: the pinned funnel's completion against its own target, and every step.
  function targetBody(c, f) {
    const steps = f.steps, first = steps[0][1], last = steps[steps.length - 1][1];
    const rate = first ? Math.round(last / first * 1000) / 10 : 0, ok = rate >= f.target;
    const scale = Math.max(f.target * 1.33, rate * 1.05, 0.1);
    const w = Math.min(rate / scale * 100, 100), t = Math.min(f.target / scale * 100, 100);
    const ladder = steps.map(([name, count, tgt], i) => {
      const row = `<div class="tg-step"><b>${c.fmt(count)}</b><span>${c.esc(name)}</span></div>`;
      if (!i) return row;
      const r = Math.round(count / (steps[i - 1][1] || 1) * 100), under = tgt && r < tgt;
      return `<div class="tg-link${under ? ' under' : ''}"><i></i><span>${r}% continued${tgt ? (under ? `, under the ${tgt}% target` : `, target ${tgt}%`) : ''}</span></div>${row}`;
    }).join('');
    return `<p style="font-size:13px;font-weight:600;margin-top:2px">${c.esc(f.name)}</p>
      <div class="tg-head"><div class="big2">${rate}<small>%</small></div><div class="tg-meta">${ok ? c.pill('good', '✓ On target') : c.pill('warn', '▼ Under target')}<span class="muted">Target ${f.target}%</span></div></div>
      <p class="muted tg-sub">${c.fmt(last)} of ${c.fmt(first)} finished all ${steps.length} steps</p>
      <div class="tg-bar"><b style="width:${w.toFixed(1)}%"></b><em style="left:${t.toFixed(1)}%"></em></div>
      <div class="tg-funnel">${ladder}</div>`;
  }

  const TYPE = { Form: ['acc', 'Form'], Call: ['neutral', 'Call'], Email: ['neutral', 'Email'] };
  const NOUN = { Form: ['form submit', 'form submits'], Call: ['phone click', 'phone clicks'], Email: ['email click', 'email clicks'] };
  const STYLE = `<style>
    .pg-leads-log .lseg { margin-top: 10px; max-width: 100%; overflow-x: auto; }
    .pg-leads-count { margin-top: 10px; }
    .pg-leads .tiles .v { overflow-wrap: break-word; }
    @container (max-width: 480px) { .pg-leads .tiles.n3 .v { font-size: 18px; } }
    .pg-leads .rows .r > span { min-width: 0; overflow-wrap: anywhere; }
  </style>`;
  const wrap = parts => `${STYLE}<div class="pg-leads" style="display:flex;flex-direction:column;gap:12px;min-width:0">${parts.join('')}</div>`;

  // Calls and Emails share one shape.
  function clicksPage({ d, c }, kind) {
    const L = d.leads, isCall = kind === 'call';
    const total = isCall ? L.calls : L.emails, series = isCall ? L.callsByDay : L.emailsByDay, dPair = isCall ? L.dCalls : L.dEmails;
    const noun = isCall ? 'phone click' : 'email click', link = isCall ? 'tel:' : 'mailto:';
    const pages = (isCall ? L.callPages : L.emailPages).filter(r => r[1] > 0).sort((x, y) => y[1] - x[1]);
    const b = busiest(d, series, 'click');
    const tiles = [c.tile({ label: isCall ? 'Phone clicks' : 'Email clicks', icon: isCall ? 'phone' : 'mail', value: total, delta: dPair, spark: series })];
    let side, hoursLine = '';
    if (isCall) {
      tiles.push(total >= SMALL
        ? c.tile({ label: 'From phones', icon: 'device', value: L.callsFromPhones, unit: '%' })
        : c.tile({ label: 'From phones', icon: 'device', value: L.callsPhone, unit: `of ${total}` }));
      tiles.push(c.tile({ label: b.label, icon: 'clock', value: b.value, unit: b.unit }));
      const hours = L.callsByHour, hp = peak(hours.map((v, h) => [hourName(h), v]));
      const first = hours.findIndex(v => v > 0), last = 23 - hours.slice().reverse().findIndex(v => v > 0);
      const hTile = !hp.max ? ['None', ''] : hp.names.length === 1 ? [hp.names[0].split(' ')[0], hp.names[0].split(' ')[1]] : hp.names.length === 2 ? ['Tie', `${hp.names[0]} and ${hp.names[1]}`] : ['Even', 'no single busiest hour'];
      tiles.push(c.tile({ label: 'Busiest hour', icon: 'clock', value: hTile[0], unit: hTile[1] }));
      hoursLine = !total ? 'No taps in this period.'
        : `Taps came between ${hourName(first)} and ${hourName(last)}. ` + (hp.names.length === 1 ? `Busiest at ${hp.names[0]}.` : hp.names.length === 2 ? `${hp.names[0]} and ${hp.names[1]} tied as the busiest hour.` : 'No single hour stands out.');
      side = c.card({ title: 'Clicks by hour', icon: 'clock', right: 'All days', body: c.bars({ series: hours, unit: 'hour', noun, short: true }) + c.muted(hoursLine) });
    } else {
      const addrs = L.emailAddresses;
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
      ? (total ? `People tapped your phone number <strong>${plural(total, 'time')}</strong> in the last ${d.label}, ${total >= SMALL ? `<strong>${L.callsFromPhones}%</strong> of them` : `<strong>${L.callsPhone} of ${total}</strong>`} on a phone. ${b.phrase}` : `No one tapped your phone number in the last ${d.label}.`)
      : (total ? `People tapped an email link <strong>${plural(total, 'time')}</strong> in the last ${d.label}. ${from} ${b.phrase}` : `No one tapped an email link in the last ${d.label}.`);
    const showShare = total >= SMALL;
    const cols = [{ label: 'Page', strong: true }, { label: isCall ? 'Phone clicks' : 'Email clicks', num: true, bar: true }].concat(showShare ? [{ label: 'Share', num: true }] : []);
    return wrap([
      c.hl(hl),
      c.tiles(tiles),
      c.row('21',
        c.card({ title: (isCall ? 'Phone clicks ' : 'Email clicks ') + by(d), right: d.label, body: c.bars({ series, unit: d.unit, noun }) }),
        side),
      c.row('1', c.card({ title: isCall ? 'Pages the call came from' : 'Pages the email came from', icon: 'eye', body: pages.length
        ? c.table({ cols, rows: pages.map(([pg, v]) => [pg, v].concat(showShare ? [{ html: pct(v, total) + '%', sort: v }] : [])), sort: 1 }) + (showShare ? '' : c.muted(`<span style="display:block;margin-top:10px">Shares show once there are ${SMALL} or more ${noun}s in the period.</span>`))
        : c.empty(`No ${noun}s in this period.`) })),
      c.note(isCall
        ? `A phone click is a tap on a <b>${link}</b> link, not a completed call. We can see the tap, not whether the call connected or how long it lasted.`
        : `An email click is a tap on a <b>${link}</b> link. It opens the visitor's email app. We cannot see whether they sent the email.`)
    ]);
  }

  Proto.register('leads', {
    summary({ d, c }) {
      const L = d.leads, T = d.traffic, small = L.dTotal[2] === 'small';
      const kinds = [['Form submits', 'forms'], ['Phone clicks', 'calls'], ['Email clicks', 'emails']].map(([name, k]) => [name, L[k] - L.prev[k]]);
      const change = L.total - L.prev.total;
      const up = kinds.slice().sort((a, b) => b[1] - a[1])[0], down = kinds.slice().sort((a, b) => a[1] - b[1])[0];
      const vs = small
        ? `, against ${plural(L.prev.total, 'lead')} in the ${d.label} before.`
        : change > 0 ? `, up ${change.toLocaleString('en-US')} from the ${d.label} before.${up[1] > 0 ? ` ${up[0]} drove most of it, <strong>up ${up[1].toLocaleString('en-US')}</strong>.` : ''}`
        : change < 0 ? `, down ${(-change).toLocaleString('en-US')} from the ${d.label} before.${down[1] < 0 ? ` ${down[0]} fell the most, down ${(-down[1]).toLocaleString('en-US')}.` : ''}`
        : `, the same as the ${d.label} before.`;
      const srcLeads = T.sources.filter(s => s[2] > 0).sort((a, b) => b[2] - a[2]);
      const pageLeads = T.pages.filter(r => r[5] > 0).sort((a, b) => b[5] - a[5]).map(r => [r[0], r[5], r[2] >= SMALL ? `${Math.round(r[5] / r[2] * 1000) / 10}% of its ${plural(r[2], 'visitor')} became a lead` : `${plural(r[2], 'visitor')}`]);
      const phone = (L.byDevice.find(r => r[0] === 'Phone') || ['Phone', 0])[1];
      const deviceHead = L.total >= SMALL
        ? `<div class="big2">${pct(phone, L.total)}%<small>of leads came from phones</small></div>`
        : `<div class="big2">${phone}<small>of ${plural(L.total, 'lead')} came from phones</small></div>`;
      return wrap([
        c.hl(`You got <strong>${plural(L.total, 'lead')}</strong> in the last ${d.label}${vs} <strong>${plural(L.forms, 'was a form submit', 'were form submits')}</strong>, ${plural(L.calls, 'phone click')} and ${plural(L.emails, 'email click')}.`),
        c.tiles([
          c.tile({ label: 'Leads', icon: 'leads', value: L.total, delta: L.dTotal, spark: L.byDay }),
          c.tile({ label: 'Form submits', icon: 'form', value: L.forms, delta: L.dForms, spark: L.formsByDay, go: 'leads/forms' }),
          c.tile({ label: 'Phone clicks', icon: 'phone', value: L.calls, delta: L.dCalls, spark: L.callsByDay, go: 'leads/calls' }),
          c.tile({ label: 'Email clicks', icon: 'mail', value: L.emails, delta: L.dEmails, spark: L.emailsByDay, go: 'leads/emails' })
        ]),
        c.row('21',
          c.card({ title: 'Leads ' + by(d), right: d.label, body: c.bars({ series: L.byDay, unit: d.unit, noun: 'lead', stack: [{ name: 'Form submits', values: L.formsByDay }, { name: 'Phone clicks', values: L.callsByDay }, { name: 'Email clicks', values: L.emailsByDay }] }) }),
          c.card({ title: 'Target', go: 'traffic/funnels', link: 'Funnels', body: targetBody(c, pinned(d)) })
        ),
        c.row('111',
          c.card({ title: 'Where leads came from', icon: 'traffic', go: 'traffic/sources', link: 'Sources', body: srcLeads.length ? c.list(srcLeads.map(s => [s[0], s[2], `${plural(s[1], 'visitor')}, ${shareOr(s[2], L.total, 'leads')}`]), { max: 5 }) : c.empty('No leads in this period.') }),
          c.card({ title: 'Pages that bring leads', icon: 'eye', go: 'traffic/pages', link: 'Pages', body: pageLeads.length ? c.list(pageLeads, { max: 5 }) : c.empty('No leads in this period.') }),
          c.card({ title: 'Leads by device', icon: 'device', body: deviceHead + c.list(L.byDevice.map(([n, v]) => [n, v, shareOr(v, L.total, 'leads')])) })
        )
      ]);
    },

    pages: {
      all({ d, c }) {
        const L = d.leads, log = L.log; // every lead in the period, newest first
        const kw = r => r.keyword ? { html: `${c.esc(r.keyword)}<span class="muted" style="display:block;font-size:12px">${c.esc(r.campaign)}</span>`, sort: r.keyword } : { html: '<span class="muted">None</span>', sort: '' };
        const tbl = rows => rows.length ? c.table({
          cols: [{ label: 'When' }, { label: 'Type' }, { label: 'Page', strong: true }, { label: 'Source' }, { label: 'Campaign or keyword' }],
          rows: rows.map(r => [{ html: c.esc(r.when), sort: r.t }, { html: c.pill(TYPE[r.type][0], TYPE[r.type][1]), sort: r.type }, r.page, r.source, kw(r)]),
          max: PAGE
        }).replace(/<button class="more" data-showmore>[^<]*<\/button>/, `<button class="more" data-leads-more>Show ${Math.min(PAGE, rows.length - PAGE)} more</button>`) : c.empty('No leads of this type in this period.');
        const count = (shown, of, nouns) => `Showing ${shown.toLocaleString('en-US')} of ${plural(of, nouns[0], nouns[1])}, newest first.`;
        const pane = (key, rows, nouns) => `<div data-pane="type:${key}" data-total="${rows.length}" data-one="${nouns[0]}" data-many="${nouns[1]}">${tbl(rows)}${rows.length ? `<p class="muted pg-leads-count" aria-live="polite">${count(Math.min(PAGE, rows.length), rows.length, nouns)}</p>` : ''}</div>`;
        const byType = t => log.filter(r => r.type === t);
        return wrap([
          c.hl(`<strong>${plural(L.total, 'lead')}</strong> in the last ${d.label}: ${plural(L.forms, 'form submit')}, ${plural(L.calls, 'phone click')} and ${plural(L.emails, 'email click')}.${log[0] ? ` The newest came in on <strong>${c.esc(log[0].when)}</strong>.` : ''}`),
          c.card({ title: 'Lead log', icon: 'leads', right: d.label, cls: 'pg-leads-log', body:
            c.seg('type', [['all', 'All'], ['Form', 'Form'], ['Call', 'Call'], ['Email', 'Email']], 'all') +
            pane('all', log, ['lead', 'leads']) +
            ['Form', 'Call', 'Email'].map(t => pane(t, byType(t), NOUN[t])).join('') }),
          c.note('Only Google Ads passes the search keyword into the link (utm_term), so only paid leads show one. Google does not pass the keyword for organic searches. The dashboard stores the lead event (when, which page, where the visitor came from), not what the visitor typed. Names, emails and messages stay in your inbox.')
        ]);
      },

      forms({ d, c }) {
        const L = d.leads, F = L.formList;
        const started = F.reduce((a, f) => a + f.started, 0), submitted = F.reduce((a, f) => a + f.submitted, 0), failed = F.reduce((a, f) => a + f.failed, 0);
        const rate = pct(submitted, started), left = started - submitted;
        return wrap([
          c.hl(`<strong>${plural(L.forms, 'form submit')}</strong> in the last ${d.label}. ` + (started >= SMALL ? `<strong>${rate}%</strong> of people who started a form sent it` : `<strong>${submitted} of ${started}</strong> people who started a form sent it`) + `, and <strong>${plural(failed, 'submit')}</strong> failed on the server.`),
          c.tiles([
            c.tile({ label: 'Submits', icon: 'form', value: L.forms, delta: L.dForms, spark: L.formsByDay }),
            c.tile({ label: 'Started', icon: 'cursor', value: started }),
            started >= SMALL ? c.tile({ label: 'Start to submit rate', icon: 'check', value: rate, unit: '%' }) : c.tile({ label: 'Start to submit', icon: 'check', value: submitted, unit: `of ${started}` }),
            c.tile({ label: 'Failed submits', icon: 'bolt', value: failed })
          ]),
          c.row('21',
            c.card({ title: 'Submits ' + by(d), right: d.label, body: c.bars({ series: L.formsByDay, unit: d.unit, noun: 'submit' }) }),
            c.card({ title: 'Started but not sent', icon: 'form', body: `<div class="big2">${left.toLocaleString('en-US')}<small>${left === 1 ? 'person' : 'people'}</small></div>` +
              c.muted('Began typing in a form and left without sending it.') +
              c.list(F.map(f => [f.name, f.started - f.submitted, f.started >= SMALL ? `${f.page}, ${100 - pct(f.submitted, f.started)}% left` : `${f.page}, ${f.started - f.submitted} of ${f.started} left`])) })
          ),
          c.row('1', c.card({ title: 'By form', icon: 'form', body: c.table({
            cols: [{ label: 'Form', strong: true }, { label: 'Page' }, { label: 'Started', num: true }, { label: 'Submitted', num: true, bar: true }, { label: 'Rate', num: true }],
            rows: F.map(f => [f.name, f.page, f.started, f.submitted, { html: f.started ? pct(f.submitted, f.started) + '%' : 'None', sort: pct(f.submitted, f.started) }]), sort: 3 }) })),
          c.note('A submit counts only after your server confirms it got the form. Clicking the button is not enough, so a submit that errors out shows up under Failed submits instead.')
        ]);
      },

      calls(ctx) { return clicksPage(ctx, 'call'); },
      emails(ctx) { return clicksPage(ctx, 'email'); }
    },

    // Lead log paging: 25 rows, then Show more adds 25 at a time. Sorting keeps the same number of rows showing.
    hydrate(root) {
      root.querySelectorAll('.pg-leads-log [data-pane]').forEach(pane => {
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
      });
    }
  });
})();
