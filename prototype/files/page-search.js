/* Search: Google search, paid keywords, page speed, keyword research. All figures SAMPLE (ctx.d). */
(function () {
  // Local helpers (candidates for proto-components.js, see report)
  const rate = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;            // percent, 1 decimal
  const pctTxt = x => (Math.round(x * 10) / 10).toFixed(1) + '%';
  const SMALL = 20;                                                        // shared rule: under 20 events in either period, gray with "small sample"
  // The data gives only a percent change per query and page, not the earlier click counts, so the earlier
  // period is worked back from the percent here. Tiles and the summary use the data's own small flag instead.
  const before = (count, pct) => pct <= -100 ? 0 : count / (1 + pct / 100);
  const isSmall = (count, pct) => count < SMALL || before(count, pct) < SMALL;
  const ARROW = { up: '&#9650;', down: '&#9660;', flat: '&#9644;' };
  // Change in clicks (percent), gray with "small sample" when either period is under 20.
  const change = (pct, count) => {
    const dir = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
    const txt = pct === 0 ? 'Flat' : (pct > 0 ? 'Up ' : 'Down ') + Math.abs(pct) + '%';
    if (isSmall(count, pct)) return { html: `<span class="delta flat">${ARROW[dir]} ${txt}</span><span class="pg-search-small">small sample</span>`, sort: pct };
    return { html: `<span class="delta ${dir}">${ARROW[dir]} ${txt}</span>`, sort: pct };
  };
  // Flags in words. Rising and Falling need 20 or more clicks in both periods so small numbers do not raise alarms.
  const flags = (clicks, impressions, pct) => {
    const out = [];
    if (!isSmall(clicks, pct) && pct >= 10) out.push(['good', 'Rising']);
    if (!isSmall(clicks, pct) && pct <= -10) out.push(['bad', 'Falling']);
    if (impressions >= 1000 && rate(clicks, impressions) < 2) out.push(['warn', 'High impressions, low clicks']);
    return out.length ? { html: `<span class="pg-search-flags">${out.map(([k, t]) => `<span class="pill ${k}">${t}</span>`).join('')}</span>`, sort: out.map(f => f[1]).join(' ') } : '';
  };
  // Google thresholds. Returns 0 good, 1 needs work, 2 poor.
  const grade = (v, good, poor, higherBetter) => higherBetter ? (v >= good ? 0 : v >= poor ? 1 : 2) : (v <= good ? 0 : v <= poor ? 1 : 2);
  const speedGrades = r => ({ score: grade(r[1], 90, 50, true), lcp: grade(r[3], 2.5, 4), inp: grade(r[4], 200, 500), cls: grade(r[5], 0.1, 0.25) });
  const STATUS = [['good', 'Good'], ['warn', 'Needs work'], ['bad', 'Poor']];
  const worst = r => { const g = speedGrades(r); return Math.max(g.score, g.lcp, g.inp, g.cls); };
  const statusPill = (c, r) => { const s = STATUS[worst(r)]; return c.pill(s[0], s[1]); };
  const metric = (text, g) => ({ html: `<span class="pg-search-m g${g}">${text}</span>`, sort: parseFloat(text) });
  const ringRow = (c, r) => `<div class="pg-search-ringrow">${c.ring(r[1])}<span class="pg-search-page">${c.esc(r[0])}</span>${statusPill(c, r)}</div>`;

  const STYLE = `<style>
    .pg-search-small { display: block; font-size: 11px; color: var(--ink-3); font-weight: 500; margin-top: 2px; }
    .pg-search-flags { display: inline-flex; flex-wrap: wrap; gap: 4px; }
    .pg-search-m.g0 { color: var(--good); } .pg-search-m.g1 { color: var(--warn-ink); } .pg-search-m.g2 { color: var(--bad); font-weight: 650; }
    .pg-search-ringrow { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 12px; padding: 8px 0; border-top: 1px solid var(--line); font-size: 13px; }
    .pg-search-ringrow:first-child { border-top: 0; padding-top: 2px; }
    .pg-search-page { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pg-search .pill.bad { color: color-mix(in srgb, var(--bad), var(--ink) 35%); }
    .pg-search .locked h2 { font-size: 16px; margin: 0 0 6px; }
    .pg-search-off { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
    .pg-search-fix { display: grid; grid-template-columns: 1fr auto; gap: 2px 12px; padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-search-fix:first-child { border-top: 0; padding-top: 2px; }
    .pg-search-fix b { font-size: 13.5px; font-weight: 600; }
    .pg-search-fix .muted { grid-column: 1; }
    .pg-search-fix .pill { grid-row: 1 / span 2; grid-column: 2; align-self: center; }
    .pg-search-status { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .pg-search-status p { font-size: 14px; font-weight: 600; line-height: 1.4; }
    .pg-search-src { margin-bottom: 4px; }
    .pg-search-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; }
    .pg-search-bar .note { flex: 1 1 260px; }
    .pg-search .tbl td .ring { width: 34px; height: 34px; font-size: 11.5px; }
    @container (max-width: 720px) {
      .pg-search-fix { grid-template-columns: 1fr; }
      .pg-search-fix .pill { grid-row: auto; grid-column: 1; justify-self: start; margin-top: 4px; }
      .pg-search-status { flex-direction: column; }
    }
  </style>`;
  // Same look as c.locked, but the title is an h2 so the heading order under the page title stays clean.
  const lockedBox = (c, { title, body, action }) => `<div class="locked"><div class="lk">${c.icon('lock', '')}</div><h2>${c.esc(title)}</h2><p>${body}</p>${action || ''}</div>`;
  const wrap = html => `${STYLE}<div class="pg-search" style="display:flex;flex-direction:column;gap:12px">${html}</div>`;

  const queryRows = (c, S) => S.queries.map(([q, cl, im, pos, ch]) => [q, cl, im, { html: pctTxt(rate(cl, im)), sort: rate(cl, im) }, { html: pos.toFixed(1), sort: pos }, change(ch, cl), flags(cl, im, ch)]);
  const pageRows = (c, S) => S.pages.map(([pg, cl, im, pos, ch, leads]) => [pg, cl, im, { html: pctTxt(rate(cl, im)), sort: rate(cl, im) }, { html: pos.toFixed(1), sort: pos }, change(ch, cl), leads, flags(cl, im, ch)]);
  const baseCols = first => [{ label: first, strong: true }, { label: 'Clicks', num: true, bar: true }, { label: 'Impressions', num: true }, { label: 'Click rate', num: true }, { label: 'Position', num: true }, { label: 'Change in clicks', num: true }];

  Proto.register('search', {
    summary({ d, c, role }) {
      const S = d.search;
      const keyGo = !S.dataforseo && role !== 'client';
      const top = S.queries.slice().sort((a, b) => b[1] - a[1])[0];
      const slow = S.speed.filter(r => r[1] < 90);
      const worstPage = S.speed.slice().sort((a, b) => a[1] - b[1])[0];
      const chg = S.dClicks[1].toLowerCase();
      const paidLeads = S.paid.filter(k => k[3] > 0).sort((a, b) => b[3] - a[3]);
      return wrap([
        c.note(c.esc(S.lagNote)),
        c.hl(`Google sent <strong>${c.fmt(S.clicks)} clicks</strong> in the last ${d.label}, ${chg} from the ${d.label} before. People searched for <strong>"${c.esc(top[0])}"</strong> most, with <strong>${c.fmt(top[1])} clicks</strong>. ` +
          (slow.length ? `<strong>${slow.length} of ${S.speed.length} pages</strong> are slow on phones, and ${c.esc(worstPage[0])} is the slowest at <strong>${worstPage[1]} of 100</strong>.` : `Every page scores 90 or better on phones.`)),
        c.tiles([
          c.tile({ label: 'Google clicks', icon: 'search', value: S.clicks, delta: S.dClicks, spark: S.byDay }),
          c.tile({ label: 'Impressions', icon: 'eye', value: S.impressions, delta: S.dImpressions }),
          c.tile({ label: 'Click rate', icon: 'cursor', value: S.ctr, unit: '%', delta: S.dCtr }),
          c.tile({ label: 'Average position', icon: 'rank', value: S.position.toFixed(1), delta: S.dPosition })
        ]),
        c.row('21',
          c.card({ title: 'Google clicks by day', right: d.label, body: c.bars({ series: S.byDay, unit: d.unit, noun: 'click' }) }),
          c.card({ title: 'Page speed', icon: 'bolt', go: 'search/speed', link: 'Page speed', body:
            `<div class="big2">${slow.length}<small>of ${S.speed.length} pages need work on phones</small></div>` +
            `<div style="margin-top:8px">${S.speed.slice(0, 4).map(r => ringRow(c, r)).join('')}</div>` })
        ),
        c.row('111',
          c.card({ title: 'Top queries', icon: 'search', go: 'search/google', link: 'Google search', body:
            c.list(S.queries.slice().sort((a, b) => b[1] - a[1]).slice(0, 4).map(q => [q[0], q[1], `${pctTxt(rate(q[1], q[2]))} click rate, position ${q[3].toFixed(1)}`])) }),
          c.card({ title: 'Paid keywords that brought leads', icon: 'leads', go: 'search/paid', link: 'Paid keywords', body:
            paidLeads.length ? c.list(paidLeads.slice(0, 4).map(k => [k[0], k[3], `${c.fmt(k[2])} visitors from ${k[1]}`])) : c.empty(`No paid keyword brought a lead in the last ${d.label}.`) }),
          c.card({ title: 'Keyword research', icon: 'idea', go: keyGo ? 'settings/connections' : 'search/research', link: S.dataforseo ? 'Open' : keyGo ? 'Add a key in Settings' : 'Learn more', body:
            S.dataforseo ? `<div class="pg-search-off">${c.pill('good', 'On')}</div>${c.muted('Search volume and difficulty for your keywords are ready.')}` :
            `<div class="pg-search-off">${c.pill('neutral', 'Off')}<span class="muted">Not turned on</span></div>` +
            `<p class="muted" style="margin-top:10px">Adds how many people search each phrase, how hard it is to rank, and the keywords competitors rank for that you do not.</p>` })
        )
      ].join(''));
    },

    pages: {
      google({ d, c }) {
        const S = d.search;
        const qCols = [...baseCols('Search'), { label: 'Flag' }];
        const pCols = [...baseCols('Page'), { label: 'On-site leads', num: true }, { label: 'Flag' }];
        return wrap([
          c.note(c.esc(S.lagNote)),
          c.card({ title: `Google search, last ${d.label}`, icon: 'search', right: c.seg('gsearch', [['queries', 'Queries'], ['pages', 'Pages']], 'queries'), body:
            `<div data-pane="gsearch:queries">${c.table({ cols: qCols, rows: queryRows(c, S), sort: 1 })}` +
              `<p class="muted" style="margin-top:10px">Click rate is clicks divided by impressions. A lower position is better: 1 is the top result.</p></div>` +
            `<div data-pane="gsearch:pages" hidden>${c.table({ cols: pCols, rows: pageRows(c, S), sort: 1 })}` +
              `<p class="muted" style="margin-top:10px">On-site leads are leads that started on that page, counted by our own tracking. Google does not say which search a visitor used, so these are not tied to a query.</p></div>` })
        ].join(''));
      },

      paid({ d, c }) {
        const S = d.search;
        const rows = S.paid.map(([kw, camp, vis, leads]) => [kw, camp, vis, leads, { html: pctTxt(rate(leads, vis)), sort: rate(leads, vis) }]);
        const vis = S.paid.reduce((a, k) => a + k[2], 0), leads = S.paid.reduce((a, k) => a + k[3], 0);
        const on = S.adsConversions;
        return wrap([
          c.row('21',
            c.card({ title: `Paid keywords, last ${d.label}`, icon: 'leads', body:
              `<p class="muted pg-search-src">Google Ads passes the search words the person typed into the link they click (a tag called utm_term), so we can match each visit and lead to it.</p>` +
              c.table({ cols: [{ label: 'Keyword', strong: true }, { label: 'Campaign' }, { label: 'Visitors', num: true, bar: true }, { label: 'Leads', num: true }, { label: 'Conversion rate', num: true }], rows, sort: 2 }) +
              `<p class="muted" style="margin-top:10px">${c.fmt(vis)} visitors from these keywords, ${c.fmt(leads)} ${leads === 1 ? 'lead' : 'leads'}, a ${pctTxt(rate(leads, vis))} conversion rate.</p>` }),
            c.card({ title: 'Google Ads conversions', icon: 'pulse', body:
              `<div class="pg-search-status"><p>Lead events go to Google Ads through Google Tag Manager</p>${on ? c.pill('good', 'Connected') : c.pill('neutral', 'Not set up')}</div>` +
              c.muted(on ? 'Forms, calls and email clicks are sent as conversions, so Google Ads can learn which searches turn into leads.' : 'Until this is set up, Google Ads cannot see which clicks became leads.') })
          )
        ].join(''));
      },

      speed({ d, c }) {
        const S = d.search;
        const worstPage = S.speed.slice().sort((a, b) => a[1] - b[1])[0];
        const rows = S.speed.map(r => {
          const g = speedGrades(r);
          return [r[0], { html: c.ring(r[1]), sort: r[1] }, metric(String(r[2]), grade(r[2], 90, 50, true)), metric(r[3].toFixed(1), g.lcp), metric(String(r[4]), g.inp), metric(r[5].toFixed(2), g.cls), { html: statusPill(c, r), sort: worst(r) }];
        });
        const fix = ([what, how, saves]) => `<div class="pg-search-fix"><b>${c.esc(what)}</b><span class="muted">${c.esc(how)}</span>${c.pill('acc', /s$/.test(saves) ? 'Saves ' + saves : 'Fixes ' + saves)}</div>`;
        return wrap([
          `<div class="pg-search-bar">${c.note(`Last run ${c.esc(S.speedLastRun)}. Google PageSpeed checks each page once a week, on a phone and on a computer.`)}${c.btn('Run again', { team: true, icon: 'bolt', attrs: 'data-run-speed' })}</div>`,
          c.card({ title: 'Scores by page', icon: 'bolt', body:
            c.table({ cols: [{ label: 'Page', strong: true }, { label: 'Phone score', num: true }, { label: 'Computer score', num: true }, { label: 'Content loads, LCP (s)', num: true }, { label: 'Tap response, INP (ms)', num: true }, { label: 'Layout jumps, CLS', num: true }, { label: 'Status' }], rows, sort: 1 }) }),
          c.row('11',
            c.card({ title: `Top fixes for ${worstPage[0]}`, icon: 'idea', body: S.fixes.map(fix).join('') }),
            c.card({ title: 'What the numbers mean', icon: 'book', body:
              `<dl class="kv"><dt>Score</dt><dd>0 to 100. 90 or more is good, under 50 is poor.</dd>` +
              `<dt>LCP (main content)</dt><dd>How long the main content takes to show. Good is 2.5s or less, poor is over 4s.</dd>` +
              `<dt>INP (tap response)</dt><dd>How fast the page reacts to a tap. Good is 200ms or less, poor is over 500ms.</dd>` +
              `<dt>CLS (layout jumps)</dt><dd>How much the layout jumps while loading. Good is 0.1 or less, poor is over 0.25.</dd></dl>` +
              c.muted('Status shows the worst of the four, the same way Google grades a page.') })
          )
        ].join(''));
      },

      research({ d, c, role }) {
        const S = d.search;
        if (S.dataforseo) return wrap(c.card({ title: 'Keyword ideas', icon: 'idea', body: c.empty('Keyword ideas show up here after the first run.') }));
        return wrap([
          c.card({ body: lockedBox(c, {
            title: 'Keyword research is off',
            body: 'Turning it on adds search volume (how many people search each phrase each month), difficulty (how hard it is to rank for it), and the keywords your competitors rank for that you do not. It uses your own DataForSEO account, billed per lookup, so each run costs a small fee.' +
              (role === 'client' ? ' Ask your 4th Street team if you want it turned on.' : ''),
            action: c.btn('Add a key in Settings', { team: true, kind: 'primary', icon: 'gear', attrs: 'data-go="settings/connections"' })
          }) }),
          c.row('111',
            c.card({ title: 'Search volume', icon: 'users', body: c.muted('See which phrases people actually search, so pages target the ones worth winning.') }),
            c.card({ title: 'Difficulty', icon: 'rank', body: c.muted('A 0 to 100 score for how hard it is to reach the first page for each phrase.') }),
            c.card({ title: 'Competitor keywords', icon: 'eye', body: c.muted('Searches where competitors show up on Google and you do not yet.') })
          )
        ].join(''));
      }
    },

    hydrate(root) {
      root.querySelectorAll('[data-run-speed]').forEach(b => b.addEventListener('click', e => {
        e.stopPropagation();
        b.classList.add('done'); b.textContent = 'Queued. Results in about 2 minutes';
        b.disabled = true;
      }));
    }
  });
})();
