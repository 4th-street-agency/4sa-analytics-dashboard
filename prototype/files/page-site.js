/* Site: summary, Sitemap canvas, page detail and Feedback. Folds in the feature set of Margin (paused) and replaces
   the SDGDS page-map. The page list, statuses, feedback and next steps come from ctx.d.site (SAMPLE); what people do
   here (new feedback, replies, votes, resolves, statuses, next steps) lives in Proto.siteStore so it survives navigation.
   Rule: a comment is resolved only once its change is live and verified. There is one access level: everyone signed in
   sees every page, all the numbers and every action (Isaac, 2026-10-21). Styles are scoped under .pg-site and the sheets' .sx-*. */
(function () {
  const P = Proto;
  Object.assign(P.ICONS, {
    site: '<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M3.5 9h17M9 9v11"/>',
    map: '<rect x="9" y="3" width="6" height="5" rx="1.5"/><rect x="3" y="16" width="6" height="5" rx="1.5"/><rect x="15" y="16" width="6" height="5" rx="1.5"/><path d="M12 8v4M6 16v-2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"/>',
    chat: '<path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-4 3v-3H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>',
    pin: '<path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/>',
    minus: '<path d="M5 12h14"/>',
    fit: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/>',
    steps: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>'
  });

  // ---------- Store and model ----------
  const ST = P.siteStore = P.siteStore || { added: [], n: 0, replies: {}, status: {}, votes: {}, pageStatus: {}, steps: [], sn: 0, stepDone: {}, selected: [], tab: null, pick: null, view: null, overlay: 'none', cam: null, moved: false, focus: null };
  const ME = 'Isaac'; // the signed-in person in the prototype; new feedback, replies and votes are theirs
  const STATUS_PILL = { 'Draft': 'neutral', 'In progress': 'warn', 'Approved': 'good' };
  const KIND = { comment: 'Comment', question: 'Question', poll: 'Poll', vibe: 'Vibe check', ship: 'Ship it', walkthrough: 'Walkthrough' };
  const KIND_ICON = { comment: 'chat', question: 'chat', poll: 'rank', vibe: 'star', ship: 'check', walkthrough: 'play' };
  const TODAY = '2026-10-21';
  const plural = (n, one, many) => n === 1 ? one : (many || one + 's');
  const pad = n => String(n).padStart(2, '0');
  const nowIso = () => { const n = new Date(); return `${TODAY}T${pad(n.getHours())}:${pad(n.getMinutes())}`; };
  const fmtAt = iso => {
    const dt = new Date(iso), h = dt.getHours(), m = dt.getMinutes();
    const day = iso.slice(0, 10) === TODAY ? 'Today' : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `${day}, ${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
  };
  const pageHref = path => `#/site/page?path=${encodeURIComponent(path)}`;
  const mergeVotes = (base, over) => { const m = new Map(base.map(v => [v[0], v[1]])); Object.entries(over || {}).forEach(([k, v]) => m.set(k, v)); return [...m.entries()].map(([k, v]) => [k, v]); };

  function model(d) {
    const S = d.site;
    const pages = S.pages.map(pg => ({ ...pg, status: ST.pageStatus[pg.path] || pg.status }));
    const threads = S.threads.concat(ST.added).map(t => ({ ...t, ...(ST.status[t.id] || {}), replies: t.replies.concat(ST.replies[t.id] || []), votes: mergeVotes(t.votes, ST.votes[t.id]) }));
    const steps = S.steps.concat(ST.steps).map(s => Object.prototype.hasOwnProperty.call(ST.stepDone, s.id) ? { ...s, done: ST.stepDone[s.id] } : s);
    const counts = P.siteCounts(threads, pages);
    const orgOf = who => (S.people.find(x => x[0] === who) || [who, ''])[1];
    // Pin numbers: per page, by date over every thread on that page, so a number never changes when one is resolved.
    const pinNo = {};
    pages.forEach(pg => threads.filter(t => t.path === pg.path).sort((a, b) => a.at < b.at ? -1 : 1).forEach((t, i) => { pinNo[t.id] = i + 1; }));
    return { pages, threads, steps, counts, orgOf, pinNo, page: p => pages.find(x => x.path === p) || null, thread: id => threads.find(x => x.id === id) || null, domain: S.domain };
  }

  // ---------- Page previews, drawn with tokens (no screenshots exist in the prototype) ----------
  // Each element: [type, x, y, w, h, name]. x, y, w, h are a percentage of the preview; a name makes it a pin target.
  const HEAD = [['logo', 4, 4.5, 11, 4, 'Logo'], ['nav', 50, 5.5, 8, 3, 'Menu'], ['nav', 60, 5.5, 8, 3], ['nav', 70, 5.5, 8, 3], ['btn', 83, 3.5, 13, 6, 'Header button']];
  const FOOT = [['foot', 0, 92, 100, 8, 'Footer']];
  const lines = (x, y, w, n, gap = 4) => Array.from({ length: n }, (_, i) => ['line', x, y + i * gap, i === n - 1 ? w * 0.7 : w, 2.4]);
  const TPL = {
    home: [['band', 0, 13, 100, 38], ['bar', 6, 21, 46, 6, 'Hero headline'], ['bar', 6, 29, 32, 5], ['line', 6, 38, 40, 3], ['btn', 6, 43, 14, 5.5, 'Hero button'], ['img', 57, 18, 37, 28, 'Hero video'],
      ['soft', 6, 55, 88, 6, 'Trust bar'], ['img', 6, 65, 20, 24, 'Environment cards'], ['img', 28, 65, 20, 24, 'Environment cards'], ['img', 50, 65, 20, 24, 'Environment cards'], ['img', 72, 65, 22, 24, 'Environment cards']],
    list: [['bar', 6, 16, 26, 6, 'Page heading'], ['line', 6, 25, 48, 3], ['box', 6, 32, 42, 46, 'First display card'], ['img', 8, 34, 38, 26], ['bar', 8, 63, 24, 4], ['btn', 8, 70, 16, 5, 'Card button'],
      ['box', 52, 32, 42, 46, 'Second display card'], ['img', 54, 34, 38, 26], ['bar', 54, 63, 24, 4], ['btn', 54, 70, 16, 5, 'Card button'], ['soft', 6, 82, 88, 7, 'Call to action band']],
    product: [['line', 6, 15, 16, 2.5], ['bar', 6, 20, 34, 6, 'Page heading'], ['line', 6, 29, 40, 3, 'Summary line'], ['btn', 6, 35, 16, 5.5, 'Consultation button'], ['ghost', 24, 35, 15, 5.5, 'Specs button'], ['bar', 6, 46, 18, 4, 'Price line'],
      ['img', 54, 15, 40, 38, 'Product image'], ['box', 6, 58, 20, 13, 'Spec labels'], ['box', 28, 58, 20, 13, 'Spec labels'], ['box', 50, 58, 20, 13, 'Spec labels'], ['box', 72, 58, 22, 13, 'Spec labels'], ...lines(6, 76, 70, 3)],
    steps: [['bar', 6, 16, 28, 6, 'Page heading'], ['line', 6, 25, 52, 3], ['zone', 6, 33, 88, 34, 'Process steps'], ['box', 6, 34, 27, 32, 'Step one'], ['box', 36.5, 34, 27, 32, 'Step two'], ['box', 67, 34, 27, 32, 'Step three'],
      ['bar', 9, 38, 6, 5], ['bar', 39.5, 38, 6, 5], ['bar', 70, 38, 6, 5], ...lines(9, 47, 20, 3), ...lines(39.5, 47, 20, 3), ...lines(70, 47, 20, 3), ['bar', 6, 72, 40, 4, 'Installation section'], ...lines(6, 79, 62, 2)],
    about: [['bar', 6, 16, 22, 6, 'Page heading'], ['zone', 6, 27, 48, 26, 'Story paragraph'], ...lines(6, 28, 46, 6), ['img', 60, 27, 34, 30, 'Photo'], ['box', 6, 62, 27, 22, 'Value cards'], ['box', 36.5, 62, 27, 22, 'Value cards'], ['box', 67, 62, 27, 22, 'Value cards']],
    faq: [['bar', 6, 16, 20, 6, 'Page heading'], ...['First question', 'Second question', 'Third question', 'Fourth question', 'Fifth question'].map((n, i) => ['box', 6, 30 + i * 11, 88, 8, n])],
    form: [['bar', 6, 16, 22, 6, 'Page heading'], ['line', 6, 25, 40, 3], ['field', 6, 32, 46, 7, 'Name field'], ['field', 6, 42, 46, 7, 'Email field'], ['field', 6, 52, 46, 14, 'Message field'], ['btn', 6, 69, 14, 5.5, 'Send button'],
      ['box', 60, 32, 34, 30, 'Phone and email'], ...lines(63, 37, 26, 4, 5)],
    legal: [['bar', 6, 16, 30, 6, 'Page heading'], ['zone', 6, 27, 72, 62, 'Policy text'], ...lines(6, 28, 70, 5), ...lines(6, 52, 66, 5)]
  };
  const elsOf = tpl => HEAD.concat(TPL[tpl] || TPL.legal, FOOT);
  const pct = v => (+v).toFixed(2).replace(/\.?0+$/, '') + '%';
  function preview(c, tpl, { attrs = '', cls = '' } = {}) {
    return `<div class="sp-prev ${cls}" ${attrs}>${elsOf(tpl).map(([t, x, y, w, h, name]) =>
      `<span class="sp-e sp-${t}" style="left:${pct(x)};top:${pct(y)};width:${pct(w)};height:${pct(h)}"${name ? ` data-el="${P.c.esc(name)}"` : ''}></span>`).join('')}</div>`;
  }
  // The smallest named element under a point, for the label of a dropped pin.
  function elAt(tpl, x, y) {
    const hit = elsOf(tpl).filter(e => e[5] && x >= e[1] && x <= e[1] + e[3] && y >= e[2] && y <= e[2] + e[4]).sort((a, b) => a[3] * a[4] - b[3] * b[4]);
    return hit.length ? hit[0][5] : 'Page area';
  }

  // ---------- Overlays: Visitors, Leads, Page speed, AI reads, at stepped accent intensities ----------
  const OV = {
    visitors: { label: 'Visitors', get: m => m.visitors, text: v => `${P.c.fmt(v)} ${plural(v, 'visitor')}` },
    leads: { label: 'Leads', get: m => m.leads, text: v => `${P.c.fmt(v)} ${plural(v, 'lead')}` },
    speed: { label: 'Page speed', get: m => m.speed, text: v => `Mobile speed ${v} of 100`, bands: [[0, 49], [50, 69], [70, 89], [90, 100]] },
    reads: { label: 'AI reads', get: m => m.reads, text: v => `${P.c.fmt(v)} AI ${plural(v, 'read')}` }
  };
  const STEP_MIX = [0, 12, 26, 44, 64];
  function overlay(pages, key) {
    const o = OV[key]; if (!o) return null;
    const vals = pages.map(pg => o.get(pg.metrics)).filter(v => v != null);
    const max = Math.max(...vals, 1), q = Math.max(1, Math.ceil(max / 4));
    const bands = o.bands || [1, 2, 3, 4].map(i => [(i - 1) * q + 1, i * q]);
    const step = pg => { const v = o.get(pg.metrics); return v == null ? -1 : v === 0 && !o.bands ? 0 : Math.max(1, bands.findIndex(([a, b]) => v >= a && v <= b) + 1); };
    const legend = `<div class="st-legend" aria-label="${P.c.esc(o.label)} legend"><span class="st-lt">${P.c.esc(o.label)}${key === 'speed' ? ', mobile score' : ', this period'}</span>` +
      bands.map(([a, b], i) => `<span><i style="--ov:${STEP_MIX[i + 1]}%"></i>${P.c.fmt(a)} to ${P.c.fmt(b)}</span>`).join('') +
      (o.bands ? '' : '<span><i style="--ov:0%"></i>None</span>') + '<span><i class="nd"></i>Not in the sample data</span></div>';
    return { step, text: pg => { const v = o.get(pg.metrics); return v == null ? 'Not in the sample data' : o.text(v); }, legend };
  }
  const ovStyle = (O, pg) => { if (!O) return { cls: '', style: '' }; const s = O.step(pg); return s < 0 ? { cls: 'nd', style: '' } : { cls: 'tint', style: `--ov:${STEP_MIX[s]}%` }; };

  // ---------- Sitemap layout: a tidy tree by URL path ----------
  const CW = 200, CH = 236, GX = 28, GY = 76;
  function layout(pages) {
    const kids = path => pages.filter(x => x.parent === path), root = pages.find(x => x.parent === null);
    let slot = 0, depthMax = 0; const pos = {};
    (function walk(n, depth) {
      depthMax = Math.max(depthMax, depth);
      const ks = kids(n.path);
      if (!ks.length) { pos[n.path] = { x: slot++ * (CW + GX), y: depth * (CH + GY) }; return; }
      ks.forEach(k => walk(k, depth + 1));
      const xs = ks.map(k => pos[k.path].x);
      pos[n.path] = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: depth * (CH + GY) };
    })(root, 0);
    const W = slot * (CW + GX) - GX, H = (depthMax + 1) * (CH + GY) - GY;
    // Connectors in the menu's tree style: a trunk down from the parent, a rounded elbow, then down into the child.
    const r = 10, paths = pages.filter(pg => pg.parent !== null).map(pg => {
      const a = pos[pg.parent], b = pos[pg.path], sx = a.x + CW / 2, sy = a.y + CH, ex = b.x + CW / 2, ey = b.y, my = sy + GY / 2;
      if (Math.abs(ex - sx) < 1) return `M${sx} ${sy}V${ey}`;
      const dir = ex > sx ? 1 : -1;
      return `M${sx} ${sy}V${my - r}Q${sx} ${my} ${sx + dir * r} ${my}H${ex - dir * r}Q${ex} ${my} ${ex} ${my + r}V${ey}`;
    });
    return { pos, W, H, paths };
  }

  // ---------- Feedback items ----------
  const av = (c, who) => `<span class="sf-av" aria-hidden="true">${c.esc(who.charAt(0))}</span>`;
  function voteBlock(c, t, me, open) {
    const mine = (t.votes.find(v => v[0] === me) || [])[1];
    const dis = open ? '' : ' disabled';
    if (t.kind === 'poll') {
      const counts = t.options.map((_, i) => t.votes.filter(v => v[1] === i).length), total = counts.reduce((a, b) => a + b, 0), top = Math.max(...counts, 1);
      return `<div class="sf-poll" role="group" aria-label="Poll options">${t.options.map((o, i) => `<button type="button" class="sf-opt${mine === i ? ' mine' : ''}" data-vote="${c.esc(t.id)}" data-v="${i}" aria-pressed="${mine === i}"${dis}>
        <span class="o">${c.esc(o)}</span><b>${counts[i]} ${plural(counts[i], 'vote')}</b><span class="bar" aria-hidden="true"><i style="transform:scaleX(${(counts[i] / top).toFixed(3)})"></i></span></button>`).join('')}
        <p class="muted">${total} ${plural(total, 'vote')}${mine != null ? '. Your vote is marked.' : open ? '. Pick one to vote.' : '.'}</p></div>`;
    }
    if (t.kind === 'vibe') {
      const n = t.votes.length, mean = n ? t.votes.reduce((a, v) => a + v[1], 0) / n : 0;
      return `<div class="sf-vibe"><p class="sf-mean"><b>${n ? mean.toFixed(1) : 'No ratings'}</b>${n ? ` of 7, from ${n} ${plural(n, 'person', 'people')}` : ' yet'}</p>
        <div class="sf-scale" role="group" aria-label="Rate from 1 to 7">${[1, 2, 3, 4, 5, 6, 7].map(v => `<button type="button" class="sf-rate${mine === v ? ' mine' : ''}" data-vote="${c.esc(t.id)}" data-v="${v}" aria-pressed="${mine === v}" aria-label="${v} of 7"${dis}>${v}</button>`).join('')}</div></div>`;
    }
    if (t.kind === 'ship') {
      const yes = t.votes.filter(v => v[1] === 'yes').length, no = t.votes.filter(v => v[1] === 'no').length;
      return `<div class="sf-ship"><p class="sf-mean"><b>${yes} yes</b>, ${no} not yet</p><div class="sf-scale" role="group" aria-label="Ship it vote">
        <button type="button" class="sf-rate wide${mine === 'yes' ? ' mine' : ''}" data-vote="${c.esc(t.id)}" data-v="yes" aria-pressed="${mine === 'yes'}"${dis}>Ship it</button>
        <button type="button" class="sf-rate wide${mine === 'no' ? ' mine' : ''}" data-vote="${c.esc(t.id)}" data-v="no" aria-pressed="${mine === 'no'}"${dis}>Not yet</button></div></div>`;
    }
    if (t.kind === 'walkthrough' && t.recording) {
      return `<div class="sf-rec"><div class="sf-screen" aria-hidden="true">${c.icon('play', '')}</div><div><b>Walkthrough recording, ${c.esc(t.recording.length)}</b><p class="muted">${t.recording.events} logged clicks and page changes. The player comes in a later version.</p></div></div>`;
    }
    return '';
  }
  function item(c, M, t, { pane, showPath, selectable, me }) {
    const pg = M.page(t.path), open = t.status !== 'done', who = M.orgOf(t.by);
    const pinTxt = t.pin ? `Pin ${M.pinNo[t.id]} on ${c.esc(t.pin.el)}` : 'Whole page';
    const sel = selectable && open ? `<input type="checkbox" class="sf-check" data-sel="${c.esc(t.id)}" aria-label="Select for a next step: ${c.esc(t.body.slice(0, 60))}"${ST.selected.includes(t.id) ? ' checked' : ''}>` : '';
    const replies = t.replies.length ? `<ol class="sf-replies">${t.replies.map(r => `<li>${av(c, r.by)}<div><p class="sf-who"><b>${c.esc(r.by)}</b><span class="sf-role">${c.esc(M.orgOf(r.by))}</span><span class="muted">${fmtAt(r.at)}</span></p><p class="sf-body">${c.esc(r.body)}</p></div></li>`).join('')}</ol>` : '';
    const rid = `rp-${pane}-${t.id}`;
    const acts = [
      `<button type="button" class="btn quiet" data-reply="${c.esc(t.id)}" aria-expanded="false" aria-controls="${rid}-box">Reply</button>`,
      open ? c.btn('Resolve', { icon: 'check', attrs: `data-resolve="${c.esc(t.id)}"` }) : `<button type="button" class="btn quiet" data-reopen="${c.esc(t.id)}">Reopen</button>`
    ].join('');
    return `<article class="sf-item${open ? '' : ' done'}" data-fb="${c.esc(t.id)}"${pane === 'detail' ? ` id="fb-${c.esc(t.id)}" tabindex="-1"` : ''}>
      <div class="sf-head">${sel}${av(c, t.by)}<p class="sf-who"><b>${c.esc(t.by)}</b><span class="sf-role">${c.esc(who)}</span><span class="muted">${fmtAt(t.at)}</span></p>
        <span class="sf-kind">${c.pill(open ? 'neutral' : 'good', open ? KIND[t.kind] : 'Done')}</span></div>
      <p class="sf-where muted">${showPath && pg ? `<a href="${pageHref(pg.path)}">${c.esc(pg.title)}</a> <span>${c.esc(pg.path)}</span> &middot; ` : ''}${pinTxt}${open ? '' : ` &middot; Resolved ${fmtAt(t.doneAt)} by ${c.esc(t.doneBy || 'Isaac')}`}</p>
      <p class="sf-body">${c.esc(t.body)}</p>
      ${voteBlock(c, t, me, open)}${replies}
      <div class="sf-acts">${acts}</div>
      <div class="sf-replybox" id="${rid}-box" hidden><label class="sr-only" for="${rid}">Reply to ${c.esc(t.by)}</label><textarea id="${rid}" rows="2" placeholder="Write a reply"></textarea>
        <div class="sf-acts"><span class="sf-err" aria-live="polite"></span><button type="button" class="btn quiet" data-replycancel="${c.esc(t.id)}">Cancel</button><button type="button" class="btn primary" data-post="${c.esc(t.id)}" data-box="${rid}">Post reply</button></div></div>
    </article>`;
  }

  // ---------- Agent prompt (modeled on Margin's prompt.ts: Triage, then Implement with one commit per item, then Verify) ----------
  const clean = s => String(s).replace(/\s*[\u2013\u2014]\s*/g, ', ').replace(/\s+/g, ' ').trim();
  function agentPrompt(M) {
    const open = M.steps.filter(s => !s.done), out = [];
    out.push(`# Next steps: ${open.length} ${plural(open.length, 'item')} from site feedback on ${M.domain}`, '');
    if (!open.length) { out.push('There are no open next steps right now.'); return out.join('\n') + '\n'; }
    out.push('People left feedback on the site in the dashboard. It has been grouped into the steps below. Each step cites the comments it came from.', '',
      '## How to work through these', '',
      '### Phase 1: Triage', '',
      'Read every step first. Sort each one into exactly one bucket:', '',
      '1. Implement: the change is clear and safe to make.',
      '2. Needs decision: the step is unclear, conflicts with another step, or needs a product or design call.',
      '3. Skip: already done, out of scope, or not a change to the code.', '',
      'Show your triage as a short list and wait for approval before you change any code.', '',
      '### Phase 2: Implement', '',
      'For each approved step:', '',
      '1. Find the code from the page route and the pinned part of the page named in each comment.',
      '2. Make the smallest change that does the step. Leave unrelated code alone.',
      '3. Make one commit per step, with the message "fix: what changed (site feedback)".',
      '4. If a step turns out to be complex or risky, stop and ask instead of guessing.', '',
      '### Phase 3: Verify', '',
      '1. Run the build, the linter and the type check, and fix anything you broke.',
      '2. Open the page on a preview or the live site and confirm each change at the pinned spot.', '',
      '### Close the loop', '',
      'A comment is resolved only once its change is live and verified. After that, resolve the source comments with the dashboard MCP resolve_comment tool. Never resolve a comment before its change is live.', '');
    open.forEach((s, i) => {
      out.push(`## ${i + 1}. ${clean(s.title)}`, '');
      if (s.note) out.push(clean(s.note), '');
      out.push('Source feedback:', '');
      s.cites.forEach(id => {
        const t = M.thread(id); if (!t) return;
        const pg = M.page(t.path);
        out.push(`Comment ${t.id}, a ${KIND[t.kind].toLowerCase()} from ${t.by} (${M.orgOf(t.by)}) on ${t.path}${pg ? ` (${pg.title})` : ''}: "${clean(t.body).replace(/"/g, "'")}"`);
        if (t.pin) out.push(`Pinned to: ${t.pin.el}, ${Math.round(t.pin.x)}% across and ${Math.round(t.pin.y)}% down the page.`);
        t.replies.forEach(r => out.push(`Reply from ${r.by}: "${clean(r.body).replace(/"/g, "'")}"`));
        out.push('');
      });
    });
    return out.join('\n').trimEnd() + '\n';
  }

  // ---------- Styles ----------
  const STYLE = `<style>
  .pg-site { display: flex; flex-direction: column; gap: 12px; }
  .pg-site [hidden] { display: none !important; }
  .pg-site .sx-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
  .pg-site .sx-lab { font-size: 12.5px; color: var(--ink-3); font-weight: 600; }
  .pg-site .sx-grp { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; max-width: 100%; min-width: 0; }
  .pg-site .sx-grp > .lseg, .pg-site .sx-bar > .lseg { min-width: 0; max-width: 100%; }
  /* Preview */
  .sp-prev { position: relative; aspect-ratio: 16 / 10; background: var(--card); border-radius: 8px; overflow: hidden; box-shadow: inset 0 0 0 1px var(--line); }
  .sp-prev.tint { background: color-mix(in oklch, var(--accent) var(--ov), var(--card)); }
  .sp-prev.nd { background: var(--card); box-shadow: none; outline: 1.5px dashed var(--ink-3); outline-offset: -1.5px; }
  .pg-site .btn:disabled { opacity: .45; cursor: default; transform: none; }
  .sp-e { position: absolute; border-radius: 3px; }
  .sp-logo { background: var(--accent); border-radius: 2px; }
  .sp-nav, .sp-line { background: color-mix(in oklch, var(--ink) 11%, transparent); border-radius: 2px; }
  .sp-bar { background: color-mix(in oklch, var(--ink) 24%, transparent); }
  .sp-btn { background: color-mix(in oklch, var(--accent) 82%, #000); }
  .sp-ghost { box-shadow: inset 0 0 0 1.5px color-mix(in oklch, var(--ink) 26%, transparent); }
  .sp-img { background: color-mix(in oklch, var(--ink) 9%, transparent); }
  .sp-band { background: color-mix(in oklch, var(--accent) 7%, transparent); border-radius: 0; }
  .sp-soft { background: color-mix(in oklch, var(--ink) 5%, transparent); }
  .sp-box, .sp-field { box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ink) 16%, transparent); }
  .sp-foot { background: color-mix(in oklch, var(--ink) 6%, transparent); border-radius: 0; }
  .sp-zone { background: transparent; }
  .ss-rows { display: grid; margin-top: 6px; }
  .ss-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto 14px; gap: 4px 12px; align-items: center; padding: 10px 6px; margin: 0 -6px; border-radius: 10px; border-top: 1px solid var(--line); color: var(--ink); text-decoration: none; font-size: 13.5px; transition: background-color .15s var(--ease); }
  .ss-row:first-child { border-top-color: transparent; }
  .ss-row:hover { background: color-mix(in oklch, var(--ink) 4%, transparent); }
  .ss-row b { font-weight: 600; } .ss-row small { display: block; color: var(--ink-3); font-size: 12px; overflow-wrap: anywhere; }
  .ss-row .n { font-weight: 650; font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }
  .ss-row svg { width: 14px; height: 14px; stroke: var(--ink-3); fill: none; stroke-width: 2.2; }
  /* Sitemap */
  .st-map { padding: 14px; gap: 12px; }
  .st-view { position: relative; height: 560px; border-radius: 12px; overflow: hidden; background: var(--raised); touch-action: none; cursor: grab; user-select: none; -webkit-user-select: none; }
  .st-view.grabbing { cursor: grabbing; }
  .st-world { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
  .st-lines { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
  .st-lines path { fill: none; stroke: var(--line-2); stroke-width: 1.5; stroke-linecap: round; }
  .st-card { position: absolute; width: ${CW}px; height: ${CH}px; display: flex; flex-direction: column; gap: 8px; padding: 8px; border-radius: 14px; background: var(--card); border: 1px solid var(--line); color: var(--ink); text-decoration: none; transition: border-color .15s var(--ease), transform .25s var(--spring); -webkit-user-drag: none; }
  .st-card:hover { border-color: var(--line-2); }
  .st-card:focus-visible { outline: 2px solid var(--ring); outline-offset: 3px; }
  .st-meta { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 0 4px 2px; }
  .st-t { font-size: 14px; font-weight: 650; letter-spacing: -0.005em; }
  .st-r { font-size: 12px; color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .st-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 3px; }
  .st-open { font-size: 12px; font-weight: 600; color: var(--ink-2); display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .st-open svg { width: 13px; height: 13px; stroke: currentColor; fill: none; stroke-width: 2; }
  .st-open.has { color: var(--acc-ink); }
  .st-ov { font-size: 12px; font-weight: 600; color: var(--ink); font-variant-numeric: tabular-nums; min-height: 16px; }
  .st-ov:empty { display: none; }
  .st-tools { position: absolute; right: 10px; bottom: 10px; display: flex; align-items: center; gap: 2px; padding: 3px; border-radius: 12px; background: var(--card); border: 1px solid var(--line); cursor: default; }
  .st-tools button { border: 0; background: transparent; color: var(--ink-2); width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center; cursor: pointer; transition: background-color .15s, transform .1s; }
  .st-tools button:hover { background: var(--raised); } .st-tools button:active { transform: scale(.92); }
  .st-tools button svg { width: 16px; height: 16px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; }
  .st-tools .z { min-width: 44px; text-align: center; font-size: 12px; font-weight: 600; color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .st-tools .fitb { width: auto; padding: 0 10px; font: inherit; font-size: 12.5px; font-weight: 600; gap: 6px; display: inline-flex; }
  .st-hint { position: absolute; left: 12px; bottom: 12px; font-size: 12px; color: var(--ink-3); pointer-events: none; }
  .st-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; font-size: 12px; color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .st-legend .st-lt { font-weight: 650; color: var(--ink); }
  .st-legend span { display: inline-flex; align-items: center; gap: 6px; }
  .st-legend i { width: 14px; height: 14px; border-radius: 4px; background: color-mix(in oklch, var(--accent) var(--ov), var(--card)); box-shadow: inset 0 0 0 1px var(--line-2); }
  .st-legend i.nd { background: var(--card); box-shadow: none; border: 1.5px dashed var(--ink-3); }
  /* List view, tree lines like the menu */
  .st-list, .st-list ul { list-style: none; padding: 0; margin: 0; }
  .st-list ul { margin-left: 14px; }
  .st-list ul > li { position: relative; padding-left: 18px; }
  .st-list ul > li::before { content: ""; position: absolute; left: 0; top: 0; height: 28px; width: 12px; border-left: 1.5px solid var(--line-2); border-bottom: 1.5px solid var(--line-2); border-bottom-left-radius: 9px; }
  .st-list ul > li:not(:last-child)::after { content: ""; position: absolute; left: 0; top: 28px; bottom: 0; border-left: 1.5px solid var(--line-2); }
  .st-li { display: grid; grid-template-columns: 52px minmax(0, 1fr) auto; gap: 2px 12px; align-items: center; padding: 8px; border-radius: 12px; color: var(--ink); text-decoration: none; transition: background-color .15s var(--ease); }
  .st-li:hover { background: color-mix(in oklch, var(--ink) 4%, transparent); }
  .st-li .sp-prev { grid-row: 1 / span 2; width: 52px; border-radius: 5px; }
  .st-li .t { font-size: 13.5px; font-weight: 600; min-width: 0; }
  .st-li .t small { display: block; font-size: 12px; font-weight: 500; color: var(--ink-3); overflow-wrap: anywhere; }
  .st-li .st-side { display: flex; align-items: center; gap: 10px; justify-self: end; flex-wrap: wrap; justify-content: flex-end; }
  .st-li .st-ov { grid-column: 2 / -1; font-weight: 500; color: var(--ink-2); }
  /* Page detail */
  .sd-col { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .sd-stage { position: relative; margin-top: 12px; }
  .sd-stage .sp-prev { border-radius: 10px; }
  .sd-stage.pinning .sp-prev { cursor: crosshair; box-shadow: inset 0 0 0 2px var(--accent); }
  .sd-stage.pinning .sp-e[data-el] { cursor: crosshair; }
  .sd-stage.pinning .sp-e[data-el]:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; z-index: 2; }
  .sd-stage.pinning .sd-pin { pointer-events: none; opacity: .5; }
  .sd-pin { position: absolute; z-index: 3; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; border: 0; display: grid; place-items: center; font: inherit; font-size: 12px; font-weight: 750; cursor: pointer;
    background: var(--card); color: var(--acc-ink); box-shadow: 0 0 0 2px var(--accent); transition: transform .25s var(--spring); }
  .sd-pin:hover { transform: scale(1.12); }
  .sd-pin.temp { background: var(--accent); color: #fff; animation: sdPop .4s var(--spring) both; }
  @keyframes sdPop { from { transform: scale(.3); opacity: 0; } }
  .sd-pinbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; margin-top: 10px; padding: 8px 8px 8px 12px; border-radius: 12px; background: var(--acc-soft); color: var(--ink); font-size: 13px; }
  .sd-pinbar span { flex: 1 1 220px; }
  .sd-nums { display: grid; margin-top: 6px; }
  .sd-nums div { display: flex; justify-content: space-between; gap: 12px; padding: 9px 0; border-top: 1px solid var(--line); font-size: 13.5px; }
  .sd-nums div:first-child { border-top: 0; }
  .sd-nums dt { color: var(--ink-2); } .sd-nums dd { margin: 0; font-weight: 650; font-variant-numeric: tabular-nums; text-align: right; }
  .sd-nums dd.none { font-weight: 500; color: var(--ink-3); }
  .sd-status { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; margin-top: 8px; }
  /* Feedback items */
  .sf-list { display: flex; flex-direction: column; }
  .sf-item { display: flex; flex-direction: column; gap: 8px; padding: 14px 0; border-top: 1px solid var(--line); }
  .sf-list > .sf-item:first-child, .sf-list > :first-child { border-top: 0; }
  .sf-item:focus { outline: none; } .sf-item:focus-visible { outline: 2px solid var(--ring); outline-offset: 4px; border-radius: 8px; }
  .sf-item.flash { background: color-mix(in oklch, var(--accent) 6%, transparent); transition: background-color 1.2s var(--ease); }
  .sf-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .sf-check { width: 18px; height: 18px; accent-color: var(--ink); flex: none; margin: 0; }
  .sf-av { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; flex: none; font-size: 12px; font-weight: 700; background: var(--t4); color: var(--t8); }
  .dark .sf-av { background: var(--t8); color: var(--t3); }
  .sf-who { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; font-size: 13.5px; min-width: 0; flex: 1; }
  .sf-who b { font-weight: 650; }
  .sf-role { font-size: 12px; font-weight: 600; color: var(--ink-2); }
  .sf-kind { flex: none; }
  .sf-where { padding-left: 38px; }
  .sf-where a { color: var(--acc-ink); font-weight: 600; text-decoration: none; } .sf-where a:hover { text-decoration: underline; }
  .sf-body { font-size: 14px; line-height: 1.5; color: var(--ink); text-wrap: pretty; }
  .sf-item > .sf-body, .sf-item > .sf-poll, .sf-item > .sf-vibe, .sf-item > .sf-ship, .sf-item > .sf-rec, .sf-item > .sf-replies, .sf-item > .sf-acts, .sf-item > .sf-replybox { margin-left: 38px; }
  .sf-item.done > .sf-body { color: var(--ink-2); }
  .sf-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .sf-acts .btn { padding: 5px 10px; font-size: 12.5px; }
  .sf-err { color: var(--bad); font-size: 12.5px; margin-right: auto; }
  .sf-replies { list-style: none; padding: 0; display: flex; flex-direction: column; gap: 10px; border-left: 1.5px solid var(--line-2); padding-left: 12px; }
  .sf-replies li { display: flex; gap: 10px; }
  .sf-replies .sf-av { width: 24px; height: 24px; font-size: 11px; }
  .sf-replies .sf-body { font-size: 13.5px; }
  .sf-replybox { display: flex; flex-direction: column; gap: 8px; }
  .sf-replybox textarea, .sx textarea, .sx input[type=text] { font: inherit; font-size: 14px; color: var(--ink); background: var(--card); border: 1px solid var(--line-2); border-radius: 10px; padding: 9px 12px; width: 100%; resize: vertical; }
  .sf-replybox textarea:focus { border-color: var(--accent); }
  .sf-poll { display: flex; flex-direction: column; gap: 6px; max-width: 520px; }
  .sf-opt { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; align-items: center; text-align: left; font: inherit; font-size: 13.5px; color: var(--ink); background: var(--card); border: 1px solid var(--line-2); border-radius: 10px; padding: 8px 10px; cursor: pointer; transition: border-color .15s, background-color .15s, transform .1s; }
  .sf-opt:hover:not(:disabled) { background: var(--raised); } .sf-opt:active:not(:disabled) { transform: scale(.99); }
  .sf-opt.mine { border-color: var(--ink); }
  .sf-opt:disabled, .sf-rate:disabled { cursor: default; }
  .sf-opt b { font-size: 12.5px; font-weight: 650; font-variant-numeric: tabular-nums; }
  .sf-opt .bar { grid-column: 1 / -1; height: 4px; border-radius: 2px; background: var(--raised); overflow: hidden; }
  .sf-opt .bar i { display: block; height: 100%; border-radius: 2px; background: var(--accent); transform-origin: left; }
  .sf-mean { font-size: 13.5px; color: var(--ink-2); } .sf-mean b { color: var(--ink); font-size: 15px; font-variant-numeric: tabular-nums; }
  .sf-scale { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .sf-rate { min-width: 36px; height: 34px; padding: 0 8px; border-radius: 9px; border: 1px solid var(--line-2); background: var(--card); color: var(--ink); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; font-variant-numeric: tabular-nums; transition: background-color .15s, transform .1s; }
  .sf-rate.wide { padding: 0 14px; }
  .sf-rate:hover:not(:disabled) { background: var(--raised); } .sf-rate:active:not(:disabled) { transform: scale(.95); }
  .sf-rate.mine { background: var(--ink); color: var(--card); border-color: var(--ink); }
  .sf-rec { display: flex; gap: 12px; align-items: center; font-size: 13.5px; }
  .sf-screen { width: 120px; flex: none; aspect-ratio: 16 / 10; border-radius: 10px; background: var(--raised); display: grid; place-items: center; box-shadow: inset 0 0 0 1px var(--line); }
  .sf-screen svg { width: 26px; height: 26px; stroke: var(--ink-3); fill: none; stroke-width: 1.6; }
  .sf-selbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 8px 8px 8px 12px; border-radius: 12px; background: var(--raised); font-size: 13px; }
  .sf-selbar span { flex: 1 1 200px; color: var(--ink-2); }
  .sf-pick { font: inherit; font-size: 13px; font-weight: 600; color: var(--ink); background: var(--raised); border: 0; border-radius: 9px; padding: 7px 10px; max-width: 100%; }
  .sf-step { display: flex; flex-direction: column; gap: 8px; padding: 14px 0; border-top: 1px solid var(--line); }
  .sf-step h2 { font-size: 15px; font-weight: 650; letter-spacing: -0.005em; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .sf-step.done h2 { color: var(--ink-2); }
  .sf-cites { list-style: none; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--ink-2); }
  .sf-cites li { padding-left: 12px; border-left: 1.5px solid var(--line-2); line-height: 1.45; }
  .sf-cites a { color: var(--acc-ink); font-weight: 600; text-decoration: none; } .sf-cites a:hover { text-decoration: underline; }
  .sf-headrow { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
  .sf-headrow .muted { flex: 1 1 300px; }
  .sf-donebox summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--ink-2); padding: 12px 0 4px; border-top: 1px solid var(--line); list-style: none; }
  .sf-donebox summary::-webkit-details-marker { display: none; }
  /* Sheets */
  .sx-pinned { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--ink-2); padding: 10px 12px; border-radius: 12px; background: var(--raised); }
  .sx-pinned svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 2; flex: none; }
  .sx-opts { display: flex; flex-direction: column; gap: 8px; }
  .sx-opt { display: grid; grid-template-columns: 1fr 44px; gap: 8px; align-items: center; }
  .sx-cites { list-style: none; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--ink-2); }
  .sx-cites li { padding-left: 10px; border-left: 1.5px solid var(--line-2); }
  .sx-link { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .sx-link code { font: 500 12.5px/1.3 ui-monospace, "SF Mono", Menlo, monospace; background: var(--raised); padding: 7px 10px; border-radius: 9px; overflow-wrap: anywhere; }
  @container (max-width: 720px) {
    .st-map { padding: 10px; }
    .st-view { height: 440px; }
    .sf-where, .sf-item > .sf-body, .sf-item > .sf-poll, .sf-item > .sf-vibe, .sf-item > .sf-ship, .sf-item > .sf-rec, .sf-item > .sf-replies, .sf-item > .sf-acts, .sf-item > .sf-replybox { margin-left: 0; padding-left: 0; }
    .st-tools button { width: 40px; height: 40px; }
    .ss-row { grid-template-columns: minmax(0, 1fr) auto 14px; } .ss-row .pill { grid-column: 1; justify-self: start; }
    .st-li { grid-template-columns: 44px minmax(0, 1fr); } .st-li .st-side { grid-column: 2; justify-self: start; justify-content: flex-start; } .st-li .sp-prev { width: 44px; }
    .sf-rec { flex-direction: column; align-items: flex-start; }
    .sd-pin { width: 30px; height: 30px; margin: -15px 0 0 -15px; }
  }
  @media (prefers-reduced-motion: reduce) { .sd-pin.temp { animation: none; } }
  </style>`;
  const wrap = (view, html) => `${STYLE}<div class="pg-site" data-view="${view}">${html}</div>`;
  const segLabel = (html, label) => html.replace('role="group"', `role="group" aria-label="${label}"`);

  // ---------- Builders ----------
  function summary({ d, c }) {
    const M = model(d), C = M.counts, pages = M.pages, waiting = M.steps.filter(s => !s.done);
    const withOpen = pages.filter(pg => C.byPage[pg.path].open > 0);
    const top = withOpen.slice().sort((a, b) => C.byPage[b.path].open - C.byPage[a.path].open).slice(0, 5);
    const hl = C.open
      ? `<strong>${C.open} open feedback ${plural(C.open, 'item')}</strong> on <strong>${withOpen.length} ${plural(withOpen.length, 'page')}</strong>, <strong>${waiting.length} next ${plural(waiting.length, 'step')}</strong> waiting, and <strong>${C.status.Approved} of ${pages.length} pages</strong> approved.`
      : `<strong>No open feedback</strong>, <strong>${waiting.length} next ${plural(waiting.length, 'step')}</strong> waiting, and <strong>${C.status.Approved} of ${pages.length} pages</strong> approved.`;
    return wrap('summary', [
      c.hl(hl),
      c.tiles([
        c.tile({ label: 'Pages', icon: 'map', value: pages.length, unit: plural(pages.length, 'page'), go: 'site/map' }),
        c.tile({ label: 'Approved', icon: 'check', value: C.status.Approved, unit: `of ${pages.length}` }),
        c.tile({ label: 'Open feedback', icon: 'chat', value: C.open, unit: plural(C.open, 'item'), go: 'site/feedback' }),
        c.tile({ label: 'Next steps waiting', icon: 'steps', value: waiting.length, unit: plural(waiting.length, 'step'), go: 'site/feedback?tab=next' })
      ]),
      c.row('111',
        c.card({ title: 'Pages by status', icon: 'map', go: 'site/map', link: 'Sitemap', body: c.list(['Approved', 'In progress', 'Draft'].map(s => [s, C.status[s]])) + c.muted('Draft, In progress or Approved, set on each page.') }),
        c.card({ title: 'Open feedback by page', icon: 'chat', go: 'site/feedback', link: 'Feedback', body: withOpen.length ? c.list(withOpen.map(pg => [pg.title, C.byPage[pg.path].open])) : c.empty('No open feedback.') }),
        c.card({ title: 'Next steps waiting', icon: 'steps', go: 'site/feedback?tab=next', link: 'Next steps', body: waiting.length ? c.list(waiting.map(s => [s.title, s.cites.length, `From ${s.cites.length} ${plural(s.cites.length, 'comment')}`])) : c.empty('No next steps are waiting.') })
      ),
      c.card({ title: 'Pages with the most open items', icon: 'pin', body: top.length ? `<div class="ss-rows">${top.map(pg => `<a class="ss-row" href="${pageHref(pg.path)}"><span><b>${c.esc(pg.title)}</b><small>${c.esc(pg.path)}</small></span>${c.pill(STATUS_PILL[pg.status], pg.status)}<span class="n">${C.byPage[pg.path].open} open</span>${c.icon('chevR', '')}</a>`).join('')}</div>` : c.empty('No page has open feedback.') })
    ].join(''));
  }

  function cardMeta(c, M, pg, O, numbers) {
    const n = M.counts.byPage[pg.path].open;
    return `<b class="st-t">${c.esc(pg.title)}</b><span class="st-r">${c.esc(pg.path)}</span>
      <span class="st-row">${c.pill(STATUS_PILL[pg.status], pg.status)}<span class="st-open${n ? ' has' : ''}">${c.icon('chat', '')}${n ? `${n} open` : 'None open'}</span></span>
      ${numbers ? `<span class="st-ov">${O ? c.esc(O.text(pg)) : ''}</span>` : ''}`;
  }
  function map({ d, c }) {
    const M = model(d), L = layout(M.pages), numbers = true;
    const ov = numbers && OV[ST.overlay] ? ST.overlay : 'none', O = overlay(M.pages, ov);
    const view = ST.view || 'canvas';
    const cards = M.pages.map((pg, i) => {
      const p = L.pos[pg.path], s = ovStyle(O, pg);
      return `<a class="st-card" href="${pageHref(pg.path)}" data-path="${c.esc(pg.path)}" data-parent="${c.esc(pg.parent || '')}" data-x="${p.x}" data-y="${p.y}" style="left:${p.x}px;top:${p.y}px" tabindex="${i ? -1 : 0}" draggable="false">${preview(c, pg.template, { attrs: `aria-hidden="true"${s.style ? ` style="${s.style}"` : ''}`, cls: s.cls })}<span class="st-meta">${cardMeta(c, M, pg, O, numbers)}</span></a>`;
    }).join('');
    const kids = path => M.pages.filter(x => x.parent === path);
    const li = pg => { const s = ovStyle(O, pg), ks = kids(pg.path), n = M.counts.byPage[pg.path].open; return `<li><a class="st-li" href="${pageHref(pg.path)}" data-path="${c.esc(pg.path)}">${preview(c, pg.template, { attrs: `aria-hidden="true"${s.style ? ` style="${s.style}"` : ''}`, cls: s.cls })}
      <span class="t">${c.esc(pg.title)}<small>${c.esc(pg.path)}</small></span><span class="st-side">${c.pill(STATUS_PILL[pg.status], pg.status)}<span class="st-open${n ? ' has' : ''}">${c.icon('chat', '')}${n ? `${n} open` : 'None open'}</span></span>
      ${numbers ? `<span class="st-ov">${O ? c.esc(O.text(pg)) : ''}</span>` : ''}</a>${ks.length ? `<ul>${ks.map(li).join('')}</ul>` : ''}</li>`; };
    const root = M.pages.find(x => x.parent === null);
    const ovSeg = numbers ? `<div class="sx-grp"><span class="sx-lab" id="st-ov-l">Color by</span>${segLabel(c.seg('stov', [['none', 'Status only'], ...Object.entries(OV).map(([k, o]) => [k, o.label])], ov), 'Color the pages by')}</div>` : '';
    return wrap('map', [
      `<div class="card st-map"><div class="sx-bar">${segLabel(c.seg('stview', [['canvas', 'Canvas'], ['list', 'List']], view), 'View')}${ovSeg}</div>
        <div data-pane="stview:canvas"${view === 'canvas' ? '' : ' hidden'}>
          <div class="st-view" role="region" aria-label="Sitemap canvas" aria-describedby="st-hint">
            <div class="st-world" style="width:${L.W}px;height:${L.H}px"><svg class="st-lines" width="${L.W}" height="${L.H}" viewBox="0 0 ${L.W} ${L.H}" aria-hidden="true" focusable="false">${L.paths.map(p => `<path d="${p}"/>`).join('')}</svg>${cards}</div>
            <div class="st-tools"><button type="button" data-zoom="out" aria-label="Zoom out">${c.icon('minus', '')}</button><span class="z" data-zoomv aria-hidden="true">100%</span><button type="button" data-zoom="in" aria-label="Zoom in">${c.icon('plus', '')}</button><button type="button" class="fitb" data-zoom="fit">${c.icon('fit', '')}Fit to screen</button></div>
          </div>
          <p class="muted" id="st-hint" style="margin-top:8px">Drag to move around. Zoom with the wheel, a pinch, or the buttons. With the keyboard, Down and Up move through the tree, Left and Right move along a row, and Enter opens a page.</p>
        </div>
        <div data-pane="stview:list"${view === 'list' ? '' : ' hidden'}><ul class="st-list" aria-label="Pages of the site">${li(root)}</ul></div>
        <div class="st-legwrap">${O ? O.legend : ''}</div>
      </div>`,
      c.muted(`${M.pages.length} pages, built from the site's own routes at build time. Lines follow the URL path. Open a page to see its feedback${numbers ? ' and its numbers' : ''}.`)
    ].join(''));
  }

  function detail({ d, c, query }) {
    const M = model(d), path = (query && query.path) || '/', pg = M.page(path);
    if (!pg) return wrap('detail', c.card({ body: `<div class="notbuilt"><p>There is no page at ${c.esc(path)} on the site.</p><p><a class="more" href="#/site/map">Go to the Sitemap</a></p></div>` }));
    const me = ME, list = M.threads.filter(t => t.path === pg.path);
    const open = list.filter(t => t.status !== 'done').sort((a, b) => a.at < b.at ? 1 : -1), done = list.filter(t => t.status === 'done').sort((a, b) => a.doneAt < b.doneAt ? 1 : -1);
    const pins = open.filter(t => t.pin).map(t => `<button type="button" class="sd-pin" style="left:${pct(t.pin.x)};top:${pct(t.pin.y)}" data-pin="${c.esc(t.id)}" aria-label="Pin ${M.pinNo[t.id]}: ${c.esc(KIND[t.kind].toLowerCase())} from ${c.esc(t.by)} on ${c.esc(t.pin.el)}">${M.pinNo[t.id]}</button>`).join('');
    const m = pg.metrics, num = (v, f) => v == null ? '<dd class="none">Not in the sample data</dd>' : `<dd>${f ? f(v) : c.fmt(v)}</dd>`;
    const stage = c.card({ title: 'Page preview', icon: 'pin', right: `<span>${open.filter(t => t.pin).length} ${plural(open.filter(t => t.pin).length, 'pin')}</span>`, body:
      `<div class="sx-bar">${c.btn('Add feedback', { kind: 'primary', icon: 'plus', attrs: 'data-add-fb' })}<span class="muted">Click a spot on the page to pin a comment, question, poll, vibe check or ship it.</span></div>
       <div class="sd-pinbar" hidden><span role="status">Click the spot on the preview, or Tab to a part of the page and press Enter. Escape cancels.</span><button type="button" class="btn" data-whole>About the whole page</button><button type="button" class="btn quiet" data-pincancel>Cancel</button></div>
       <div class="sd-stage" data-tpl="${c.esc(pg.template)}">${preview(c, pg.template, { attrs: `role="img" aria-label="Preview of ${c.esc(pg.title)}, drawn from its layout, with ${open.filter(t => t.pin).length} open ${plural(open.filter(t => t.pin).length, 'pin')}"` })}${pins}</div>
       <p class="muted" style="margin-top:10px">Drawn from the page's layout for the prototype. The product shows the live page here with the feedback layer on.</p>` });
    const status = c.card({ title: 'Status', icon: 'check', body:
      `<div class="sd-status">${segLabel(c.seg('pgstatus', ['Draft', 'In progress', 'Approved'], pg.status), 'Page status')}<p class="muted">Approved means the page is signed off.</p></div>` });
    const nums = c.card({ title: 'This page', icon: 'traffic', right: `<span>Last ${c.esc(d.label)}</span>`, cls: 'sd-numcard', body:
      `<dl class="sd-nums"><div><dt>Visitors</dt>${num(m.visitors)}</div><div><dt>Leads</dt>${num(m.leads)}</div><div><dt>Google clicks</dt>${num(m.clicks)}</div><div><dt>Mobile speed score</dt>${num(m.speed, v => `${v} of 100`)}</div><div><dt>AI reads</dt>${num(m.reads)}</div></dl>
       <p class="muted" style="margin-top:8px">${c.esc(d.search.lagNote)} Speed is from the last PageSpeed run, ${c.esc(d.search.speedLastRun)}.</p>` });
    const opts = { pane: 'detail', showPath: false, selectable: false, me };
    const fb = c.card({ title: 'Feedback on this page', icon: 'chat', right: `<a class="more" style="margin:0" href="#/site/feedback?tab=page&amp;path=${encodeURIComponent(pg.path)}">All feedback</a>`, body:
      `<div class="sf-list">${open.length ? open.map(t => item(c, M, t, opts)).join('') : c.empty('No open feedback on this page.')}</div>` +
      (done.length ? `<details class="sf-donebox"><summary>Done (${done.length})</summary><div class="sf-list">${done.map(t => item(c, M, t, opts)).join('')}</div></details>` : '') });
    return wrap('detail', c.row('21', `<div class="sd-col">${stage}</div>`, `<div class="sd-col">${status}${nums}</div>`) + fb).replace('class="pg-site"', `class="pg-site" data-path="${c.esc(pg.path)}"`);
  }

  function feedback({ d, c, query }) {
    const M = model(d), C = M.counts, me = ME;
    const q = query || {}, tabs = ['open', 'page', 'done', 'next'];
    const tab = tabs.includes(q.tab) && !ST.tabTouched ? q.tab : (ST.tab || 'open');
    const firstOpen = M.pages.find(pg => C.byPage[pg.path].open > 0) || M.pages[0];
    const pick = (q.path && M.page(q.path) && !ST.pickTouched ? q.path : ST.pick) || firstOpen.path;
    const open = M.threads.filter(t => t.status !== 'done').sort((a, b) => a.at < b.at ? 1 : -1);
    const done = M.threads.filter(t => t.status === 'done').sort((a, b) => a.doneAt < b.doneAt ? 1 : -1);
    const onPage = M.threads.filter(t => t.path === pick).sort((a, b) => (a.status === 'done') - (b.status === 'done') || (a.at < b.at ? 1 : -1));
    const waiting = M.steps.filter(s => !s.done), finished = M.steps.filter(s => s.done);
    const O = pane => ({ pane, showPath: pane !== 'page', selectable: pane === 'open' || pane === 'page', me });
    const listOf = (rows, pane, empty) => `<div class="sf-list">${rows.length ? rows.map(t => item(c, M, t, O(pane))).join('') : c.empty(empty)}</div>`;
    const selbar = `<div class="sf-selbar"><span data-selcount>${ST.selected.length ? `${ST.selected.length} selected` : 'Select comments to turn them into a next step.'}</span>${c.btn('Create next step', { kind: 'primary', icon: 'plus', attrs: `data-new-step${ST.selected.length ? '' : ' disabled'}` })}</div>`;
    const stepCard = s => `<article class="sf-step${s.done ? ' done' : ''}" data-step="${c.esc(s.id)}"><h2>${c.esc(s.title)}${s.done ? c.pill('good', 'Done') : ''}</h2>${s.note ? `<p class="sf-body">${c.esc(s.note)}</p>` : ''}
      <p class="muted">From ${s.cites.length} ${plural(s.cites.length, 'comment')}, created ${fmtAt(s.at)}${s.done ? `, done ${fmtAt(s.done)}` : ''}</p>
      <ul class="sf-cites">${s.cites.map(id => M.thread(id)).filter(Boolean).map(t => { const pg = M.page(t.path); return `<li><a href="${pageHref(t.path)}">${c.esc(t.by)} on ${c.esc(pg ? pg.title : t.path)}</a>: ${c.esc(t.body)}${t.status === 'done' ? ' (resolved)' : ''}</li>`; }).join('')}</ul>
      <div class="sf-acts">${s.done ? `<button type="button" class="btn quiet" data-stepopen="${c.esc(s.id)}">Reopen step</button>` : c.btn('Mark step done', { icon: 'check', attrs: `data-stepdone="${c.esc(s.id)}"` })}</div></article>`;
    const prompt = agentPrompt(M);
    const nextPane = `<div class="sf-headrow"><p class="muted">Each next step cites the comments it came from. Copy for agent gives a coding agent the open steps with a plan: triage first, then one commit per step, then verify.</p>${c.btn('Copy for agent', { kind: 'primary', icon: 'copy', attrs: `data-copy="${c.esc(prompt)}" data-copy-agent${waiting.length ? '' : ' disabled'}` })}</div>
      <div class="sf-list">${waiting.length ? waiting.map(stepCard).join('') : c.empty('No next steps are waiting.')}</div>${finished.length ? `<details class="sf-donebox"><summary>Done (${finished.length})</summary><div class="sf-list">${finished.map(stepCard).join('')}</div></details>` : ''}`;
    const picker = `<div class="sx-grp"><label class="sx-lab" for="fb-page">Page</label><select class="sf-pick" id="fb-page">${M.pages.map(pg => `<option value="${c.esc(pg.path)}"${pg.path === pick ? ' selected' : ''}>${c.esc(pg.title)} (${C.byPage[pg.path].open} open)</option>`).join('')}</select><a class="more" style="margin:0" href="${pageHref(pick)}">Open the page</a></div>`;
    return wrap('feedback', [
      `<div class="card sf-card"><div class="sx-bar">${segLabel(c.seg('fbtab', [['open', `Open (${C.open})`], ['page', 'This page'], ['done', `Done (${C.done})`], ['next', `Next steps (${waiting.length})`]], tab), 'Feedback')}</div>
        <div data-pane="fbtab:open"${tab === 'open' ? '' : ' hidden'} style="margin-top:12px">${selbar}${listOf(open, 'open', 'No open feedback. Nice.')}</div>
        <div data-pane="fbtab:page"${tab === 'page' ? '' : ' hidden'} style="margin-top:12px"><div class="sx-bar" style="margin-bottom:10px">${picker}</div>${selbar}${listOf(onPage, 'page', 'No feedback on this page yet.')}</div>
        <div data-pane="fbtab:done"${tab === 'done' ? '' : ' hidden'} style="margin-top:12px">${listOf(done, 'done', 'Nothing is done yet.')}</div>
        <div data-pane="fbtab:next"${tab === 'next' ? '' : ' hidden'} style="margin-top:12px">${nextPane}</div>
      </div>`,
      c.note('<strong>A comment is resolved only once its change is live and verified.</strong> Anyone signed in can reply, resolve or reopen.')
    ].join(''));
  }

  // ---------- Interactions ----------
  const isPhone = () => { const m = document.querySelector('#menu'); return !!m && getComputedStyle(m).display !== 'none'; };
  const reduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function bindFeedback(box, ctx) {
    const { c } = ctx, me = ME;
    const M = () => model(ctx.d);
    box.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || !box.contains(b) || b.disabled) return;
      const it = b.closest('.sf-item');
      if (b.dataset.reply) {
        const rb = it.querySelector('.sf-replybox'), show = rb.hidden; rb.hidden = !show; b.setAttribute('aria-expanded', String(show));
        if (show) rb.querySelector('textarea').focus(); return;
      }
      if (b.dataset.replycancel) { const rb = it.querySelector('.sf-replybox'); rb.hidden = true; const r = it.querySelector('[data-reply]'); r.setAttribute('aria-expanded', 'false'); r.focus(); return; }
      if (b.dataset.post) {
        const ta = it.querySelector('#' + CSS.escape(b.dataset.box)), txt = ta.value.trim(), er = it.querySelector('.sf-replybox .sf-err');
        if (!txt) { er.textContent = 'Write a reply first.'; ta.setAttribute('aria-invalid', 'true'); ta.focus(); return; }
        const id = b.dataset.post; (ST.replies[id] = ST.replies[id] || []).push({ by: me, at: nowIso(), body: txt });
        P.rerender(); const r = document.querySelector(`#content [data-fb="${CSS.escape(id)}"] [data-reply]`); if (r) r.focus({ preventScroll: true }); return;
      }
      if (b.dataset.resolve) {
        const id = b.dataset.resolve, t = M().thread(id); if (!t) return;
        P.confirm({ opener: b, title: 'Resolve this comment?', confirmLabel: 'Resolve',
          text: `<strong>A comment is resolved only once its change is live and verified.</strong> Resolve it now only if the change for "${c.esc(t.body.slice(0, 90))}${t.body.length > 90 ? '...' : ''}" is on the live site and you have checked it there. It moves to Done and can be reopened.`,
          onConfirm: () => { ST.status[id] = { status: 'done', doneAt: nowIso(), doneBy: me }; ST.selected = ST.selected.filter(x => x !== id); } });
        return;
      }
      if (b.dataset.reopen) { const id = b.dataset.reopen; ST.status[id] = { status: 'open', doneAt: null, doneBy: null }; P.rerender(); const r = document.querySelector(`#content [data-fb="${CSS.escape(id)}"] [data-reply]`); if (r) r.focus({ preventScroll: true }); return; }
      if (b.dataset.vote) {
        const id = b.dataset.vote, t = M().thread(id); if (!t) return;
        const v = t.kind === 'poll' || t.kind === 'vibe' ? +b.dataset.v : b.dataset.v;
        ST.votes[id] = { ...(ST.votes[id] || {}), [me]: v }; P.rerender(); return;
      }
      if (b.hasAttribute('data-new-step')) return newStep(ctx, b);
      if (b.dataset.stepdone) { ST.stepDone[b.dataset.stepdone] = nowIso(); P.rerender(); return; }
      if (b.dataset.stepopen) { ST.stepDone[b.dataset.stepopen] = null; P.rerender(); return; }
    });
    box.addEventListener('change', e => {
      const ch = e.target.closest('[data-sel]');
      if (ch) {
        const id = ch.dataset.sel; ST.selected = ch.checked ? [...new Set(ST.selected.concat(id))] : ST.selected.filter(x => x !== id);
        box.querySelectorAll(`[data-sel="${CSS.escape(id)}"]`).forEach(x => { x.checked = ch.checked; });
        box.querySelectorAll('[data-selcount]').forEach(s => { s.textContent = ST.selected.length ? `${ST.selected.length} selected` : 'Select comments to turn them into a next step.'; });
        box.querySelectorAll('[data-new-step]').forEach(x => { x.disabled = !ST.selected.length; });
        return;
      }
      if (e.target.id === 'fb-page') { ST.pick = e.target.value; ST.pickTouched = true; P.rerender(); }
    });
    box.addEventListener('input', e => { if (e.target.matches('.sf-replybox textarea')) { e.target.removeAttribute('aria-invalid'); const er = e.target.closest('.sf-replybox').querySelector('.sf-err'); if (er) er.textContent = ''; } });
    box.addEventListener('segchange', e => { if (e.detail.name === 'fbtab') { ST.tab = e.detail.value; ST.tabTouched = true; } });
  }

  function newStep(ctx, opener) {
    const { c } = ctx, M = model(ctx.d), picked = ST.selected.map(id => M.thread(id)).filter(t => t && t.status !== 'done');
    const s = P.sheet({ opener, title: 'Create a next step', saveLabel: 'Create next step', onSave: ({ err }) => {
      const ti = s.body.querySelector('#ns-title'), title = ti.value.trim(), note = s.body.querySelector('#ns-note').value.trim();
      if (!picked.length) { err('Select at least one open comment first.'); return false; }
      if (!title) { err('Name the step, for example "Fix the spec label typos".', ti); return false; }
      ST.steps.push({ id: 's' + (++ST.sn), title, note, cites: picked.map(t => t.id), at: nowIso(), done: null });
      ST.selected = []; ST.tab = 'next'; ST.tabTouched = true;
      return true;
    } });
    s.host.querySelector('.fx').classList.add('fx-small', 'sx');
    s.body.innerHTML = `<div class="fx-sec"><label class="fl" for="ns-title">Step</label><input id="ns-title" type="text" maxlength="90" placeholder="What should change"></div>
      <div class="fx-sec"><label class="fl" for="ns-note">Note for the agent (optional)</label><textarea id="ns-note" rows="2" placeholder="Anything that helps, like which version to keep"></textarea></div>
      <div class="fx-sec"><h3>It cites ${picked.length} ${plural(picked.length, 'comment')}</h3><ul class="sx-cites">${picked.map(t => `<li><b>${c.esc(t.by)}</b> on ${c.esc(t.path)}: ${c.esc(t.body)}</li>`).join('')}</ul></div>`;
  }

  function addFeedback(ctx, opener, path, pin, onClose) {
    const { c } = ctx, me = ME;
    const f = { kind: 'comment', text: '', opts: ['', ''] };
    const LAB = { comment: 'Comment', question: 'Question', poll: 'Poll question', vibe: 'What should people rate from 1 to 7?', ship: 'What is ready to ship?' };
    const s = P.sheet({ opener, title: 'Add feedback', saveLabel: 'Post', onSave: ({ err }) => {
      read();
      const ta = s.body.querySelector('#af-text');
      if (!f.text) { err(f.kind === 'poll' ? 'Write the poll question.' : 'Write the feedback first.', ta); return false; }
      let options = null;
      if (f.kind === 'poll') {
        options = f.opts.map(x => x.trim()).filter(Boolean);
        if (options.length < 2) { err('A poll needs 2 to 4 options. Fill in at least two.', s.body.querySelector('#af-o0')); return false; }
        if (new Set(options.map(x => x.toLowerCase())).size !== options.length) { err('Each option needs different words.', s.body.querySelector('#af-o0')); return false; }
      }
      ST.added.push({ id: 'u' + (++ST.n), path, kind: f.kind, by: me, at: nowIso(), body: f.text, pin, status: 'open', doneAt: null, doneBy: null, replies: [], options, votes: [], recording: null });
      return true;
    } });
    s.host.querySelector('.fx').classList.add('sx');
    const read = () => { const t = s.body.querySelector('#af-text'); if (t) f.text = t.value.trim(); s.body.querySelectorAll('[data-opt]').forEach(x => { f.opts[+x.dataset.opt] = x.value; }); };
    const extra = () => f.kind !== 'poll' ? '' : `<div class="fx-sec"><label class="fl" id="af-ol">Options, 2 to 4</label><div class="sx-opts">${f.opts.map((o, i) => `<div class="sx-opt"><input type="text" id="af-o${i}" data-opt="${i}" value="${c.esc(o)}" aria-labelledby="af-ol" aria-label="Option ${i + 1}" maxlength="60" placeholder="Option ${i + 1}"><button type="button" class="mini" data-rmopt="${i}" aria-label="Remove option ${i + 1}"${f.opts.length <= 2 ? ' disabled' : ''}>${c.icon('minus', '')}</button></div>`).join('')}</div>
      ${f.opts.length < 4 ? `<div style="margin-top:8px">${c.btn('Add option', { kind: 'quiet', icon: 'plus', attrs: 'data-addopt' })}</div>` : ''}</div>`;
    const draw = () => {
      s.body.innerHTML = `<div class="sx-pinned">${c.icon('pin', '')}<span>${pin ? `Pinned to <b>${c.esc(pin.el)}</b> on ${c.esc(path)}` : `About the whole page, ${c.esc(path)}`}. Posting as ${c.esc(me)}.</span></div>
        <div class="fx-sec"><label class="fl" id="af-kl">Kind</label>${segLabel(c.seg('afkind', [['comment', 'Comment'], ['question', 'Question'], ['poll', 'Poll'], ['vibe', 'Vibe check'], ['ship', 'Ship it']], f.kind), 'Kind')}</div>
        <div class="fx-sec"><label class="fl" for="af-text" id="af-tl">${LAB[f.kind]}</label><textarea id="af-text" rows="3" maxlength="600">${c.esc(f.text)}</textarea></div>
        <div id="af-extra">${extra()}</div>
        <p class="muted">Walkthrough recordings are made on the live site with the feedback layer, and show up here as a list item.</p>`;
      P.hydrate(s.body);
    };
    s.body.addEventListener('segchange', e => { e.stopPropagation(); if (e.detail.name !== 'afkind') return; read(); f.kind = e.detail.value; s.body.querySelector('#af-tl').textContent = LAB[f.kind]; P.redraw(s.body.querySelector('#af-extra'), extra()); });
    s.body.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-addopt')) { read(); f.opts.push(''); P.redraw(s.body.querySelector('#af-extra'), extra()); const n = s.body.querySelector(`#af-o${f.opts.length - 1}`); if (n) n.focus(); }
      if (b.dataset.rmopt != null && !b.disabled) { read(); f.opts.splice(+b.dataset.rmopt, 1); P.redraw(s.body.querySelector('#af-extra'), extra()); const n = s.body.querySelector('#af-o0'); if (n) n.focus(); }
    });
    draw();
    // When the sheet goes away (saved or not), let the page drop its temporary pin.
    const mo = new MutationObserver(() => { if (!document.contains(s.host) || s.host.classList.contains('fx-closing')) { mo.disconnect(); onClose && onClose(); } });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }

  function bindDetail(box, ctx) {
    const stage = box.querySelector('.sd-stage'); if (!stage) return;
    const path = box.dataset.path, tpl = stage.dataset.tpl, prev = stage.querySelector('.sp-prev');
    const add = box.querySelector('[data-add-fb]'), bar = box.querySelector('.sd-pinbar');
    const named = () => [...prev.querySelectorAll('[data-el]')];
    let pinning = false;
    const start = () => {
      pinning = true; stage.classList.add('pinning'); bar.hidden = false; add.setAttribute('aria-pressed', 'true');
      prev.setAttribute('role', 'group'); prev.setAttribute('aria-label', 'Pick the part of the page the feedback is about');
      named().forEach(el => { el.tabIndex = 0; el.setAttribute('role', 'button'); el.setAttribute('aria-label', 'Pin to ' + el.dataset.el); });
      document.addEventListener('keydown', onKey, true);
      const f = named()[0]; if (f) f.focus({ preventScroll: true });
    };
    const stop = () => {
      pinning = false; stage.classList.remove('pinning'); bar.hidden = true; add.removeAttribute('aria-pressed');
      prev.setAttribute('role', 'img'); prev.removeAttribute('aria-label');
      named().forEach(el => { el.removeAttribute('tabindex'); el.removeAttribute('role'); el.removeAttribute('aria-label'); });
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = e => {
      if (!pinning || document.querySelector('.fx-host:not(.fx-closing)')) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(); add.focus(); }
      else if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.sd-stage [data-el]')) { e.preventDefault(); const el = e.target; drop(el.offsetLeft / prev.clientWidth * 100 + el.offsetWidth / prev.clientWidth * 50, el.offsetTop / prev.clientHeight * 100 + el.offsetHeight / prev.clientHeight * 50, el.dataset.el); }
    };
    const drop = (x, y, name) => {
      x = Math.round(Math.min(100, Math.max(0, x)) * 10) / 10; y = Math.round(Math.min(100, Math.max(0, y)) * 10) / 10;
      stop();
      const tmp = document.createElement('span'); tmp.className = 'sd-pin temp'; tmp.setAttribute('aria-hidden', 'true'); tmp.textContent = '+'; tmp.style.left = x + '%'; tmp.style.top = y + '%'; stage.appendChild(tmp);
      addFeedback(ctx, add, path, { x, y, el: name || elAt(tpl, x, y) }, () => tmp.remove());
    };
    add.addEventListener('click', () => { if (pinning) { stop(); return; } start(); });
    bar.querySelector('[data-pincancel]').addEventListener('click', () => { stop(); add.focus(); });
    bar.querySelector('[data-whole]').addEventListener('click', () => { stop(); addFeedback(ctx, add, path, null); });
    // Pin mode swallows clicks at capture, so pins and links under the cursor never act while picking.
    stage.addEventListener('click', e => {
      if (!pinning) return;
      e.preventDefault(); e.stopPropagation();
      const r = prev.getBoundingClientRect(), el = e.target.closest('[data-el]');
      if (e.detail === 0 && el) return drop(el.offsetLeft / prev.clientWidth * 100 + el.offsetWidth / prev.clientWidth * 50, el.offsetTop / prev.clientHeight * 100 + el.offsetHeight / prev.clientHeight * 50, el.dataset.el);
      const x = (e.clientX - r.left) / r.width * 100, y = (e.clientY - r.top) / r.height * 100;
      if (x < 0 || y < 0 || x > 100 || y > 100) return;
      drop(x, y, null);
    }, true);
    // A pin opens its item in the list below.
    box.querySelectorAll('[data-pin]').forEach(p => p.addEventListener('click', () => {
      const it = box.querySelector('#fb-' + CSS.escape(p.dataset.pin)); if (!it) return;
      it.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' }); it.focus({ preventScroll: true });
      it.classList.add('flash'); setTimeout(() => it.classList.remove('flash'), 1400);
    }));
    box.addEventListener('segchange', e => { if (e.detail.name === 'pgstatus') { ST.pageStatus[path] = e.detail.value; P.rerender(); } });
  }

  function bindMap(box, ctx) {
    const view = box.querySelector('.st-view'), world = box.querySelector('.st-world'); if (!view || !world) return;
    const zv = box.querySelector('[data-zoomv]'), W = parseFloat(world.style.width), H = parseFloat(world.style.height);
    const KMIN = 0.25, KMAX = 2;
    let cam = ST.cam ? { ...ST.cam } : null;
    const apply = () => { world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`; zv.textContent = Math.round(cam.k * 100) + '%'; ST.cam = { ...cam }; };
    const fit = () => {
      const r = view.getBoundingClientRect(); if (!r.width || !r.height) return false;
      const padX = 28, padY = 28, k = Math.min(Math.max(Math.min((r.width - padX * 2) / W, (r.height - padY * 2 - 30) / H), KMIN), 1);
      cam = { k, x: (r.width - W * k) / 2, y: Math.max(padY, (r.height - 30 - H * k) / 2) }; apply(); return true;
    };
    const zoomAt = (px, py, f) => { const k = Math.min(KMAX, Math.max(KMIN, cam.k * f)); const wx = (px - cam.x) / cam.k, wy = (py - cam.y) / cam.k; cam = { k, x: px - wx * k, y: py - wy * k }; apply(); ST.moved = true; };
    const center = () => { const r = view.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
    if (cam) apply(); else if (!fit()) cam = { k: 1, x: 0, y: 0 };
    new ResizeObserver(() => { if (!document.contains(view)) return; if (!ST.moved || !ST.cam) fit(); }).observe(view);
    box.querySelector('[data-zoom="in"]').addEventListener('click', () => zoomAt(...center(), 1.25));
    box.querySelector('[data-zoom="out"]').addEventListener('click', () => zoomAt(...center(), 0.8));
    box.querySelector('[data-zoom="fit"]').addEventListener('click', () => { ST.moved = false; fit(); });
    view.addEventListener('wheel', e => {
      e.preventDefault();
      const r = view.getBoundingClientRect(), f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      zoomAt(e.clientX - r.left, e.clientY - r.top, f);
    }, { passive: false });
    // Drag to pan (one pointer), pinch to zoom (two pointers). A drag never opens the card under it.
    const pts = new Map(); let drag = null, moved = false, pinch = null;
    view.addEventListener('pointerdown', e => {
      if (e.target.closest('.st-tools') || (e.pointerType === 'mouse' && e.button !== 0)) return;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 1) { drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, id: e.pointerId }; moved = false; }
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), k: cam.k }; drag = null; moved = true; }
    });
    view.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pinch && pts.size === 2) {
        const [a, b] = [...pts.values()], r = view.getBoundingClientRect(), dd = Math.hypot(a[0] - b[0], a[1] - b[1]);
        zoomAt((a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top, (pinch.k * dd / pinch.d) / cam.k); return;
      }
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) { moved = true; view.classList.add('grabbing'); try { view.setPointerCapture(e.pointerId); } catch (x) { /* already gone */ } }
      cam = { ...cam, x: drag.cx + dx, y: drag.cy + dy }; apply(); ST.moved = true;
    });
    const end = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) { drag = null; view.classList.remove('grabbing'); setTimeout(() => { moved = false; }, 0); } };
    view.addEventListener('pointerup', end); view.addEventListener('pointercancel', end);
    view.addEventListener('click', e => { if (moved) { e.preventDefault(); e.stopPropagation(); } }, true);
    view.addEventListener('dragstart', e => e.preventDefault());
    // Keyboard: one tab stop; arrows move to the nearest card that way, Enter opens it, + and - zoom, 0 fits.
    const cards = [...world.querySelectorAll('.st-card')];
    const reveal = el => {
      const r = view.getBoundingClientRect(), x = +el.dataset.x * cam.k + cam.x, y = +el.dataset.y * cam.k + cam.y, w = el.offsetWidth * cam.k, h = el.offsetHeight * cam.k, m = 24;
      let dx = 0, dy = 0;
      if (x < m) dx = m - x; else if (x + w > r.width - m) dx = r.width - m - x - w;
      if (y < m) dy = m - y; else if (y + h > r.height - 54) dy = r.height - 54 - y - h;
      if (dx || dy) { cam = { ...cam, x: cam.x + dx, y: cam.y + dy }; apply(); }
      view.scrollTop = 0; view.scrollLeft = 0;
    };
    const rove = el => { cards.forEach(x => { x.tabIndex = x === el ? 0 : -1; }); ST.focus = el.dataset.path; };
    if (ST.focus) { const f = cards.find(x => x.dataset.path === ST.focus); if (f) rove(f); }
    world.addEventListener('focusin', e => { const el = e.target.closest('.st-card'); if (el) { rove(el); reveal(el); } });
    world.addEventListener('keydown', e => {
      const el = e.target.closest('.st-card'); if (!el) return;
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAt(...center(), 1.25); reveal(el); return; }
      if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomAt(...center(), 0.8); reveal(el); return; }
      if (e.key === '0') { e.preventDefault(); ST.moved = false; fit(); return; }
      const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key]; if (!dir) return;
      e.preventDefault();
      // By the tree: Down opens the first child, Up goes to the parent, Left and Right move along the same row.
      const x0 = +el.dataset.x, y0 = +el.dataset.y;
      let next = null;
      if (dir[1] > 0) next = cards.filter(x => x.dataset.parent === el.dataset.path).sort((a, b) => a.dataset.x - b.dataset.x)[0];
      else if (dir[1] < 0) next = cards.find(x => x.dataset.path === el.dataset.parent);
      else next = cards.filter(x => +x.dataset.y === y0 && (+x.dataset.x - x0) * dir[0] > 0).sort((a, b) => Math.abs(a.dataset.x - x0) - Math.abs(b.dataset.x - x0))[0];
      if (next) { rove(next); next.focus({ preventScroll: true }); }
    });
    // Overlay, and the Canvas or List view (the list is the default at phone width).
    const paint = key => {
      const M = model(ctx.d), O = overlay(M.pages, key);
      box.querySelectorAll('[data-path]').forEach(a => {
        const pg = M.page(a.dataset.path); if (!pg) return;
        const s = ovStyle(O, pg), pv = a.querySelector('.sp-prev');
        pv.classList.remove('tint', 'nd'); if (s.cls) pv.classList.add(s.cls); pv.style.cssText = s.style;
        const t = a.querySelector('.st-ov'); if (t) t.textContent = O ? O.text(pg) : '';
      });
      const lw = box.querySelector('.st-legwrap'); if (lw) lw.innerHTML = O ? O.legend : '';
    };
    let auto = false;
    const pickView = () => { if (ST.view) return; const want = isPhone() ? 'list' : 'canvas', b = box.querySelector(`[data-seg="stview"] button[data-val="${want}"]`); if (b && !b.classList.contains('on')) { auto = true; b.click(); auto = false; } };
    box.addEventListener('segchange', e => {
      if (e.detail.name === 'stov') { ST.overlay = e.detail.value; paint(e.detail.value); }
      if (e.detail.name === 'stview') { if (!auto) ST.view = e.detail.value; if (e.detail.value === 'canvas' && (!ST.moved || !ST.cam)) requestAnimationFrame(fit); }
    });
    pickView();
    const fr = document.querySelector('#frame');
    if (fr) { const ro = new ResizeObserver(() => { if (!document.contains(box)) { ro.disconnect(); return; } pickView(); }); ro.observe(fr); }
  }

  P.register('site', {
    summary,
    pages: { map, feedback, page: detail },
    title({ page, query, d }) { if (page !== 'page') return null; const pg = d.site.pages.find(x => x.path === ((query && query.path) || '/')); return pg ? pg.title : 'Page not found'; },
    badges({ d }) { return { feedback: model(d).counts.open }; },
    hydrate(root, ctx) {
      const box = root.querySelector('.pg-site'); if (!box) return;
      const v = box.dataset.view;
      if (v === 'map') bindMap(box, ctx);
      if (v === 'detail') { bindDetail(box, ctx); bindFeedback(box, ctx); }
      if (v === 'feedback') bindFeedback(box, ctx);
    },
    // For tests: the merged model and the agent prompt.
    _model: model, _prompt: d => agentPrompt(model(d))
  });
})();
