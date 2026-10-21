/* Leads: summary, All leads, Forms, Calls, Emails. All figures SAMPLE, read from ctx.d. */
(function () {
  // Local helpers (proposals for shared components are noted in the builder report).

  // Signed number from a delta pair like ['up', 'Up 8, 24%'] or ['down', 'Down 1'].
  const signed = pair => { const m = String(pair[1]).match(/\d[\d,]*/); const v = m ? +m[0].replace(/,/g, '') : 0; return pair[0] === 'down' ? -v : pair[0] === 'up' ? v : 0; };
  // Spec rule: under 20 events in either period, the delta goes gray with "Small sample".
  const ss = (value, pair) => {
    if (!pair) return pair;
    const prev = value - signed(pair);
    return value < 20 || prev < 20 ? ['flat', pair[1].split(',')[0] + ', small sample'] : pair;
  };
  // Spread a total over weights (largest remainder) so breakdowns always add up to the tile total.
  const fit = (weights, total) => {
    const w = weights.map(x => Math.max(0, +x || 0)); const sum = w.reduce((a, b) => a + b, 0);
    if (!sum || !total) return w.map(() => 0);
    const raw = w.map(x => x / sum * total), out = raw.map(Math.floor);
    let rest = total - out.reduce((a, b) => a + b, 0);
    raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).forEach(([, i]) => { if (rest > 0 && w[i] > 0) { out[i]++; rest--; } });
    return out;
  };
  const fitRows = (rows, total) => { const v = fit(rows.map(r => r[1]), total); return rows.map((r, i) => [r[0], v[i]]); };
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
  const by = d => d.unit === 'week' ? 'by week' : 'by day';
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const hourName = h => h === 0 ? ['12', 'AM'] : h < 12 ? [String(h), 'AM'] : h === 12 ? ['12', 'PM'] : [String(h - 12), 'PM'];

  // Busiest weekday (day buckets) or busiest week (90 days, week buckets).
  function busiest(d, series) {
    const n = series.length, end = new Date(d.end + 'T12:00:00');
    const dateOf = i => { const x = new Date(end); x.setDate(x.getDate() - (n - 1 - i) * (d.unit === 'week' ? 7 : 1)); return x; };
    if (d.unit === 'week') {
      let bi = 0; series.forEach((v, i) => { if (v > series[bi]) bi = i; });
      const wk = dateOf(bi).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      return { label: 'Busiest week', value: wk, unit: plural(series[bi], 'click'), phrase: `The busiest week started <strong>${wk}</strong>.` };
    }
    const sums = [0, 0, 0, 0, 0, 0, 0]; series.forEach((v, i) => { sums[dateOf(i).getDay()] += v; });
    let bd = 1; sums.forEach((v, i) => { if (v > sums[bd]) bd = i; });
    return { label: 'Busiest day', value: DAYS[bd].slice(0, 3), unit: plural(sums[bd], 'click'), phrase: `The busiest day was <strong>${DAYS[bd]}</strong>.` };
  }
  // Funnel step with the biggest shortfall against its target, for the Target card note.
  function biggestDrop(d) {
    const f = (d.traffic.funnels || []).find(x => x.pinned) || (d.traffic.funnels || [])[0]; if (!f) return '';
    let worst = null;
    f.steps.forEach((s, i) => { if (!i || !s[2]) return; const rate = pct(s[1], f.steps[i - 1][1]); const gap = s[2] - rate; if (!worst || gap > worst.gap) worst = { name: s[0], rate, tgt: s[2], gap }; });
    return worst && worst.gap > 0 ? `Biggest drop: only ${worst.rate}% go on to "${worst.name}" (target ${worst.tgt}%).` : 'Every funnel step is on target.';
  }

  const TYPE = { Form: ['acc', 'Form'], Call: ['neutral', 'Call'], Email: ['neutral', 'Email'] };
  const NOUN = { Form: ['form submit', 'form submits'], Call: ['phone click', 'phone clicks'], Email: ['email click', 'email clicks'] };

  // Calls and Emails share one shape.
  function clicksPage({ d, c }, kind) {
    const L = d.leads, isCall = kind === 'call';
    const total = isCall ? L.calls : L.emails, series = isCall ? L.callsByDay : L.emailsByDay, dPair = isCall ? L.dCalls : L.dEmails;
    const noun = isCall ? 'phone click' : 'email click', link = isCall ? 'tel:' : 'mailto:';
    const pages = fitRows(isCall ? L.callPages : L.emailPages, total);
    const b = busiest(d, series);
    const tiles = [c.tile({ label: isCall ? 'Phone clicks' : 'Email clicks', icon: isCall ? 'phone' : 'mail', value: total, delta: ss(total, dPair), spark: series })];
    let side;
    if (isCall) {
      tiles.push(c.tile({ label: 'From phones', icon: 'device', value: L.callsFromPhones, unit: '%' }));
      tiles.push(c.tile({ label: b.label, icon: 'clock', value: b.value, unit: b.unit }));
      // callsByHour is rounded per hour, so it can miss the calls total (or be all zero at 7 days).
      // Use it as is when it adds up; otherwise spread the total over the 90 day shape.
      const hours = L.callsByHour.reduce((a, b) => a + b, 0) === total ? L.callsByHour.slice() : fit(Proto.data(90).leads.callsByHour, total);
      const shape = Proto.data(90).leads.callsByHour; // ties go to the hour that is busiest over the long run
      let bh = 0; hours.forEach((v, i) => { if (v > hours[bh] || (v === hours[bh] && shape[i] > shape[bh])) bh = i; });
      const [hv, hu] = hourName(bh);
      const first = hours.findIndex(v => v > 0), last = 23 - hours.slice().reverse().findIndex(v => v > 0);
      tiles.push(c.tile({ label: 'Busiest hour', icon: 'clock', value: hv, unit: hu }));
      side = c.card({ title: 'Clicks by hour', icon: 'clock', right: 'All days', body: c.bars({ series: hours, unit: 'hour', noun, short: true }) + c.muted(total ? `Taps came between ${hourName(first).join(' ')} and ${hourName(last).join(' ')}. Busiest at ${hv} ${hu}.` : 'No taps in this period.') });
    } else {
      const addrs = fitRows(L.emailAddresses, total);
      const top = pages.slice().sort((x, y) => y[1] - x[1])[0];
      tiles.push(c.tile({ label: b.label, icon: 'clock', value: b.value, unit: b.unit }));
      tiles.push(c.tile({ label: 'Top page', icon: 'eye', value: top ? top[0] : 'None', unit: top ? plural(top[1], 'click') : '' }));
      side = addrs.length > 1
        ? c.card({ title: 'Which address', icon: 'mail', body: c.list(addrs.map(([a, v]) => [a, v, `${pct(v, total)}% of email clicks`])) })
        : c.card({ title: 'Address', icon: 'mail', body: c.muted('The site shows one email address, so every click goes to it.') });
    }
    const topPage = pages.slice().sort((x, y) => y[1] - x[1])[0];
    const hl = total
      ? `People tapped an email link <strong>${plural(total, 'time')}</strong> in the last ${d.label}. Most came from <strong>${topPage[0]}</strong>. ${b.phrase}`
      : `No one tapped an email link in the last ${d.label}.`;
    const hlCall = `People tapped your phone number <strong>${plural(total, 'time')}</strong> in the last ${d.label}, <strong>${L.callsFromPhones}%</strong> of them on a phone. ${total ? b.phrase : ''}`;
    return [
      c.hl(isCall ? hlCall : hl),
      c.tiles(tiles),
      c.row('21',
        c.card({ title: (isCall ? 'Phone clicks ' : 'Email clicks ') + by(d), right: d.label, body: c.bars({ series, unit: d.unit, noun }) }),
        side),
      c.row('1', c.card({ title: isCall ? 'Pages the call came from' : 'Pages the email came from', icon: 'eye', body: c.table({
        cols: [{ label: 'Page', strong: true }, { label: isCall ? 'Phone clicks' : 'Email clicks', num: true, bar: true }, { label: 'Share', num: true }],
        rows: pages.filter(r => r[1] > 0).sort((x, y) => y[1] - x[1]).map(([pg, v]) => [pg, v, { html: pct(v, total) + '%', sort: v }]), sort: 1 }) })),
      c.note(isCall
        ? `A phone click is a tap on a <b>${link}</b> link, not a completed call. We can see the tap, not whether the call connected or how long it lasted.`
        : `An email click is a tap on a <b>${link}</b> link. It opens the visitor's email app. We cannot see whether they sent the email.`)
    ].join('');
  }

  Proto.register('leads', {
    summary({ d, c }) {
      const L = d.leads, T = d.traffic;
      const kinds = [['Form submits', L.dForms, L.forms], ['Phone clicks', L.dCalls, L.calls], ['Email clicks', L.dEmails, L.emails]];
      const driver = kinds.slice().sort((a, b) => signed(b[1]) - signed(a[1]))[0];
      const change = signed(L.dTotal);
      const drove = change > 0 && signed(driver[1]) > 0
        ? ` ${driver[0]} drove most of it, <strong>up ${signed(driver[1]).toLocaleString('en-US')}</strong>.`
        : change < 0 ? ` ${kinds.slice().sort((a, b) => signed(a[1]) - signed(b[1]))[0][0]} fell the most.` : '';
      const srcLeads = T.sources.filter(s => s[2] > 0).sort((a, b) => b[2] - a[2]);
      const pageLeads = T.pages.map(r => [r[0], r[5], `${pct(r[5], r[2])}% of its visitors became a lead`]).filter(r => r[1] > 0).sort((a, b) => b[1] - a[1]);
      const phone = (L.byDevice.find(r => r[0] === 'Phone') || ['Phone', 0])[1];
      return [
        c.hl(`You got <strong>${plural(L.total, 'lead')}</strong> in the last ${d.label}, ${L.dTotal[1].split(',')[0].toLowerCase()} from the ${d.label} before.${drove} <strong>${plural(L.forms, 'was a form submit', 'were form submits')}</strong>, ${plural(L.calls, 'phone click')} and ${plural(L.emails, 'email click')}.`),
        c.tiles([
          c.tile({ label: 'Leads', icon: 'leads', value: L.total, delta: ss(L.total, L.dTotal), spark: L.byDay }),
          c.tile({ label: 'Form submits', icon: 'form', value: L.forms, delta: ss(L.forms, L.dForms), spark: L.formsByDay, go: 'leads/forms' }),
          c.tile({ label: 'Phone clicks', icon: 'phone', value: L.calls, delta: ss(L.calls, L.dCalls), spark: L.callsByDay, go: 'leads/calls' }),
          c.tile({ label: 'Email clicks', icon: 'mail', value: L.emails, delta: ss(L.emails, L.dEmails), spark: L.emailsByDay, go: 'leads/emails' })
        ]),
        c.row('21',
          c.card({ title: 'Leads ' + by(d), right: d.label, body: c.bars({ series: L.byDay, unit: d.unit, noun: 'lead', stack: [{ name: 'Form submits', values: L.formsByDay }, { name: 'Phone clicks', values: L.callsByDay }, { name: 'Email clicks', values: L.emailsByDay }] }) }),
          c.card({ title: 'Target', go: 'traffic/funnels', link: 'Funnels', body: c.target({ rate: L.rate, target: L.target, steps: (Proto.pinnedFunnel ? Proto.pinnedFunnel(d).steps : d.traffic.funnels[0].steps).slice(1) }) })
        ),
        c.row('111',
          c.card({ title: 'Where leads came from', icon: 'traffic', go: 'traffic/sources', link: 'Sources', body: c.list(srcLeads.map(s => [s[0], s[2], `${plural(s[1], 'visitor')}, ${pct(s[2], L.total)}% of leads`]), { max: 5 }) }),
          c.card({ title: 'Pages that bring leads', icon: 'eye', go: 'traffic/pages', link: 'Pages', body: c.list(pageLeads, { max: 5 }) }),
          c.card({ title: 'Leads by device', icon: 'device', body: `<div class="big2">${pct(phone, L.total)}%<small>of leads came from phones</small></div>` + c.list(L.byDevice.map(([n, v]) => [n, v, `${pct(v, L.total)}%`])) })
        )
      ].join('');
    },

    pages: {
      all({ d, c }) {
        const L = d.leads;
        const stamp = w => { const t = new Date(w.replace(',', ', 2026,')).getTime(); return isNaN(t) ? 0 : t; };
        const log = L.log.slice(0, Math.min(25, L.total)).map(r => ({ ...r, t: stamp(r.when) })).sort((a, b) => b.t - a.t);
        const counts = { Form: L.forms, Call: L.calls, Email: L.emails };
        const tbl = rows => rows.length ? c.table({
          cols: [{ label: 'When' }, { label: 'Type' }, { label: 'Page', strong: true }, { label: 'Source' }, { label: 'Campaign or keyword' }],
          rows: rows.map(r => [{ html: c.esc(r.when), sort: r.t }, { html: c.pill(TYPE[r.type][0], TYPE[r.type][1]), sort: r.type }, r.page, r.source, r.keyword ? r.keyword : { html: '<span class="muted">None</span>', sort: '' }]),
          max: 25
        }) : c.empty('No leads of this type in this period.');
        const pane = (key, rows, of, nouns) => `<div data-pane="type:${key}">${tbl(rows)}<p class="muted pg-leads-count">Showing the newest ${plural(rows.length, nouns[0], nouns[1])} of ${of.toLocaleString('en-US')}, newest first.</p></div>`;
        const byType = t => log.filter(r => r.type === t);
        return [
          `<style>.pg-leads-log .lseg { margin-top: 10px; max-width: 100%; overflow-x: auto; } .pg-leads-count { margin-top: 10px; }</style>`,
          c.hl(`<strong>${plural(L.total, 'lead')}</strong> in the last ${d.label}: ${plural(L.forms, 'form submit')}, ${plural(L.calls, 'phone click')} and ${plural(L.emails, 'email click')}. The newest came in on <strong>${log[0] ? log[0].when : 'no date'}</strong>.`),
          c.card({ title: 'Lead log', icon: 'leads', right: d.label, cls: 'pg-leads-log', body:
            c.seg('type', [['all', 'All'], ['Form', 'Form'], ['Call', 'Call'], ['Email', 'Email']], 'all') +
            pane('all', log, L.total, ['lead', 'leads']) +
            ['Form', 'Call', 'Email'].map(t => pane(t, byType(t), counts[t], NOUN[t])).join('') }),
          c.note('The dashboard stores the lead event (when, which page, where the visitor came from), not what the visitor typed. Names, emails and messages stay in your inbox.')
        ].join('');
      },

      forms({ d, c }) {
        const L = d.leads, F = L.formList;
        const started = F.reduce((a, f) => a + f.started, 0), submitted = F.reduce((a, f) => a + f.submitted, 0), failed = F.reduce((a, f) => a + f.failed, 0);
        const rate = pct(submitted, started), left = started - submitted;
        return [
          c.hl(`<strong>${plural(L.forms, 'form submit')}</strong> in the last ${d.label}. <strong>${rate}%</strong> of people who started a form sent it, and <strong>${plural(failed, 'submit')}</strong> failed on the server.`),
          c.tiles([
            c.tile({ label: 'Submits', icon: 'form', value: L.forms, delta: ss(L.forms, L.dForms), spark: L.formsByDay }),
            c.tile({ label: 'Started', icon: 'cursor', value: started }),
            c.tile({ label: 'Start to submit rate', icon: 'check', value: rate, unit: '%' }),
            c.tile({ label: 'Failed submits', icon: 'bolt', value: failed })
          ]),
          c.row('21',
            c.card({ title: 'Submits ' + by(d), right: d.label, body: c.bars({ series: L.formsByDay, unit: d.unit, noun: 'submit' }) }),
            c.card({ title: 'Started but not sent', icon: 'form', body: `<div class="big2">${left.toLocaleString('en-US')}<small>${left === 1 ? 'person' : 'people'}</small></div>` +
              c.muted('Began typing in a form and left without sending it.') +
              c.list(F.map(f => [f.name, f.started - f.submitted, `${f.page}, ${100 - pct(f.submitted, f.started)}% left`])) })
          ),
          c.row('1', c.card({ title: 'By form', icon: 'form', body: c.table({
            cols: [{ label: 'Form', strong: true }, { label: 'Page' }, { label: 'Started', num: true }, { label: 'Submitted', num: true, bar: true }, { label: 'Rate', num: true }],
            rows: F.map(f => [f.name, f.page, f.started, f.submitted, { html: pct(f.submitted, f.started) + '%', sort: pct(f.submitted, f.started) }]), sort: 3 }) })),
          c.note('A submit counts only after your server confirms it got the form. Clicking the button is not enough, so a submit that errors out shows up under Failed submits instead.')
        ].join('');
      },

      calls(ctx) { return clicksPage(ctx, 'call'); },
      emails(ctx) { return clicksPage(ctx, 'email'); }
    }
  });
})();
