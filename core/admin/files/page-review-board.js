/* Page map, Review board (#/page-map/board). Reads GET /admin/api/review?action=board (core/server/review-queue.ts:
   { ok, cards: PrCard[], site: ReviewSite, reviewUrl }) as ctx.x: one card per open pull request of the site's own
   repository, plus the ones merged in the last 14 days, in six lanes (Draft, On the review site, Needs changes, Approved,
   Shipped, No page to review). Each lane has its colour (proto.css, by data-rb-lane); each card its tags (kind, Draft PR,
   Clash, Preview failed, comments; at most four) and a Preview: on the review site, Needs changes and Approved it reads what
   changed (GET ?action=changes&pr&path, so the review site has the page's marks) and then asks for a handoff (POST
   ?action=handoff { page, changes: true }); Shipped opens the live page; Draft shows it disabled; No page to review has none.
   A click anywhere on a card but its buttons and menu opens a side panel (the title is the keyboard opener): one approval
   switch per page (POST ?action=approve { pr, path, approved }; path is '' for a site-wide change with no page), what
   changed on each page, read one page at a time, then the change log and the files of the pull request.
   Someone who may approve (/me canApproveReview) drags a card to another lane, or picks it from "Move to": POST ?action=move
   { pr, head, to, note?, commentIds? } (core/server/review-move.ts). The card moves at once and goes back, with a sentence,
   when the move fails. The site line says when the review site was built and why a build did not finish; when the token
   was rejected (site.status 'token') it shows site.statusNote.
   The board is read again every 30 seconds and when the window takes focus, only while this page is open and nothing on it
   is in flight. Everything from a page or from GitHub is set as text. Only dashboard CSS variables and the page map's own
   components, so dark mode follows (styles in proto.css, rb-). */
