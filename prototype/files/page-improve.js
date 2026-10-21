/* Improve: ideas, tests, heatmaps, recordings. All figures are SAMPLE and come from ctx.d.improve.
   Local helpers live in the IIFE below. Styles are scoped under .pg-improve (page) and .pgi-modal (recording player). */
(function () {
  const SPRING = 'cubic-bezier(.32,.72,0,1)';
  const CAT_ICON = { Search: 'search', AI: 'ai', Speed: 'bolt', Conversion: 'leads' };
  const IMPACT = { High: ['acc', 'High impact'], Medium: ['warn', 'Medium impact'], Low: ['neutral', 'Low impact'] };
  const IMPACT_RANK = { High: 3, Medium: 2, Low: 1 };
  const CHEV_DOWN = '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';
  const PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg>';
  const PAUSE = '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>';

  // Elements named in the heatmap data, mapped to a spot in the wireframe.
  const ANCHOR = {
    'Rentals (nav)': 'nav-rentals', 'Displays (nav)': 'nav-displays', 'Get a quote (hero)': 'cta', 'Get a quote': 'cta',
    'Phone number (header)': 'phone', 'Gallery image 1': 'g1', 'Specs tab': 'tab-specs',
    'Name field': 'f-name', 'Phone number': 'c-phone', 'Email link': 'c-email'
  };

  const leadsOf = idea => { const m = /(\d+)\s+(?:more\s+)?leads?\b/i.exec(idea.effect || ''); return m ? +m[1] : 0; };
  const ranked = ideas => ideas.slice().sort((a, b) => leadsOf(b) - leadsOf(a) || (IMPACT_RANK[b.impact] || 0) - (IMPACT_RANK[a.impact] || 0));
  const lowerFirst = s => /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
  const pageName = p => p === '/' ? 'Home' : p;
  const secs = len => { const m = /(\d+)m\s*(\d+)s/.exec(len || ''); return m ? +m[1] * 60 + +m[2] : 0; };
  const clock = s => Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');
  const plural = (n, one, many) => n === 1 ? one : (many || one + 's');

  const catPill = (c, cat) => `<span class="pill neutral pgi-cat">${c.icon(CAT_ICON[cat] || 'idea', '')}${c.esc(cat)}</span>`;
  const impactPill = (c, imp) => { const k = IMPACT[imp] || ['neutral', imp + ' impact']; return c.pill(k[0], k[1]); };
  const copyBtn = (c, idea, small) => c.btn('Copy prompt', { kind: 'primary', team: true, icon: 'copy', attrs: `data-copy="${c.esc(idea.prompt)}"${small ? ' style="align-self:flex-start"' : ''}` });

  // Tests
  const isReady = t => t.status === 'Running' && t.chance >= 95 && t.days >= 7 && (t.planned == null || (t.a.visitors + t.b.visitors) >= t.planned);
  function verdictOf(t) {
    const v = t.verdict || '';
    if (isReady(t)) return ['good', 'Ready to call'];
    let m = /^([AB]) won/.exec(v); if (m) return ['good', m[1] + ' won'];
    m = /^Leaning ([AB])/.exec(v); if (m) return ['acc', 'Leaning ' + m[1]];
    if (/^Too close/.test(v)) return ['neutral', 'Too close to call'];
    return ['neutral', t.status];
  }
  const stripTag = s => String(s).replace(/^[AB]:\s*/, '');

  function testCard(c, t, domain) {
    const running = t.status === 'Running', ready = isReady(t), vd = verdictOf(t);
    const sd = s => s || { label: '', visitors: 0, rate: 0 }; t = { ...t, a: sd(t.a), b: sd(t.b) };
    const mx = Math.max(t.a.rate, t.b.rate, 0.1);
    const abRow = (key, side) => `<div class="pgi-abr ${key}"><span class="pgi-tag">${key.toUpperCase()}</span><span class="nm" title="${c.esc(stripTag(side.label))}">${c.esc(stripTag(side.label))}</span><span class="vis">${c.fmt(side.visitors)} visitors</span><b>${side.rate}%</b><div class="bar"><i style="transform:scaleX(${(side.rate / mx).toFixed(3)})"></i></div></div>`;
    const total = t.a.visitors + t.b.visitors;
    const checks = running ? `<div class="pgi-checks">
        <span class="${t.chance >= 95 ? 'ok' : ''}">${t.chance >= 95 ? c.icon('check', '') : '<i class="pgi-open"></i>'}95% chance (${t.chance}% now)</span>
        <span class="${t.days >= 7 ? 'ok' : ''}">${t.days >= 7 ? c.icon('check', '') : '<i class="pgi-open"></i>'}7 days (${t.days} so far)</span>
        ${t.planned != null ? `<span class="${total >= t.planned ? 'ok' : ''}">${total >= t.planned ? c.icon('check', '') : '<i class="pgi-open"></i>'}${c.fmt(total)} of ${c.fmt(t.planned)} planned visitors</span>` : ''}
      </div>` : '';
    const won = !running && /^B won/.test(t.verdict || '');
    const actions = running ? `<div class="pgi-actions" data-role="team">${ready ? c.btn('Pick winner', { kind: 'primary', team: true, icon: 'check', attrs: `data-pick="${c.esc(t.id)}"` }) : ''}${c.btn('Stop test', { team: true, attrs: `data-stop="${c.esc(t.id)}"` })}</div>`
      : won ? `<div class="pgi-actions">${c.btn('Copy prompt to make B the page', { kind: 'primary', team: true, icon: 'copy', attrs: `data-copy="${c.esc(pickPrompt(domain, t))}"` })}</div>` : '';
    return `<article class="card pgi-test">
      <div class="pgi-thead"><div><h3>${c.esc(t.name)}</h3><p class="muted">On ${c.esc(t.page)} &middot; ${running ? (t.days === 0 ? 'Started today' : `${t.days} ${plural(t.days, 'day')} running`) : (t.days === 0 ? 'Ran less than a day' : `Ran ${t.days} ${plural(t.days, 'day')}`)}</p></div>${c.pill(vd[0], vd[1])}</div>
      <div class="pgi-ab">${abRow('a', t.a)}${abRow('b', t.b)}</div>
      <div class="pgi-chance"><div class="pgi-crow"><span>Chance B beats A</span><b>${t.chance}%</b></div>
        <div class="pgi-track${t.chance >= 95 ? ' ready' : ''}"><i style="width:${Math.min(t.chance, 100)}%"></i><em style="left:95%"></em></div>
        <div class="pgi-tick">Ready at 95%</div></div>
      <p class="pgi-verdict">${c.esc(t.verdict)}</p>
      ${checks}${actions}
    </article>`;
  }

  // New tests. Variants are built in the site's code; the dashboard registers the test, plans its size and splits traffic.
  const TESTS = Proto.testStore = Proto.testStore || { added: [], over: {} };
  // Ideas marked done or dismissed, kept for the session so a re-render and the menu badge agree with the page.
  const IDEAS = Proto.ideaStore = Proto.ideaStore || { gone: {} };
  const waitingIdeas = d => d.improve.ideas.filter(i => !IDEAS.gone[i.id]);
  Proto.ideasWaiting = d => waitingIdeas(d).length;
  const setBadge = d => { const b = document.querySelector('[data-badge="improve/ideas"]'); if (!b) return; const n = waitingIdeas(d).length; b.hidden = !n; b.textContent = n ? n.toLocaleString('en-US') : ''; };
  const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'test';
  const GOALS = [['lead', 'Any lead'], ['form', 'Form submit'], ['call', 'Phone click'], ['contact', 'Reaches /contact']];
  const WHO = [['all', 'Everyone', 1], ['phone', 'Phones only', 0.64], ['desktop', 'Desktop only', 0.33], ['paid', 'Paid Search only', 0.26], ['organic', 'Organic Search only', 0.5]];
  const lab = (list, k) => (list.find(x => x[0] === k) || [])[1] || k;
  const trimEnd = s => String(s || '').trim().replace(/[.\s]+$/, '');
  const routeOf = page => `/_variants/${slug(page === '/' ? 'home' : page)}-b`;
  // Tests are keyed by id. Seed tests get a stable id from their name; added tests carry their own unique id.
  const seedId = t => t.id || 'seed-' + slug(t.name);
  const allTests = d => TESTS.added.concat(d.improve.tests.map(t => ({ ...t, id: seedId(t) }))).map(t => TESTS.over[t.id] ? { ...t, ...TESTS.over[t.id] } : t);
  const uniqueId = (name, d) => { const used = new Set(allTests(d).map(t => t.id)); const base = slug(name); let id = base, n = 2; while (used.has(id)) id = base + '-' + n++; return id; };
  const buildPrompt = (domain, t) => `On ${domain}, build version B of ${t.page} for an A/B test called "${t.name}" (test id ${t.id}). Goal: ${lab(GOALS, t.goal)}. Who is in the test: ${lab(WHO, t.who)}. Split: ${t.split}% of those visitors see B and ${100 - t.split}% see A. Smallest change worth finding: ${t.lift}% better. Change only this: ${t.change.toLowerCase()}, ${trimEnd(t.desc) || 'as described by the team'}. Create it at the route ${t.route} as a copy of the current page with that one change, keep everything else identical, and add this entry to analytics/tests.config.ts so the routing middleware can split visitors: { id: "${t.id}", page: "${t.page}", variant: "${t.route}", goal: "${t.goal}", audience: "${t.who}", split: ${t.split}, minLift: ${t.lift} }. Do not change the original page.`;
  const pickPrompt = (domain, t) => `On ${domain}, make version B the real page for ${t.page}. The A/B test "${t.name}" (test id ${t.id}) found that B won. Replace the original ${t.page} page with the B version${t.route ? ` from ${t.route}` : ' (the variant route under /_variants/ for this test)'}, keeping the same URL, then delete the variant route and remove the entry with id "${t.id}" from analytics/tests.config.ts so visitors stop being split. Change nothing else.`;
  function waitCard(c, t) {
    return `<article class="card pgi-test"><div class="pgi-thead"><div><h3>${c.esc(t.name)}</h3><p class="muted">On ${c.esc(t.page)} &middot; B at ${c.esc(t.route)}</p></div>${c.pill('neutral', 'Waiting for version B')}</div>
      <p class="pgi-verdict">It starts on its own once version B is live. Planned: about ${c.fmt(t.planned)} visitors over ${t.days_est} days.</p>
      <div class="pgi-actions">${c.btn('Copy build prompt', { kind: 'primary', team: true, icon: 'copy', attrs: `data-copy="${c.esc(t.prompt)}"` })}${c.btn('Remove', { team: true, attrs: `data-rm-test="${c.esc(t.id)}"` })}</div></article>`;
  }
  function newTest(ctx, opener) {
    const { d, c } = ctx, domain = d.settings.site.domain;
    const pages = d.traffic.pages;
    const t = { name: '', page: '/', change: 'Headline', desc: '', goal: 'lead', split: 50, who: 'all', lift: 20, start: 'live' };
    const plan = () => {
      const row = pages.find(r => r[0] === t.page) || pages[0];
      const daily = row[2] / d.p, leadRate = row[5] / (row[2] || 1);
      const base = { lead: leadRate, form: leadRate * 0.64, call: leadRate * 0.26, contact: 0.2 }[t.goal] || 0.02;
      const p = Math.min(Math.max(base, 0.005), 0.5), delta = p * t.lift / 100;
      const perVersion = Math.ceil(16 * p * (1 - p) / (delta * delta)); // about 80% power at the 95% bar
      const elig = WHO.find(w => w[0] === t.who)[2], minShare = Math.min(t.split, 100 - t.split) / 100;
      const days = Math.max(7, Math.ceil(perVersion / Math.max(daily * elig * minShare, 0.01)));
      return { p, daily, perVersion, days };
    };
    const recNow = () => ({ id: slug(t.name || 'new test'), name: t.name || 'New test', page: t.page, route: routeOf(t.page), change: t.change, desc: t.desc, goal: t.goal, who: t.who, split: t.split, lift: t.lift });
    let body, saved = false;
    const sheet = Proto.sheet({ opener, title: 'New test', saveLabel: 'Save test', onSave: ({ err }) => {
      if (saved) return true;
      read();
      if (!t.name) { err('Give the test a name.'); body.querySelector('#nt-name').focus(); return false; }
      const taken = allTests(d).find(x => (x.status === 'Running' || x.status === 'Waiting') && x.name.trim().toLowerCase() === t.name.toLowerCase());
      if (taken) { err(`A ${taken.status.toLowerCase()} test is already called "${taken.name}". Choose a different name.`); body.querySelector('#nt-name').focus(); return false; }
      if (!t.desc) { err('Describe what version B changes, so the build prompt is complete.'); body.querySelector('#nt-desc').focus(); return false; }
      const pl = plan(), rec = { ...recNow(), id: uniqueId(t.name, d), name: t.name, desc: trimEnd(t.desc), planned: pl.perVersion * 2, days_est: pl.days };
      rec.prompt = buildPrompt(domain, rec);
      if (t.start === 'now') Object.assign(rec, { status: 'Running', days: 0, chance: 50, verdict: 'Just started. Too early to call.', a: { label: 'A: Current page', visitors: 0, rate: 0 }, b: { label: 'B: ' + rec.desc, visitors: 0, rate: 0 } });
      else rec.status = 'Waiting';
      TESTS.added.unshift(rec); saved = true;
      return true;
    } });
    body = sheet.body;
    const read = () => {
      const v = id => body.querySelector(id);
      t.name = v('#nt-name').value.trim(); t.page = v('#nt-page').value; t.desc = v('#nt-desc').value.trim(); t.goal = v('#nt-goal').value; t.who = v('#nt-who').value; t.split = +v('#nt-split').value;
    };
    const planHtml = () => {
      const pl = plan(), long = pl.days > 60;
      return `<div class="lab"><span>Plan</span><span class="r">From the last ${d.label}, sample data</span></div>
        <div class="nt-plan"><div><b>${(pl.p * 100).toFixed(1)}%</b><span>reach the goal on ${c.esc(t.page)} today</span></div><div><b>${c.fmt(pl.perVersion)}</b><span>visitors needed per version</span></div><div><b>${pl.days > 365 ? 'Over a year' : pl.days > 60 ? `${Math.round(pl.days / 30)} months` : pl.days}</b><span>${pl.days > 60 ? 'to finish, about' : 'days, about'}</span></div></div>
        ${long ? `<p class="nt-warn">At ${c.fmt(Math.round(pl.daily))} visitors a day, this page can't show a ${t.lift}% change in under two months. A bolder change, an earlier goal like reaching /contact, or a busier page all shorten it.</p>` : ''}
        <p class="muted" style="margin-top:10px">Ready to call at a 95% chance, the planned visitors, and at least 7 days.</p>`;
    };
    // The form is built once. Typing, picking and dragging only refresh the parts that depend on them, so text and focus stay put.
    body.innerHTML = `
      <div class="fx-sec grid2"><div><label class="fl" for="nt-name">Name</label><input id="nt-name" data-k="name" type="text" value="" placeholder="For example, Homepage headline" maxlength="60"></div>
        <div><label class="fl" for="nt-page">Page to test</label><select id="nt-page" data-k="page">${pages.map(r => `<option>${c.esc(r[0])}</option>`).join('')}</select></div></div>
      <div class="fx-sec"><label class="fl" id="nt-change-l">What changes in version B</label>${c.seg('ntchange', ['Headline', 'Button', 'Image', 'Layout', 'Offer', 'Other'], t.change)}
        <label class="fl" for="nt-desc" style="margin-top:12px">Describe version B</label><textarea id="nt-desc" data-k="desc" rows="2" placeholder="For example, headline reads: Ohio's LED wall rental team"></textarea>
        <p class="muted" style="margin-top:6px">Version B is built in the site's code at <code id="nt-route"></code>. Copy the prompt below into your coding agent to build it.</p>
        <div style="margin-top:8px">${c.btn('Copy build prompt', { icon: 'copy', attrs: 'data-copy="" id="nt-copy"' })}</div></div>
      <div class="fx-sec grid2"><div><label class="fl" for="nt-goal">Goal</label><select id="nt-goal" data-k="goal">${GOALS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
        <div><label class="fl" for="nt-who">Who is in the test</label><select id="nt-who" data-k="who">${WHO.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div></div>
      <div class="fx-sec"><label class="fl" for="nt-split">Traffic split</label><div class="nt-split"><span id="nt-a"></span><input id="nt-split" data-k="split" type="range" min="10" max="90" step="5" value="${t.split}"><span id="nt-b"></span></div>
        <p class="muted" style="margin-top:6px">Each visitor keeps the same version on every visit. The middleware picks it before the page loads, so nothing flickers.</p></div>
      <div class="fx-sec"><label class="fl" id="nt-lift-l">Smallest change worth finding</label>${c.seg('ntlift', [['10', '10% better'], ['20', '20% better'], ['30', '30% better']], String(t.lift))}</div>
      <div class="fx-sec fx-prev" id="nt-plan" aria-live="polite"></div>
      <div class="fx-sec"><label class="fl" id="nt-start-l">Start</label>${c.seg('ntstart', [['live', 'When version B is live'], ['now', 'Now, B is already live']], t.start)}</div>`;
    Proto.hydrate(body);
    const update = () => {
      body.querySelector('#nt-route').textContent = routeOf(t.page);
      body.querySelector('#nt-copy').dataset.copy = buildPrompt(domain, recNow());
      body.querySelector('#nt-a').textContent = `A ${100 - t.split}%`;
      body.querySelector('#nt-b').textContent = `B ${t.split}%`;
      body.querySelector('#nt-split').setAttribute('aria-valuetext', `${t.split}% see version B, ${100 - t.split}% see version A`);
      body.querySelector('#nt-plan').innerHTML = planHtml();
    };
    body.addEventListener('segchange', e => { e.stopPropagation(); const k = e.detail.name, v = e.detail.value; if (k === 'ntchange') t.change = v; if (k === 'ntlift') t.lift = +v; if (k === 'ntstart') t.start = v; update(); });
    body.addEventListener('input', e => { if (e.target.matches('[data-k]')) { read(); update(); } });
    body.addEventListener('change', e => { if (e.target.matches('select[data-k]')) { read(); update(); } });
    update();
  }

  // Ideas
  function ideaCard(c, idea) {
    const gone = IDEAS.gone[idea.id];
    return `<div class="pgi-slot" data-cat="${c.esc(idea.cat)}" data-id="${c.esc(idea.id)}">
      <article class="card pgi-idea"${gone ? ' hidden' : ''}>
        <div class="pgi-pills">${catPill(c, idea.cat)}${impactPill(c, idea.impact)}</div>
        <h2 class="pgi-title" tabindex="-1">${c.esc(idea.title)}</h2>
        <dl class="pgi-facts">
          <div><dt>What we saw</dt><dd>${c.esc(idea.saw)}</dd></div>
          <div><dt>Why it matters</dt><dd>${c.esc(idea.why)}</dd></div>
          <div class="eff"><dt>Expected effect</dt><dd>${c.esc(idea.effect)}</dd></div>
        </dl>
        <div class="pgi-actions" data-role="team">
          ${copyBtn(c, idea)}
          ${c.btn('Mark done', { team: true, icon: 'check', attrs: 'data-act="done"' })}
          ${c.btn('Dismiss', { kind: 'quiet', team: true, attrs: 'data-act="dismiss"' })}
          <button class="btn quiet pgi-toggle" data-act="prompt" aria-expanded="false">Show prompt${CHEV_DOWN}</button>
        </div>
        <div class="pgi-prompt" data-role="team"><div><p>${c.esc(idea.prompt)}</p></div></div>
      </article>
      <div class="pgi-undone"${gone ? '' : ' hidden'} role="status"><span>${c.icon('check', '')}<b class="pgi-undone-t">${gone === 'dismiss' ? 'Dismissed' : 'Marked done'}</b><span class="pgi-undone-n">${c.esc(idea.title)}</span></span><button class="btn quiet" data-act="undo">Undo</button></div>
    </div>`;
  }
  function miniIdea(c, idea) {
    return `<article class="card pgi-mini">
      <div class="pgi-pills">${catPill(c, idea.cat)}${impactPill(c, idea.impact)}</div>
      <h3 class="pgi-title">${c.esc(idea.title)}</h3>
      <p class="muted">${c.esc(idea.effect)}</p>
      ${copyBtn(c, idea, true)}
    </article>`;
  }

  // Heatmaps
  function wire(c, h, mode, dev) {
    const clicks = {};
    if (mode === 'clicks') {
      const mx = Math.max(...h.top.map(t => t[1]), 1);
      h.top.forEach(([name, share], i) => { const k = ANCHOR[name]; if (k && !clicks[k]) clicks[k] = { name, share, rank: i + 1, rel: share / mx }; });
    }
    const dot = key => {
      const x = clicks[key]; if (!x) return '';
      const size = Math.round(16 + Math.sqrt(x.share) * (dev === 'phone' ? 4.4 : 5.4));
      const a = Math.round(35 + x.rel * 50), b = Math.round(10 + x.rel * 22);
      return `<span class="pgi-dot" style="--d:${size}px;--a:${a}%;--b:${b}%;--i:${x.rank - 1}" title="${c.esc(x.name)}: ${x.share}% of clicks"><b>${x.rank}</b></span>`;
    };
    const el = (key, cls, inner = '') => `<div class="${cls}" data-el="${key}">${inner}${dot(key)}</div>`;
    const gallery = n => `<div class="pgi-w-grid">${Array.from({ length: n }, (_, i) => el('g' + (i + 1), 'pgi-w-img')).join('')}</div>`;
    let body;
    if (h.page === '/contact') {
      body = `<div class="pgi-w-form">${el('f-name', 'pgi-w-field', 'Name')}${el('f-mail', 'pgi-w-field', 'Email')}${el('f-msg', 'pgi-w-field tall', 'Tell us about your event')}<div class="pgi-w-send"></div></div>
        <div class="pgi-w-contact">${el('c-phone', 'pgi-w-link', 'Call us')}${el('c-email', 'pgi-w-link', 'Email us')}</div>`;
    } else if (h.page === '/displays') {
      body = `<div class="pgi-w-tabs">${el('tab-over', 'pgi-w-link', 'Overview')}${el('tab-specs', 'pgi-w-link', 'Specs')}${el('tab-price', 'pgi-w-link', 'Pricing')}</div>${gallery(dev === 'phone' ? 6 : 9)}`;
    } else {
      body = gallery(6);
    }
    const bands = mode === 'scroll' ? `<div class="pgi-bands">${h.scroll.map(([depth, share], i) => `<div class="pgi-band" style="--a:${Math.round(share * 0.42)}%;--i:${i}"><span>${share}% reached ${depth}%</span></div>`).join('')}</div>` : '';
    return `<div class="pgi-canvas ${dev === 'phone' ? 'ph' : 'dt'}"><div data-ui class="pgi-wire${dev === 'phone' ? ' ph' : ''}" aria-label="Wireframe of ${c.esc(h.page)} on ${dev === 'phone' ? 'a phone' : 'desktop'}">
      <div class="pgi-w-head">${el('logo', 'pgi-w-logo')}<div class="pgi-w-nav">${el('nav-displays', 'pgi-w-link', 'Displays')}${el('nav-rentals', 'pgi-w-link', 'Rentals')}${el('nav-contact', 'pgi-w-link', 'Contact')}</div>${el('phone', 'pgi-w-phone', c.icon('phone', '') + (dev === 'phone' ? '' : 'Call'))}</div>
      <div class="pgi-w-hero"><div class="pgi-w-h1"></div><div class="pgi-w-h1 s"></div><div class="pgi-w-p"></div>${el('cta', 'pgi-w-btn', 'Get a quote')}</div>
      <div class="pgi-w-body">${body}</div>
      <div class="pgi-w-foot"></div>
      ${bands}
    </div></div>`;
  }
  function heatSide(c, d, h, mode) {
    const scroll = heatSideOne(c, d, h, 'scroll'), clicks = heatSideOne(c, d, h, 'clicks');
    return mode === 'scroll' ? scroll + clicks : clicks + scroll;
  }
  function heatSideOne(c, d, h, mode) {
    if (mode === 'scroll') {
      return c.card({ title: 'How far visitors scroll', icon: 'eye', right: `${c.fmt(h.views)} views`, body:
        c.list(h.scroll.map(([depth, share]) => [`Reached ${depth}% of the page`, share + '%'])) +
        c.muted(`Share of visitors to ${c.esc(pageName(h.page))} in the last ${d.label} who scrolled at least this far.`) });
    }
    const missing = h.top.filter(t => !ANCHOR[t[0]]).length;
    return c.card({ title: 'Top clicked elements', icon: 'cursor', right: `${c.fmt(h.views)} views`, body:
      `<ol class="pgi-rank">${h.top.map(([name, share], i) => `<li><span class="pgi-rk">${i + 1}</span><span>${c.esc(name)}</span><b>${share}%</b><div class="bar"><i style="transform:scaleX(${(share / Math.max(...h.top.map(t => t[1]), 1)).toFixed(3)})"></i></div></li>`).join('')}</ol>` +
      c.muted(`Share of all clicks on ${c.esc(pageName(h.page))} in the last ${d.label}.${missing ? ' Some elements are not drawn on the preview.' : ''}`) });
  }
  function heatStage(c, d, h, mode, dev) {
    return `<div class="card pgi-stage"><div class="pgi-stage-h lab"><span>${c.icon('flame')}${c.esc(pageName(h.page))} on ${dev === 'phone' ? 'phones' : 'desktop'}</span><span class="r">${mode === 'clicks' ? 'Dots sized by share of clicks' : 'Bands shaded by share of visitors'}</span></div>${wire(c, h, mode, dev)}</div>`;
  }

  // Recordings
  function recPages(d, r) {
    const names = d.traffic.pages.map(p => p[0]);
    const out = Array.from({ length: r.pages }, (_, i) => names[i % names.length]);
    if (r.lead && out.length) out[out.length - 1] = '/contact';
    return out;
  }
  const recMatch = (r, v) => v === 'all' || (v === 'lead' && r.lead) || (v === 'phone' && r.device === 'Phone');

  const CSS = `<style>
  .pg-improve { display: flex; flex-direction: column; gap: 12px; }
  .pg-improve [hidden], .pgi-modal [hidden] { display: none !important; }
  .pgi-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; }
  .pgi-bar > .muted { flex: 1 1 280px; }
  .pgi-bar .lseg { flex: none; }
  .pgi-h { font-size: 15px; font-weight: 650; letter-spacing: -0.01em; color: var(--ink); margin: 8px 2px -2px; display: flex; align-items: baseline; gap: 8px; }
  .pgi-h small { font-size: 12.5px; font-weight: 500; color: var(--ink-3); }
  .pgi-pills { display: flex; gap: 6px; flex-wrap: wrap; }
  .pgi-cat svg { width: 13px; height: 13px; stroke: currentColor; fill: none; stroke-width: 2; }
  .pgi-title { font-size: 16px; font-weight: 650; letter-spacing: -0.01em; line-height: 1.35; color: var(--ink); text-wrap: pretty; }
  .pgi-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .pgi-actions:empty { display: none; }
  .pgi-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .pgi-flash { outline: 2px solid var(--accent); outline-offset: 3px; transition: outline-color .6s var(--ease), outline-offset .6s var(--ease); }
  .pgi-flash.fade { outline-color: transparent; outline-offset: 8px; }
  .pgi-title:focus { outline: none; }

  /* Ideas */
  .pgi-ideas { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
  .pgi-slot { min-width: 0; }
  .pgi-idea { display: flex; flex-direction: column; gap: 12px; }
  .pgi-facts { display: grid; gap: 10px; margin: 0; }
  .pgi-facts dt { font-size: 11.5px; font-weight: 650; color: var(--ink-3); }
  .pgi-facts dd { margin: 2px 0 0; font-size: 13.5px; line-height: 1.5; color: var(--ink-2); text-wrap: pretty; }
  .pgi-facts .eff dd { color: var(--ink); font-weight: 600; }
  .pgi-toggle { margin-left: auto; }
  .pgi-toggle svg { transition: transform .35s var(--spring); }
  .pgi-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
  .pgi-prompt { display: grid; grid-template-rows: 0fr; margin-top: -12px; transition: grid-template-rows .42s var(--spring), margin-top .42s var(--spring); }
  .pgi-prompt.open { grid-template-rows: 1fr; margin-top: 0; }
  .pgi-prompt > div { overflow: hidden; }
  .pgi-prompt p { border-left: 2px solid var(--acc-3); padding: 2px 0 2px 12px; font: 12.5px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--ink-2); }
  .pgi-undone { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 14px; border-radius: 18px; border: 1px dashed color-mix(in oklch, var(--ink) 18%, transparent); font-size: 13px; color: var(--ink-2); }
  .pgi-undone > span { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
  .pgi-undone svg { width: 15px; height: 15px; stroke: var(--good); fill: none; stroke-width: 2.2; flex: none; }
  .pgi-undone b { color: var(--ink); font-weight: 600; flex: none; }
  .pgi-undone-n { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-3); }
  .pgi-undone .btn { border-radius: 10px; }
  .pgi-mini { display: flex; flex-direction: column; gap: 8px; }
  .pgi-mini .pgi-title { font-size: 14.5px; }
  .pgi-mini .btn { margin-top: auto; }
  .pgi-mini .muted { margin-bottom: 4px; }
  .pgi-recent { display: grid; margin-top: 10px; }
  .pgi-recent div { display: flex; justify-content: space-between; gap: 10px; font-size: 13px; padding: 7px 0; border-top: 1px solid var(--line); }
  .pgi-recent div:first-child { border-top: 0; }
  .pgi-recent span:last-child { color: var(--ink-3); font-variant-numeric: tabular-nums; }

  /* Tests */
  .pgi-tests { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
  .pgi-test { display: flex; flex-direction: column; gap: 14px; }
  .pgi-thead { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
  .pgi-thead > div:first-child { min-width: 0; }
  .pgi-thead h3, .pgi-thead .muted { overflow-wrap: anywhere; }
  .pgi-thead h3 { font-size: 16px; font-weight: 650; letter-spacing: -0.01em; margin-bottom: 2px; }
  .pgi-ab { display: grid; gap: 12px; }
  .pgi-abr { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto auto; gap: 6px 10px; align-items: center; font-size: 13px; }
  .pgi-tag { width: 22px; height: 22px; border-radius: 7px; display: grid; place-items: center; font-size: 11px; font-weight: 700; background: color-mix(in oklch, var(--ink) 7%, transparent); color: var(--ink-2); }
  .pgi-abr.b .pgi-tag { background: var(--acc-soft); color: var(--acc-ink); }
  .pgi-abr .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pgi-abr .vis { color: var(--ink-3); font-size: 12.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .pgi-abr b { font-weight: 650; font-variant-numeric: tabular-nums; min-width: 40px; text-align: right; }
  .pgi-abr .bar { grid-column: 2 / -1; height: 6px; border-radius: 3px; background: var(--raised); overflow: hidden; }
  .pgi-abr .bar i { display: block; height: 100%; border-radius: 3px; background: color-mix(in oklch, var(--ink) 30%, transparent); transform-origin: left; animation: pgiGrow .7s var(--spring) both; }
  .pgi-abr.b .bar i { background: var(--accent); }
  .pgi-crow { display: flex; justify-content: space-between; font-size: 12.5px; color: var(--ink-2); margin-bottom: 6px; }
  .pgi-crow b { color: var(--ink); font-size: 14px; font-variant-numeric: tabular-nums; }
  .pgi-track { position: relative; height: 10px; border-radius: 5px; background: var(--raised); }
  .pgi-track i { position: absolute; inset: 0 auto 0 0; border-radius: 5px; background: var(--accent); transform-origin: left; animation: pgiGrow .8s var(--spring) both; }
  .pgi-track.ready i { background: var(--good); }
  .pgi-track em { position: absolute; top: -4px; bottom: -4px; width: 2px; margin-left: -1px; border-radius: 1px; background: var(--ink); }
  .pgi-tick { text-align: right; font-size: 11px; color: var(--ink-3); margin-top: 5px; padding-right: 0; }
  .pgi-verdict { font-size: 13.5px; line-height: 1.45; color: var(--ink); }
  .pgi-checks { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12.5px; color: var(--ink-3); }
  .pgi-checks span { display: inline-flex; align-items: center; gap: 6px; }
  .pgi-checks svg { width: 14px; height: 14px; stroke: currentColor; fill: none; stroke-width: 2.4; }
  .pgi-checks .ok { color: var(--good); }
  .pgi-open { width: 12px; height: 12px; margin: 1px; border-radius: 50%; border: 1.5px solid currentColor; display: inline-block; }

  /* Heatmaps */
  .pgi-stage { padding: 8px; }
  .pgi-stage-h { padding: 8px 10px 10px; flex-wrap: wrap; }
  .pgi-stagebox, .pgi-sidebox { min-width: 0; }
  .pgi-canvas { max-width: 100%; border-radius: 10px; overflow-x: auto; overflow-y: hidden; display: flex; justify-content: center; background: color-mix(in oklch, var(--ink) 5%, transparent); }
  .pgi-wire { position: relative; width: 100%; height: 440px; display: flex; flex-direction: column; background: var(--card); overflow: hidden; border-radius: 10px; box-shadow: inset 0 0 0 1px var(--line); }
  .pgi-wire.ph { width: 250px; max-width: 100%; border-radius: 0; }
  .pgi-wire [data-el] { position: relative; }
  .pgi-w-head { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--line); }
  .pgi-w-logo { width: 56px; height: 14px; border-radius: 4px; background: var(--accent); }
  .pgi-w-nav { display: flex; gap: 6px; margin: 0 auto; }
  .pgi-w-link { font-size: 11px; color: var(--ink-2); padding: 4px 9px; border-radius: 6px; background: color-mix(in oklch, var(--ink) 5%, transparent); white-space: nowrap; }
  .pgi-w-phone { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--ink-2); padding: 4px 8px; border-radius: 6px; box-shadow: inset 0 0 0 1px var(--line); }
  .pgi-w-phone svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2; }
  .pgi-w-hero { padding: 26px 16px 22px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; background: color-mix(in oklch, var(--accent) 7%, transparent); }
  .pgi-w-h1 { height: 14px; width: 58%; border-radius: 4px; background: color-mix(in oklch, var(--ink) 22%, transparent); }
  .pgi-w-h1.s { width: 40%; }
  .pgi-w-p { height: 8px; width: 66%; border-radius: 3px; background: color-mix(in oklch, var(--ink) 10%, transparent); margin-top: 4px; }
  .pgi-w-btn { margin-top: 8px; font-size: 11px; font-weight: 650; color: var(--t0); background: color-mix(in oklch, var(--accent) 82%, #000); padding: 6px 12px; border-radius: 7px; }
  .pgi-w-body { flex: 1; min-height: 0; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
  .pgi-w-grid { flex: 1; display: grid; grid-template-columns: repeat(3, 1fr); grid-auto-rows: 1fr; gap: 8px; min-height: 0; }
  .pgi-w-img { border-radius: 6px; background: color-mix(in oklch, var(--ink) 8%, transparent); }
  .pgi-w-tabs, .pgi-w-contact { display: flex; gap: 6px; flex-wrap: wrap; }
  .pgi-w-form { display: grid; gap: 8px; max-width: 320px; }
  .pgi-w-field { height: 28px; border-radius: 6px; box-shadow: inset 0 0 0 1px var(--line); font-size: 11px; color: var(--ink-3); display: flex; align-items: center; padding: 0 9px; }
  .pgi-w-field.tall { height: 60px; align-items: flex-start; padding-top: 8px; }
  .pgi-w-send { width: 90px; height: 26px; border-radius: 7px; background: var(--accent); }
  .pgi-w-foot { height: 44px; flex: none; background: color-mix(in oklch, var(--ink) 6%, transparent); }
  .pgi-wire.ph .pgi-w-head { flex-wrap: wrap; padding: 10px 12px; gap: 8px; }
  .pgi-wire.ph .pgi-w-phone { margin-left: auto; }
  .pgi-wire.ph .pgi-w-nav { order: 3; width: 100%; margin: 0; }
  .pgi-wire.ph .pgi-w-hero { padding: 18px 12px; }
  .pgi-wire.ph .pgi-w-h1 { width: 82%; } .pgi-wire.ph .pgi-w-h1.s { width: 60%; } .pgi-wire.ph .pgi-w-p { width: 90%; }
  .pgi-wire.ph .pgi-w-body { padding: 12px; }
  .pgi-wire.ph .pgi-w-grid { grid-template-columns: 1fr 1fr; }
  .pgi-sidebox { display: flex; flex-direction: column; gap: 12px; }
  .pgi-dot { position: absolute; left: 100%; top: 0; z-index: 2; width: var(--d); height: var(--d); margin: calc(var(--d) / -2) 0 0 calc(var(--d) / -2); border-radius: 50%; display: grid; place-items: center;
    background: radial-gradient(circle, color-mix(in oklch, var(--accent) var(--a), transparent) 0 34%, color-mix(in oklch, var(--accent) var(--b), transparent) 62%, transparent 71%);
    animation: pgiPop .55s var(--spring) both; animation-delay: calc(var(--i) * 70ms); }
  .pgi-dot b { width: 17px; height: 17px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 750; line-height: 1; background: var(--card); color: var(--acc-ink); box-shadow: 0 0 0 1.5px var(--accent); }
  .pgi-bands { position: absolute; inset: 0; z-index: 3; display: grid; grid-template-rows: repeat(4, 1fr); pointer-events: none; }
  .pgi-band { position: relative; background: color-mix(in oklch, var(--accent) var(--a), transparent); border-bottom: 1.5px dashed color-mix(in oklch, var(--acc-ink) 60%, transparent); animation: pgiFade .45s var(--ease) both; animation-delay: calc(var(--i) * 60ms); }
  .pgi-band:last-child { border-bottom: 0; }
  .pgi-band span { position: absolute; right: 8px; bottom: 7px; font-size: 11.5px; font-weight: 650; color: var(--ink); background: var(--card); padding: 3px 8px; border-radius: 6px; box-shadow: 0 0 0 1px var(--line); white-space: nowrap; }
  .pgi-swap { animation: pgiFade .3s var(--ease) both; }
  .pgi-rank { list-style: none; padding: 0; margin: 0 0 10px; }
  .pgi-rank li { display: grid; grid-template-columns: 20px 1fr auto; gap: 6px 10px; align-items: center; padding: 8px 0; border-top: 1px solid var(--line); font-size: 13px; }
  .pgi-rank li:first-child { border-top: 0; }
  .pgi-rank b { font-weight: 600; font-variant-numeric: tabular-nums; }
  .pgi-rank .bar { grid-column: 2 / -1; height: 4px; border-radius: 2px; background: var(--raised); overflow: hidden; }
  .pgi-rank .bar i { display: block; height: 100%; border-radius: 2px; background: var(--accent); opacity: .6; transform-origin: left; animation: pgiGrow .6s var(--spring) both; }
  .pgi-rk { width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 750; color: var(--acc-ink); box-shadow: inset 0 0 0 1.5px var(--accent); }
  .pg-improve .rows + .muted { margin-top: 8px; }

  /* Recordings */
  .pgi-rec tbody tr { cursor: pointer; transition: background-color .15s var(--ease); }
  .pgi-rec tbody tr:hover, .pgi-rec tbody tr:focus-visible { background: color-mix(in oklch, var(--ink) 4%, transparent); outline: none; }
  .pgi-rec tbody tr:focus-visible td:first-child { box-shadow: inset 2px 0 0 var(--accent); }
  .pgi-rec td:first-child { padding-left: 4px; }
  .pgi-rec .pgi-chev svg { width: 14px; height: 14px; stroke: var(--ink-3); fill: none; stroke-width: 2.2; vertical-align: -2px; transition: transform .25s var(--spring); }
  .pgi-rec tbody tr:hover .pgi-chev svg { transform: translateX(2px); }

  /* Player modal, appended to .app */
  .pgi-modal { position: absolute; inset: 0; z-index: 40; display: grid; place-items: center; padding: 16px; }
  .pgi-modal .pgi-scrim { position: absolute; inset: 0; background: rgba(0, 0, 0, .42); }
  .pgi-dialog { position: relative; width: min(600px, 100%); max-height: 100%; overflow: auto; background: var(--card); color: var(--ink); border-radius: 24px; padding: 12px; box-shadow: var(--shadow-lift); }
  .pgi-dhead { display: flex; align-items: flex-start; gap: 10px; padding: 6px 6px 12px; }
  .pgi-dhead h2 { font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
  .pgi-dhead .muted { margin-top: 2px; display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; }
  .pgi-dhead .btn { margin-left: auto; flex: none; }
  .pgi-screen { position: relative; border-radius: 12px; aspect-ratio: 16 / 9; overflow: hidden; display: grid; place-items: center; background: color-mix(in oklch, var(--ink) 6%, transparent); }
  .pgi-screen.ph { aspect-ratio: auto; height: 320px; }
  .pgi-skel { position: absolute; inset: 14px 18% auto; display: grid; gap: 8px; }
  .pgi-screen.ph .pgi-skel { inset: 14px 30% auto; }
  .pgi-skel i { display: block; height: 10px; border-radius: 3px; background: color-mix(in oklch, var(--ink) 10%, transparent); }
  .pgi-skel i:first-child { height: 16px; width: 70%; background: color-mix(in oklch, var(--ink) 16%, transparent); }
  .pgi-skel i:nth-child(3) { width: 82%; }
  .pgi-play { position: relative; z-index: 1; width: 56px; height: 56px; border: 0; border-radius: 50%; display: grid; place-items: center; cursor: pointer; background: var(--card); color: var(--ink); box-shadow: var(--shadow-lift); transition: transform .25s var(--spring); }
  .pgi-play:hover { transform: scale(1.05); }
  .pgi-play:active { transform: scale(.92); }
  .pgi-play svg { width: 22px; height: 22px; fill: currentColor; }
  .pgi-scrub { position: relative; height: 6px; border-radius: 3px; background: var(--raised); margin: 16px 6px 6px; }
  .pgi-scrub i { position: absolute; inset: 0 auto 0 0; width: 100%; border-radius: 3px; background: var(--accent); transform-origin: left; transform: scaleX(0); }
  .pgi-scrub.on i { animation: pgiPlay var(--dur) linear forwards; }
  .pgi-scrub.paused i { animation-play-state: paused; }
  .pgi-scrub em { position: absolute; top: -3px; width: 2px; height: 12px; margin-left: -1px; border-radius: 1px; background: var(--ink-3); }
  .pgi-times { display: flex; justify-content: space-between; padding: 0 6px; font-size: 11.5px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .pgi-steps { list-style: none; padding: 0; margin: 12px 6px 0; }
  .pgi-steps li { display: grid; grid-template-columns: 44px 1fr auto; gap: 10px; align-items: center; padding: 8px 0; border-top: 1px solid var(--line); font-size: 13px; }
  .pgi-steps li span:first-child { color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .pgi-mask { display: flex; gap: 8px; align-items: flex-start; margin: 12px 6px 0; font-size: 12.5px; line-height: 1.45; color: var(--ink-2); }
  .pgi-mask svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 2; flex: none; margin-top: 1px; }
  .pgi-dfoot { display: flex; justify-content: flex-end; padding: 12px 6px 4px; }

  @keyframes pgiGrow { from { transform: scaleX(0); } }
  @keyframes pgiPop { from { transform: scale(.3); opacity: 0; } }
  @keyframes pgiFade { from { opacity: 0; } }
  @keyframes pgiPlay { to { transform: scaleX(1); } }

  @container (max-width: 980px) {
    .pgi-ideas, .pgi-tests { grid-template-columns: 1fr; }
  }
  @container (max-width: 720px) {
    .pgi-stage { padding: 6px; }
    .pgi-canvas, .pgi-wire { border-radius: 10px; }
    .pgi-wire.ph { border-radius: 0; }
    .pgi-wire { height: 440px; }
    .pgi-wire:not(.ph) .pgi-w-nav .pgi-w-link { padding: 4px 6px; }
    .pgi-undone { border-radius: 16px; }
    .pgi-toggle { margin-left: 0; }
    .pgi-abr { grid-template-columns: 22px minmax(0, 1fr) auto; }
    .pgi-abr .vis { grid-column: 2; grid-row: 2; }
    .pgi-abr b { grid-column: 3; grid-row: 1 / span 2; }
    .pgi-abr .bar { grid-column: 2 / -1; }
    .pgi-modal { padding: 10px; align-items: end; }
    .pgi-dialog { border-radius: 30px; padding: 10px; }
    .pgi-screen { border-radius: 20px; }
    .pgi-rec th:nth-child(5), .pgi-rec td:nth-child(5), .pgi-rec th:nth-child(3), .pgi-rec td:nth-child(3) { display: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .pgi-dot, .pgi-band, .pgi-swap, .pgi-track i, .pgi-abr .bar i, .pgi-rank .bar i { animation: none !important; }
  }
  </style>`;
  const wrap = (view, html) => `${CSS}<div class="pg-improve" data-view="${view}">${html}</div>`;

  Proto.register('improve', {
    summary({ d, c }) {
      const I = d.improve, top = ranked(waitingIdeas(d)), best = top[0];
      const running = I.tests.filter(t => t.status === 'Running');
      const leaning = running.filter(t => /^Leaning/.test(t.verdict)).sort((a, b) => b.chance - a.chance)[0];
      const n = top.length, bestLeads = best ? leadsOf(best) : 0;
      let hl = `<strong>${n} ${plural(n, 'idea')}</strong> ${n === 1 ? 'is' : 'are'} waiting.`;
      if (best && bestLeads) hl += ` Ranked by the leads they could add, the top one could add <strong>about ${bestLeads} ${plural(bestLeads, 'lead')} a month</strong>: ${c.esc(lowerFirst(best.title))}.`;
      else if (best) hl += ` The top one: ${c.esc(lowerFirst(best.title))}.`;
      if (leaning) hl += ` The <strong>${c.esc(leaning.name)}</strong> test is leaning toward B, and the chance that B wins is <strong>${leaning.chance}%</strong>.`;
      const recent = I.recordings.slice(0, 3);
      return wrap('summary', [
        c.hl(hl),
        c.tiles([
          c.tile({ label: 'Ideas waiting', icon: 'idea', value: n }),
          c.tile({ label: 'Tests running', icon: 'improve', value: running.length }),
          c.tile({ label: 'Ideas done this period', icon: 'check', value: I.doneThisPeriod }),
          c.tile({ label: 'Pages with heatmaps', icon: 'flame', value: I.heatmaps.length })
        ]),
        `<h2 class="pgi-h">What to change next <small>Ranked by the leads each could add</small></h2>`,
        c.row('111', ...top.slice(0, 3).map(i => miniIdea(c, i))),
        c.card({ title: 'All ideas', icon: 'idea', go: 'improve/ideas', link: `${n} ${plural(n, 'idea')}`, body: c.muted('Every idea with what we saw, why it matters, the expected effect, and a ready prompt for the site change.') }),
        c.row('111',
          c.card({ title: 'Running tests', icon: 'improve', go: 'improve/tests', link: 'Tests', body: running.length
            ? c.list(running.map(t => [t.name, t.chance + '%', t.verdict])) + c.muted('Chance that B beats A.')
            : c.empty('No tests are running.') }),
          c.card({ title: 'Heatmaps', icon: 'flame', go: 'improve/heatmaps', link: 'Heatmaps', body:
            c.list(I.heatmaps.map(h => [pageName(h.page), h.views, 'Most clicked: ' + h.top[0][0]])) + c.muted(`Page views in the last ${d.label}.`) }),
          c.card({ title: 'Recordings', icon: 'play', go: 'improve/recordings', link: 'Recordings', body:
            `<div class="big2">${c.fmt(I.recordingCount)}<small>${plural(I.recordingCount, 'visit')} recorded</small></div>${c.pill('neutral', 'Coming later')}` +
            `<div class="pgi-recent">${recent.map(r => `<div><span>${c.esc(r.when)}</span><span>${c.esc(r.length)}</span></div>`).join('')}</div>` })
        )
      ].join(''));
    },

    pages: {
      ideas({ d, c }) {
        const ideas = ranked(d.improve.ideas);
        const cats = [['all', 'All'], 'Search', 'AI', 'Speed', 'Conversion'];
        return wrap('ideas', [
          `<div class="pgi-bar">${c.muted('Ideas come from fixed rules over your own data, like a drop in Google clicks, a slow page, or a funnel step under target. No AI service is billed. Ranked by the leads each could add.')}${c.seg('cat', cats, 'all')}</div>`,
          `<div class="pgi-ideas">${ideas.map(i => ideaCard(c, i)).join('')}</div>`,
          `<div class="pgi-none" hidden>${c.empty('No ideas in this group right now.')}</div>`
        ].join(''));
      },

      tests({ d, c }) {
        const T = allTests(d), domain = d.settings.site.domain, waiting = T.filter(t => t.status === 'Waiting'), running = T.filter(t => t.status === 'Running'), finished = T.filter(t => t.status === 'Finished');
        return wrap('tests', [
          `<div class="pgi-bar">${c.muted('Version B of each test is built in your site’s code by your 4th Street team. This page splits visitors between the two versions and reports the results.')}${c.btn('New test', { kind: 'primary', team: true, icon: 'plus', attrs: 'data-new-test' })}</div>`,
          c.note('A test is <strong>ready to call</strong> when B has at least a <strong>95% chance</strong> of beating A, it has reached the <strong>planned number of visitors</strong>, and it has run for <strong>at least 7 days</strong>. Until then the verdict can still change.'),
          (waiting.length ? `<h2 class="pgi-h">Waiting to start <small>${waiting.length} ${plural(waiting.length, 'test')}</small></h2><div class="pgi-tests">${waiting.map(t => waitCard(c, t)).join('')}</div>` : '') +
          `<h2 class="pgi-h">Running <small>${running.length} ${plural(running.length, 'test')}</small></h2>`,
          running.length ? `<div class="pgi-tests">${running.map(t => testCard(c, t, domain)).join('')}</div>` : c.card({ body: c.empty('No tests are running.') }),
          `<h2 class="pgi-h">Finished <small>${finished.length} ${plural(finished.length, 'test')}</small></h2>`,
          finished.length ? `<div class="pgi-tests">${finished.map(t => testCard(c, t, domain)).join('')}</div>` : c.card({ body: c.empty('No finished tests yet.') })
        ].join(''));
      },

      heatmaps({ d, c }) {
        const H = d.improve.heatmaps, h = H[0];
        if (!h) return wrap('heatmaps', c.card({ body: c.empty('No pages have heatmaps yet.') }));
        return wrap('heatmaps', [
          `<div class="pgi-bar">${c.seg('hmpage', H.map(x => [x.page, pageName(x.page)]), h.page)}${c.seg('hmmode', [['clicks', 'Clicks'], ['scroll', 'Scroll']], 'clicks')}${c.seg('hmdev', [['desktop', 'Desktop'], ['phone', 'Phone']], 'desktop')}</div>`,
          c.row('21', `<div class="pgi-stagebox">${heatStage(c, d, h, 'clicks', 'desktop')}</div>`, `<div class="pgi-sidebox">${heatSide(c, d, h, 'clicks')}</div>`)
        ].join(''));
      },

      recordings({ d, c }) {
        const I = d.improve, R = I.recordings, leads = R.filter(r => r.lead).length;
        const rows = R.map((r, i) => [
          { html: `<span data-rec="${i}">${c.esc(r.when)}</span>`, sort: R.length - i },
          { html: c.esc(r.length), sort: secs(r.length) },
          r.pages, r.device, r.source,
          { html: r.lead ? c.pill('good', 'Yes') : c.pill('neutral', 'No'), sort: r.lead ? 1 : 0 },
          { html: `<span class="pgi-chev">${c.icon('chevR', '')}</span>`, sort: i }
        ]);
        return wrap('recordings', [
          c.muted(`<strong>${c.fmt(I.recordingCount)}</strong> ${plural(I.recordingCount, 'visit was', 'visits were')} recorded in the last ${d.label}. Open one to watch where people clicked and scrolled. Form fields are always masked.`),
          c.card({ title: 'Latest recordings', icon: 'play', right: c.pill('neutral', 'Coming later'), cls: 'pgi-rec', body:
            `<div class="pgi-bar">${c.seg('rec', [['all', 'All'], ['lead', 'Became a lead'], ['phone', 'Phone']], 'all')}<span class="muted">${leads} of the latest ${R.length} became a lead.</span></div>` +
            c.table({ cols: [{ label: 'When', strong: true }, { label: 'Length', num: true }, { label: 'Pages', num: true }, { label: 'Device' }, { label: 'Source' }, { label: 'Became a lead' }, { label: '' }], rows, sort: 0 }) +
            `<div class="pgi-none" hidden>${c.empty('No recordings match this filter.')}</div>` })
        ].join(''));
      }
    },

    // Menu badges: ideas still waiting (not done or dismissed) and tests running now, the same counts the pages show.
    badges({ d }) {
      return { ideas: waitingIdeas(d).length, tests: allTests(d).filter(t => t.status === 'Running').length };
    },

    hydrate(root, ctx) {
      const box = root.querySelector('.pg-improve'); if (!box) return;
      const { c, d } = ctx;
      const reduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      const anim = (el, frames, ms) => reduced() || !el.animate ? null : el.animate(frames, { duration: ms, easing: SPRING });
      const view = box.dataset.view;
      box.querySelectorAll('th:empty').forEach(th => { th.innerHTML = '<span class="pgi-sr">Open recording</span>'; });
      const nt = box.querySelector('[data-new-test]'); if (nt) nt.addEventListener('click', () => newTest(ctx, nt));
      const byId = id => allTests(d).find(x => x.id === id);
      box.querySelectorAll('[data-stop]').forEach(b => b.addEventListener('click', () => {
        const id = b.dataset.stop, t = byId(id); if (!t) return;
        Proto.confirm({ opener: b, title: `Stop ${t.name}?`, confirmLabel: 'Stop test', text: `Every visitor goes back to version A. The results so far are kept and the test moves to Finished, with no winner called.`,
          onConfirm: () => { TESTS.over[id] = { status: 'Finished', verdict: t.days === 0 ? 'Stopped the day it started. No winner called.' : `Stopped on day ${t.days}. No winner called.` }; } });
      }));
      box.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
        const id = b.dataset.pick, t = byId(id); if (!t) return;
        Proto.confirm({ opener: b, title: `Pick B for ${t.name}?`, confirmLabel: 'Pick B', text: `The test ends and every visitor sees version B. On the finished test, use Copy prompt to make B the page, and your coding agent will replace the original page with B.`,
          onConfirm: () => { TESTS.over[id] = { status: 'Finished', verdict: 'B won. Picked today.' }; } });
      }));
      box.querySelectorAll('[data-rm-test]').forEach(b => b.addEventListener('click', () => {
        const id = b.dataset.rmTest, t = byId(id); if (!t) return;
        Proto.confirm({ opener: b, title: `Remove ${t.name}?`, confirmLabel: 'Remove test', text: `This test has not started. Removing it deletes the plan and its build prompt.`,
          onConfirm: () => { TESTS.added = TESTS.added.filter(x => x.id !== id); } });
      }));

      if (view === 'ideas') {
        const wanted = (() => {
          if (Proto.query && Proto.query.idea) return String(Proto.query.idea);
          const m = /[?&]idea=([^&#]+)/.exec(location.hash || ''); return m ? decodeURIComponent(m[1]) : '';
        })();
        if (wanted) {
          const hit = [...box.querySelectorAll('.pgi-slot')].find(x => x.dataset.id === wanted);
          if (hit) requestAnimationFrame(() => {
            const card = hit.querySelector('.pgi-idea'), title = hit.querySelector('.pgi-title');
            card.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
            card.classList.add('pgi-flash'); if (title) title.focus({ preventScroll: true });
            setTimeout(() => card.classList.add('fade'), 1800); setTimeout(() => card.classList.remove('pgi-flash', 'fade'), 2600);
          });
        }
        const slots = [...box.querySelectorAll('.pgi-slot')], none = box.querySelector('.pgi-none');
        box.addEventListener('segchange', e => {
          if (e.detail.name !== 'cat') return;
          const v = e.detail.value; let shown = 0;
          slots.forEach(s => {
            const on = v === 'all' || s.dataset.cat === v, was = !s.hidden;
            s.hidden = !on; if (on) { shown++; if (!was) anim(s, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], 360); }
          });
          none.hidden = shown > 0;
        });
        box.addEventListener('click', e => {
          const b = e.target.closest('[data-act]'); if (!b) return;
          const slot = b.closest('.pgi-slot'), card = slot.querySelector('.pgi-idea'), line = slot.querySelector('.pgi-undone');
          const act = b.dataset.act;
          if (act === 'prompt') {
            const p = card.querySelector('.pgi-prompt'), open = !p.classList.contains('open');
            p.classList.toggle('open', open); b.setAttribute('aria-expanded', open);
            b.firstChild.textContent = open ? 'Hide prompt' : 'Show prompt';
            return;
          }
          if (act === 'done' || act === 'dismiss') {
            IDEAS.gone[slot.dataset.id] = act; setBadge(d);
            line.querySelector('.pgi-undone-t').textContent = act === 'done' ? 'Marked done' : 'Dismissed';
            const cs = getComputedStyle(card), h = card.offsetHeight;
            const finish = () => { card.hidden = true; card.style.overflow = ''; line.hidden = false; anim(line, [{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], 300); line.querySelector('[data-act="undo"]').focus({ preventScroll: true }); };
            card.style.overflow = 'hidden';
            const a = anim(card, [{ height: h + 'px', paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, opacity: 1, transform: 'scale(1)' }, { height: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0, transform: 'scale(.97)' }], 440);
            if (a) a.onfinish = finish; else finish();
            return;
          }
          if (act === 'undo') {
            delete IDEAS.gone[slot.dataset.id]; setBadge(d);
            line.hidden = true; card.hidden = false;
            const cs = getComputedStyle(card), h = card.offsetHeight;
            card.style.overflow = 'hidden';
            const a = anim(card, [{ height: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0, transform: 'scale(.97)' }, { height: h + 'px', paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, opacity: 1, transform: 'scale(1)' }], 440);
            const done = () => { card.style.overflow = ''; const m = card.querySelector('[data-act="done"]'); if (m && m.offsetParent) m.focus({ preventScroll: true }); };
            if (a) a.onfinish = done; else done();
          }
        });
      }

      if (view === 'heatmaps') {
        const H = d.improve.heatmaps, st = { page: H[0] && H[0].page, mode: 'clicks', dev: 'desktop' };
        const stage = box.querySelector('.pgi-stagebox'), side = box.querySelector('.pgi-sidebox');
        if (!stage) return;
        box.addEventListener('segchange', e => {
          const k = { hmpage: 'page', hmmode: 'mode', hmdev: 'dev' }[e.detail.name]; if (!k) return;
          st[k] = e.detail.value;
          const h = H.find(x => x.page === st.page) || H[0];
          stage.innerHTML = heatStage(c, d, h, st.mode, st.dev);
          side.innerHTML = heatSide(c, d, h, st.mode);
          [stage, side].forEach(el => { el.firstElementChild.classList.add('pgi-swap'); Proto.hydrate(el); });
        });
      }

      if (view === 'recordings') {
        const R = d.improve.recordings, tbody = box.querySelector('.tbl tbody'), none = box.querySelector('.pgi-none');
        const idxOf = tr => { const s = tr.querySelector('[data-rec]'); return s ? +s.dataset.rec : -1; };
        [...tbody.rows].forEach(tr => { const r = R[idxOf(tr)]; if (!r) return; tr.tabIndex = 0; tr.setAttribute('role', 'button'); });
        box.addEventListener('segchange', e => {
          if (e.detail.name !== 'rec') return;
          let shown = 0;
          [...tbody.rows].forEach(tr => { const r = R[idxOf(tr)]; const on = !!r && recMatch(r, e.detail.value); tr.hidden = !on; if (on) shown++; });
          none.hidden = shown > 0;
        });
        tbody.addEventListener('click', e => { const tr = e.target.closest('tr'); if (tr) openPlayer(idxOf(tr), tr); });
        tbody.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr')) { e.preventDefault(); openPlayer(idxOf(e.target), e.target); } });

        function openPlayer(i, from) {
          const r = R[i]; if (!r) return;
          const host = box.closest('.app') || document.body;
          const old = host.querySelector('.pgi-modal'); if (old) old.remove();
          const total = secs(r.length) || 60, pages = recPages(d, r), step = total / Math.max(pages.length, 1);
          const m = document.createElement('div');
          m.className = 'pgi-modal';
          m.innerHTML = `<div class="pgi-scrim" data-close></div>
            <div class="pgi-dialog" role="dialog" aria-modal="true" aria-labelledby="pgi-dt">
              <div class="pgi-dhead"><div><h2 id="pgi-dt">Visit on ${c.esc(r.when)}</h2>
                <div class="muted"><span>${c.esc(r.length)}</span><span>&middot;</span><span>${r.pages} ${plural(r.pages, 'page')}</span><span>&middot;</span><span>${c.esc(r.device)}</span><span>&middot;</span><span>${c.esc(r.source)}</span>${r.lead ? c.pill('good', 'Became a lead') : ''}</div></div>
                <button class="btn quiet" data-close>Close</button></div>
              <div class="pgi-screen${r.device === 'Phone' ? ' ph' : ''}"><div class="pgi-skel"><i></i><i></i><i></i><i></i></div><button class="pgi-play" aria-label="Play">${PLAY}</button></div>
              <div class="pgi-scrub" style="--dur:${Math.min(Math.max(total / 20, 6), 20).toFixed(1)}s"><i></i>${pages.slice(1).map((_, k) => `<em style="left:${((k + 1) / pages.length * 100).toFixed(1)}%"></em>`).join('')}</div>
              <div class="pgi-times"><span>0:00</span><span>${clock(total)}</span></div>
              <ol class="pgi-steps">${pages.map((p, k) => `<li><span>${clock(k * step)}</span><span>${c.esc(p)}</span>${r.lead && k === pages.length - 1 ? c.pill('good', 'Sent the form') : '<span></span>'}</li>`).join('')}</ol>
              <p class="pgi-mask">${c.icon('lock', '')}Form fields are always masked, so names, phone numbers and messages people type never show up in a recording.</p>
              <div class="pgi-dfoot"><button class="btn" data-close>Close</button></div>
            </div>`;
          host.appendChild(m);
          Proto.hydrate(m);
          const dlg = m.querySelector('.pgi-dialog'), scrim = m.querySelector('.pgi-scrim');
          anim(scrim, [{ opacity: 0 }, { opacity: 1 }], 300);
          anim(dlg, [{ opacity: 0, transform: 'translateY(14px) scale(.97)' }, { opacity: 1, transform: 'none' }], 460);
          const play = m.querySelector('.pgi-play'), scrub = m.querySelector('.pgi-scrub');
          play.addEventListener('click', () => {
            if (!scrub.classList.contains('on')) { scrub.classList.add('on'); scrub.classList.remove('paused'); }
            else scrub.classList.toggle('paused');
            const playing = !scrub.classList.contains('paused');
            play.innerHTML = playing ? PAUSE : PLAY; play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
          });
          scrub.querySelector('i').addEventListener('animationend', () => { scrub.classList.remove('on', 'paused'); play.innerHTML = PLAY; play.setAttribute('aria-label', 'Play again'); });
          let closing = false;
          const close = () => {
            if (closing) return; closing = true;
            document.removeEventListener('keydown', onKey, true);
            const a = anim(dlg, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(10px) scale(.98)' }], 260);
            anim(scrim, [{ opacity: 1 }, { opacity: 0 }], 260);
            const gone = () => { m.remove(); if (from && from.isConnected) from.focus({ preventScroll: true }); };
            if (a) a.onfinish = gone; else gone();
          };
          const onKey = e => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
            if (e.key === 'Tab') {
              const f = [...dlg.querySelectorAll('button')]; if (!f.length) return;
              const first = f[0], last = f[f.length - 1];
              if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
              else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
          };
          document.addEventListener('keydown', onKey, true);
          m.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
          play.focus({ preventScroll: true });
        }
      }
    }
  });
})();
