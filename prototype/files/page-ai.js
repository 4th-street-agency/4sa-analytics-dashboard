/* AI search: visits from AI answers, live AI page reads, AI crawler visits by purpose.
   Three free signals we track ourselves. No paid prompt checks. All figures SAMPLE. */
(function () {
  const PURPOSES = ['Training', 'Search index', 'Live answer'];
  const PURPOSE_SUB = {
    'Training': 'Collecting pages to teach future AI models',
    'Search index': 'Adding pages to AI search results',
    'Live answer': 'Reading a page right now to answer someone'
  };
  const SPOT = {
    ChatGPT: 'chatgpt.com, or a link ChatGPT tagged',
    Perplexity: 'perplexity.ai',
    Gemini: 'gemini.google.com',
    Claude: 'claude.ai',
    Copilot: 'copilot.microsoft.com'
  };

  // Local styles. Only proto.css tokens, scoped under .pg-ai-*.
  const STYLE = `<style>
    .pg-ai-dot { display: inline-block; width: 8px; height: 8px; border-radius: 3px; background: var(--accent); flex: none; }
    .pg-ai-dot.s1 { background: var(--acc-2); } .pg-ai-dot.s2 { background: var(--acc-3); }
    .pg-ai-cell b { display: block; font-weight: 600; color: var(--ink); }
    .pg-ai-cell .muted { display: block; font-size: 11.5px; margin-top: 1px; white-space: nowrap; }
    .pg-ai-defs { display: grid; gap: 0; }
    .pg-ai-def { display: grid; grid-template-columns: 28px 1fr; gap: 10px; padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-ai-def:first-child { border-top: 0; padding-top: 2px; }
    .pg-ai-def .ico { width: 28px; height: 28px; border-radius: 50%; background: var(--acc-soft); color: var(--acc-ink); display: grid; place-items: center; }
    .pg-ai-def .ico svg { width: 14px; height: 14px; }
    .pg-ai-def h4 { font-size: 13px; font-weight: 650; color: var(--ink); margin: 0 0 2px; }
    .pg-ai-def p { font-size: 12.5px; line-height: 1.45; color: var(--ink-2); margin: 0; }
    .pg-ai-foot { margin-top: 12px; }
    .pg-ai-idea { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: 12px; }
    .pg-ai-idea .btn.pg-ai-link { padding: 0; background: transparent; color: var(--acc-ink); font-size: 12.5px; border-radius: 6px; }
    .pg-ai-idea .btn.pg-ai-link:hover { background: transparent; text-decoration: underline; }
    @container (max-width: 720px) {
      .pg-ai-bots .tbl th:nth-child(2), .pg-ai-bots .tbl td:nth-child(2) { display: none; }
      .pg-ai-reads .tbl th:nth-child(3), .pg-ai-reads .tbl td:nth-child(3) { display: none; }
      .pg-ai-cell .muted { white-space: normal; }
    }
  </style>`;

  // Derived numbers shared by every page, so tiles, charts and tables agree.
  function calc(d) {
    const A = d.ai;
    const platforms = A.platforms.slice().sort((a, b) => b[1] - a[1]);
    const byPurpose = PURPOSES.map(name => [name, A.crawlers.filter(b => b[2] === name).reduce((s, b) => s + b[3], 0)]);
    const crawlTotal = byPurpose.reduce((s, x) => s + x[1], 0);
    const crawlSeries = Array.from({ length: d.buckets }, (_, i) => PURPOSES.reduce((s, k) => s + (A.crawlByDay[k][i] || 0), 0));
    const sent = A.pages.reduce((s, r) => s + r[3], 0), readTotal = A.pages.reduce((s, r) => s + r[1], 0);
    const avgRate = readTotal ? sent / readTotal : 0;
    // "Read often, few visits": at least 10 live reads, and visits sent per read under half the site average.
    const flagged = r => r[1] >= 10 && r[3] / r[1] < avgRate / 2;
    const aiChannel = d.traffic.channels.find(ch => ch[0] === 'AI answers');
    return { A, platforms, byPurpose, crawlTotal, crawlSeries, sent, readTotal, flagged, engaged: aiChannel ? aiChannel[2] : null, siteEngaged: d.traffic.engaged };
  }

  // Spec: under 20 events in either period, the delta goes gray and says "Small sample".
  function small(cur, delta) {
    if (!delta) return delta;
    const m = String(delta[1]).match(/^(Up|Down) ([\d,.]+)(%?)/);
    let prev = cur;
    if (m) {
      const x = +m[2].replace(/,/g, ''), sign = m[1] === 'Up' ? 1 : -1;
      prev = m[3] ? cur / (1 + sign * x / 100) : cur - sign * x;
    }
    return cur < 20 || prev < 20 ? ['flat', delta[1] + ', small sample'] : delta;
  }

  const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
  const lc = s => s.charAt(0).toLowerCase() + s.slice(1);
  const cell = (c, main, sub, sort) => ({ html: `<span class="pg-ai-cell"><b>${c.esc(main)}</b>${sub ? `<span class="muted">${c.esc(sub)}</span>` : ''}</span>`, sort: sort == null ? main : sort });
  const purposeIdx = p => Math.max(PURPOSES.indexOf(p), 0);
  const purposePill = (c, p) => ({ html: `<span class="pill neutral"><i class="pg-ai-dot${purposeIdx(p) ? ' s' + purposeIdx(p) : ''}"></i>${c.esc(p)}</span>`, sort: p });

  Proto.register('ai', {
    summary({ d, c }) {
      const X = calc(d), A = X.A, top = X.platforms[0];
      const lead = top[1] > 0
        ? `${top[0]} leads with <strong>${plural(top[1], 'visit')}</strong>.`
        : 'No single platform leads yet.';
      return STYLE + [
        c.hl(`<strong>${plural(A.visits, 'visit')}</strong> came from AI answers in the last ${d.label}, ${lc(A.dVisits[1])} from the ${d.label} before. AI assistants read your pages <strong>${plural(A.reads, 'time')}</strong> while answering someone. ${lead}`),
        c.tiles([
          c.tile({ label: 'Visits from AI answers', icon: 'ai', value: A.visits, delta: small(A.visits, A.dVisits), spark: A.byDay, go: 'ai/referrals' }),
          c.tile({ label: 'Live AI page reads', icon: 'eye', value: A.reads, delta: small(A.reads, A.dReads), spark: A.crawlByDay['Live answer'], go: 'ai/reads' }),
          c.tile({ label: 'AI crawler visits', icon: 'bot', value: X.crawlTotal, delta: small(X.crawlTotal, A.dCrawls), spark: X.crawlSeries, go: 'ai/crawlers' }),
          c.tile({ label: 'Leads from AI', icon: 'leads', value: A.leads, delta: small(A.leads, A.dLeads) })
        ]),
        c.row('21',
          c.card({ title: 'Visits from AI answers', right: d.label, body: c.bars({ series: A.byDay, unit: d.unit, noun: 'visit' }) }),
          c.card({ title: 'By platform', go: 'ai/referrals', link: 'AI referrals', body: c.list(X.platforms.map(([name, v, eng, l]) => [name, v, v ? `${eng}% engaged, ${plural(l, 'lead')}` : 'No visits yet'])) })
        ),
        c.row('111',
          c.card({ title: 'Crawlers by purpose', icon: 'bot', go: 'ai/crawlers', link: 'AI crawlers', body:
            `<div class="big2">${c.fmt(X.crawlTotal)}<small>crawler visits</small></div>` +
            c.list(X.byPurpose.map(([name, v]) => [name, v, PURPOSE_SUB[name]])) }),
          c.card({ title: 'Pages AI reads most', icon: 'eye', go: 'ai/reads', link: 'Pages AI reads', body:
            c.list(A.pages.filter(r => r[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 4).map(r => [r[0], r[1], `${plural(r[3], 'visit')} sent back`])) }),
          c.card({ title: 'What these mean', icon: 'idea', body: `<div class="pg-ai-defs">
            <div class="pg-ai-def"><span class="ico">${c.icon('ai', '')}</span><div><h4>Visits from AI answers</h4><p>People who clicked through to your site from ChatGPT, Perplexity, Gemini, Claude or Copilot.</p></div></div>
            <div class="pg-ai-def"><span class="ico">${c.icon('eye', '')}</span><div><h4>Live AI page reads</h4><p>An assistant opened one of your pages while answering someone's question. This is the closest free sign that you are being quoted.</p></div></div>
            <div class="pg-ai-def"><span class="ico">${c.icon('bot', '')}</span><div><h4>AI crawler visits</h4><p>AI companies' bots looking at your site to train their models, to build their search results, or to answer a question live.</p></div></div>
          </div>` })
        )
      ].join('');
    },

    pages: {
      referrals({ d, c }) {
        const X = calc(d), A = X.A, top = X.platforms[0];
        const none = X.platforms.filter(r => r[1] === 0).map(r => r[0]);
        const engLine = X.engaged == null ? '' : X.engaged >= X.siteEngaged
          ? ` These visitors were engaged <strong>${X.engaged}%</strong> of the time, compared with ${X.siteEngaged}% for the whole site.`
          : ` These visitors were engaged ${X.engaged}% of the time, below the ${X.siteEngaged}% for the whole site.`;
        const landTotal = A.landings.reduce((s, r) => s + r[1], 0) || 1;
        return STYLE + [
          c.hl(`${top[0]} sent <strong>${c.fmt(top[1])}</strong> of your <strong>${plural(A.visits, 'visit')}</strong> from AI answers, and AI visitors became <strong>${plural(A.leads, 'lead')}</strong>.${engLine}`),
          c.tiles([
            c.tile({ label: 'Visits from AI answers', icon: 'ai', value: A.visits, delta: small(A.visits, A.dVisits), spark: A.byDay }),
            c.tile({ label: 'Engaged visits', icon: 'pulse', value: X.engaged == null ? 0 : X.engaged, unit: '%' }),
            c.tile({ label: 'Leads from AI', icon: 'leads', value: A.leads, delta: small(A.leads, A.dLeads) })
          ]),
          c.card({ title: 'By platform', icon: 'ai', right: d.label, body:
            c.table({ sort: 1, cols: [{ label: 'Platform' }, { label: 'Visits', num: true, bar: true, strong: true }, { label: 'Engaged', num: true }, { label: 'Leads', num: true }],
              rows: X.platforms.map(([name, v, eng, l]) => [cell(c, name, SPOT[name] ? 'From ' + SPOT[name] : ''), v, v ? { html: eng + '%', sort: eng } : { html: '<span class="muted">No visits yet</span>', sort: -1 }, l]) }) +
            `<div class="pg-ai-foot">${c.note(`AI phone apps often hide where a visit came from, so some of those visits show up as Direct in Traffic. The real number from AI is likely a little higher than shown here.`)}</div>` }),
          c.row('11',
            c.card({ title: 'Landing pages from AI', icon: 'cursor', right: d.label, body:
              c.table({ sort: 1, cols: [{ label: 'Page', strong: true }, { label: 'Visits', num: true, bar: true }, { label: 'Share', num: true }],
                rows: A.landings.map(([page, v]) => [page, v, { html: Math.round(v / landTotal * 100) + '%', sort: v }]) }) }),
            c.card({ title: 'How we spot an AI visit', icon: 'search', body:
              c.muted('A visit counts as coming from an AI answer when the browser says it came from one of these sites.') +
              c.list(X.platforms.map(([name, v]) => [name, v, SPOT[name] || ''])) +
              (none.length ? `<p class="muted pg-ai-foot">${c.esc(none.join(' and '))} sent no visits in the last ${d.label}.</p>` : '') })
          )
        ].join('');
      },

      crawlers({ d, c }) {
        const X = calc(d), A = X.A;
        const get = k => X.byPurpose.find(x => x[0] === k)[1];
        const blocked = A.crawlers.filter(b => !b[5]);
        const blockedLine = blocked.length
          ? ` <strong>${plural(blocked.length, 'bot')}</strong> ${blocked.length === 1 ? 'is' : 'are'} blocked in your robots.txt file.`
          : ' Every bot we see is allowed in your robots.txt file.';
        const bots = A.crawlers.slice().sort((a, b) => b[3] - a[3]);
        return STYLE + [
          c.hl(`AI crawlers visited <strong>${plural(X.crawlTotal, 'time')}</strong> in the last ${d.label}. <strong>${c.fmt(get('Live answer'))}</strong> were live reads while answering someone, ${c.fmt(get('Training'))} were for training and ${c.fmt(get('Search index'))} were for search results.${blockedLine}`),
          c.tiles(X.byPurpose.map(([name, v], i) => c.tile({ label: name, icon: ['book', 'search', 'eye'][i], value: v, delta: name === 'Live answer' ? small(v, A.dReads) : null, spark: A.crawlByDay[name] }))),
          c.card({ title: 'Crawler visits by purpose', right: d.label, body: c.bars({ unit: d.unit, noun: 'visit', stack: PURPOSES.map(name => ({ name, values: A.crawlByDay[name] })) }) }),
          c.card({ title: 'By bot', icon: 'bot', cls: 'pg-ai-bots', right: d.label, body:
            c.table({ sort: 3, cols: [{ label: 'Bot', strong: true }, { label: 'Company' }, { label: 'Purpose' }, { label: 'Visits', num: true, bar: true }, { label: 'Last seen', num: true }, { label: 'robots.txt' }],
              rows: bots.map(([name, co, purpose, v, seen, ok]) => [name, co, purposePill(c, purpose), v, { html: c.esc(seen), sort: Date.parse(seen + ' 2026') || 0 },
                ok ? { html: c.pill('good', 'Allowed'), sort: 1 } : { html: c.pill(purpose === 'Training' ? 'neutral' : 'bad', 'Blocked'), sort: 0 }]) }) +
            `<div class="pg-ai-foot">${c.note('Blocking a training bot is a choice, not a problem. Blocking a search or live answer bot keeps your site out of those AI answers.')}</div>` })
        ].join('');
      },

      reads({ d, c }) {
        const X = calc(d), A = X.A;
        const rows = A.pages.slice().sort((a, b) => b[1] - a[1]);
        const most = rows[0], flags = rows.filter(X.flagged);
        const idea = d.improve.ideas.find(i => i.cat === 'AI');
        const crawls = A.pages.reduce((s, r) => s + r[2], 0);
        const flagLine = flags.length
          ? ` <strong>${c.esc(flags[0][0])}</strong> is read often but sends few visits back.`
          : ' Every page AI reads sends visits back at a normal rate.';
        return STYLE + [
          c.hl(`AI assistants read <strong>${c.esc(most[0])}</strong> live <strong>${plural(most[1], 'time')}</strong>, more than any other page, and it sent ${plural(most[3], 'visit')} back.${flagLine}`),
          c.tiles([
            c.tile({ label: 'Live AI page reads', icon: 'eye', value: X.readTotal, delta: small(X.readTotal, A.dReads), spark: A.crawlByDay['Live answer'] }),
            c.tile({ label: 'Index crawls', icon: 'search', value: crawls }),
            c.tile({ label: 'Visits sent back', icon: 'ai', value: X.sent })
          ]),
          c.card({ title: 'Pages AI reads', icon: 'eye', cls: 'pg-ai-reads', right: d.label, body:
            c.table({ sort: 1, cols: [{ label: 'Page', strong: true }, { label: 'Live reads', num: true, bar: true }, { label: 'Index crawls', num: true }, { label: 'Visits sent', num: true }, { label: '' }],
              rows: rows.map(r => [r[0], r[1], r[2], r[3], X.flagged(r) ? { html: c.pill('warn', 'Read often, few visits'), sort: 1 } : { html: '<span></span>', sort: 0 }]) }) +
            c.muted('Live reads are AI assistants opening the page while answering someone. Index crawls are AI search bots adding it to their results. A page is flagged when it gets at least 10 live reads and sends visits back at less than half your usual rate.') +
            (flags.length && idea ? `<div class="pg-ai-idea"><span class="muted">There is an idea for this: ${c.esc(idea.title)}.</span>${c.btn('See the idea', { kind: 'quiet pg-ai-link', attrs: 'data-go="improve/ideas"' })}</div>` : '') })
        ].join('');
      }
    }
  });
})();
