/* AI search, Topic map: the target prompts as one ring, from the prompts answer (ctx.prompts, the same read as Target
   prompts). Topic, then the place named in the prompt, then the prompt. The condensed card is a half ring with a summary
   table under it (#/ai/map); Open canvas (#/ai/map?view=canvas) is the full pan and zoom map with a side panel that shows
   the prompt's result on every platform and Run now. The renderer is Proto.maps (proto-map.js), shared with the Keyword
   map. A site with no prompts shows an empty card that leads to Target prompts; one with no Monid key, the locked card. */
(function () {
  const STYLE = `<style>
    .pg-amap { display: flex; flex-direction: column; gap: 12px; }
    .pg-amap .mp-det .pm-rn { margin-top: 14px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pg-amap .mp-det .pm-rn small, .mp-cv .mp-det .pm-rn small { opacity: .8; font-weight: 500; margin-left: 2px; }
    .mp-cv .mp-det .pm-rn { margin-top: 14px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .mp-det .pm-msg { font-size: 12.5px; color: var(--ink-2); margin: 8px 0 0; } .mp-det .pm-msg:empty { display: none; }
    .mp-det .pm-link { font-size: 12px; overflow-wrap: anywhere; color: var(--ink-3); }
  </style>`;
  const state = { sel: null };
  const c0 = () => Proto.c;
  const listOf = P => (P && Array.isArray(P.prompts) ? P.prompts : []).filter(p => p && p.active !== false);
  const WORD = { cited: 'Cited', named: 'Named', absent: 'Not found', none: 'No answer', unchecked: 'Not checked' };
  const fin = v => typeof v === 'number' && isFinite(v);
  const money = n => (Number(n) || 0) < 0.1 ? '$' + (Number(n) || 0).toFixed(5).replace(/0+$/, '').replace(/\.$/, '') : '$' + (Number(n) || 0).toFixed(2);
  const fmtDate = iso => { try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: (globalThis.AdminConfig || {}).timezone }); } catch (err) { return ''; } };
  const topicName = t => t || 'No topic';
  const onEngs = P => (P && Array.isArray(P.engines) ? P.engines : []).filter(e => e.on !== false);
  const siteOf = P => String(((P && P.settings) || {}).domain || (globalThis.AdminConfig || {}).domain || '');
  let note = '';

  // The prompt's result in words: its best place, else the word for its best state.
  const word = p => { const c = c0(), n = c.bestAnswer(p).place; return Number.isInteger(n) && n > 0 ? `Recommended ${c.ordinal(n)}` : WORD[p.best || 'unchecked']; };

  function topicsOf(P) {
    const listed = (Array.isArray(P.topics) ? P.topics : []).filter(t => t && typeof t.topic === 'string');
    const by = new Map(listed.map(t => [t.topic, t]));
    listOf(P).forEach(p => { const t = p.topic || ''; if (!by.has(t)) by.set(t, { topic: t, score: null, prompts: 0, cited: 0, named: 0, absent: 0, none: 0 }); });
    return Proto.maps.byScore([...by.values()], t => fin(t.score) ? t.score : null, (a, b) => a.topic.localeCompare(b.topic));
  }
  const tie = (a, b) => (fin(a.bestPosition) ? a.bestPosition : 99) - (fin(b.bestPosition) ? b.bestPosition : 99) || String(a.text).localeCompare(String(b.text));

  function detail(P, id) {
    const c = c0(), p = listOf(P).find(x => x.id === id);
    if (!p) return c.muted('Pick a prompt on the ring.');
    const best = c.bestAnswer(p);
    const per = (P.schedule && P.schedule.perPrompt) || 0, own = siteOf(P);
    const rows = onEngs(P).map(e => {
      const on = (p.engines || []).includes(e.id), l = p.latest && p.latest[e.id];
      const state = !on ? null : l ? c.resultPill(l.state, l.position, l) : c.resultPill('unchecked');
      const sub = !on ? '' : l && l.citedUrl ? `<small><a class="pm-link" href="https://${c.esc(own)}${c.esc(l.citedUrl)}" target="_blank" rel="noopener noreferrer">${c.esc(own + l.citedUrl)}</a></small>` : l && l.checkedAt ? `<small>Checked ${c.esc(fmtDate(l.checkedAt))}</small>` : '';
      return `<li><span>${c.esc(e.label)}</span>${on ? state : '<span class="muted">Off</span>'}${sub}</li>`;
    }).join('');
    return `<div class="mp-det"><div class="path">${c.esc(topicName(p.topic))}, ${c.esc(p.sub || 'Anywhere')}</div><h3>${c.esc(p.text)}</h3>${c.resultPill(p.best || 'unchecked', null, best)}
      <ul>${rows}</ul><div class="pm-rn"><button type="button" class="btn" data-run-det="${c.esc(p.id)}">${c.icon('play', '')}Run now <small>${c.esc(money(per))}</small></button></div><p class="pm-msg" role="status" aria-live="polite" data-pm-msg>${c.esc(note)}</p></div>`;
  }

  function model(P0) {
    const c = c0(), P = () => Proto.promptsNow() || P0, list = listOf(P0), topics = topicsOf(P0), tmap = new Map(topics.map(t => [t.topic, t]));
    const topicScore = t => { const v = tmap.get(t); return v && fin(v.score) ? v.score : null; };
    const ce = P0.center || { cited: list.filter(p => p.best === 'cited').length, of: list.length };
    return {
      key: 'ai', base: 'ai/map', title: 'Topic map', panelTitle: 'Prompt',
      get sel() { return state.sel; }, set sel(v) { state.sel = v; },
      cv: { R0: 62, R1a: 66, R1b: 150, R2a: 154, R2b: 232, R3a: 238, R3b: 262, RL: 288, GAP: 22, cut: 44 },
      leaves: () => Proto.maps.orderLeaves(list.map(p => ({ ...p, topic: p.topic || '', sub: p.sub || 'Anywhere' })), () => topics.map(t => t.topic), topicScore, p => fin(p.score) ? p.score : null, tie)
        .map(p => ({ id: p.id, topic: p.topic, sub: p.sub, cls: p.best || 'unchecked', label: p.text, tip: `${c.esc(p.text)}<br><b>${word(p)}</b>` })),
      topicScore, shortTopic: topicName,
      topicLine: t => { const v = tmap.get(t) || {}; return `${v.cited || 0} of ${v.prompts || 0} cited`; },
      center: () => ({ num: `${ce.cited} of ${ce.of}`, sub: 'cited', short: 'cited', pct: ce.of ? ce.cited / ce.of * 100 : 0 }),
      sentence: () => topics.map(t => `${topicName(t.topic)}: score ${fin(t.score) ? t.score : 'none'}`).join('. ') || 'No prompts yet.',
      summary: () => summary(topics),
      legend: () => `<div class="mp-legend">${['cited', 'named', 'absent', 'none'].map(k => `<span><i class="sd ${k}" aria-hidden="true"></i>${WORD[k]}</span>`).join('')}</div>`,
      detail: () => detail(P(), state.sel)
    };
  }
  function summary(topics) {
    const c = c0();
    if (!topics.length) return c.empty('No topics yet.');
    const rows = topics.map(t => `<tr><th scope="row">${c.esc(topicName(t.topic))}</th><td class="sc">${c.scoreRing(fin(t.score) ? t.score : null)}</td><td>${t.cited || 0}</td><td>${t.named || 0}</td><td>${t.absent || 0}</td><td>${t.none || 0}</td></tr>`).join('');
    const scored = topics.filter(t => fin(t.score)), w = scored[scored.length - 1];
    return `<table class="mp-ms"><thead><tr><th scope="col"><span class="sr-only">Topic</span></th><th scope="col">Score</th><th scope="col"><i class="sd cited" aria-hidden="true"></i>Cited</th><th scope="col"><i class="sd named" aria-hidden="true"></i>Named</th><th scope="col"><i class="sd absent" aria-hidden="true"></i>Not found</th><th scope="col"><i class="sd none" aria-hidden="true"></i>No answer</th></tr></thead><tbody>${rows}</tbody></table>` +
      (w ? `<div class="mp-weak"><span>Weakest topic</span><b>${c.esc(topicName(w.topic))}</b>${c.scoreRing(w.score)}</div>` : '');
  }

  // Not loaded, not set up, or nothing yet.
  function blocked(c, P) {
    if (!P) {
      if (Proto.promptsError && Proto.promptsError() === 503) return c.card({ body: c.locked({ title: 'The topic map needs a database update', body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) });
      return `<div class="card err"><div class="errmsg"><span>Could not load the topic map.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
    }
    if (!P.configured) return c.card({ body: c.locked({ title: 'Turn on AI answer checks', level: 2, action: c.setup('monid', 'Set up Monid'), body: 'The topic map draws your target prompts and whether AI answers cite you for each. Add <code>MONID_API_KEY</code> in your hosting settings, then redeploy.' }) });
    if (!listOf(P).length) return c.card({ title: 'Topic map', icon: 'map', body: c.empty('No target prompts yet. Add the questions a buyer would ask an AI assistant and the map fills in.') + `<p><a class="btn" href="#/ai/prompts">Target prompts</a></p>` });
    return '';
  }

  function mapPage({ c, prompts: P, query }) {
    const stop = blocked(c, P);
    if (stop) return `${STYLE}<div class="pg-amap">${stop}</div>`;
    const M = model(P);
    if (query && query.view === 'canvas') return STYLE + Proto.maps.canvas(M);
    return `${STYLE}<div class="pg-amap">${Proto.maps.card(M)}</div>`;
  }

  async function runDetail(b, root) {
    if (b.getAttribute('aria-disabled') === 'true') return;
    const msg = root.querySelector('[data-pm-msg]');
    b.setAttribute('aria-disabled', 'true');
    if (msg) msg.textContent = 'Asking each platform. This can take a minute or two.';
    const r = await Proto.runPrompt(b.dataset.runDet);
    note = r.ok ? 'Checked.' : (r.message || 'Could not run it. Try again.');
    if (Proto.dropGets) Proto.dropGets('ai/answers');
    try { await Proto.prompts({ force: true }); } catch (err) { /* the old answer stays */ }
    const det = root.querySelector('[data-det]'), P = Proto.promptsNow();
    if (det && P) { Proto.redraw(det, detail(P, b.dataset.runDet)); note = ''; }
  }

  function hydrate(root, ctx) {
    if (ctx.page !== 'map' || !ctx.prompts || blocked(ctx.c, ctx.prompts)) return;
    if (ctx.query && ctx.query.view === 'canvas') {
      Proto.maps.mount(root, model(ctx.prompts));
      if (!root.dataset.pmRun) { root.dataset.pmRun = '1'; root.addEventListener('click', e => { const b = e.target.closest('[data-run-det]'); if (b) runDetail(b, root); }); }
    } else Proto.maps.fitRings(root);
  }

  Proto.addPages('ai', { pages: { map: mapPage }, hydrate });
})();