(function () {
  const LANES = [['draft', 'Draft'], ['on_review_site', 'On the review site'], ['needs_changes', 'Needs changes'], ['approved', 'Approved'], ['shipped', 'Shipped'], ['no_page', 'No page to review']];
  const LANE_NAME = Object.fromEntries(LANES);
  const OPEN_LANES = new Set(['on_review_site', 'needs_changes', 'approved']);
  const KIND_LABEL = { new: 'New page', changed: 'Changed page' };
  // Where a card in each lane may be dropped, and why the other lanes refuse: core/server/review-move.ts MOVES and REFUSED,
  // kept here as a copy (admin files load no modules). The server decides; this only says so before the drop.
  const MOVES = { draft: [], on_review_site: ['approved', 'needs_changes'], needs_changes: ['approved', 'on_review_site'], approved: ['on_review_site', 'needs_changes'], shipped: [], no_page: [] };
  const REFUSED = {
    draft: 'Draft comes from GitHub.',
    shipped: 'Shipped means the pull request is merged, which happens in GitHub on the Owner\'s yes.',
    no_page: 'No page to review comes from GitHub.'
  };
  const SITE_WIDE_NOTE = 'A site-wide change has no page to note this on. Leave a comment on the review site instead.';
  const PREVIEW_LATER = 'Preview opens once this is on the review site.';
  const TOKEN_NOTE = 'GitHub stopped accepting the token. Create a new one in Settings.';
  const NO_SITE = 'No review site is set for this site yet.';
  const SAVE_FAILED = 'Could not save';
  const MOVE_FAILED = 'Could not move the card. Try again.';
  const STATE_SAY = {
    no_change: 'No wording changed. Styling or layout changed.',
    not_built: 'What changed shows once this page is on the review site.'
  };
  const BEHIND = 'The review site is catching up with the live site. Some changes below may be the live site\'s own.';
  const POLL_MS = 30000, SHOWN_PAGES = 4, MAX_TAGS = 4, SHOWN_BULLETS = 12, QUOTE_MAX = 120, NOTE_MAX = 5000;
  const BULLET_CHANGES = ['changed', 'added', 'removed'], BULLET_WHAT = ['heading', 'paragraph', 'list item', 'button', 'link', 'image'];
  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many || one + 's'}`;
  const safeUrl = u => (typeof u === 'string' && /^https?:\/\//.test(u) ? u : '');
  // A page path of this site: one slash at the start, never followed by a second slash or a backslash (a browser reads
  // either as another host).
  const sitePath = p => (typeof p === 'string' && /^\/(?![\/\\])/.test(p) ? p : '');
  const approver = () => { const r = (globalThis.AdminConfig || {}).review, a = r && typeof r === 'object' ? r.approver : ''; return typeof a === 'string' && a.trim() ? a.trim().slice(0, 60) : 'client'; };
  const canMove = () => { const me = typeof Proto.meNow === 'function' ? Proto.meNow() : null; return !!(me && me.canApproveReview === true); };

  // What the server sent, kept to what the page reads. A card that is not an object with a number and a known lane is left out.
  function cardsOf(x) {
    if (!x || typeof x !== 'object' || x.ok === false || !Array.isArray(x.cards)) return null;
    return x.cards.filter(k => k && typeof k === 'object' && Number.isFinite(k.pr) && LANES.some(l => l[0] === k.column)).map(k => ({
      ...k, title: String(k.title || 'Pull request #' + k.pr), pages: Array.isArray(k.pages) ? k.pages.filter(p => p && typeof p === 'object' && typeof p.path === 'string') : [],
      openComments: Number(k.openComments) || 0, head: typeof k.head === 'string' ? k.head : '',
      reasonKind: typeof k.reasonKind === 'string' ? k.reasonKind : null,
      openCommentIds: Array.isArray(k.openCommentIds) ? k.openCommentIds.filter(x => typeof x === 'string') : []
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
  // "Nov 30, 2:00 PM", with plain spaces (some browsers put a narrow space before PM).
  function when(iso) {
    const d = new Date(iso);
    return isFinite(d.getTime()) ? d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, ' ') : '';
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
  const firstPath = k => (k.pages.length ? k.pages[0].path : '/');
  // The lanes a card may go to, for this person. A card with no page has nowhere to put a note, so not Needs changes.
  const targets = k => (canMove() ? (MOVES[k.column] || []).filter(t => t !== 'needs_changes' || k.pages.length) : []);
  const whyNot = (k, lane) => REFUSED[lane] || (lane === 'needs_changes' && !k.pages.length ? SITE_WIDE_NOTE : '');
  const list = nums => { const t = nums.map(n => '#' + n); return t.length < 2 ? t.join('') : `${t.slice(0, -1).join(', ')} and ${t[t.length - 1]}`; };

  // Tags, in order, at most four: what kind of change, Draft PR, Clash or Preview failed, and the open comments.
  function tags(c, k) {
    const out = [];
    if (k.siteWide) out.push(c.pill('neutral', 'Site-wide'));
    else if (k.pages.length) out.push(k.kind === 'new' ? c.pill('info', KIND_LABEL.new) : c.pill('neutral', KIND_LABEL.changed));
    if (k.draft) out.push(c.pill('neutral', 'Draft PR'));
    if (k.reasonKind === 'clash') out.push(c.pill('warn', 'Clash'));
    else if (k.reasonKind === 'preview_failed') out.push(c.pill('bad', 'Preview failed'));
    if (k.openComments > 0) out.push(c.pill('neutral', plural(k.openComments, 'comment')));
    return out.slice(0, MAX_TAGS).join('');
  }
  // Preview by lane: a handoff on the review site, the live page when shipped, disabled until the review site has it.
  function previewHtml(c, k, path, label, aria) {
    if (k.column === 'no_page') return '';
    if (k.column === 'shipped') {
      const p = sitePath(path);
      return p ? `<a class="btn rb-pv" href="${c.esc(p)}" target="_blank" rel="noopener" data-rb-live="${k.pr}"${aria ? ` aria-label="${aria}"` : ''}>${c.esc(label)}</a>` : '';
    }
    if (OPEN_LANES.has(k.column)) return `<button type="button" class="btn rb-pv" data-rb-preview="${k.pr}" data-rb-path="${c.esc(path)}"${aria ? ` aria-label="${aria}"` : ''}>${c.esc(label)}</button>`;
    return '';
  }
  function cardHtml(c, k) {
    const open = OPEN_LANES.has(k.column);
    const shown = k.pages.slice(0, SHOWN_PAGES), more = k.pages.length - shown.length;
    const pages = shown.length ? `<ul class="rb-pages">${shown.map(p => `<li><code>${c.esc(p.path)}</code></li>`).join('')}${more > 0 ? `<li class="rb-more">${c.esc(`and ${plural(more, 'more page')}`)}</li>` : ''}</ul>` : '';
    const bits = [];
    if (open) {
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
    const tg = tags(c, k), t = c.esc(k.title), to = targets(k);
    const later = k.column === 'draft';
    const pv = later ? `<button type="button" class="btn rb-pv rb-pv-off" disabled aria-describedby="rb-pvn-${k.pr}">Preview</button>` : previewHtml(c, k, firstPath(k), 'Preview', `Preview: ${t}`);
    const mv = to.length ? `<button type="button" class="btn quiet rb-mv" data-rb-move="${k.pr}" aria-haspopup="menu" aria-expanded="false" aria-label="Move to: ${t}">Move to</button>` : '';
    return `<li class="rb-card" data-rb-card="${k.pr}"${to.length ? ' draggable="true"' : ''}>
      <div class="rb-top"><button type="button" class="rb-t" data-rb-open="${k.pr}" aria-label="${t}, #${k.pr}. Show its pages and what changed">${t}</button><span class="rb-num">#${k.pr}</span></div>
      ${tg ? `<div class="rb-tags">${tg}</div>` : ''}${pages}
      ${bits.length ? `<p class="rb-meta">${c.esc(bits.join('. '))}</p>` : ''}
      ${k.reason ? `<p class="rb-reason" data-rb-reason>${c.esc(k.reason)}</p>` : ''}
      ${pv || mv ? `<div class="rb-acts">${pv}${mv}</div>` : ''}${later ? `<p class="rb-meta" id="rb-pvn-${k.pr}">${c.esc(PREVIEW_LATER)}</p>` : ''}
      <p class="rb-say" role="status" aria-live="polite" data-rb-say="${k.pr}"></p></li>`;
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
    const wc = path ? `<div class="rb-wc" data-rb-wc="${c.esc(path)}" data-rb-state="loading" aria-busy="true"><h4>What changed</h4><p class="rb-meta">Loading what changed.</p></div>` : '';
    return `<li class="rb-pp" data-rb-pp="${c.esc(path)}"><div class="rb-pph"><code>${c.esc(path || 'Any page')}</code>${path ? (p.kind === 'new' ? c.pill('info', KIND_LABEL.new) : c.pill('neutral', KIND_LABEL.changed)) : ''}</div>
      ${canApprove ? `<p class="rb-meta">${c.esc(p.openComments > 0 ? plural(p.openComments, 'open comment') : 'No open comments')}</p>` : ''}${sw}${wc}
      ${previewHtml(c, k, path || '/', `Preview ${path || '/'}`, '')}</li>`;
  }
  function panelHtml(c, k) {
    const open = OPEN_LANES.has(k.column), url = safeUrl(k.url);
    const rows = k.pages.length ? k.pages : (k.siteWide && open ? [{ path: '', kind: k.kind, approved: k.column === 'approved', approvedBy: k.approvedBy || null, approvedEarlier: !!k.approvedEarlier, openComments: k.openComments }] : []);
    const tg = tags(c, k);
    return `<div class="rb-panel" data-rb-panel="${k.pr}">
      <p class="rb-meta"><span data-rb-stage>${c.esc(LANE_NAME[k.column])}</span>. ${c.esc(k.author ? `By ${k.author}. ` : '')}${url ? `<a href="${c.esc(url)}" target="_blank" rel="noopener">View the pull request</a>` : ''}</p>
      ${tg ? `<div class="rb-tags">${tg}</div>` : ''}${k.reason ? `<p class="rb-reason">${c.esc(k.reason)}</p>` : ''}
      ${k.siteWide ? `<p class="rb-meta">Site-wide change: review any page</p>` : ''}
      <h3>${rows.length === 1 && !rows[0].path ? 'Approval' : 'Pages'}</h3>
      ${rows.length ? `<ul class="rb-pl">${rows.map((p, n) => pageRow(c, k, p, n, open)).join('')}</ul>` : c.muted('This pull request has no page to approve.')}
      <p class="rb-say" role="status" aria-live="polite" data-rb-psay></p>
      <div class="rb-log" data-rb-log></div>
      <p class="rb-note" role="status" aria-live="polite" data-rb-note></p></div>`;
  }

  // One bullet: `Changed heading: "A" is now "B"`, `Added paragraph: "A..."`, `Changed image: a.jpg is now b.jpg`.
  const quote = t => { const s = String(t); return `"${s.length > QUOTE_MAX ? s.slice(0, QUOTE_MAX) + '...' : s}"`; };
  function bulletHtml(c, b) {
    const label = `${b.change[0].toUpperCase()}${b.change.slice(1)} ${b.what}:`;
    const show = b.what === 'image' ? (t => String(t)) : quote;
    const body = b.change === 'changed' && typeof b.was === 'string' ? `${show(b.was)} is now ${show(b.text)}` : show(b.text);
    return `<li><span class="rb-k">${c.esc(label)}</span> ${c.esc(body)}</li>`;
  }
  const bulletsOf = page => (Array.isArray(page.bullets) ? page.bullets : []).filter(b => b && typeof b === 'object' && BULLET_CHANGES.includes(b.change) && BULLET_WHAT.includes(b.what) && typeof b.text === 'string');
  // What changed on one page: the notes above the bullets (another PR on the same page, a review site that is behind),
  // the state's sentence or the bullets, then when it was compared.
  function changesHtml(c, page) {
    const out = ['<h4>What changed</h4>'];
    const others = Array.isArray(page.others) ? page.others.filter(n => Number.isFinite(n)) : [];
    if (others.length) out.push(`<p class="rb-wnote" data-rb-others>${c.esc(`This page also has changes from ${list(others)}`)}</p>`);
    if (page.behind === true) out.push(`<p class="rb-wnote" data-rb-behind>${c.esc(BEHIND)}</p>`);
    const bullets = bulletsOf(page), shown = bullets.slice(0, SHOWN_BULLETS), more = bullets.length - shown.length;
    const bul = shown.length ? `<ul class="rb-bul">${shown.map(b => bulletHtml(c, b)).join('')}</ul>${more > 0 ? `<p class="rb-meta" data-rb-more>${c.esc(`and ${plural(more, 'more change')}`)}</p>` : ''}` : '';
    if (page.state === 'ready') out.push(bul);
    else if (page.state === 'new_page') out.push(`<p class="rb-wstate">${c.esc(KIND_LABEL.new)}</p>${bul}`);
    else if (STATE_SAY[page.state]) out.push(`<p class="rb-meta">${c.esc(STATE_SAY[page.state])}</p>`);
    else out.push(`<p class="rb-meta">${c.esc(typeof page.message === 'string' && page.message ? page.message : 'Could not work out what changed on this page.')}</p><button type="button" class="btn" data-rb-retry>Retry</button>`);
    const at = page.comparedAt ? when(page.comparedAt) : '';
    if (at) out.push(`<p class="rb-meta" data-rb-at>Compared on ${c.esc(at)}</p>`);
    return out.join('');
  }
  // The change log and the files of the pull request, once, from the first answer that came back.
  function logHtml(c, a, k) {
    const base = (safeUrl(a.githubUrl) || safeUrl(k.url)).replace(/\/+$/, '');
    const link = (href, text, attr) => `<a href="${c.esc(href)}" target="_blank" rel="noopener"${attr ? ' ' + attr : ''}>${c.esc(text)}</a>`;
    const out = ['<h3>Change log</h3>'];
    if (Array.isArray(a.commits)) {
      const cs = a.commits.filter(x => x && typeof x === 'object'), total = Math.max(Number(a.commitCount) || 0, cs.length);
      if (cs.length) out.push(`<ul data-rb-commits>${cs.map(x => {
        const by = [typeof x.author === 'string' ? x.author : '', ago(x.at)].filter(Boolean).join(', ');
        return `<li>${c.esc(String(x.message || '').split('\n')[0])}${by ? ` <span class="rb-dim">${c.esc(by)}</span>` : ''}</li>`;
      }).join('')}</ul>`);
      if (total > cs.length && base) out.push(link(`${base}/commits`, `See all ${fmt(total)} commits on GitHub`, 'data-rb-allc'));
    } else out.push(`<p class="rb-meta">The change log could not be read from GitHub.</p>`);
    out.push('<h3>Files changed</h3>');
    if (Array.isArray(a.files)) {
      const fs = a.files.filter(x => x && typeof x === 'object'), more = Math.max(0, (Number(a.fileCount) || 0) - fs.length);
      if (fs.length) out.push(`<ul data-rb-files>${fs.map(f => `<li><code>${c.esc(String(f.name || ''))}</code> <span class="rb-dim">${c.esc(`+${fmt(f.additions)} −${fmt(f.deletions)}`)}</span></li>`).join('')}</ul>`);
      if (more > 0) out.push(`<p class="rb-meta" data-rb-fmore>${c.esc(`and ${plural(more, 'more file')}`)}</p>`);
    } else out.push(`<p class="rb-meta">The files changed could not be read from GitHub.</p>`);
    if (base) out.push(link(`${base}/files`, 'See the full diff on GitHub'));
    return out.join('');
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
    // A sentence a card says (a move that went back, a Preview that failed). It stays through a redraw until the next try.
    const says = new Map();
    const moving = new Set();
    // Every field a card renders (reason, title, draft, siteWide, kind, builtHead, approvedBy ...) is in the signature, so a poll that
    // changes any of them redraws.
    const sig = () => JSON.stringify(cards);
    const shape = () => sig() + JSON.stringify(site);
    let shown = shape(), busy = 0;
    let menu = null; // { pr, btn, el }: the open Move to menu
    let dragging = null; // { k, to }: the card being dragged
    const FOCUS_KEYS = ['rbOpen', 'rbMove', 'rbPreview', 'rbLive'];
    // A redraw replaces the cards, so a drag or an open menu on one of them can never end by itself: both end here, so
    // neither leaves busy raised and the polls keep redrawing.
    const redraw = () => {
      endDrag(); closeMenu(false);
      shown = shape();
      const a = document.activeElement, d = a && lanes.contains(a) && a.dataset ? FOCUS_KEYS.find(x => a.dataset[x]) : '';
      const key = d ? `[data-${d.replace(/[A-Z]/g, m => '-' + m.toLowerCase())}="${a.dataset[d]}"]` : '';
      lanes.innerHTML = lanesHtml(c, cards);
      says.forEach((t, pr) => { const n = lanes.querySelector(`[data-rb-say="${pr}"]`); if (n) n.textContent = t; });
      moving.forEach(pr => { const n = lanes.querySelector(`[data-rb-card="${pr}"]`); if (n) n.setAttribute('aria-busy', 'true'); });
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
    const say = (pr, t) => { if (t) says.set(pr, t); else says.delete(pr); const n = lanes.querySelector(`[data-rb-say="${pr}"]`); if (n) n.textContent = t; };

    // Preview on the review site. The tab opens inside the click, before any request, so no pop-up blocker stops it. What
    // changed is read first, so the review site has the page's stored result when it opens; a read that fails still hands off.
    const handing = new Set();
    async function preview(k, page, sayTo) {
      const key = `${k.pr} ${page}`;
      if (handing.has(key)) return;
      handing.add(key); sayTo('');
      const tab = window.open('', '_blank');
      if (tab) { try { tab.opener = null; } catch (err) { /* the tab stays blank until it is sent */ } }
      try { await Proto.changes(k.pr, page); } catch (err) { /* the page opens without marks */ }
      let r;
      try { r = await Proto.write('POST', 'review?action=handoff', { page, changes: true }); } catch (err) { r = { ok: false, status: 0 }; }
      handing.delete(key);
      const url = r.ok && r.body && typeof r.body.url === 'string' && /^https?:\/\//.test(r.body.url) ? r.body.url : '';
      if (url && tab) { tab.location.href = url; return; }
      if (tab) tab.close();
      if (url) sayTo('The new tab was blocked. Allow pop-ups for this page and try again.');
      else sayTo(r.status === 409 ? NO_SITE : (r.message || 'Could not open the review site. Try again.'));
    }

    // ---------- Moving a card: drag, or Move to ----------
    const setColumn = (pr, col) => { cards = cards.map(k => (k.pr === pr ? { ...k, column: col } : k)); };
    function askNote(opener) {
      return new Promise(res => {
        let done = false; const finish = v => { if (!done) { done = true; res(v); } };
        const s = Proto.sheet({ opener, title: 'What needs changing?', saveLabel: 'Send', rerender: false, onClose: () => finish(null), onSave: ({ err }) => {
          const ta = s.body.querySelector('textarea'), v = ta.value.trim();
          if (!v) { err('Write what needs changing first.', ta); return false; }
          if (v.length > NOTE_MAX) { err(`A note can be at most ${fmt(NOTE_MAX)} characters.`, ta); return false; }
          finish(v); return true;
        } });
        s.body.innerHTML = `<textarea rows="5" maxlength="${NOTE_MAX}" aria-label="What needs changing?" data-rb-note-text></textarea>`;
        s.host.querySelector('.fx').classList.add('fx-small');
      });
    }
    function askResolve(k, to, opener) {
      const n = plural(k.openCommentIds.length, 'open comment');
      return new Promise(res => {
        let done = false; const finish = v => { if (!done) { done = true; res(v); } };
        const s = Proto.sheet({ opener, title: to === 'approved' ? `Approve and mark ${n} resolved?` : `Mark ${n} resolved?`, saveLabel: to === 'approved' ? 'Approve' : 'Mark resolved', rerender: false, onClose: () => finish(false), onSave: () => { finish(true); return true; } });
        s.body.innerHTML = `<p class="rb-meta">${c.esc(`#${k.pr} ${k.title}`)}</p>`;
        s.host.querySelector('.fx').classList.add('fx-small');
      });
    }
    // The card moves at once (busy, so a poll does not redraw it back), then the sheet when the lane asks for one, then the
    // write. A moved head or new comments read the board again and the card says why; any other failure puts it back.
    async function moveCard(k, to, focusAfter) {
      if (moving.has(k.pr) || !targets(k).includes(to)) return;
      const pr = k.pr, from = k.column;
      moving.add(pr); busy++; say(pr, '');
      setColumn(pr, to); redraw();
      const opener = lanes.querySelector(`[data-rb-move="${pr}"]`) || lanes.querySelector(`[data-rb-open="${pr}"]`);
      if (focusAfter && opener) opener.focus({ preventScroll: true });
      const end = () => { moving.delete(pr); busy--; };
      const back = t => { end(); setColumn(pr, from); if (t) says.set(pr, t); redraw(); };
      const body = { pr, head: k.head, to };
      if (to === 'needs_changes') {
        const note = await askNote(opener);
        if (note === null) { back(''); return; }
        body.note = note;
      } else if (from === 'needs_changes') {
        if (k.openCommentIds.length && !(await askResolve(k, to, opener))) { back(''); return; }
        body.commentIds = k.openCommentIds.slice();
      }
      let r;
      try { r = await Proto.moveCard(body); } catch (err) { r = { ok: false, status: 0 }; }
      if (r.ok) { end(); await read().catch(() => { /* the card stays where it was dropped */ }); return; }
      const code = r.body && r.body.code;
      if (r.status === 409 && (code === 'head' || code === 'comments')) {
        end(); says.set(pr, r.message || MOVE_FAILED);
        try { await read(); } catch (err) { setColumn(pr, from); }
        redraw();
        return;
      }
      back(r.message || MOVE_FAILED);
    }

    // Move to: a small menu of the lanes the card may go to, right under its button. Arrow keys move, Escape closes it and
    // focus goes back to the button. It holds the board still while it is open.
    function closeMenu(focusBack) {
      if (!menu) return;
      const m = menu; menu = null; busy--;
      m.el.remove();
      if (m.btn.isConnected) { m.btn.setAttribute('aria-expanded', 'false'); if (focusBack) m.btn.focus({ preventScroll: true }); }
    }
    function openMenu(btn, k) {
      const same = menu && menu.btn === btn;
      closeMenu(false);
      if (same) return;
      const to = targets(k);
      if (!to.length) return;
      busy++;
      const id = `rb-menu-${k.pr}`;
      btn.closest('.rb-acts').insertAdjacentHTML('afterend', `<div class="rb-menu" role="menu" id="${id}" aria-label="${c.esc(`Move #${k.pr} to`)}">${to.map(t => `<button type="button" role="menuitem" tabindex="-1" data-rb-to="${t}">${c.esc(`Move to ${LANE_NAME[t]}`)}</button>`).join('')}</div>`);
      const m = { pr: k.pr, btn, el: document.getElementById(id) };
      menu = m;
      btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-controls', id);
      const items = [...m.el.querySelectorAll('[role="menuitem"]')];
      items[0].focus({ preventScroll: true });
      m.el.addEventListener('keydown', e => {
        const i = items.indexOf(document.activeElement);
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); }
        else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1].focus(); }
        else if (e.key === 'Tab') closeMenu(false);
      });
    }
    document.addEventListener('pointerdown', e => { if (menu && !menu.el.contains(e.target) && !menu.btn.contains(e.target)) closeMenu(false); }, on);

    // Drag. Lanes the card may go to highlight under it; the others dim, refuse the drop (a "not allowed" cursor) and say why.
    const laneAt = e => (e.target && e.target.closest ? e.target.closest('[data-rb-lane]') : null);
    function endDrag() {
      if (!dragging) return;
      dragging = null; busy--;
      lanes.querySelectorAll('.rb-no, .rb-drop, .rb-lifting').forEach(n => n.classList.remove('rb-no', 'rb-drop', 'rb-lifting'));
      lanes.querySelectorAll('[data-rb-why]').forEach(n => n.remove());
    }
    lanes.addEventListener('dragstart', e => {
      const li = e.target && e.target.closest ? e.target.closest('[data-rb-card][draggable="true"]') : null;
      const k = li ? byPr(Number(li.dataset.rbCard)) : null;
      if (!k || moving.has(k.pr) || !targets(k).length) { e.preventDefault(); return; }
      closeMenu(false); endDrag();
      dragging = { k, to: targets(k) }; busy++;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', '#' + k.pr);
      li.classList.add('rb-lifting');
      lanes.querySelectorAll('[data-rb-lane]').forEach(l => {
        const id = l.dataset.rbLane;
        if (id === k.column || dragging.to.includes(id)) return;
        l.classList.add('rb-no');
        const why = whyNot(k, id);
        if (why) l.querySelector('h2').insertAdjacentHTML('afterend', `<p class="rb-why" data-rb-why>${c.esc(why)}</p>`);
      });
    }, on);
    lanes.addEventListener('dragover', e => {
      if (!dragging) return;
      const l = laneAt(e);
      const yes = !!l && dragging.to.includes(l.dataset.rbLane);
      lanes.querySelectorAll('.rb-drop').forEach(n => { if (n !== l) n.classList.remove('rb-drop'); });
      if (yes) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; l.classList.add('rb-drop'); }
      else e.dataTransfer.dropEffect = 'none';
    }, on);
    lanes.addEventListener('dragleave', e => { const l = laneAt(e); if (l && !l.contains(e.relatedTarget)) l.classList.remove('rb-drop'); }, on);
    lanes.addEventListener('drop', e => {
      if (!dragging) return;
      const l = laneAt(e), k = dragging.k;
      if (!l || !dragging.to.includes(l.dataset.rbLane)) return;
      e.preventDefault();
      endDrag();
      moveCard(byPr(k.pr) || k, l.dataset.rbLane, false);
    }, on);
    lanes.addEventListener('dragend', endDrag, on);

    // The side panel. It reads its card again after every refresh, so a switch always shows what the server holds.
    let panel = null; // { pr, body }
    function refreshPanel() {
      if (!panel || !panel.body.isConnected) { panel = null; return; }
      const k = byPr(panel.pr);
      if (!k) return;
      const st = panel.body.querySelector('[data-rb-stage]');
      if (st) st.textContent = LANE_NAME[k.column];
      panel.body.querySelectorAll('[data-rb-pp]').forEach(li => {
        const p = k.pages.find(x => x.path === li.dataset.rbPp) || (k.pages.length ? null : { approved: k.column === 'approved', approvedBy: k.approvedBy || null, approvedEarlier: !!k.approvedEarlier });
        if (!p) return;
        const sw = li.querySelector('[data-rb-approve]'), lab = li.querySelector('[data-rb-swl]');
        if (sw) sw.setAttribute('aria-checked', String(!!p.approved));
        if (lab) lab.textContent = switchLabel(p);
      });
    }
    // What changed, one request at a time, page by page in order (a card with no page asks once with no path). The change
    // log and the files come from the first answer. A failed read says so with Retry; nothing else in the panel waits on it.
    function loadChanges(k, body) {
      const me = panel, alive = () => panel === me && body.isConnected;
      const logEl = body.querySelector('[data-rb-log]');
      let logged = false, queue = Promise.resolve();
      const failed = (box, what) => { box.dataset.rbState = 'failed'; box.removeAttribute('aria-busy'); box.innerHTML = `${box === logEl ? '' : '<h4>What changed</h4>'}<p class="rb-meta">${c.esc(what)}</p><button type="button" class="btn" data-rb-retry>Retry</button>`; };
      const one = async box => {
        if (!alive()) return;
        if (box) { box.dataset.rbState = 'loading'; box.setAttribute('aria-busy', 'true'); box.innerHTML = '<h4>What changed</h4><p class="rb-meta">Loading what changed.</p>'; }
        let a = null;
        try { a = await Proto.changes(k.pr, box ? box.dataset.rbWc : ''); } catch (err) { a = null; }
        if (!alive()) return;
        if (!a || typeof a !== 'object' || a.ok === false) { failed(box || logEl, box ? 'Could not read what changed.' : 'Could not read the change log.'); return; }
        if (box) {
          const page = a.page && typeof a.page === 'object' ? a.page : null;
          box.removeAttribute('aria-busy');
          if (!page) { box.dataset.rbState = 'none'; box.hidden = true; box.innerHTML = ''; }
          else { box.dataset.rbState = String(page.state || 'error'); box.innerHTML = changesHtml(c, page); }
        }
        if (!logged) { logged = true; logEl.dataset.rbState = 'done'; logEl.innerHTML = logHtml(c, a, k); }
      };
      const ask = box => { queue = queue.then(() => one(box)); return queue; };
      const boxes = [...body.querySelectorAll('[data-rb-wc]')];
      if (boxes.length) boxes.forEach(ask); else ask(null);
      body.addEventListener('click', e => {
        const r = e.target.closest('[data-rb-retry]');
        if (!r) return;
        ask(r.closest('[data-rb-wc]'));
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
      s.body.addEventListener('click', e => {
        const pv = e.target.closest('[data-rb-preview]');
        if (pv) preview(byPr(k.pr) || k, pv.dataset.rbPath || firstPath(k), t => { psay.textContent = t; });
      });
      loadChanges(k, s.body);
    }

    el.addEventListener('click', e => {
      const t = e.target;
      const o = t.closest('[data-rb-open]');
      if (o) { const k = byPr(Number(o.dataset.rbOpen)); if (k) openPanel(k, o); return; }
      const pv = t.closest('[data-rb-preview]');
      if (pv) { const k = byPr(Number(pv.dataset.rbPreview)); if (k) { say(k.pr, ''); preview(k, pv.dataset.rbPath || firstPath(k), x => say(k.pr, x)); } return; }
      const mv = t.closest('[data-rb-move]');
      if (mv) { const k = byPr(Number(mv.dataset.rbMove)); if (k) openMenu(mv, k); return; }
      const it = t.closest('[data-rb-to]');
      if (it && menu) { const k = byPr(menu.pr), to = it.dataset.rbTo; closeMenu(false); if (k) moveCard(k, to, true); return; }
      if (t.closest('button, a, [role="menu"]')) return;
      const cardEl = t.closest('[data-rb-card]');
      if (cardEl) { const k = byPr(Number(cardEl.dataset.rbCard)); if (k) openPanel(k, cardEl.querySelector('[data-rb-open]')); }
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
    ac.signal.addEventListener('abort', () => { clearInterval(timer); closeMenu(false); });
  }

  Proto.addPages('page-map', { pages: { board }, hydrate, load: page => (page === 'board' ? Proto.board() : null) });
})();
