/* AI search: visits from AI answers (summary and AI referrals), and Target prompts: the questions the site wants AI
   answers to cite it for, checked through Monid on the site's own key. The MVP has no AI crawler or page read data,
   so those cards are not here. A card whose data field is missing is left out.
   Target prompts read ctx.prompts (Proto.prompts(), /admin/api/prompts), not the period data. The summary also reads
   content/summary as ctx.x, for the AI part of the visibility score and the newest AI audit.
   Suggest prompts (next to Add a prompt) says what it costs and what the Monid limit has left first, then reads the
   site's own pages and lists buyer questions to tick; only the ticked ones are added. On a Preview with no site domain
   set, What the checks look for says the checks look for this address and offers to set the real domain. */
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
    .pg-ai-def .ico svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .pg-ai-def h2 { font-size: 13px; font-weight: 650; color: var(--ink); margin: 0 0 2px; }
    .pg-ai-def p { font-size: 12.5px; line-height: 1.45; color: var(--ink-2); margin: 0; }
    .pg-ai-foot { margin-top: 12px; }
    .pg-ai-p { font-size: 13.5px; line-height: 1.5; color: var(--ink-2); margin: 0; overflow-wrap: anywhere; }
    .pg-ai-p code { font-size: 12px; }
    @container (max-width: 720px) { .pg-ai-cell .muted { white-space: normal; } }
    .pg-pr { display: flex; flex-direction: column; gap: 12px; }
    .pg-pr-open { all: unset; box-sizing: border-box; cursor: pointer; display: block; min-height: 24px; padding: 3px 0; font-weight: 600; color: var(--ink); line-height: 1.35; overflow-wrap: anywhere; border-radius: 4px; }
    .pg-pr-open:hover { text-decoration: underline; text-underline-offset: 2px; }
    .pg-pr-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-pr-sub { display: block; font-size: 11.5px; color: var(--ink-3); margin-top: 2px; }
    .pg-pr-trend { display: inline-flex; align-items: flex-end; gap: 2px; height: 18px; vertical-align: middle; }
    .pg-pr-trend i { width: 5px; border-radius: 2px; background: var(--accent); min-height: 2px; }
    .pg-pr-trend i.z { background: var(--line-2); }
    .pg-pr-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; font-size: 13px; margin: 0; }
    .pg-pr-kv dt { color: var(--ink-3); } .pg-pr-kv dd { margin: 0; overflow-wrap: anywhere; }
    .pg-pr-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .pg-pr-top { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; margin-bottom: 10px; }
    .pg-pr-q { font-size: 15px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
    .pg-pr-eng { border-top: 1px solid var(--line); padding-top: 14px; display: flex; flex-direction: column; gap: 8px; }
    .pg-pr-eng h3 { font-size: 14px; font-weight: 650; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0; }
    .pg-pr-eng h3 .muted { font-weight: 500; }
    .pg-pr-eng blockquote { margin: 0; padding: 10px 12px; background: var(--raised); border-radius: 10px; font-size: 13px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-pr-src { margin: 0; padding-left: 22px; font-size: 13px; line-height: 1.45; display: flex; flex-direction: column; gap: 4px; }
    .pg-pr-src li { overflow-wrap: anywhere; }
    .pg-pr-src a { color: var(--ink); font-weight: 600; }
    .pg-pr-src .t { color: var(--ink-3); }
    .pg-pr-status { flex: 1 0 100%; font-size: 13px; color: var(--ink-2); margin: 0; }
    .pg-pr-rv { display: block; line-height: 1.35; overflow-wrap: anywhere; }
    .pg-pr-rv small { color: var(--ink-3); font-size: 11.5px; margin-left: 4px; }
    .pg-pr-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
    .pg-pr-rows li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-pr-rows li:first-child { border-top: 0; padding-top: 2px; }
    .pg-pr-rows .pg-pr-main { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; font-size: 13.5px; line-height: 1.4; color: var(--ink); }
    .pg-pr-rows .pg-pr-main .pg-pr-open { font-weight: 600; }
    .pg-pr-msg { font-size: 13px; color: var(--ink-2); margin: 10px 0 0; min-height: 0; }
    .pg-pr-msg:empty { display: none; }
    .pg-pr-tone { font-size: 13px; margin: 0; color: var(--ink-2); }
    .fx .pg-pr-help { font-size: 12.5px; color: var(--ink-3); margin-top: 6px; line-height: 1.4; }
    .fx .pg-pr-chip small { color: inherit; opacity: .75; margin-left: 4px; }
    .pg-pr-hint { margin: 12px 0 0; padding: 10px 12px; border-radius: 10px; background: var(--raised); font-size: 13px; line-height: 1.45; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-pr-hint .btn { margin-top: 8px; }
    .fx .pg-pr-p { font-size: 14px; line-height: 1.5; color: var(--ink-2); margin: 0; overflow-wrap: anywhere; }
    .fx .pg-pr-p strong { color: var(--ink); }
    .fx .pg-pr-alert { font-size: 14px; line-height: 1.5; color: var(--ink); margin: 0; padding: 10px 12px; border-radius: 10px; background: var(--raised); overflow-wrap: anywhere; }
    .fx .pg-pr-pick { border: 0; margin: 0; padding: 0; min-width: 0; }
    .fx .pg-pr-pick legend { font-size: 13px; font-weight: 500; margin-bottom: 6px; padding: 0; }
    .fx .pg-pr-checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
    .fx .pg-pr-checks li { border-top: 1px solid var(--line); }
    .fx .pg-pr-checks li:first-child { border-top: 0; }
    .fx .pg-pr-checks label { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; align-items: start; min-height: 24px; padding: 9px 2px; font-size: 14px; line-height: 1.4; color: var(--ink); cursor: pointer; overflow-wrap: anywhere; }
    .fx .pg-pr-checks input { width: 18px; height: 18px; margin: 1px 0 0; accent-color: var(--accent); }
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

  // ---------- Target prompts ----------
  const STATE = { cited: ['good', 'Cited', 3], named: ['acc', 'Named', 2], absent: ['neutral', 'Not found', 1], none: ['warn', 'No answer', 0] };
  const usd = n => '$' + (Number(n) || 0).toFixed(2);
  // One check costs a fraction of a cent, so a run's cost keeps four places.
  const runCost = n => !n ? '$0' : n < 0.01 ? '$' + n.toFixed(4) : usd(n);
  // A price of a few cents keeps four places, so an estimate and its most read alike ($0.0078, at most $0.0126).
  const cents = n => !n ? '$0' : n < 0.1 ? '$' + n.toFixed(4) : usd(n);
  const fmtDate = iso => { try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: (globalThis.AdminConfig || {}).timezone }); } catch (err) { return ''; } };
  const engineList = P => (P && Array.isArray(P.engines) ? P.engines : []);
  const engineName = (P, id) => (engineList(P).find(e => e.id === id) || { label: id }).label;
  const statePill = (c, l) => { const [kind, word] = STATE[l.state] || STATE.none; return c.pill(kind, l.state === 'cited' && l.position ? `${word}, #${l.position}` : word); };
  // The change in a share, in points. Gray (small) when there is no earlier check to compare with.
  const ptsDelta = (cur, prev) => {
    if (cur == null || prev == null) return null;
    const d = Math.round((cur - prev) * 10) / 10;
    return d > 0 ? ['up', `${d} pts`] : d < 0 ? ['down', `${-d} pts`] : ['flat', 'No change'];
  };
  const of = (n, m) => `<strong>${n.toLocaleString('en-US')} of ${m.toLocaleString('en-US')}</strong>`;

  function trendHtml(c, t) {
    if (!t || !t.length) return { html: '<span class="muted">None yet</span>', sort: -1 };
    const label = 'Cited in ' + t.map(x => `${x.cited} of ${x.of}`).join(', then ') + (t.length > 1 ? ` answers over the last ${t.length} checks` : ' answers');
    const bars = t.map(x => { const r = x.of ? x.cited / x.of : 0; return `<i${r ? '' : ' class="z"'} style="height:${Math.max(2, Math.round(r * 18))}px"></i>`; }).join('');
    const last = t[t.length - 1];
    return { html: `<span class="pg-pr-trend" role="img" aria-label="${c.esc(label)}">${bars}</span>`, sort: last.of ? last.cited / last.of : 0 };
  }

  function promptsError(c) {
    if (Proto.promptsError && Proto.promptsError() === 503) return c.card({ body: c.locked({ title: 'Target prompts need a database update', body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) });
    return `<div class="card err"><div class="errmsg"><span>Could not load target prompts.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
  }

  // A Preview (or a host that looks like one) with no domain set: the checks look for this address, which no AI answer
  // will cite, so say so and offer to set the real one.
  const PREVIEW_HOST = /(\.vercel\.app|\.netlify\.app|\.pages\.dev|^localhost|^127\.0\.0\.1)$/i;
  const onPreview = s => s.domainFrom === 'host' && ((Proto.env && Proto.env() !== 'production') || PREVIEW_HOST.test(String(s.domain || '')));
  function lookFor(c, P) {
    const s = P.settings || {}, brands = Array.isArray(s.brands) ? s.brands : [];
    const hint = onPreview(s) ? `<p class="pg-pr-hint" data-pr-preview>This looks like a preview address. Citation checks look for <strong>${c.esc(s.domain)}</strong> among the sources of each AI answer, and no answer cites a preview. Set your real domain so the checks look for that.<br>${c.btn('Set your domain', { attrs: 'type="button" data-pr-settings="domain"' })}</p>` : '';
    return c.card({ title: 'What the checks look for', icon: 'search', body:
      `<dl class="pg-pr-kv">
        <dt>Your site</dt><dd>${c.esc(s.domain || 'Not set')}${s.domainFrom === 'host' ? ' <span class="muted">(this address)</span>' : ''}</dd>
        <dt>Brand names</dt><dd>${brands.length ? c.esc(brands.join(', ')) : 'None set. Add them to count the answers that name you.'}</dd>
        <dt>Asks from</dt><dd>${c.esc(s.country || 'US')}</dd>
        <dt>How often</dt><dd>${s.cadence === 'daily' ? 'Every day' : 'Every week'}</dd>
      </dl>${hint}<div class="pg-ai-foot">${c.btn('Change', { attrs: 'type="button" data-pr-settings' })}</div>` });
  }

  // The competitors the team tracks (Content, Competitors) that the latest answers name or cite.
  const how = x => (x.named && x.cited ? 'named, cited' : x.named ? 'named' : 'cited');
  function rivalsCell(c, P, list) {
    if (Array.isArray(list) && list.length) return { html: list.map(x => `<span class="pg-pr-rv">${c.esc(x.domain)} <small>${how(x)}</small></span>`).join(''), sort: list.length };
    return { html: `<span class="muted">${P.trackedCompetitors === 0 ? 'None added' : 'None seen'}</span>`, sort: 0 };
  }

  function promptsTable(c, P) {
    const list = Array.isArray(P.prompts) ? P.prompts : [];
    if (!list.length) return c.empty('No prompts yet. Add the questions a buyer would ask an AI assistant, such as "which company near me is best for this kind of work". Suggest prompts reads your own site and proposes some to pick from.');
    const used = engineList(P).map(e => e.id).filter(id => list.some(p => p.engines.includes(id)));
    const cols = [{ label: 'Prompt' }].concat(used.map(id => ({ label: engineName(P, id) })), [{ label: 'Trend' }, { label: 'Cited instead' }, { label: 'Competitors' }]);
    const rows = list.map(p => {
      const sub = [p.topic, p.active ? '' : 'Paused', p.lastCheckedAt ? `Checked ${fmtDate(p.lastCheckedAt)}` : 'Not checked yet'].filter(Boolean).join('. ');
      const cells = [{ html: `<button type="button" class="pg-pr-open" data-pr-open="${c.esc(p.id)}">${c.esc(p.text)}</button><span class="pg-pr-sub">${c.esc(sub)}</span>`, sort: p.text.toLowerCase() }];
      used.forEach(id => {
        const l = p.latest && p.latest[id];
        cells.push(!p.engines.includes(id) ? { html: '<span class="muted">Off</span>', sort: -2 } : !l ? { html: '<span class="muted">Not checked yet</span>', sort: -1 } : { html: statePill(c, l), sort: (STATE[l.state] || STATE.none)[2] * 100 - (l.position || 0) });
      });
      cells.push(trendHtml(c, p.trend));
      cells.push(p.instead && p.instead.length ? { html: c.esc(p.instead.join(', ')), sort: p.instead.length } : { html: '<span class="muted">None yet</span>', sort: 0 });
      cells.push(rivalsCell(c, P, p.competitors));
      return cells;
    });
    return c.table({ cols, rows });
  }

  // Engines that disagree and Prompt ideas (/admin/api/ai/answers). They load after the page draws, so the table never
  // waits for them; a view that fails is left out. lastX keeps the last answer so a redraw does not flash.
  let lastX = null;
  const names = (P, ids) => ids.map(id => engineName(P, id)).join(', ');
  function extrasHtml(c, P, X) {
    if (!X) return '';
    const S = P.summary || {}, list = Array.isArray(P.prompts) ? P.prompts : [], room = list.length < (P.maxPrompts || 50);
    const cards = [];
    if (X.div && S.checks) {
      cards.push(c.card({ title: 'Engines disagree', icon: 'ai', body: X.div.length
        ? `<ul class="pg-pr-rows">${X.div.map(d => `<li><div class="pg-pr-main"><button type="button" class="pg-pr-open" data-pr-open="${c.esc(d.promptId)}">${c.esc(d.text)}</button><span class="pg-pr-sub">Cited by ${c.esc(names(P, d.cited))}. Not cited by ${c.esc(names(P, d.notCited))}.</span></div></li>`).join('')}</ul>
           <p class="muted pg-ai-foot">From the latest answer of each engine. A different spread of sources usually explains it.</p>`
        : c.muted('No prompt has engines that disagree in the latest answers.') }));
    }
    if (X.ideas && X.ideas.length) {
      cards.push(c.card({ title: 'Prompt ideas', icon: 'idea', body:
        `<ul class="pg-pr-rows">${X.ideas.map((t, i) => `<li><span class="pg-pr-main">${c.esc(t)}</span>${room ? c.btn('Add', { attrs: `type="button" data-pr-idea="${i}" aria-label="Add the prompt ${c.esc(t)}"` }) : ''}</li>`).join('')}</ul>
         <p class="pg-pr-msg" data-pr-idea-msg role="status" aria-live="polite"></p>
         <p class="muted pg-ai-foot">From questions people typed into Google before finding you, and your open keyword targets. An added prompt is checked on the next sweep.</p>` }));
    }
    return cards.length === 2 ? c.row('11', ...cards) : cards.length ? c.row('1', cards[0]) : '';
  }
  function loadExtras(pg) {
    const slot = pg.querySelector('[data-pr-extras]');
    if (!slot || !Proto.get) return;
    const one = path => Proto.get(path).then(r => r, () => null);
    Promise.all([one('ai/answers?view=divergence'), one('ai/answers?view=ideas')]).then(([d, i]) => {
      if (!pg.isConnected) return;
      lastX = { div: d && d.ok && Array.isArray(d.divergence) ? d.divergence : null, ideas: i && i.ok && Array.isArray(i.ideas) ? i.ideas : null };
      const P = Proto.promptsNow(); if (!P) return;
      pg.__ideas = lastX.ideas || [];
      Proto.redraw(slot, extrasHtml(Proto.c, P, lastX));
    });
  }
  async function addIdea(b, pg) {
    const P = Proto.promptsNow() || {}, text = (pg.__ideas || [])[Number(b.dataset.prIdea)];
    if (!text || b.getAttribute('aria-disabled') === 'true') return;
    const msg = pg.querySelector('[data-pr-idea-msg]');
    b.setAttribute('aria-disabled', 'true'); b.textContent = 'Adding';
    const r = await Proto.savePrompt({ text, topic: null, engines: engineList(P).filter(e => e.default).map(e => e.id) });
    if (!r.ok) {
      b.removeAttribute('aria-disabled'); b.textContent = 'Add';
      if (msg) msg.textContent = r.message || 'Could not add it. Try again.';
      return;
    }
    lastX = null;
    if (Proto.dropGets) Proto.dropGets('ai/answers');
    await refreshPage(`[data-pr-open="${CSS.escape(r.body.prompt.id)}"]`);
  }

  function promptsPage({ c, prompts: P }) {
    if (!P) return STYLE + `<div class="pg-pr">${promptsError(c)}</div>`;
    const S = P.summary || {}, list = Array.isArray(P.prompts) ? P.prompts : [], spend = P.spend || { month: 0, cap: 5 };
    const said = takeNotice(), room = list.length < (P.maxPrompts || 50);
    const add = `<div class="pg-pr-actions">${room ? c.btn('Add a prompt', { kind: 'primary', icon: 'plus', attrs: 'type="button" data-pr-add' }) + c.btn('Suggest prompts', { icon: 'idea', attrs: 'type="button" data-pr-suggest' }) : ''}</div>` +
      `<p class="pg-pr-msg" data-pr-msg role="status" aria-live="polite">${c.esc(said)}</p>`;
    const parts = [];
    if (!P.configured) {
      parts.push(c.hl('Track the questions you want AI answers to cite you for. Write your prompts now; checks start when the Monid key is added.', 'Highlights', add));
      parts.push(c.card({ body: c.locked({ title: 'Turn on AI answer checks', level: 2, body:
        'Each prompt is put to ChatGPT, Perplexity and Google AI Mode on a schedule, through your own Monid account, and this page shows whether the answers cite your site or name your brand. Twenty prompts checked weekly cost about $0.90 a month. Add <code>MONID_API_KEY</code> in your hosting settings, then redeploy.' }) }));
    } else {
      const capped = spend.capped ? ` Checks are paused for the rest of the month: this month's ${usd(spend.cap)} cap is reached.` : '';
      const line = !S.checks ? 'No checks yet. Each new prompt is checked on the next scheduled sweep, or now with Run now.'
        : `Cited in ${of(S.cited, S.checks)} AI answers in the latest checks${S.namedShare != null ? `, and named in ${of(S.named, S.namedChecks)}` : ''}.`;
      parts.push(c.hl(line + capped, 'Highlights', add));
      const active = list.filter(p => p.active).length;
      parts.push(c.tiles([
        c.tile({ label: 'Cited in AI answers', icon: 'check', value: S.citedShare == null ? 'None yet' : S.citedShare, unit: S.citedShare == null ? '' : '%', delta: ptsDelta(S.citedShare, S.prevCitedShare) }),
        c.tile({ label: 'Named in AI answers', icon: 'ai', value: S.namedShare == null ? (((P.settings || {}).brands || []).length ? 'None yet' : 'Add names') : S.namedShare, unit: S.namedShare == null ? '' : '%' }),
        c.tile({ label: 'Prompts checked', icon: 'search', value: active, unit: active === list.length ? '' : `of ${list.length}` }),
        c.tile({ label: 'Spent this month', icon: 'pulse', value: usd(spend.month), unit: `of ${usd(spend.cap)}` })
      ]));
    }
    parts.push(c.card({ title: 'Target prompts', icon: 'ai', right: `${list.length} of ${P.maxPrompts || 50}`, body: promptsTable(c, P) }));
    parts.push(`<div data-pr-extras>${extrasHtml(c, P, lastX)}</div>`);
    const comp = Array.isArray(P.competitors) ? P.competitors : [];
    const second = [lookFor(c, P)];
    if (comp.length) second.unshift(c.card({ title: 'Cited instead of you', icon: 'rank', body: c.table({ sort: 1,
      cols: [{ label: 'Site', strong: true }, { label: 'Answers citing it', num: true, bar: true }, { label: 'Prompts', num: true }],
      rows: comp.map(([d, n, k]) => [d, n, k]) }) }));
    parts.push(second.length === 2 ? c.row('11', ...second) : c.row('1', second[0]));
    parts.push(c.note('Two numbers, never averaged. Cited counts the answers whose sources link to your site; named counts the answers that mention your brand in the text. A check that failed, such as a timeout or a provider error, shows as No answer and is left out of both. Competitors are the ones you track on Content, Competitors. Tone is read after each check, through Monid or your own OpenAI or Gemini key, and shows Not checked until then. AI answers change from one request to the next, so read the trend more than any one check.'));
    return STYLE + `<div class="pg-pr">${parts.join('')}</div>`;
  }

  // ---- Sheets: a prompt's details, add or edit, what to look for ----
  const c0 = () => Proto.c;
  async function refreshPage(focusSel) {
    try { await Proto.prompts({ force: true }); } catch (err) { window.dispatchEvent(new HashChangeEvent('hashchange')); return; }
    Proto.rerender();
    if (focusSel) { const el = [...document.querySelectorAll(focusSel)].find(x => x.getClientRects().length); if (el) el.focus(); }
  }

  function detailBody(P, D, runMsg) {
    const c = c0(), p = D.prompt, own = ((P && P.settings) || {}).domain || '';
    const isOwn = d => !!own && (d === own || d.endsWith('.' + own));
    const latest = id => (D.runs || []).find(r => r.engine === id);
    const engines = p.engines.map(id => {
      const r = latest(id), name = engineName(P, id);
      if (!r) return `<section class="pg-pr-eng"><h3>${c.esc(name)} <span class="muted">Not checked yet</span></h3></section>`;
      const head = `<h3>${c.esc(name)} ${statePill(c, r)} <span class="muted">${c.esc(fmtDate(r.checkedAt))}</span></h3>`;
      if (!r.ok) return `<section class="pg-pr-eng">${head}<p class="muted">${c.esc(r.error || 'No answer.')} This check is left out of both shares.</p></section>`;
      const facts = [r.cited ? `Your site is source ${r.position} of ${r.sources.length}.` : 'Your site is not among its sources.',
        r.named == null ? 'Brand names are not set, so mentions are not checked.' : r.named ? 'The answer names your brand.' : 'The answer does not name your brand.'];
      const src = r.sources.length ? `<ol class="pg-pr-src">${r.sources.map(x => `<li><a href="${c.esc(x.url)}" target="_blank" rel="noopener noreferrer">${c.esc(x.domain)}</a>${isOwn(x.domain) ? ' ' + c.pill('good', 'You') : ''}${x.title ? ` <span class="t">${c.esc(x.title)}</span>` : ''}</li>`).join('')}</ol>` : '<p class="muted">No sources were cited.</p>';
      return `<section class="pg-pr-eng">${head}<p class="muted">${c.esc(facts.join(' '))}${r.brands && r.brands.length ? ` Brands it names: ${c.esc(r.brands.join(', '))}.` : ''}</p>
        ${r.excerpt ? `<blockquote>${c.esc(r.excerpt)}${r.excerpt.length >= 600 ? '...' : ''}</blockquote>` : ''}
        <p class="pg-pr-tone" data-pr-tone>Tone: <strong>${r.tone ? c.esc(r.tone.charAt(0).toUpperCase() + r.tone.slice(1)) : 'Not checked'}</strong></p>
        ${Array.isArray(r.competitors) && r.competitors.length ? `<p class="pg-pr-tone" data-pr-rivals>Competitors in this answer: ${r.competitors.map(x => `${c.esc(x.domain)} (${how(x)})`).join(', ')}.</p>` : ''}${src}</section>`;
    }).join('');
    const hist = (D.runs || []).slice(0, 30);
    const history = hist.length ? `<section class="pg-pr-eng"><h3>Every check</h3>${c.table({ cols: [{ label: 'Date' }, { label: 'Engine' }, { label: 'Result' }, { label: 'Cost', num: true }],
      rows: hist.map(r => [{ html: c.esc(fmtDate(r.checkedAt)), sort: r.checkedAt }, engineName(P, r.engine), { html: statePill(c, r), sort: (STATE[r.state] || STATE.none)[2] }, { html: c.esc(runCost(r.cost)), sort: r.cost }]) })}</section>` : '';
    const meta = [p.topic, p.active ? '' : 'Paused', `Added by ${p.createdBy}`].filter(Boolean).join('. ');
    return `<div><p class="pg-pr-q">${c.esc(p.text)}</p><p class="muted">${c.esc(meta)}</p></div>
      <div class="pg-pr-actions">
        ${c.btn('Run now', { kind: 'primary', attrs: `type="button" data-pr-run${P && P.configured ? '' : ' aria-disabled="true" title="Add MONID_API_KEY first"'}` })}
        ${c.btn('Edit', { attrs: 'type="button" data-pr-edit' })}
        ${c.btn(p.active ? 'Pause' : 'Resume', { attrs: 'type="button" data-pr-pause' })}
        ${c.btn('Delete', { kind: 'danger', attrs: 'type="button" data-pr-del' })}
        <p class="pg-pr-status" role="status" aria-live="polite">${c.esc(runMsg || '')}</p>
      </div>${engines}${history}`;
  }

  function openDetail(opener, id) {
    const c = c0();
    const s = Proto.sheet({ opener, title: 'Target prompt', saveLabel: 'Done', rerender: false, onSave: () => true });
    s.host.querySelector('.fx-foot .quiet').hidden = true;
    let D = null, busy = false;
    const draw = msg => Proto.redraw(s.body, detailBody(Proto.promptsNow(), D, msg));
    const load = async msg => {
      try { D = await Proto.promptDetail(id); draw(msg); }
      catch (err) { s.body.innerHTML = `<div class="card err"><div class="errmsg"><span>Could not load this prompt.</span></div></div>`; }
    };
    s.body.innerHTML = '<p class="muted" role="status">Loading</p>';
    load();
    s.body.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b || !D || busy) return;
      if (b.matches('[data-pr-run]')) {
        if (b.getAttribute('aria-disabled') === 'true') return;
        busy = true; b.setAttribute('aria-disabled', 'true'); b.textContent = 'Running';
        const names = D.prompt.engines.map(x => engineName(Proto.promptsNow(), x)).join(', ');
        s.body.querySelector('.pg-pr-status').textContent = `Asking ${names}. This can take a minute or two.`;
        const r = await Proto.runPrompt(id);
        busy = false;
        await load(r.ok ? `Checked.${r.body && r.body.capped ? ' Some engines were skipped: the monthly cap is reached.' : ''}` : (r.message || 'Could not run it. Try again.'));
        const again = s.body.querySelector('[data-pr-run]'); if (again) again.focus();
        refreshPage();
      } else if (b.matches('[data-pr-edit]')) openEdit(b, D.prompt);
      else if (b.matches('[data-pr-pause]')) {
        busy = true;
        const r = await Proto.savePrompt({ active: !D.prompt.active }, id);
        busy = false;
        await load(r.ok ? (r.body.prompt.active ? 'Resumed. It is checked on the next sweep.' : 'Paused. It is not checked until you resume it.') : r.message);
        const again = s.body.querySelector('[data-pr-pause]'); if (again) again.focus();
        refreshPage();
      } else if (b.matches('[data-pr-del]')) {
        Proto.confirm({ opener: b, title: 'Delete this prompt?', confirmLabel: 'Delete prompt',
          text: `"${c.esc(D.prompt.text)}" stops being checked and leaves this page. Its checks still count toward this month's spend.`,
          onConfirm: () => { Proto.deletePrompt(id).then(r => { if (r.ok) { s.close(); refreshPage('[data-pr-add]'); } }); } });
      }
    });
    // After an edit, the sheet shows the new text.
    s.host.__reload = () => load();
    return s;
  }

  // ---- Suggest prompts ----
  // Step 1 says what it reads, what it costs at Monid's listed prices and what the month's limit has left. Step 2 runs it
  // and lists the questions as checkboxes, none ticked. Step 3 adds only the ticked ones, one by one, with the default
  // engines, and says what was added. A reason it cannot run is said plainly, in place of the button.
  let notice = '';
  const takeNotice = () => { const v = notice; notice = ''; return v; };
  function openSuggest(opener) {
    const c = c0(), P = Proto.promptsNow() || {}, Q = P.suggest || null, list = Array.isArray(P.prompts) ? P.prompts : [];
    const room = Math.max(0, (P.maxPrompts || 50) - list.length), engines = engineList(P).filter(e => e.default);
    let stage = 'confirm', found = [], busy = false;
    const s = Proto.sheet({ opener, title: 'Suggest prompts', saveLabel: 'Suggest prompts', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      if (stage === 'confirm') { run(); return false; }
      const boxes = [...s.body.querySelectorAll('input[name="pr-sg"]')], picked = boxes.filter(b => b.checked).map(b => found[Number(b.value)]);
      if (!picked.length) { err('Tick at least one prompt to add.', boxes[0]); return false; }
      if (picked.length > room) { err(`This site can add ${plural(room, 'more prompt')}. Untick ${picked.length - room}.`, boxes.find(b => b.checked)); return false; }
      add(picked); return false;
    } });
    const save = s.host.querySelector('[data-save]'), cancel = s.host.querySelector('.fx-foot .quiet');
    const stop = (html) => {
      stage = 'done';
      s.body.innerHTML = `<p class="pg-pr-alert" role="alert" tabindex="-1">${html}</p>`;
      save.hidden = true; cancel.textContent = 'Close';
      requestAnimationFrame(() => { const m = s.body.querySelector('.pg-pr-alert'); if (m) m.focus(); });
    };
    const reads = 'Reads your home page and up to two pages it links to, then asks one AI engine, on your Monid account, for about 15 questions a buyer might ask an AI assistant.';
    if (Q && Q.error) { stop(c.esc(Q.error)); return s; }
    const price = Q ? `<p class="pg-pr-p">Estimated cost: <strong>about ${c.esc(cents(Q.cost))}</strong>, at most ${c.esc(cents(Q.most))} if the AI engine needs a second try. <strong>${c.esc(usd(Q.left))}</strong> is left of this month's ${c.esc(usd(Q.cap))} Monid limit.</p>` : '';
    s.body.innerHTML = `<p class="pg-pr-p">${c.esc(reads)}</p>${price}<p class="pg-pr-p">You pick which ones to track. Nothing is added or checked until you do.</p>`;

    async function run() {
      busy = true; save.setAttribute('aria-disabled', 'true'); save.textContent = 'Suggesting';
      s.body.insertAdjacentHTML('beforeend', '<p class="pg-pr-p" role="status">Reading your site and asking for questions. This can take up to a minute.</p>');
      const r = await Proto.suggestPrompts();
      busy = false; save.removeAttribute('aria-disabled');
      const b = r.body || {};
      if (!r.ok) { stop(c.esc(r.message || 'Could not suggest prompts. Try again.')); return; }
      found = Array.isArray(b.suggestions) ? b.suggestions : [];
      const spentLine = typeof b.cost === 'number' ? ` It cost ${cents(b.cost)}.` : '';
      if (!found.length) { stop(c.esc(`Every question it suggested is already tracked.${spentLine}`)); return; }
      stage = 'pick';
      const skipped = b.alreadyTracked ? ` ${plural(b.alreadyTracked, 'suggestion was', 'suggestions were')} already tracked and ${b.alreadyTracked === 1 ? 'is' : 'are'} left out.` : '';
      const roomLine = found.length > room ? ` This site can add ${plural(room, 'more prompt')}.` : '';
      s.body.innerHTML = `<p class="pg-pr-p" role="status">${c.esc(`Read ${plural(b.pages || 1, 'page')} of your site.${spentLine}${skipped}`)}</p>
        ${b.understanding ? `<p class="pg-pr-p">What it understood: ${c.esc(b.understanding)}</p>` : ''}
        <fieldset class="pg-pr-pick"><legend>Tick the questions to track</legend><ul class="pg-pr-checks">${found.map((t, i) => `<li><label><input type="checkbox" name="pr-sg" value="${i}"><span>${c.esc(t)}</span></label></li>`).join('')}</ul></fieldset>
        <p class="pg-pr-p" data-pr-sg-count aria-live="polite">${c.esc(`None ticked.${roomLine}`)}</p>
        <p class="pg-pr-p">Each one you add is checked on ${c.esc(engines.map(e => e.label).join(', ') || 'the default engines')} with the next sweep. You can change its engines afterwards.</p>`;
      save.textContent = 'Add ticked prompts';
      const count = s.body.querySelector('[data-pr-sg-count]');
      s.body.addEventListener('change', () => {
        const n = s.body.querySelectorAll('input[name="pr-sg"]:checked').length;
        count.textContent = (n ? `${plural(n, 'question')} ticked.` : 'None ticked.') + (n > room ? ` This site can add ${plural(room, 'more prompt')}.` : roomLine && !n ? roomLine : '');
        save.textContent = n ? `Add ${plural(n, 'prompt')}` : 'Add ticked prompts';
        // A change of ticks answers the last error, so it does not stay up beside a valid choice.
        const e = s.host.querySelector('.err'); if (e) e.textContent = '';
        s.body.querySelectorAll('input[name="pr-sg"][aria-invalid]').forEach(b => b.removeAttribute('aria-invalid'));
      });
      const first = s.body.querySelector('input[name="pr-sg"]'); if (first) first.focus();
    }

    async function add(picked) {
      busy = true; save.setAttribute('aria-disabled', 'true'); save.textContent = 'Adding';
      let added = 0; const failed = [];
      for (const text of picked) {
        const r = await Proto.savePrompt({ text, topic: null, engines: engines.map(e => e.id) });
        if (r.ok) added++; else failed.push(r.message || 'Could not add it.');
      }
      busy = false;
      notice = `Added ${plural(added, 'prompt')}. ${added ? 'They are checked on the next sweep, or now with Run now on each one.' : ''}${failed.length ? ` ${plural(failed.length, 'was', 'were')} not added: ${failed[0]}` : ''}`.replace(/\s+/g, ' ').trim();
      s.close();
      if (Proto.dropGets) Proto.dropGets('ai/answers');
      lastX = null;
      await refreshPage('[data-pr-suggest]');
    }
    return s;
  }

  function engineChips(c, P, on) {
    return `<div class="chips" role="group" aria-label="AI engines">${engineList(P).map(e => `<button type="button" class="chip pg-pr-chip" data-eng="${c.esc(e.id)}" aria-pressed="${on.includes(e.id)}">${c.esc(e.label)}<small>$${e.price.toFixed(e.price < 0.001 ? 5 : 4)}</small></button>`).join('')}</div>`;
  }
  const monthly = (P, on, cadence) => engineList(P).filter(e => on.includes(e.id)).reduce((a, e) => a + e.price, 0) * (cadence === 'daily' ? 30.4 : 4.35);

  function openEdit(opener, p) {
    const c = c0(), P = Proto.promptsNow() || {}, editing = !!p;
    let on = editing ? p.engines.slice() : engineList(P).filter(e => e.default).map(e => e.id);
    let busy = false;
    const s = Proto.sheet({ opener, title: editing ? 'Edit prompt' : 'Add a prompt', saveLabel: editing ? 'Save' : 'Add prompt', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const text = s.body.querySelector('#pr-text'), topic = s.body.querySelector('#pr-topic');
      if (!text.value.trim()) { err('Write the question.', text); return false; }
      if (!on.length) { err('Pick at least one AI engine.', s.body.querySelector('[data-eng]')); return false; }
      busy = true;
      Proto.savePrompt({ text: text.value, topic: topic.value.trim() || null, engines: on }, editing ? p.id : null).then(r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not save. Try again.', r.field === 'topic' ? topic : r.field === 'engines' ? s.body.querySelector('[data-eng]') : text); return; }
        s.close();
        const parent = opener && opener.closest && opener.closest('.fx-host');
        if (parent && parent.__reload) parent.__reload();
        refreshPage(editing ? null : `[data-pr-open="${CSS.escape(r.body.prompt.id)}"]`);
      });
      return false;
    } });
    const cost = () => { const m = monthly(P, on, (P.settings || {}).cadence); const el = s.body.querySelector('#pr-cost'); if (el) el.textContent = on.length ? `About ${usd(m)} a month for this prompt, at ${(P.settings || {}).cadence === 'daily' ? 'daily' : 'weekly'} checks.` : 'Pick at least one engine.'; };
    s.body.innerHTML = `<div><label class="fl" for="pr-text">Question</label><textarea id="pr-text" rows="2" maxlength="300">${c.esc(editing ? p.text : '')}</textarea>
        <p class="pg-pr-help">Write it the way a buyer would ask an AI assistant. Leave out your own name, so the answer is not led to you.</p></div>
      <div><label class="fl" for="pr-topic">Topic (optional)</label><input id="pr-topic" type="text" maxlength="60" value="${c.esc(editing ? p.topic : '')}" placeholder="For example: a service or a city"></div>
      <div><span class="fl" id="pr-eng-l">AI engines, price per answer</span>${engineChips(c, P, on)}<p class="pg-pr-help" id="pr-cost" aria-live="polite"></p></div>`;
    s.body.querySelector('.chips').setAttribute('aria-labelledby', 'pr-eng-l');
    s.body.addEventListener('click', e => {
      const b = e.target.closest('[data-eng]'); if (!b) return;
      const id = b.dataset.eng;
      on = on.includes(id) ? on.filter(x => x !== id) : on.concat(id);
      b.setAttribute('aria-pressed', String(on.includes(id)));
      cost();
    });
    cost();
  }

  function openSettings(opener) {
    const c = c0(), P = Proto.promptsNow() || {}, st = P.settings || {};
    let cadence = st.cadence === 'daily' ? 'daily' : 'weekly', busy = false;
    const s = Proto.sheet({ opener, title: 'What the checks look for', saveLabel: 'Save', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const f = id => s.body.querySelector(id);
      busy = true;
      Proto.savePromptSettings({ domain: f('#pr-domain').value, brands: f('#pr-brands').value, country: f('#pr-country').value, cadence }).then(r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not save. Try again.', f({ domain: '#pr-domain', brands: '#pr-brands', country: '#pr-country' }[r.field] || '#pr-domain')); return; }
        s.close(); refreshPage('[data-pr-settings]');
      });
      return false;
    } });
    s.body.innerHTML = `<div><label class="fl" for="pr-domain">Your site</label><input id="pr-domain" type="text" value="${c.esc(st.domainFrom === 'settings' ? st.domain : '')}" placeholder="${c.esc(st.domain || 'example.com')}">
        <p class="pg-pr-help">An answer cites you when one of its sources is on this domain or a subdomain. Leave it empty to use ${c.esc(st.domain || 'this site')}.</p></div>
      <div><label class="fl" for="pr-brands">Brand names</label><input id="pr-brands" type="text" value="${c.esc((st.brands || []).join(', '))}" placeholder="Your name, and any short form people use">
        <p class="pg-pr-help">Separate names with commas. An answer names you when one of them appears in its text as whole words.</p></div>
      <div class="grid2"><div><label class="fl" for="pr-country">Ask from country</label><input id="pr-country" type="text" maxlength="2" value="${c.esc(st.country || 'US')}" autocapitalize="characters">
        <p class="pg-pr-help">A two letter code, such as US or CA.</p></div>
        <div><span class="fl" id="pr-cad-l">How often</span><div class="chips" role="group" aria-labelledby="pr-cad-l">${[['weekly', 'Every week'], ['daily', 'Every day']].map(([v, l]) => `<button type="button" class="chip" data-cad="${v}" aria-pressed="${cadence === v}">${l}</button>`).join('')}</div>
        <p class="pg-pr-help">Daily checks cost about 7 times as much.</p></div></div>`;
    s.body.addEventListener('click', e => {
      const b = e.target.closest('[data-cad]'); if (!b) return;
      cadence = b.dataset.cad;
      s.body.querySelectorAll('[data-cad]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.cad === cadence)));
    });
  }

  // The AI search summary's view of target prompts: a tile when there are checks, else a card that leads to the page.
  function promptsTile(c, P) {
    if (!P || !P.configured || !P.summary || P.summary.citedShare == null) return null;
    return c.tile({ label: 'Cited in AI answers', icon: 'check', value: P.summary.citedShare, unit: '%', delta: ptsDelta(P.summary.citedShare, P.summary.prevCitedShare), go: 'ai/prompts' });
  }
  function promptsCard(c, P) {
    if (!P) return '';
    const n = Array.isArray(P.prompts) ? P.prompts.length : 0;
    const body = !P.configured ? 'See whether ChatGPT, Perplexity and Google AI Mode cite your site for the questions buyers ask. It runs on your own Monid account.'
      : !n ? 'Add the questions buyers ask AI assistants, and see whether the answers cite your site.' : 'Checks have not run yet. They start on the next scheduled sweep.';
    return c.card({ title: 'Target prompts', icon: 'ai', go: 'ai/prompts', link: 'Target prompts', body: c.muted(body) });
  }

  // The AI search summary's view of content/summary (ctx.x, null when it could not be read): the AI part of the
  // visibility score as a tile, and the newest AI audit as a card. Both leave out what is not known yet.
  function aiScoreTile(c, X) {
    const ai = X && X.parts && X.parts.ai;
    if (!ai || typeof ai.value !== 'number') return null;
    return c.tile({ label: 'AI part of the score', icon: 'rank', value: Math.round(ai.value * 100), unit: 'of 100', go: 'content' });
  }
  function auditCard(c, X) {
    if (!X || typeof X !== 'object') return '';
    const A = X.audit, M = X.modules || {};
    let body;
    if (!A && !M.firecrawl) body = `<p class="pg-ai-p">Off until <code>MONID_API_KEY</code> is set. <code>FIRECRAWL_API_KEY</code> is optional, to read pages on the site's own Firecrawl account.</p>`;
    else if (!A) body = '<p class="pg-ai-p">No audit yet. Start one on the AI audit page: it grades how ready the site is for AI answers, page by page.</p>';
    else if (A.status === 'done' && typeof A.score === 'number') {
      const finished = A.finishedAt ? (() => { try { return new Date(A.finishedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: (globalThis.AdminConfig || {}).timezone }); } catch (err) { return ''; } })() : '';
      body = `<p class="pg-ai-p"><strong>${c.esc(A.domain)}</strong> scored <strong>${c.fmt(A.score)}</strong> of 100${A.grade ? `, grade ${c.esc(A.grade)}` : ''}${finished ? `, on ${c.esc(finished)}` : ''}.</p>`;
    } else if (A.status === 'failed') body = `<p class="pg-ai-p">The last audit of ${c.esc(A.domain)} did not finish. See the AI audit page.</p>`;
    else body = `<p class="pg-ai-p">An audit of ${c.esc(A.domain)} is ${A.status === 'queued' ? 'waiting to start' : 'running'}. The page updates as it goes.</p>`;
    return c.card({ title: 'AI audit', icon: A || M.firecrawl ? 'search' : 'lock', go: 'ai/audit', link: 'AI audit', body });
  }

  function aiSummary({ d, c, prompts: PR, x: X }) {
      const sTile = aiScoreTile(c, X), audit = auditCard(c, X);
      const A = d.ai; if (!A) return STYLE + c.card({ body: c.empty('No AI data yet.') }) + promptsCard(c, PR) + (sTile ? c.tiles([sTile]) : '') + audit;
      const plats = platformsOf(A), top = plats[0], pTile = promptsTile(c, PR);
      if (!A.visits) { const t = [pTile, sTile].filter(Boolean); return empty(c) + (t.length ? c.tiles(t) : '') + (pTile ? '' : promptsCard(c, PR)) + audit; }
      const lead = top && top[1] > 0 ? ` ${c.esc(top[0])} leads with <strong>${plural(top[1], 'visit')}</strong>.` : '';
      const tiles = [c.tile({ label: 'Visits from AI answers', icon: 'ai', value: A.visits, delta: A.dVisits, spark: A.byDay, go: 'ai/referrals' })];
      if (A.leads != null) tiles.push(c.tile({ label: 'Leads from AI', icon: 'leads', value: A.leads, delta: A.dLeads }));
      if (pTile) tiles.push(pTile);
      if (sTile) tiles.push(sTile);
      return STYLE + [
        c.hl(`<strong>${plural(A.visits, 'visit')}</strong> came from AI answers in the last ${d.label}${vs(A.dVisits, d.label)}.${lead}`),
        c.tiles(tiles),
        c.row('21',
          c.card({ title: 'Visits from AI answers', right: d.label, body: Array.isArray(A.byDay) ? c.bars({ series: A.byDay, unit: d.unit, noun: 'visit' }) : c.empty('No daily figures yet.') }),
          Array.isArray(A.platforms) ? c.card({ title: 'By platform', go: 'ai/referrals', link: 'AI referrals', body: c.list(plats.map(([name, v, eng, l]) => [name, v, v ? `${eng}% engaged, ${plural(l || 0, 'lead')}` : 'No visits yet'])) }) : ''
        ),
        pTile ? '' : promptsCard(c, PR),
        audit,
        c.card({ title: 'What this means', icon: 'idea', body: `<div class="pg-ai-defs">
          <div class="pg-ai-def"><span class="ico">${c.icon('ai', '')}</span><div><h2>Visits from AI answers</h2><p>People who clicked through to your site from ChatGPT, Perplexity, Gemini, Claude or Copilot.</p></div></div>
          ${pTile ? `<div class="pg-ai-def"><span class="ico">${c.icon('check', '')}</span><div><h2>Cited in AI answers</h2><p>Of the latest answers to your target prompts, the share whose sources link to your site.</p></div></div>` : ''}
          ${sTile ? `<div class="pg-ai-def"><span class="ico">${c.icon('rank', '')}</span><div><h2>AI part of the score</h2><p>The cited share on the day of the latest visibility score, which counts for 35% of that score on the Content summary.</p></div></div>` : ''}
        </div>` })
      ].join('');
  }

  Proto.register('ai', {
    summary: aiSummary,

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
      },

      prompts: promptsPage
    },

    hydrate(root) {
      const pg = root.querySelector('.pg-pr');
      if (!pg || pg.dataset.prReady) return;
      pg.dataset.prReady = '1';
      if (lastX) pg.__ideas = lastX.ideas || [];
      loadExtras(pg);
      pg.addEventListener('click', e => {
        const b = e.target.closest('[data-pr-add], [data-pr-suggest], [data-pr-settings], [data-pr-open], [data-pr-idea]');
        if (!b) return;
        e.stopPropagation();
        if (b.matches('[data-pr-idea]')) addIdea(b, pg);
        else if (b.matches('[data-pr-add]')) openEdit(b, null);
        else if (b.matches('[data-pr-suggest]')) openSuggest(b);
        else if (b.matches('[data-pr-settings]')) openSettings(b);
        else openDetail(b, b.dataset.prOpen);
      });
    }
  });

  // The AI search summary also reads content/summary (the AI part of the score, the newest audit). A failed read leaves
  // those two out and the rest of the page as it was; only a 401 goes back to sign in.
  Proto.addPages('ai', {
    summary: aiSummary,
    load: page => (page ? null : Proto.get('content/summary').catch(err => { if (err && err.status === 401) throw err; return null; }))
  });
})();
