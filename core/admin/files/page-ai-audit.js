/* AI search, AI audit: how ready a site is for AI answers, for the site's own domain or a competitor's. Reads
   /admin/api/ai/audit (the list) and ?id= (one audit) into ctx.x = { list, audit, id }. Run audit POSTs the domain;
   while an audit runs, this page asks the server to work on it (POST ?action=run, under the cron's lease) and shows
   its progress. Copy report and Download read ?id=&md=1. There is no public link. Crawled and answer text is escaped
   everywhere. Loads after page-ai.js, whose AI search group it adds a page to. */
(function () {
  const STYLE = `<style>
    .pg-au { display: flex; flex-direction: column; gap: 12px; }
    .pg-au-form { display: flex; flex-direction: column; gap: 8px; }
    .pg-au-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pg-au-row input { flex: 1 1 220px; min-width: 0; min-height: 36px; }
    .pg-au-help, .pg-au-msg { font-size: 12.5px; color: var(--ink-3); margin: 0; line-height: 1.45; }
    .pg-au-msg { color: var(--ink-2); } .pg-au-msg:empty { display: none; }
    .pg-au-cell b { display: block; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
    .pg-au-cell .muted { display: block; font-size: 11.5px; margin-top: 2px; overflow-wrap: anywhere; }
    .pg-au-open { all: unset; box-sizing: border-box; cursor: pointer; display: inline-block; min-height: 24px; padding: 2px 0; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; border-radius: 4px; }
    .pg-au-open:hover { text-decoration: underline; text-underline-offset: 2px; }
    .pg-au-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-au-top { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; }
    .pg-au-head { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }
    .pg-au-head .ring { width: 64px; height: 64px; font-size: 20px; }
    .pg-au-head h2 { font-size: 17px; font-weight: 650; margin: 0; overflow-wrap: anywhere; }
    .pg-au-head p { margin: 2px 0 0; font-size: 13px; color: var(--ink-2); }
    .pg-au-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pg-au-bar { height: 8px; border-radius: 4px; background: var(--raised); overflow: hidden; }
    .pg-au-bar i { display: block; height: 100%; background: var(--accent); border-radius: 4px; transition: width .4s var(--ease); }
    .pg-au-prog p { margin: 8px 0 0; font-size: 13px; color: var(--ink-2); }
    .pg-au-find { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
    .pg-au-find > li { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 10px; padding: 10px 0; border-top: 1px solid var(--line); font-size: 13px; line-height: 1.45; }
    .pg-au-find > li:first-child { border-top: 0; padding-top: 0; }
    .pg-au-find > li > .pill { align-self: start; justify-self: start; }
    .pg-au-find p { margin: 0; color: var(--ink); overflow-wrap: anywhere; }
    .pg-au-find ul, .pg-au-tr ul { margin: 6px 0 0; padding-left: 18px; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-au details summary { cursor: pointer; min-height: 24px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12.5px; color: var(--ink-2); border-radius: 4px; }
    .pg-au details summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-au-tr { border-top: 1px solid var(--line); padding: 8px 0; }
    .pg-au-tr summary b { color: var(--ink); font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
    .pg-au-tr blockquote { margin: 8px 0 0; padding: 10px 12px; background: var(--raised); border-radius: 10px; font-size: 13px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; white-space: pre-wrap; }
    .pg-au-tr p { margin: 6px 0 0; font-size: 12.5px; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-au-notes { margin: 0; padding-left: 18px; font-size: 13px; color: var(--ink-2); line-height: 1.5; overflow-wrap: anywhere; }
  </style>`;

  const SEV = { high: ['bad', 'High'], medium: ['warn', 'Medium'], low: ['neutral', 'Low'] };
  const n = v => Number(v || 0).toLocaleString('en-US');
  const pct = v => (v == null ? 'Not measured' : `${Math.round(v * 100)}%`);
  const usd = v => '$' + (Number(v) || 0).toFixed(2);
  const tz = () => (globalThis.AdminConfig || {}).timezone;
  const day = iso => { try { return iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: tz() }) : ''; } catch (err) { return ''; } };
  const pathOf = u => { try { const x = new URL(u); return (x.pathname + x.search) || '/'; } catch (err) { return String(u || ''); } };
  const api = () => ((globalThis.AdminConfig || {}).api || '/admin/api');
  const idOf = a => String(Math.max(0, Math.floor(Number(a && a.id) || 0)));
  const statusPill = (c, a) => a.status === 'done' ? c.pill('good', 'Done') : a.status === 'failed' ? c.pill('bad', 'Stopped') : a.status === 'queued' ? c.pill('neutral', 'Waiting') : c.pill('acc', `${n(a.progress)}% done`);

  // Before the migration (or before this route is deployed) the server answers 503 with a message that says which.
  async function getOwn(path) {
    try { return await Proto.get(path); }
    catch (err) {
      if (!err || err.status !== 503) throw err;
      try { const r = await fetch(`${api()}/${path}`, { credentials: 'same-origin', headers: { accept: 'application/json' } }); const b = await r.json(); return { ok: false, notReady: true, message: String((b && b.message) || '') }; }
      catch (e) { throw err; }
    }
  }
  async function load() {
    const id = String((Proto.query || {}).id || '');
    const list = await getOwn('ai/audit');
    if (list && list.notReady) return list;
    let audit = null;
    if (/^\d{1,15}$/.test(id)) audit = await Proto.get(`ai/audit?id=${id}`).then(b => b.audit, err => { if (err && err.status === 401) throw err; return { missing: (err && err.status) || 0 }; });
    return { list, audit, id: id || null };
  }

  // ---------- The list and the form ----------
  function formCard(c, L) {
    const site = (L.site || {}).domain || '', comps = Array.isArray(L.competitors) ? L.competitors : [];
    const picks = [site ? `<button type="button" class="chip" data-au-pick="${c.esc(site)}">This site</button>` : ''].concat(comps.map(x => `<button type="button" class="chip" data-au-pick="${c.esc(x.domain)}">${c.esc(x.name)}</button>`)).join('');
    const engines = Array.isArray(L.engines) && L.engines.length ? L.engines.join(', ').replace(/, ([^,]*)$/, ' and $1') : 'the AI engines';
    const ai = !(L.configured || {}).monid ? 'AI visibility is left out until MONID_API_KEY is set.'
      : L.prompts ? `AI visibility asks ${n(L.prompts)} target ${L.prompts === 1 ? 'prompt' : 'prompts'} on ${engines}, through your own Monid account. Spent this month: ${usd((L.spend || {}).month)} of ${usd((L.spend || {}).cap)}.`
      : 'Add target prompts on AI search, Target prompts, so the audit can ask AI engines about them.';
    return c.card({ title: 'Run an audit', icon: 'search', body: `<form class="pg-au-form fields" novalidate>
      <label class="fl" for="au-domain">Domain</label>
      <div class="pg-au-row"><input id="au-domain" type="text" inputmode="url" autocomplete="off" spellcheck="false" value="${c.esc(site)}" aria-describedby="au-help au-msg">${c.btn('Run audit', { kind: 'primary', attrs: 'type="submit" data-au-run' })}</div>
      ${picks ? `<div class="chips" role="group" aria-label="Pick a site">${picks}</div>` : ''}
      <p class="pg-au-help" id="au-help">Your own site, a competitor's, or any other public site. Up to 150 pages are read through your own Firecrawl account. ${c.esc(ai)}</p>
      <p class="pg-au-msg" id="au-msg" role="status" aria-live="polite"></p></form>` });
  }

  function auditsTable(c, list) {
    return c.table({ cols: [{ label: 'Site' }, { label: 'Kind' }, { label: 'Score', num: true }, { label: 'Status' }, { label: 'Started' }],
      rows: list.map(a => [
        { html: `<span class="pg-au-cell"><button type="button" class="pg-au-open" data-go="ai/audit?id=${idOf(a)}">${c.esc(a.domain)}</button>${a.status === 'running' || a.status === 'queued' ? `<span class="muted">${c.esc(a.step)}</span>` : a.error ? `<span class="muted">${c.esc(a.error)}</span>` : ''}</span>`, sort: a.domain },
        a.label,
        a.score == null ? { html: '<span class="muted">None yet</span>', sort: -1 } : { html: `${n(a.score)} <span class="muted">${c.esc(a.grade || '')}</span>`, sort: a.score },
        { html: statusPill(c, a), sort: a.status },
        { html: c.esc(day(a.createdAt)), sort: a.createdAt || '' }
      ]) });
  }

  function listView(c, L) {
    const audits = Array.isArray(L.audits) ? L.audits : [], parts = [];
    parts.push(c.hl('See how ready a site is for AI answers: whether AI crawlers may reach it, can read it without JavaScript and can quote it, and whether AI engines name or cite it.'));
    if (!(L.configured || {}).firecrawl) {
      parts.push(c.card({ body: c.locked({ title: 'Turn on the AI audit', level: 2, action: c.setup('monid', 'Set up Monid'), body:
        'The audit reads up to 150 pages through Firecrawl, checks whether AI crawlers can reach them, read them without JavaScript and quote them, and asks ChatGPT, Perplexity and Google AI Mode your target prompts. Add <code>MONID_API_KEY</code> in your hosting settings, then redeploy. <code>FIRECRAWL_API_KEY</code> is optional, to read pages on your own Firecrawl account instead.' }) }));
    } else parts.push(formCard(c, L));
    parts.push(c.card({ title: 'Audits', icon: 'page', right: audits.length ? n(audits.length) : '', body: audits.length ? auditsTable(c, audits) : c.empty('No audits yet.') }));
    parts.push(c.note('Audits stay behind sign in. There is no public link: to share one, open it and use Copy report or Download.'));
    return parts.join('');
  }

  // ---------- One audit ----------
  function progressCard(c, A) {
    const p = Math.max(0, Math.min(100, Number(A.progress) || 0));
    return c.card({ title: A.status === 'queued' ? 'Waiting to start' : 'Running', icon: 'clock', body: `<div class="pg-au-prog" data-au-live="${idOf(A)}">
      <div class="pg-au-bar" role="progressbar" aria-label="Audit progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}"><i style="width:${p}%"></i></div>
      <p role="status" aria-live="polite">${c.esc(A.step || 'Working')}. ${p}% done.</p>
      <p>This page updates by itself. If you leave it, the audit carries on with the next scheduled run.</p></div>` });
  }

  function findingsList(c, list) {
    if (!list.length) return c.empty('Nothing to fix was found.');
    return `<ul class="pg-au-find">${list.map(f => {
      const sev = SEV[f.severity] || SEV.low, pages = Array.isArray(f.pages) ? f.pages : [];
      const more = f.truncated ? `<li>and ${n(f.pageCount - pages.length)} more</li>` : '';
      const det = pages.length ? `<details><summary>${pages.length === 1 ? 'Show the page' : `Show the ${n(f.pageCount)} pages`}</summary><ul>${pages.map(p => `<li>${c.esc(pathOf(p.url))}</li>`).join('')}${more}</ul></details>` : '';
      return `<li>${c.pill(sev[0], sev[1])}<div><p>${c.esc(f.message)}</p>${det}</div></li>`;
    }).join('')}</ul>`;
  }

  function aiCard(c, ai) {
    if (!ai || !ai.ran) return c.card({ title: 'AI visibility', icon: 'ai', body: c.muted(c.esc((ai && ai.skipped) || 'Not measured.') + ' It is left out of the score.') });
    const notes = (ai.findings || []).filter(f => ['ai-check-capped', 'partial-ai-check', 'prompts-over-limit'].includes(f.kind));
    const engines = c.table({ cols: [{ label: 'Engine' }, { label: 'Answered', num: true }, { label: 'Failed', num: true }, { label: 'Named', num: true }, { label: 'Cited', num: true }],
      rows: (ai.byEngine || []).map(b => [b.label, b.answered, b.failed, b.answered ? { html: pct(b.mentionRate), sort: b.mentionRate } : { html: '<span class="muted">No answer</span>', sort: -1 }, b.answered ? { html: pct(b.citationRate), sort: b.citationRate } : { html: '<span class="muted">No answer</span>', sort: -1 }]) });
    const comp = (ai.topCompetitors || []).length ? `<p class="muted">Cited instead: ${c.esc(ai.topCompetitors.map(x => `${x.domain} (${n(x.times)})`).join(', '))}.</p>` : '';
    const transcripts = (ai.prompts || []).map(p => {
      const state = !p.ok ? 'No answer' : `${p.citedOwnSite ? 'Cited' : 'Not cited'}, ${p.mentioned ? 'named' : 'not named'}`;
      const body = !p.ok ? `<p>${c.esc(p.error || 'No answer.')} Left out of the rates.</p>`
        : `<blockquote>${c.esc(p.excerpt || '')}${p.excerptTruncated ? '...' : ''}</blockquote>${(p.citedDomains || []).length ? `<p>Sources: ${c.esc(p.citedDomains.join(', '))}</p>` : '<p>No sources were cited.</p>'}`;
      return `<details class="pg-au-tr"><summary><b>${c.esc(p.prompt)}</b><span>${c.esc(p.label)}: ${c.esc(state)}</span></summary>${body}</details>`;
    }).join('');
    return c.card({ title: 'AI visibility', icon: 'ai', right: ai.score == null ? '' : `Score ${n(ai.score)}`, body:
      c.muted(`Named in <strong>${pct(ai.mentionRate)}</strong> and cited in <strong>${pct(ai.citationRate)}</strong> of ${n(ai.answered)} ${ai.answered === 1 ? 'answer' : 'answers'}.${ai.failed ? ` ${n(ai.failed)} failed ${ai.failed === 1 ? 'call is' : 'calls are'} left out.` : ''}`) +
      engines + comp + (notes.length ? `<ul class="pg-au-notes">${notes.map(f => `<li>${c.esc(f.message)}</li>`).join('')}</ul>` : '') +
      (transcripts ? `<h3 class="sr-only">Transcripts</h3>${transcripts}` : '') });
  }

  function pagesCard(c, A) {
    const pages = Array.isArray(A.pages) ? A.pages : [], L = A.pillarLabels || {};
    const keys = ['renderability', 'structuredData', 'answerability', 'eeat', 'technical'];
    if (!pages.length) return c.card({ title: 'Pages', icon: 'page', body: c.empty('No pages were graded.') });
    return c.card({ title: 'Pages', icon: 'page', right: n(pages.length), body: c.table({ max: 25,
      cols: [{ label: 'Page' }, { label: 'Score', num: true }].concat(keys.map(k => ({ label: L[k] || k, num: true })), [{ label: 'Speed', num: true }]),
      rows: pages.map(p => [
        { html: `<span class="pg-au-cell"><b>${c.esc(pathOf(p.url))}</b>${p.title ? `<span class="muted">${c.esc(p.title)}</span>` : ''}</span>`, sort: p.url },
        p.score
      ].concat(keys.map(k => (p.scores && typeof p.scores[k] === 'number' ? p.scores[k] : { html: '<span class="muted">None</span>', sort: -1 })),
        [p.speed == null ? { html: '<span class="muted">None</span>', sort: -1 } : p.speed])) }) });
  }

  function reportView(c, L, A) {
    const back = `<div class="pg-au-top">${c.btn('All audits', { kind: 'quiet', attrs: 'type="button" data-go="ai/audit"' })}</div>`;
    if (!A || A.missing) return back + c.card({ body: c.empty(A && A.missing === 404 ? 'That audit no longer exists.' : 'Could not load this audit.') });
    const head = `<div class="pg-au-head">${A.report ? c.ring(A.report.score) : ''}<div><h2>${c.esc(A.domain)}</h2><p>${c.esc(A.label)}. Started ${c.esc(day(A.createdAt))} by ${c.esc(A.createdBy)}.${A.report ? ` Grade ${c.esc(A.report.grade)}.` : ''}</p></div></div>`;
    if (A.status === 'queued' || A.status === 'running') return back + c.card({ body: head }) + progressCard(c, A);
    if (!A.report) return back + c.card({ body: head }) + c.card({ title: 'The audit stopped', icon: 'bolt', body: c.muted(c.esc(A.error || 'It did not finish.')) });
    const R = A.report;
    const actions = `<div class="pg-au-actions">${c.btn('Copy report', { icon: 'copy', attrs: `type="button" data-au-copy="${idOf(A)}"` })}${c.btn('Download .md', { attrs: `type="button" data-au-dl="${idOf(A)}"` })}<span class="pg-au-msg" role="status" aria-live="polite"></span></div>`;
    const parts = [back, c.card({ body: `<div class="pg-au-top">${head}${actions}</div>` })];
    if ((R.notes || []).length) parts.push(c.card({ title: 'What could not be measured', icon: 'bolt', body: `<ul class="pg-au-notes">${R.notes.map(x => `<li>${c.esc(x)}</li>`).join('')}</ul>` }));
    parts.push(c.row('11',
      c.card({ title: 'Pillars', icon: 'rank', body: c.table({ cols: [{ label: 'Pillar' }, { label: 'Score', num: true, bar: true }, { label: 'Weight', num: true }],
        rows: (R.pillars || []).map(p => [p.label, p.score == null ? { html: '<span class="muted">Not measured</span>', sort: -1 } : p.score, p.weight]) }) }),
      c.card({ title: 'Top findings', icon: 'flame', body: findingsList(c, R.headline || []) })));
    parts.push(aiCard(c, R.ai));
    parts.push(pagesCard(c, A));
    parts.push(c.note(`${n(R.pagesGraded)} ${R.pagesGraded === 1 ? 'page' : 'pages'} graded. The score is a weighted average of the pillars that could be measured; a pillar that could not is left out, never counted as zero. Formula version ${n(R.formulaVersion)}. AI calls cost ${usd((R.costMicro || 0) / 1e6)}.`));
    return parts.join('');
  }

  function auditPage({ c, x }) {
    if (!x) {
      if (Proto.loadError('ai', 'audit') === 503) return STYLE + `<div class="pg-stub" data-stub="ai/audit">${c.card({ body: c.locked({ title: 'The AI audit needs a database update', body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) })}</div>`;
      return STYLE + `<div class="card err"><div class="errmsg"><span>Could not load the AI audit.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
    }
    if (x.notReady) return STYLE + `<div class="pg-stub" data-stub="ai/audit">${c.card({ body: c.locked({ title: 'The AI audit is not available yet', body: c.esc(x.message || 'Run the database migration (INSTALL.md step 3), then reload this page.'), level: 2 }) })}</div>`;
    const L = x.list || {};
    return STYLE + `<div class="pg-au">${x.id ? reportView(c, L, x.audit) : listView(c, L)}</div>`;
  }

  // ---------- Behavior ----------
  const redraw = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const idInHash = () => { const m = /^#\/ai\/audit\?(.*)$/.exec(location.hash); return m ? new URLSearchParams(m[1]).get('id') : null; };
  const driving = new Set();
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // While an audit runs and is on screen: ask the server for one batch at a time (each under the job's lease), and
  // read its progress every few seconds in between, redrawing only when it moved.
  async function drive(id) {
    if (driving.has(id)) return;
    driving.add(id);
    let last = '';
    const poll = setInterval(async () => {
      if (idInHash() !== id) return;
      try {
        const b = await Proto.get(`ai/audit?id=${id}`, { force: true }), a = b.audit || {};
        const now = `${a.status} ${a.progress} ${a.step}`;
        if (last && now !== last) redraw();
        last = now;
      } catch (err) { /* the next poll tries again */ }
    }, 4000);
    try {
      for (let round = 0; round < 40 && idInHash() === id; round++) {
        const r = await Proto.write('POST', 'ai/audit?action=run', {});
        if (idInHash() !== id) break;
        redraw();
        if (r.ok && !(r.body && r.body.more)) break;
        if (!r.ok && r.status !== 409) break;
        if (!r.ok) await sleep(5000);
      }
    } finally { clearInterval(poll); driving.delete(id); }
  }

  async function reportText(id) {
    const b = await Proto.get(`ai/audit?id=${id}&md=1`);
    return { text: String(b.markdown || ''), filename: String(b.filename || `ai-audit-${id}.md`) };
  }
  async function copyText(text) {
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; } } catch (err) { /* fall back */ }
    const t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    t.remove();
    return ok;
  }

  Proto.addPages('ai', {
    pages: { audit: auditPage },
    load: page => (page === 'audit' ? load() : null),
    hydrate(root) {
      const pg = root.querySelector('.pg-au');
      if (!pg || pg.dataset.auReady) return;
      pg.dataset.auReady = '1';
      const live = pg.querySelector('[data-au-live]');
      if (live) drive(live.dataset.auLive);
      const form = pg.querySelector('.pg-au-form');
      if (form) form.addEventListener('submit', async e => {
        e.preventDefault();
        const input = form.querySelector('#au-domain'), msg = form.querySelector('#au-msg'), b = form.querySelector('[data-au-run]');
        if (b.getAttribute('aria-disabled') === 'true') return;
        if (!input.value.trim()) { input.setAttribute('aria-invalid', 'true'); msg.textContent = 'Enter a domain, for example example.com.'; input.focus(); return; }
        b.setAttribute('aria-disabled', 'true'); msg.textContent = 'Starting the audit.';
        const r = await Proto.write('POST', 'ai/audit', { domain: input.value });
        b.removeAttribute('aria-disabled');
        if (!r.ok) { msg.textContent = r.message || 'Could not start it. Try again.'; if (r.field === 'domain') { input.setAttribute('aria-invalid', 'true'); input.focus(); } return; }
        Proto.navigate(`ai/audit?id=${r.body.audit.id}`);
      });
      pg.addEventListener('click', async e => {
        const pick = e.target.closest('[data-au-pick]');
        if (pick) { const input = pg.querySelector('#au-domain'); input.value = pick.dataset.auPick; input.removeAttribute('aria-invalid'); input.focus(); return; }
        const copy = e.target.closest('[data-au-copy]'), dl = e.target.closest('[data-au-dl]');
        if (!copy && !dl) return;
        const msg = pg.querySelector('.pg-au-actions .pg-au-msg');
        try {
          const { text, filename } = await reportText((copy || dl).dataset[copy ? 'auCopy' : 'auDl']);
          if (copy) { msg.textContent = (await copyText(text)) ? 'Copied the report.' : 'Could not copy. Use Download instead.'; return; }
          const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
          const a = document.createElement('a');
          a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          msg.textContent = `Downloaded ${filename}.`;
        } catch (err) { if (err && err.status === 401) { redraw(); return; } msg.textContent = 'Could not read the report. Try again.'; }
      });
    }
  });
})();
