/* Content, Keywords and Competitors (Search Dashboard rollup, Workstream 3).
   Keywords: the targets to write or improve, the topic map, Refresh and Research. Both pages read their own endpoint
   (/admin/api/content/keywords, /admin/api/content/competitors) through the page loader, as ctx.x, not the period data.
   Every paid action says its cost in DataForSEO calls first and spends nothing until it is confirmed. A page whose
   settings are missing shows a locked card that names them; a failed read says so and never reads as zero. */
(function () {
  const STYLE = `<style>
    .pg-kw { display: flex; flex-direction: column; gap: 12px; }
    .pg-kw-cell b { display: block; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
    .pg-kw-cell .muted { display: block; font-size: 11.5px; margin-top: 1px; overflow-wrap: anywhere; }
    .pg-kw-path { overflow-wrap: anywhere; color: var(--ink-2); }
    .pg-kw-act { display: flex; flex-wrap: wrap; gap: 8px; }
    .pg-kw-status { flex: 1 0 100%; font-size: 13px; color: var(--ink-2); margin: 0; }
    .pg-kw-status:empty { display: none; }
    .pg-kw .btn { min-height: 28px; }
    .pg-kw-topics { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
    .pg-kw-topic { padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-kw-topic:first-child { border-top: 0; padding-top: 2px; }
    .pg-kw-tname { font-size: 14px; font-weight: 650; margin: 0 0 3px; display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; }
    .pg-kw-tname .muted { font-weight: 500; font-size: 12.5px; }
    .pg-kw-topic p { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-kw-rej { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
    .pg-kw-rej li { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; justify-content: space-between; padding: 6px 0; border-top: 1px solid var(--line); font-size: 13px; overflow-wrap: anywhere; }
    .pg-kw-rej li:first-child { border-top: 0; }
    .fx .pg-kw-help { font-size: 12.5px; color: var(--ink-3); margin-top: 6px; line-height: 1.4; }
  </style>`;

  const n = v => (v == null ? '' : Number(v).toLocaleString('en-US'));
  const plural = (v, one, many) => `${n(v)} ${v === 1 ? one : many || one + 's'}`;
  const fmtDate = iso => { try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: (globalThis.AdminConfig || {}).timezone }); } catch (err) { return ''; } };
  const pathOf = u => { const p = String(u || '').replace(/^https?:\/\/[^/]+/i, ''); return p || '/'; };
  const none = c => ({ html: `<span class="muted">${c.esc('No data')}</span>`, sort: -1 });
  const cost = calls => calls === 1 ? '1 DataForSEO call' : `${n(calls)} DataForSEO calls`;
  // What the last action said, shown once on the next draw of the page (a write re-renders the page from the server).
  let notice = '';
  const takeNotice = () => { const v = notice; notice = ''; return v; };
  const redraw = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

  function failed(c, group) {
    if (Proto.loadError('content', group) === 503) return c.card({ body: c.locked({ title: `${group === 'keywords' ? 'Keywords need' : 'Competitors need'} a database update`, body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) });
    return `<div class="card err"><div class="errmsg"><span>Could not load ${group}.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
  }

  function lockedCard(c, title, body) {
    return c.card({ body: c.locked({ title, level: 2, body }) });
  }
  const keyLine = 'Add <code>DATAFORSEO_LOGIN</code> and <code>DATAFORSEO_PASSWORD</code> in your hosting settings, then redeploy.';

  function errorCard(c, x) {
    return x.error ? c.card({ title: 'DataForSEO needs attention', icon: 'lock', body: `<p>${c.esc(x.error)}</p>${c.muted('Nothing below is shown as zero because of this: a number that could not be fetched reads No data.')}` }) : '';
  }

  // ---------- Keywords ----------
  function targetsTable(c, x) {
    const rows = x.targets.map(t => {
      const act = t.action === 'improve' ? c.pill('acc', 'Improve') : c.pill('good', 'Write');
      const where = t.action === 'improve' && t.page ? `<span class="pg-kw-path">${c.esc(pathOf(t.page))}</span>` : '<span class="muted">New page</span>';
      return [
        { html: `<span class="pg-kw-cell"><b>${c.esc(t.keyword)}</b>${t.topic ? `<span class="muted">${c.esc(t.topic)}</span>` : ''}</span>`, sort: t.keyword },
        { html: act, sort: t.action },
        { html: where, sort: t.page || '' },
        t.position == null ? { html: '<span class="muted">Not ranking</span>', sort: 9999 } : { html: n(Math.round(t.position)), sort: t.position },
        t.volume == null ? none(c) : t.volume,
        t.difficulty == null ? none(c) : t.difficulty,
        { html: c.btn('Reject', { kind: 'quiet', attrs: `type="button" data-kw-reject="${c.esc(t.keyword)}" aria-label="Reject ${c.esc(t.keyword)}"` }), sort: '' }
      ];
    });
    return c.table({ cols: [{ label: 'Keyword', strong: true }, { label: 'Do this' }, { label: 'Page' }, { label: 'Position', num: true }, { label: 'Searches a month', num: true, bar: true },
      { label: 'Difficulty', num: true }, { label: 'Reject', srOnly: true }], rows });
  }

  function topicsCard(c, x) {
    const list = (x.topics || []).slice(0, 12);
    if (!list.length) return c.card({ title: 'Topic map', icon: 'map', body: c.empty('Topics appear when at least two targets share a subject.') });
    const body = `<ul class="pg-kw-topics">${list.map(t => `<li class="pg-kw-topic"><div class="pg-kw-tname">${c.esc(t.topic)} <span class="muted">${plural(t.keywords.length, 'keyword')}${t.volume ? `, ${n(t.volume)} searches a month` : ''}</span></div>
      <p>${c.esc(t.keywords.slice(0, 8).join(', '))}${t.keywords.length > 8 ? `, and ${n(t.keywords.length - 8)} more` : ''}</p></li>`).join('')}</ul>`;
    return c.card({ title: 'Topic map', icon: 'map', right: `${n((x.topics || []).length)} ${x.topics.length === 1 ? 'topic' : 'topics'}`, body });
  }

  function keywordsPage({ c, x }) {
    if (!x) return STYLE + `<div class="pg-kw">${failed(c, 'keywords')}</div>`;
    const spend = x.spend || { calls: 0, cap: 200 }, said = takeNotice();
    const parts = [];
    const act = x.configured ? `<div class="pg-kw-act">${c.btn('Refresh targets', { kind: 'primary', icon: 'pulse', attrs: 'type="button" data-kw-refresh' })}${c.btn('Research a keyword', { icon: 'search', attrs: 'type="button" data-kw-research' })}</div>` : '';
    const status = `<p class="pg-kw-status" role="status" aria-live="polite">${c.esc(said)}</p>`;
    if (!x.configured) {
      parts.push(c.hl('Find the pages worth writing and the pages worth improving. Search Console says what already ranks; DataForSEO adds how often each phrase is searched.', 'Highlights'));
      parts.push(lockedCard(c, 'Turn on keyword research', `Targets come from your Search Console queries, and DataForSEO fills in search volume and difficulty and suggests phrases you do not rank for. It runs on your own DataForSEO account, and a refresh uses a few calls, never more than your monthly limit of ${n(spend.cap)}. ${keyLine}`));
    } else {
      const w = x.counts.write, i = x.counts.improve;
      const line = !x.targets.length ? (x.hasSearchData ? 'No targets yet. Refresh to build them from your Search Console queries.' : 'No targets yet. Search Console has no queries to build them from yet.')
        : `<strong>${plural(w, 'new page')}</strong> to write and <strong>${plural(i, 'page')}</strong> to improve.`;
      parts.push(c.hl(line, 'Highlights', act + status));
      parts.push(c.tiles([
        c.tile({ label: 'Pages to write', icon: 'page', value: w }),
        c.tile({ label: 'Pages to improve', icon: 'improve', value: i }),
        c.tile({ label: 'DataForSEO calls', icon: 'pulse', value: spend.calls, unit: `of ${n(spend.cap)} this month` }),
        c.tile({ label: 'Last refreshed', icon: 'clock', value: x.refreshedAt ? fmtDate(x.refreshedAt).replace(/,? \d{4}$/, '') : 'Never' })
      ]));
      const err = errorCard(c, x);
      if (err) parts.push(err);
      if (x.targets.length) parts.push(c.card({ title: 'Keyword targets', icon: 'search', right: n(x.targets.length), body: targetsTable(c, x) }));
      else parts.push(c.card({ title: 'Keyword targets', icon: 'search', body: c.empty(x.hasSearchData ? 'No targets yet.' : 'No Search Console queries yet. Connect Search Console and let the first sync finish.') }));
      parts.push(topicsCard(c, x));
      if ((x.rejected || []).length) parts.push(c.card({ title: 'Rejected', icon: 'lock', right: n(x.rejected.length), body:
        c.muted('Rejected keywords stay out of the list, even after a refresh.') + `<ul class="pg-kw-rej">${x.rejected.map(k => `<li><span>${c.esc(k)}</span>${c.btn('Put back', { kind: 'quiet', attrs: `type="button" data-kw-restore="${c.esc(k)}" aria-label="Put back ${c.esc(k)}"` })}</li>`).join('')}</ul>` }));
      parts.push(c.note('A phrase is Improve when your site already shows for it in Search Console in the last 28 days; the page and the average position come from there. Otherwise it is Write. Queries where you already rank in the top 3 are left out. Search volume is a monthly figure from Google Ads and is cached for 30 days, so it can lag.'));
    }
    return STYLE + `<div class="pg-kw">${parts.join('')}</div>`;
  }

  // ---------- Sheets and actions (Keywords) ----------
  const say = (root, msg) => { const el = root.querySelector('.pg-kw-status'); if (el) el.textContent = msg; };

  function confirmRefresh(btn, x, root) {
    const c = Proto.c, calls = x.refreshCalls, spend = x.spend, left = Math.max(0, spend.cap - spend.calls);
    if (!calls) { say(root, x.hasSearchData ? 'Nothing to refresh: every number is already saved.' : 'Search Console has no queries yet, so there is nothing to expand from.'); return; }
    const over = calls > left ? ` Only ${n(left)} ${left === 1 ? 'call is' : 'calls are'} left this month, so it will stop when they run out.` : '';
    Proto.confirm({ opener: btn, title: 'Refresh keyword targets?', confirmLabel: `Refresh, up to ${calls === 1 ? '1 call' : calls + ' calls'}`,
      text: `This uses up to <strong>${c.esc(cost(calls))}</strong>, from your ${n(spend.cap)} a month (${n(spend.calls)} used so far).${c.esc(over)} It expands ${c.esc(plural((x.refreshSeeds || []).length, 'phrase'))} from Search Console and looks up the volume of the rest. Nothing is spent until you confirm.`,
      onConfirm: async () => {
        say(root, 'Refreshing. This can take a minute.');
        root.querySelectorAll('[data-kw-refresh], [data-kw-research]').forEach(b => b.setAttribute('aria-disabled', 'true'));
        const r = await Proto.write('POST', 'content/keywords?action=refresh', {});
        const b = r.body || {};
        notice = !r.ok ? (r.message || 'Could not refresh. Try again.')
          : `Refreshed with ${cost(b.calls || 0)}: ${plural(b.added || 0, 'new target')}, ${plural(b.updated || 0, 'updated')}.${b.error ? ` DataForSEO said: ${b.error}` : ''}${b.message ? ' ' + b.message : ''}`;
        redraw();
      } });
  }

  function openResearch(btn, x) {
    let busy = false;
    const s = Proto.sheet({ opener: btn, title: 'Research a keyword', saveLabel: 'Research, 1 call', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      const input = s.body.querySelector('#kw-seed');
      if (input.value.trim().length < 3) { err('Write a phrase of at least 3 characters.', input); return false; }
      busy = true;
      Proto.write('POST', 'content/keywords?action=research', { seed: input.value.trim() }).then(r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not research that. Try again.', input); return; }
        const ideas = (r.body && r.body.ideas) || [];
        notice = `Researched "${input.value.trim()}" with ${cost((r.body && r.body.calls) || 1)}: ${plural(ideas.length, 'idea')} kept as targets.`;
        s.close();
        redraw();
      });
      return false;
    } });
    const left = Math.max(0, x.spend.cap - x.spend.calls);
    s.body.innerHTML = `<div><label class="fl" for="kw-seed">Phrase to expand</label><input id="kw-seed" type="text" maxlength="80" placeholder="For example: a service or a problem">
      <p class="pg-kw-help">Finds phrases that contain it, with how often each is searched. The ones you do not rank for become Write targets. This uses 1 DataForSEO call (${n(left)} left this month).</p></div>`;
  }

  async function change(root, btn, keyword, status, said) {
    btn.setAttribute('aria-disabled', 'true');
    const r = await Proto.write('PUT', `content/keywords?keyword=${encodeURIComponent(keyword)}`, { status });
    notice = r.ok ? said : (r.message || 'Could not change that. Try again.');
    redraw();
  }

  function hydrateKeywords(root, ctx) {
    const pg = root.querySelector('.pg-kw');
    if (!pg || pg.dataset.kwReady) return;
    pg.dataset.kwReady = '1';
    pg.addEventListener('click', e => {
      const b = e.target.closest('[data-kw-refresh], [data-kw-research], [data-kw-reject], [data-kw-restore]');
      if (!b || b.getAttribute('aria-disabled') === 'true') return;
      e.stopPropagation();
      const x = ctx.x;
      if (!x) return;
      if (b.matches('[data-kw-refresh]')) confirmRefresh(b, x, pg);
      else if (b.matches('[data-kw-research]')) openResearch(b, x);
      else if (b.matches('[data-kw-reject]')) change(pg, b, b.dataset.kwReject, 'rejected', `Rejected "${b.dataset.kwReject}". It stays out, even after a refresh.`);
      else change(pg, b, b.dataset.kwRestore, 'open', `Put "${b.dataset.kwRestore}" back.`);
    });
  }

  // Workstream 0 stub for Competitors until its part lands.
  const notBuilt = (c, stub, what) => `<div class="pg-stub" data-stub="${stub}">${c.card({ body: c.locked({ title: 'Not built yet', body: c.esc(what), level: 2 }) })}</div>`;

  Proto.addPages('content', {
    pages: {
      keywords: keywordsPage,
      competitors: ({ c }) => notBuilt(c, 'content/competitors', 'The competitors you add, with their share of AI answers, their keywords and their authority, will show here.')
    },
    hydrate: hydrateKeywords,
    load: page => (page === 'keywords' ? Proto.get('content/keywords') : null)
  });
})();
