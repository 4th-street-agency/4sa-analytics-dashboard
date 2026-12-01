/* Page map, Review board (#/page-map/board). Reads GET /admin/api/review?action=board (core/server/review-queue.ts:
   { ok, cards: PrCard[], site: ReviewSite, reviewUrl }) as ctx.x: one card per open pull request of the site's own
   repository, plus the ones merged in the last 14 days, in six lanes (Draft, On the review site, Needs changes, Approved,
   Shipped, No page to review). A card opens a side panel with one approval switch per page (POST ?action=approve
   { pr, path, approved }; path is '' for a site-wide change with no page). "Open to comment" asks for a handoff (POST
   ?action=handoff { page }) as the Page map does. The site line says when the review site was built and why a build did
   not finish; when the token was rejected (site.status 'token') it shows site.statusNote.
   The board is read again every 30 seconds and when the window takes focus, only while this page is open.
   Only dashboard CSS variables and the page map's own components, so dark mode follows (styles in proto.css, rb-). */
(function () {
  const LANES = [['draft', 'Draft'], ['on_review_site', 'On the review site'], ['needs_changes', 'Needs changes'], ['approved', 'Approved'], ['shipped', 'Shipped'], ['no_page', 'No page to review']];
  const OPEN_LANES = new Set(['on_review_site', 'needs_changes', 'approved']);
  const KIND_LABEL = { new: 'New page', changed: 'Changed page' };
  const TOKEN_NOTE = 'GitHub stopped accepting the token. Create a new one in Settings.';
  const NO_SITE = 'No review site is set for this site yet.';
  const SAVE_FAILED = 'Could not save';
  const POLL_MS = 30000, SHOWN_PAGES = 4;
  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many || one + 's'}`;
  const safeUrl = u => (typeof u === 'string' && /^https?:\/\//.test(u) ? u : '');
  const approver = () => { const r = (globalThis.AdminConfig || {}).review, a = r && typeof r === 'object' ? r.approver : ''; return typeof a === 'string' && a.trim() ? a.trim().slice(0, 60) : 'client'; };

  // What the server sent, kept to what the page reads. A card that is not an object with a number and a known lane is left out.
  function cardsOf(x) {
    if (!x || typeof x !== 'object' || x.ok === false || !Array.isArray(x.cards)) return null;
    return x.cards.filter(k => k && typeof k === 'object' && Number.isFinite(k.pr) && LANES.some(l => l[0] === k.column)).map(k => ({
      ...k, title: String(k.title || 'Pull request #' + k.pr), pages: Array.isArray(k.pages) ? k.pages.filter(p => p && typeof p === 'object' && typeof p.path === 'string') : [],
      openComments: Number(k.openComments) || 0
    }));
  }
  function ago(iso) {
    const t = new Date(iso).getTime();
    if (!isFinite(t)) return '';
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `${plural(m, 'minute')} ago`;
    if (m < 1440) return `${plural(Math.round(m / 60), 'hour')} ago`;
    return `${plural(Math.round(m / 1440), 'day')} ago`;
  }
  function siteLine(site) {
    if (!site || !site.sha) return 'Review site not built yet';
    if (site.deployed === false) return `The last review build did not deploy${site.note ? ': ' + site.note : '.'}`;
    return `Review site updated ${site.builtAt ? ago(site.builtAt) : ''}`.trim();
  }
  // The build status sentence, or the token one. Empty when there is nothing to say.
  function statusNote(site) {
    if (!site || typeof site !== 'object') return '';
    if (site.status === 'token') return String(site.statusNote || TOKEN_NOTE);
    return site.statusNote ? String(site.statusNote) : '';
  }
  const day = iso => { const s = String(iso || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) && Proto.fmtDay ? Proto.fmtDay(s) : ''; };
  const approvedCount = k => k.pages.filter(p => p.approved).length;

  function tags(c, k) {
    const out = [];
    if (k.pages.length || k.siteWide) out.push(c.pill(k.kind === 'new' ? 'acc' : 'neutral', KIND_LABEL[k.kind] || KIND_LABEL.changed));
    if (k.draft) out.push(c.pill('neutral', 'Draft PR'));
    if (k.siteWide) out.push(c.pill('acc', 'Site-wide change: review any page'));
    return out.join('');
  }
  function cardHtml(c, k) {
    const open = OPEN_LANES.has(k.column);
    const shown = k.pages.slice(0, SHOWN_PAGES), more = k.pages.length - shown.length;
    const pages = shown.length ? `<ul class="rb-pages">${shown.map(p => `<li><code>${c.esc(p.path)}</code></li>`).join('')}${more > 0 ? `<li class="rb-more">${c.esc(`and ${plural(more, 'more page')}`)}</li>` : ''}</ul>` : '';
    const bits = [];
    if (open) {
      bits.push(k.openComments > 0 ? plural(k.openComments, 'open comment') : 'No open comments');
      if (k.pages.length) bits.push(`${approvedCount(k)} of ${plural(k.pages.length, 'page')} approved`);
    } else if (k.column === 'shipped') {
      const d = day(k.mergedAt); if (d) bits.push(`Shipped ${d}`);
    }
    if (k.column !== 'shipped' && k.pages.some(p => p.approvedEarlier && !p.approved)) bits.push('Approved an earlier version');
    // A PR whose only row is the site-wide one carries the approval on the card itself.
    if (!k.pages.length && k.siteWide && k.column !== 'shipped') {
      if (k.column === 'approved' && k.approvedBy) bits.push(`Approved by ${k.approvedBy}`);
      else if (k.column !== 'approved' && k.approvedEarlier) bits.push('Approved an earlier version');
    }
    const tg = tags(c, k), t = c.esc(k.title);
    return `<li class="rb-card" data-rb-card="${k.pr}">
      <div class="rb-top"><button type="button" class="rb-t" data-rb-open="${k.pr}" aria-label="${t}, #${k.pr}. Show its pages">${t}</button><span class="rb-num">#${k.pr}</span></div>
      ${tg ? `<div class="rb-tags">${tg}</div>` : ''}${pages}
      ${bits.length ? `<p class="rb-meta">${c.esc(bits.join('. '))}</p>` : ''}
      ${k.reason ? `<p class="rb-reason" data-rb-reason>${c.esc(k.reason)}</p>` : ''}
      ${open ? `<button type="button" class="btn rb-comment" data-rb-comment="${k.pr}" aria-label="Open to comment: ${t}">Open to comment</button><p class="rb-say" role="status" aria-live="polite" data-rb-say="${k.pr}"></p>` : ''}</li>`;
  }
  function lanesHtml(c, cards) {
    return LANES.map(([id, label]) => {
      const list = cards.filter(k => k.column === id);
      return `<section class="rb-lane${id === 'no_page' ? ' rb-muted' : ''}" data-rb-lane="${id}" aria-labelledby="rb-h-${id}">
        <h2 id="rb-h-${id}">${c.esc(label)} ${c.pill('neutral', fmt(list.length))}</h2>
        <ul class="rb-list">${list.length ? list.map(k => cardHtml(c, k)).join('') : '<li class="rb-empty">No pull requests</li>'}</ul></section>`;
    }).join('');
  }
  function siteHtml(c, x) {
    const note = statusNote(x.site), token = x.site && x.site.status === 'token';
    return `<p class="rb-site" data-rb-site>${c.esc(siteLine(x.site))}</p>${note ? `<p class="rb-status${token ? ' bad' : ' warn'}" role="status" data-rb-status>${c.esc(note)}</p>` : ''}`;
  }

  function board(ctx) {
    const c = ctx.c, cards = cardsOf(ctx.x);
    if (!cards) {
      const err = typeof Proto.loadError === 'function' ? Proto.loadError('page-map', 'board') : 0;
      return `<div class="rb"><div class="card err"><div class="errmsg"><span>${err === 503 ? 'The review tables are not there yet. Run the database migration, then reload this page.' : 'Could not load the review board.'}</span><button type="button" class="btn" data-retry>Retry</button></div></div></div>`;
    }
    return `<div class="rb" data-rb>
      <div class="rb-head" data-rb-head>${siteHtml(c, ctx.x)}<a class="rb-back" href="#/page-map">Back to the page map</a></div>
      <div class="rb-lanes" data-rb-lanes tabindex="0" role="region" aria-label="Review lanes">${lanesHtml(c, cards)}</div></div>`;
  }

  // ---------- The side panel ----------
  const switchLabel = p => (p.approved ? `Approved by ${p.approvedBy || approver()}` : p.approvedEarlier ? 'Approved an earlier version' : 'Not approved');
  function pageRow(c, k, p, n, canApprove) {
    const path = p.path, id = `rb-sw-${k.pr}-${n}`;
    const sw = canApprove ? `<div class="switch"><span id="${id}" data-rb-swl>${c.esc(switchLabel(p))}</span><button type="button" class="tog" role="switch" aria-checked="${!!p.approved}" aria-labelledby="${id}" data-rb-approve="${c.esc(path)}"></button></div>` : '';
    return `<li class="rb-pp" data-rb-pp="${c.esc(path)}"><div class="rb-pph"><code>${c.esc(path || 'Any page')}</code>${path ? c.pill(p.kind === 'new' ? 'acc' : 'neutral', KIND_LABEL[p.kind] || KIND_LABEL.changed) : ''}</div>
      ${canApprove ? `<p class="rb-meta">${c.esc(p.openComments > 0 ? plural(p.openComments, 'open comment') : 'No open comments')}</p>` : ''}${sw}</li>`;
  }
  function panelHtml(c, k) {
    const open = OPEN_LANES.has(k.column), url = safeUrl(k.url);
    const rows = k.pages.length ? k.pages : (k.siteWide && open ? [{ path: '', kind: k.kind, approved: k.column === 'approved', approvedBy: k.approvedBy || null, approvedEarlier: !!k.approvedEarlier, openComments: k.openComments }] : []);
    const tg = tags(c, k);
    return `<div class="rb-panel" data-rb-panel="${k.pr}">
      <p class="rb-meta">${c.esc(k.author ? `By ${k.author}. ` : '')}${url ? `<a href="${c.esc(url)}" target="_blank" rel="noopener">View the pull request</a>` : ''}</p>
      ${tg ? `<div class="rb-tags">${tg}</div>` : ''}${k.reason ? `<p class="rb-reason">${c.esc(k.reason)}</p>` : ''}
      <h3>${rows.length === 1 && !rows[0].path ? 'Approval' : 'Pages'}</h3>
      ${rows.length ? `<ul class="rb-pl">${rows.map((p, n) => pageRow(c, k, p, n, open)).join('')}</ul>` : c.muted('This pull request has no page to approve.')}
      ${open ? `<button type="button" class="btn rb-comment" data-rb-panel-comment>Open to comment</button><p class="rb-say" role="status" aria-live="polite" data-rb-psay></p>` : ''}
      <p class="rb-note" role="status" aria-live="polite" data-rb-note></p></div>`;
  }

  function hydrate(root, ctx) {
    if (ctx.group !== 'page-map' || ctx.page !== 'board') return;
    const el = root.querySelector('[data-rb]'), c = ctx.c;
    if (!el) return;
    let cards = cardsOf(ctx.x) || [], site = ctx.x.site;
    const ac = new AbortController(), on = { signal: ac.signal };
    if (Proto.onLeave) Proto.onLeave(() => ac.abort());
    const byPr = pr => cards.find(k => k.pr === pr) || null;
    const lanes = el.querySelector('[data-rb-lanes]');
    // Every field a card renders (reason, title, draft, siteWide, kind, builtHead, approvedBy ...) is in the signature, so a poll that
    // changes any of them redraws.
    const sig = () => JSON.stringify(cards);
    const shape = () => sig() + JSON.stringify(site);
    let shown = shape(), busy = 0;
    const redraw = () => {
      shown = shape();
      const a = document.activeElement, key = a && lanes.contains(a) && a.dataset ? (a.dataset.rbOpen ? `[data-rb-open="${a.dataset.rbOpen}"]` : a.dataset.rbComment ? `[data-rb-comment="${a.dataset.rbComment}"]` : '') : '';
      lanes.innerHTML = lanesHtml(c, cards);
      const head = el.querySelector('[data-rb-head]'), back = head.querySelector('.rb-back');
      head.querySelectorAll('[data-rb-site], [data-rb-status]').forEach(n => n.remove());
      back.insertAdjacentHTML('beforebegin', siteHtml(c, { site }));
      if (key) { const n = lanes.querySelector(key); if (n) n.focus({ preventScroll: true }); }
    };
    const read = () => Proto.board().then(b => {
      const next = cardsOf(b);
      if (!next) throw new Error('bad answer');
      cards = next; site = b.site;
      if (!busy && shape() !== shown) redraw();
      refreshPanel();
      return b;
    });

    // One place opens the review site's copy of a page. The tab opens inside the click, before the request, so no pop-up
    // blocker stops it; the answer then points it at the address.
    const handing = new Set();
    async function handoff(k, sayTo) {
      const page = k.pages.length ? k.pages[0].path : '/', key = String(k.pr);
      if (handing.has(key)) return;
      handing.add(key); sayTo('');
      const tab = window.open('', '_blank');
      if (tab) { try { tab.opener = null; } catch (err) { /* the tab stays blank until it is sent */ } }
      let r;
      try { r = await Proto.write('POST', 'review?action=handoff', { page }); } catch (err) { r = { ok: false, status: 0 }; }
      handing.delete(key);
      const url = r.ok && r.body && typeof r.body.url === 'string' && /^https?:\/\//.test(r.body.url) ? r.body.url : '';
      if (url && tab) { tab.location.href = url; return; }
      if (tab) tab.close();
      if (url) sayTo('The new tab was blocked. Allow pop-ups for this page and try again.');
      else sayTo(r.status === 409 ? NO_SITE : (r.message || 'Could not open the review site. Try again.'));
    }
    const sayOnCard = pr => t => { const n = lanes.querySelector(`[data-rb-say="${pr}"]`); if (n) n.textContent = t; };

    // The side panel. It reads its card again after every refresh, so a switch always shows what the server holds.
    let panel = null; // { pr, body }
    function refreshPanel() {
      if (!panel || !panel.body.isConnected) { panel = null; return; }
      const k = byPr(panel.pr);
      if (!k) return;
      panel.body.querySelectorAll('[data-rb-pp]').forEach(li => {
        const p = k.pages.find(x => x.path === li.dataset.rbPp) || (k.pages.length ? null : { approved: k.column === 'approved', approvedBy: k.approvedBy || null, approvedEarlier: !!k.approvedEarlier });
        if (!p) return;
        const sw = li.querySelector('[data-rb-approve]'), lab = li.querySelector('[data-rb-swl]');
        if (sw) sw.setAttribute('aria-checked', String(!!p.approved));
        if (lab) lab.textContent = switchLabel(p);
      });
    }
    function openPanel(k, opener) {
      const s = Proto.sheet({ opener, title: `#${k.pr} ${k.title}`, saveLabel: 'Done', done: true, rerender: false, onClose: () => { panel = null; } });
      s.body.innerHTML = panelHtml(c, k);
      panel = { pr: k.pr, body: s.body };
      const note = s.body.querySelector('[data-rb-note]'), psay = s.body.querySelector('[data-rb-psay]');
      s.body.querySelectorAll('[data-rb-approve]').forEach(sw => {
        const lab = sw.closest('.switch').querySelector('[data-rb-swl]');
        sw.addEventListener('click', async () => {
          const path = sw.dataset.rbApprove, want = sw.getAttribute('aria-checked') !== 'true', was = !want;
          sw.setAttribute('aria-checked', String(want)); note.textContent = '';
          const prevLabel = lab.textContent;
          lab.textContent = want ? `Approved by ${approver()}` : 'Not approved';
          busy++;
          let r;
          try { r = await Proto.approvePage(k.pr, path, want); } catch (err) { r = { ok: false }; }
          busy--;
          if (!r.ok) { sw.setAttribute('aria-checked', String(was)); lab.textContent = prevLabel; note.textContent = SAVE_FAILED; return; }
          await read().catch(() => { /* the lanes keep what they show */ });
        });
      });
      const cb = s.body.querySelector('[data-rb-panel-comment]');
      if (cb) cb.addEventListener('click', () => handoff(byPr(k.pr) || k, t => { psay.textContent = t; }));
    }

    el.addEventListener('click', e => {
      const o = e.target.closest('[data-rb-open]');
      if (o) { const k = byPr(Number(o.dataset.rbOpen)); if (k) openPanel(k, o); return; }
      const m = e.target.closest('[data-rb-comment]');
      if (m) { const k = byPr(Number(m.dataset.rbComment)); if (k) handoff(k, sayOnCard(k.pr)); }
    }, on);

    let polling = false;
    const poll = async () => {
      if (polling || busy || document.hidden) return;
      polling = true;
      try { await read(); } catch (err) { /* the board keeps what it shows */ }
      polling = false;
    };
    const timer = setInterval(poll, POLL_MS);
    window.addEventListener('focus', poll, on);
    ac.signal.addEventListener('abort', () => clearInterval(timer));
  }

  Proto.addPages('page-map', { pages: { board }, hydrate, load: page => (page === 'board' ? Proto.board() : null) });
})();
