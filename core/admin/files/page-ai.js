/* AI search: visits from AI answers (summary and AI referrals). The MVP has no AI crawler or page read data,
   so those cards are not here. A card whose data field is missing is left out. */
(function () {
  const SPOT = {
    ChatGPT: 'chatgpt.com, or a link ChatGPT tagged',
    Perplexity: 'perplexity.ai',
    Gemini: 'gemini.google.com',
    Claude: 'claude.ai',
    Copilot: 'copilot.microsoft.com'
  };

  // Local styles. Only proto.css tokens, scoped under .pg-ai-*.
  const STYLE = `<style>
    .pg-ai-cell b { display: block; font-weight: 600; color: var(--ink); }
    .pg-ai-cell .muted { display: block; font-size: 11.5px; margin-top: 1px; white-space: nowrap; }
    .pg-ai-defs { display: grid; gap: 0; }
    .pg-ai-def { display: grid; grid-template-columns: 28px 1fr; gap: 10px; padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-ai-def:first-child { border-top: 0; padding-top: 2px; }
    .pg-ai-def .ico { width: 28px; height: 28px; border-radius: 50%; background: var(--acc-soft); color: var(--acc-ink); display: grid; place-items: center; }
    .pg-ai-def .ico svg { width: 14px; height: 14px; }
    .pg-ai-def h2 { font-size: 13px; font-weight: 650; color: var(--ink); margin: 0 0 2px; }
    .pg-ai-def p { font-size: 12.5px; line-height: 1.45; color: var(--ink-2); margin: 0; }
    .pg-ai-foot { margin-top: 12px; }
    @container (max-width: 720px) { .pg-ai-cell .muted { white-space: normal; } }
  </style>`;

  const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
  const lc = s => s.charAt(0).toLowerCase() + s.slice(1);
  const cell = (c, main, sub, sort) => ({ html: `<span class="pg-ai-cell"><b>${c.esc(main)}</b>${sub ? `<span class="muted">${c.esc(sub)}</span>` : ''}</span>`, sort: sort == null ? main : sort });
  const vs = (pair, label) => !pair ? '' : pair[0] === 'flat' ? `, about the same as the ${label} before` : `, ${lc(pair[1])} from the ${label} before`;
  const platformsOf = A => (Array.isArray(A.platforms) ? A.platforms : []).slice().sort((a, b) => b[1] - a[1]);
  const engagedOf = d => { const ch = d.traffic && Array.isArray(d.traffic.channels) ? d.traffic.channels.find(x => x[0] === 'AI answers') : null; return ch ? ch[2] : null; };

  function empty(c) {
    return STYLE + c.card({ body: c.empty('No visits from AI answers yet. They show up here when someone clicks through from ChatGPT, Perplexity, Gemini, Claude or Copilot.') });
  }

  Proto.register('ai', {
    summary({ d, c }) {
      const A = d.ai; if (!A) return STYLE + c.card({ body: c.empty('No AI data yet.') });
      const plats = platformsOf(A), top = plats[0];
      if (!A.visits) return empty(c);
      const lead = top && top[1] > 0 ? ` ${c.esc(top[0])} leads with <strong>${plural(top[1], 'visit')}</strong>.` : '';
      const tiles = [c.tile({ label: 'Visits from AI answers', icon: 'ai', value: A.visits, delta: A.dVisits, spark: A.byDay, go: 'ai/referrals' })];
      if (A.leads != null) tiles.push(c.tile({ label: 'Leads from AI', icon: 'leads', value: A.leads, delta: A.dLeads }));
      return STYLE + [
        c.hl(`<strong>${plural(A.visits, 'visit')}</strong> came from AI answers in the last ${d.label}${vs(A.dVisits, d.label)}.${lead}`),
        c.tiles(tiles),
        c.row('21',
          c.card({ title: 'Visits from AI answers', right: d.label, body: Array.isArray(A.byDay) ? c.bars({ series: A.byDay, unit: d.unit, noun: 'visit' }) : c.empty('No daily figures yet.') }),
          Array.isArray(A.platforms) ? c.card({ title: 'By platform', go: 'ai/referrals', link: 'AI referrals', body: c.list(plats.map(([name, v, eng, l]) => [name, v, v ? `${eng}% engaged, ${plural(l || 0, 'lead')}` : 'No visits yet'])) }) : ''
        ),
        c.card({ title: 'What this means', icon: 'idea', body: `<div class="pg-ai-defs">
          <div class="pg-ai-def"><span class="ico">${c.icon('ai', '')}</span><div><h2>Visits from AI answers</h2><p>People who clicked through to your site from ChatGPT, Perplexity, Gemini, Claude or Copilot.</p></div></div>
        </div>` })
      ].join('');
    },

    pages: {
      referrals({ d, c }) {
        const A = d.ai; if (!A) return STYLE + c.card({ body: c.empty('No AI data yet.') });
        if (!A.visits) return empty(c);
        const plats = platformsOf(A), top = plats[0], eng = engagedOf(d), siteEng = d.traffic ? d.traffic.engaged : null;
        const none = plats.filter(r => r[1] === 0).map(r => r[0]);
        const engLine = eng == null || siteEng == null ? '' : eng >= siteEng
          ? ` These visitors were engaged <strong>${eng}%</strong> of the time, compared with ${siteEng}% for the whole site.`
          : ` These visitors were engaged ${eng}% of the time, below the ${siteEng}% for the whole site.`;
        const landings = Array.isArray(A.landings) ? A.landings : [];
        const landTotal = landings.reduce((s, r) => s + r[1], 0) || 1;
        const tiles = [c.tile({ label: 'Visits from AI answers', icon: 'ai', value: A.visits, delta: A.dVisits, spark: A.byDay })];
        if (eng != null) tiles.push(c.tile({ label: 'Engaged visits', icon: 'pulse', value: eng, unit: '%' }));
        if (A.leads != null) tiles.push(c.tile({ label: 'Leads from AI', icon: 'leads', value: A.leads, delta: A.dLeads }));
        const parts = [
          c.hl(`${top ? c.esc(top[0]) + ' sent <strong>' + c.fmt(top[1]) + '</strong> of your ' : 'You had '}<strong>${plural(A.visits, 'visit')}</strong> from AI answers${A.leads != null ? `, and AI visitors became <strong>${plural(A.leads, 'lead')}</strong>` : ''}.${engLine}`),
          c.tiles(tiles)
        ];
        if (Array.isArray(A.platforms)) parts.push(c.card({ title: 'By platform', icon: 'ai', right: d.label, body:
          c.table({ sort: 1, cols: [{ label: 'Platform' }, { label: 'Visits', num: true, bar: true, strong: true }, { label: 'Engaged', num: true }, { label: 'Leads', num: true }],
            rows: plats.map(([name, v, e, l]) => [cell(c, name, SPOT[name] ? 'From ' + SPOT[name] : ''), v, v ? { html: e + '%', sort: e } : { html: '<span class="muted">No visits yet</span>', sort: -1 }, l || 0]) }) +
          `<div class="pg-ai-foot">${c.note('AI phone apps often hide where a visit came from, so some of those visits show up as Direct in Traffic. The real number from AI is likely a little higher than shown here.')}</div>` }));
        const second = [];
        if (landings.length) second.push(c.card({ title: 'Landing pages from AI', icon: 'cursor', right: d.label, body:
          c.table({ sort: 1, cols: [{ label: 'Page', strong: true }, { label: 'Visits', num: true, bar: true }, { label: 'Share', num: true }],
            rows: landings.map(([page, v]) => [page, v, { html: Math.round(v / landTotal * 100) + '%', sort: v }]) }) }));
        if (plats.length) second.push(c.card({ title: 'How we spot an AI visit', icon: 'search', body:
          c.muted('A visit counts as coming from an AI answer when the browser says it came from one of these sites.') +
          c.list(plats.map(([name, v]) => [name, v, SPOT[name] || ''])) +
          (none.length ? `<p class="muted pg-ai-foot">${c.esc(none.join(' and '))} sent no visits in the last ${d.label}.</p>` : '') }));
        if (second.length === 2) parts.push(c.row('11', ...second)); else if (second.length) parts.push(c.row('1', second[0]));
        return STYLE + parts.join('');
      }
    }
  });
})();
