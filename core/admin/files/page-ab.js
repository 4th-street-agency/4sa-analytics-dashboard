/* Optimize, A/B tests. Reads GET /admin/api/ab (the list) or ab?id= (one test and its results) from core/server/ab.ts,
   through Proto.abTests and Proto.abTest; ctx.x is the answer. #/optimize/ab is the list, #/optimize/ab?id=<id> one test.
   The list: name, page, a status chip and the leading variant with its chance to be best, and New test (a sheet).
   A test: Start, Stop, Declare winner and Delete draft, each behind a confirm; per variant its visitors, leads,
   conversion rate, chance to be best and lift against the original with its 90% range, in words; the conversion so far by
   day; the verdict in plain words. Never a p-value. Everyone signed in can do all of it, as the server allows. */
(function () {
  const O = () => Proto.opt;
  const NAME_MAX = 80;
  const STATUS = { draft: ['neutral', 'Draft'], running: ['acc', 'Running'], stopped: ['neutral', 'Stopped'], won: ['good', 'Winner picked'] };
  const NOINDEX = 'Variant pages must be noindex, with a canonical link to the original page, so search engines list only the original.';
  let flash = '', seq = 0;

  const day = iso => { const s = String(iso || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? Proto.fmtDay(s) : ''; };
  const signed = v => `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(Math.round(v * 100))}%`;
  const rateOf = v => (v && v.visitors ? v.leads / v.visitors : null);
  const ratePct = r => (r == null ? 'None yet' : `${(Math.round(r * 1000) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`);
  const labelOf = (t, key) => { const v = (t.variants || []).find(x => x.key === key); return v ? v.label : `Variant ${String(key || '').toUpperCase()}`; };
  const pill = (c, st) => { const s = STATUS[st] || STATUS.draft; return c.pill(s[0], s[1]); };
  const flashHtml = c => { const f = flash; flash = ''; return f ? `<p class="pg-ab-flash" role="status">${c.esc(f)}</p>` : ''; };
  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

  function failed(c) {
    return `<div class="pg-ab">${Proto.loadError('optimize', 'ab') === 503 ? O().migrateCard(c, 'A/B tests need a database update') : O().errCard('the A/B tests')}${c.muted('<a href="#/optimize/ab">All tests</a>')}</div>`;
  }

  // ---------- The list ----------
  function leaderText(t) {
    if (t.status === 'draft') return 'Not started';
    if (t.status === 'won') return `${labelOf(t, t.winner)} won`;
    if (!t.leader) return 'No visitors yet';
    return `${t.leader.label}, ${O().pct(t.leader.pBest)} likely best`;
  }
  function listView(c, x) {
    const tests = Array.isArray(x.tests) ? x.tests : [], max = Number(x.maxRunning) || 5;
    const running = tests.filter(t => t.status === 'running').length;
    const btn = `<button type="button" class="btn primary pg-ab-new" data-ab-new>${c.icon('plus', '')}New test</button>`;
    const body = tests.length
      ? c.table({ cols: [{ label: 'Test' }, { label: 'Page' }, { label: 'Status' }, { label: 'Leading' }], rows: tests.map(t => [
          { html: `<a class="pg-ab-name" href="#/optimize/ab?id=${encodeURIComponent(t.id)}">${c.esc(t.name)}</a>`, sort: t.name },
          { html: `<code>${c.esc(t.controlPath)}</code>`, sort: t.controlPath },
          { html: pill(c, t.status), sort: t.status },
          { html: c.esc(leaderText(t)), sort: t.leader ? t.leader.pBest : -1 }
        ]) })
      : `<div class="pg-ab-empty">${c.empty('No tests yet. A test sends some visitors of one page to a second version of it and counts the leads each version brings.')}</div>`;
    return `<div class="pg-ab">${flashHtml(c)}${c.card({ title: 'Tests', icon: 'improve', right: `<span class="pg-ab-count">${c.esc(`${O().fmt(running)} of ${O().fmt(max)} running`)}</span>${btn}`, cls: 'pg-ab-list', body })}
      ${c.muted(`The site sends each visitor to the original page or a variant and keeps them there for 90 days. A test counts the visitors who became leads. ${NOINDEX}`)}</div>`;
  }

  // ---------- One test ----------
  function liftText(v) {
    if (v.key === 'a') return 'Baseline';
    const L = v.lift;
    if (!L || L.mean == null) return 'Not enough data';
    return `${signed(L.mean)}, likely between ${signed(L.low)} and ${signed(L.high)}`;
  }
  function verdictHtml(c, t, R) {
    const V = R.verdict || {}, missing = (Array.isArray(V.missing) ? V.missing : []).join('; ');
    if (t.status === 'won') return `<strong>${c.esc(labelOf(t, t.winner))} won.</strong> Declared ${c.esc(day(t.stoppedAt) || 'when the test ended')}.`;
    if (t.status === 'draft') return `<strong>Not started.</strong> Start it to split the visitors of <code>${c.esc(t.controlPath)}</code> between ${O().fmt((t.variants || []).length)} pages.`;
    if (V.state === 'winner') {
      const w = (R.variants || []).find(v => v.key === V.winner);
      return `<strong>${c.esc(labelOf(t, V.winner))} is the winner:</strong> ${c.esc(O().pct(w ? w.pBest : 0.95))} likely to be best.`;
    }
    if (t.status === 'stopped') return `<strong>Stopped before a clear result.</strong>${missing ? ` It still needed: ${c.esc(missing)}.` : ''}`;
    return `<strong>Keep running:</strong> ${c.esc(missing || 'No variant is 95% likely to be best yet')}.`;
  }
  function variantsTable(c, R) {
    const vs = Array.isArray(R.variants) ? R.variants : [];
    return c.table({ cols: [{ label: 'Variant' }, { label: 'Visitors', num: true }, { label: 'Leads', num: true }, { label: 'Conversion', num: true }, { label: 'Chance to be best', num: true }, { label: 'Lift against the original' }],
      rows: vs.map(v => {
        const r = rateOf(v), pb = Math.min(1, Math.max(0, Number(v.pBest) || 0));
        return [
          { html: `<span class="pg-ab-var"><b>${c.esc(v.label)}</b><code>${c.esc(v.path)}</code></span>`, sort: v.key },
          Number(v.visitors) || 0, Number(v.leads) || 0,
          { html: c.esc(ratePct(r)), sort: r == null ? -1 : r },
          { html: `<span class="pg-ab-pb"><b>${c.esc(O().pct(pb))}</b><span class="hm-bar" aria-hidden="true"><i style="transform:scaleX(${pb.toFixed(3)})"></i></span></span>`, sort: pb },
          { html: `<span class="pg-ab-lift">${c.esc(liftText(v))}</span>`, sort: v.lift && v.lift.mean != null ? v.lift.mean : -9 }
        ];
      }) });
  }

  // The conversion rate so far, by day: leads over visitors from the start to each day, one line per variant.
  function chartCard(c, t, R) {
    const daily = Array.isArray(R.daily) ? R.daily.filter(d => d && typeof d.day === 'string') : [];
    const vs = (Array.isArray(R.variants) ? R.variants : []).map((v, i) => ({ key: v.key, label: v.label, cls: 'ab-s' + Math.min(i, 2) }));
    if (daily.length < 2 || !vs.length) return c.card({ title: 'Conversion so far, by day', icon: 'traffic', body: c.empty(t.status === 'draft' ? 'The chart starts on the test\'s first day.' : 'The chart shows from the second day of the test.') });
    // The server sends running totals per day (ab.ts results), so each day's rate is read as it is.
    const data = {};
    vs.forEach(v => { data[v.key] = []; });
    daily.forEach(d => vs.forEach(v => {
      const e = d[v.key] || {}, visitors = Number(e.visitors) || 0, leads = Number(e.leads) || 0;
      data[v.key].push(visitors ? leads / visitors * 100 : null);
    }));
    const n = daily.length, all = vs.flatMap(v => data[v.key].filter(x => x != null));
    const ymax = Math.max(2, Math.ceil((Math.max(1, ...all) * 1.15) / 2) * 2);
    const X = i => i / (n - 1) * 100, Y = v => (1 - v / ymax) * 100;
    const one = v => (Math.round(v * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
    let lines = '', dots = '';
    vs.forEach(v => {
      const pts = data[v.key].map((y, i) => (y == null ? null : `${X(i).toFixed(2)},${Y(y).toFixed(2)}`)).filter(Boolean);
      if (pts.length > 1) lines += `<polyline class="ab-l ${v.cls}" points="${pts.join(' ')}" vector-effect="non-scaling-stroke"/>`;
      const last = data[v.key][n - 1];
      if (last != null) dots += `<i class="ab-dot ${v.cls}" style="left:${X(n - 1).toFixed(2)}%;top:${Y(last).toFixed(2)}%"></i>`;
    });
    const HGT = 200;
    const ends = vs.map(v => ({ v, y0: data[v.key][n - 1] })).filter(e => e.y0 != null).map(e => ({ ...e, y: Y(e.y0) / 100 * HGT })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 18);
    const over = ends.length ? ends[ends.length - 1].y - (HGT - 4) : 0; if (over > 0) ends.forEach(e => { e.y -= over; });
    const endl = ends.map(e => `<span class="ab-end" style="top:${e.y.toFixed(1)}px"><i class="ab-sw ${e.v.cls}"></i>${c.esc(e.v.label)} <b>${one(e.y0)}%</b></span>`).join('');
    const grid = [0, ymax / 2, ymax].map(v => `<i class="ab-g" style="top:${Y(v)}%"></i><span class="ab-y" style="top:${Y(v)}%">${one(v)}%</span>`).join('');
    const zones = daily.map((d, i) => {
      const tip = `<b>${c.esc(day(d.day))}</b>${vs.map(v => { const y = data[v.key][i]; return `<br>${c.esc(v.label)}: ${y == null ? 'no visitors yet' : one(y) + '%'}`; }).join('')}`;
      const w = 100 / (n - 1);
      return `<span class="ab-z" style="left:${Math.max(0, X(i) - w / 2).toFixed(2)}%;width:${(i === 0 || i === n - 1 ? w / 2 : w).toFixed(2)}%" data-tip="${c.esc(tip)}"></span>`;
    }).join('');
    const xl = daily.map((d, i) => `<span style="left:${X(i).toFixed(2)}%"${i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2) ? '' : ' class="odd"'}>${c.esc(day(d.day))}</span>`).join('');
    const legend = vs.map(v => `<span><i class="ab-sw ${v.cls}"></i>${c.esc(v.label)}</span>`).join('');
    const sentence = vs.map(v => `${v.label}: ` + data[v.key].map((y, i) => `${day(daily[i].day)} ${y == null ? 'no visitors' : one(y) + '%'}`).join(', ')).join('. ');
    return c.card({ title: 'Conversion so far, by day', icon: 'traffic', right: `<span class="ab-legend">${legend}</span>`, cls: 'ab-chartc', body: `<div class="ab-chart">
      <div class="ab-plot" role="img" aria-label="${c.esc(`Conversion rate from the start of the test to each day. ${sentence}`)}"><div class="ab-pa">${grid}<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines}</svg>${dots}${zones}</div><div class="ab-gut" aria-hidden="true">${endl}</div></div>
      <div class="ab-px" aria-hidden="true">${xl}</div></div>` });
  }

  // middleware.ts is installed only while a test runs and matches only its original page (core/edge/README.md).
  const matcherLine = p => `matcher: [${[p].concat(p !== '/' ? [p + '/'] : []).map(x => `'${x}'`).join(', ')}]`;
  function setupCard(c, t, R) {
    const p = t.controlPath, line = c.esc(matcherLine(p)), sp = R.split;
    if (t.status === 'draft') return c.card({ title: 'Before you start', icon: 'check', cls: 'pg-ab-setup', body: `<ol>
      <li>Publish each variant page with <code>noindex</code> and a canonical link to <code>${c.esc(p)}</code>, out of the sitemap and menus.</li>
      <li>In the same deploy, add <code>middleware.ts</code> at the site root (a copy of <code>analytics/edge/ab-middleware.ts</code>) with <code>${line}</code>. Use only the paths your site serves.</li>
      <li>Then start the test. Only <code>${c.esc(p)}</code> pays for the split; the rest of the site is untouched.</li></ol>` });
    if (t.status === 'running' && sp && sp.ok === false) return `<div class="card pg-ab-setup pg-ab-warn" role="status"><p><b>Visitors to <code>${c.esc(p)}</code> are not being split.</b> ${c.esc(O().plural(Number(sp.unassigned) || 0, 'visitor'))} saw it since the start without a version. Check that <code>middleware.ts</code> is deployed at the site root with <code>${line}</code>.</p></div>`;
    if (t.status === 'won' || t.status === 'stopped') return c.muted(`When the site no longer needs the split, remove middleware.ts (or ${p} from its matcher) in the next deploy, so page views stop paying for it.`);
    return '';
  }

  function testView(c, x) {
    const t = x.test, R = x.results || {}, st = t.status;
    const ran = R.days != null && st !== 'draft' ? `, ${O().plural(Number(R.days) || 0, 'day')} so far` : '';
    const when = st === 'draft' ? `Created ${c.esc(day(t.createdAt))}.` : `Started ${c.esc(day(t.startedAt))}${st === 'running' ? c.esc(ran) : t.stoppedAt ? `, ended ${c.esc(day(t.stoppedAt))}` : ''}.`;
    const split = (t.variants || []).map(v => `${v.label} ${v.weight}%`).join(', ');
    const id = c.esc(t.id);
    const acts = [
      st === 'draft' ? `<button type="button" class="btn primary" data-ab-start="${id}">${c.icon('play', '')}Start test</button>` : '',
      st === 'running' ? `<button type="button" class="btn" data-ab-stop="${id}">Stop test</button>` : '',
      st === 'running' || st === 'stopped' ? `<button type="button" class="btn${R.verdict && R.verdict.state === 'winner' ? ' primary' : ''}" data-ab-winner="${id}">${c.icon('check', '')}Declare winner</button>` : '',
      st === 'draft' ? `<button type="button" class="btn danger" data-ab-delete="${id}">Delete draft</button>` : ''
    ].filter(Boolean).join('');
    const head = c.card({ title: t.name, icon: 'improve', right: pill(c, st), cls: 'pg-ab-head', body: `<p>Original page <code>${c.esc(t.controlPath)}</code>. ${when} Split: ${c.esc(split)}.</p>${acts ? `<div class="pg-ab-acts">${acts}</div>` : ''}` });
    const V = R.verdict || {}, win = st === 'won' || V.state === 'winner';
    const verdict = `<div class="card hl pg-ab-verdict"><div><small>Verdict</small><p>${verdictHtml(c, t, R)}</p>${win ? `<p class="pg-ab-now"><strong>What to do now:</strong> make the winning page the control in your site's code and remove middleware.ts in the same deploy${st !== 'won' ? ', then declare the winner here' : ''}.</p>` : ''}</div></div>`;
    const table = c.card({ title: 'Results by variant', icon: 'rank', right: c.esc('Leads are the goal'), body: variantsTable(c, R) + c.muted('Chance to be best is how likely each page is to have the highest conversion rate, given the visitors and leads so far. Lift is the difference from the original, with the range it most likely falls in (90% likely).') });
    return `<div class="pg-ab">${flashHtml(c)}<p class="pg-ab-back"><a href="#/optimize/ab">All tests</a></p>${head}${setupCard(c, t, R)}${verdict}${table}${chartCard(c, t, R)}${c.muted(NOINDEX)}</div>`;
  }

  function abPage(ctx) {
    const { c, x } = ctx;
    if (!x || typeof x !== 'object') return failed(c);
    if (x.test && typeof x.test === 'object') return testView(c, x);
    return listView(c, x);
  }

  // ---------- New test ----------
  const pathProblem = (v, what) => {
    if (!v) return `Enter the ${what}, for example /pricing.`;
    if (!v.startsWith('/') || v.startsWith('//')) return `The ${what} starts with one /, for example /pricing.`;
    if (/[\s?#]/.test(v)) return `Use the path only for the ${what}, with no spaces, ? or #.`;
    if (/^\/(admin|api)(\/|$)/.test(v)) return `The ${what} cannot be under /admin or /api.`;
    return '';
  };
  function openNew(opener, x) {
    const c = Proto.c, u = ++seq, st = { touched: false, saving: false };
    const s = Proto.sheet({ opener, title: 'New test', saveLabel: 'Create draft', rerender: false,
      dirty: () => [nameEl, ctlEl, bEl, cEl].some(el => el.value.trim()),
      onSave: ({ err }) => {
        if (st.saving) return false;
        const name = nameEl.value.trim().replace(/\s+/g, ' '), ctl = ctlEl.value.trim(), pb = bEl.value.trim(), pc = cEl.value.trim();
        const paths = [ctl, pb].concat(pc ? [pc] : []), ws = weightEls().slice(0, paths.length);
        if (!name) { err('Give the test a name.', nameEl); return false; }
        if (name.length > NAME_MAX) { err(`Keep the name to ${NAME_MAX} characters or fewer.`, nameEl); return false; }
        for (const [el, what] of [[ctlEl, 'original page'], [bEl, 'Variant B page']].concat(pc ? [[cEl, 'Variant C page']] : [])) {
          const p = pathProblem(el.value.trim(), what); if (p) { err(p, el); return false; }
        }
        if (new Set(paths).size !== paths.length) { err('Each page in a test must be a different path.', pb === ctl ? bEl : cEl); return false; }
        const nums = ws.map(el => Number(el.value));
        const bad = ws.find((el, i) => !/^\d+$/.test(el.value.trim()) || nums[i] < 1 || nums[i] > 99);
        if (bad) { err('Each share is a whole percent from 1 to 99.', bad); return false; }
        if (nums.reduce((a, b) => a + b, 0) !== 100) { err('The shares must add up to 100%.', ws[ws.length - 1]); return false; }
        const labels = ['Original', 'Variant B', 'Variant C'];
        const payload = { name, controlPath: ctl, variants: paths.map((p, i) => ({ key: 'abc'[i], label: labels[i], path: p, weight: nums[i] })) };
        st.saving = true; busy(true);
        Proto.saveAbTest(payload).then(r => {
          st.saving = false; busy(false);
          if (!r.ok) { err(r.message || 'Could not save. Try again.', fieldEl(r.field)); return; }
          const t = r.body && r.body.test;
          flash = 'Draft saved. Check the variant pages, then start the test.';
          s.close();
          if (t && t.id) Proto.navigate(`optimize/ab?id=${encodeURIComponent(t.id)}`); else reload();
        });
        return false;
      } });
    const body = s.body, save = s.host.querySelector('[data-save]'), saveText = save.textContent;
    const busy = on => { save.textContent = on ? 'Saving' : saveText; if (on) save.setAttribute('aria-disabled', 'true'); else save.removeAttribute('aria-disabled'); };
    const id = k => `ab${u}-${k}`;
    const field = (k, label, ph, help) => `<div><label class="fl" for="${id(k)}">${label}</label><input id="${id(k)}" type="text" list="${id('pages')}" maxlength="300" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="${c.esc(ph)}"${help ? ` aria-describedby="${id(k + 'h')}"` : ''}>${help ? `<p class="fe-help" id="${id(k + 'h')}">${help}</p>` : ''}</div>`;
    const w = (k, label, v) => `<div class="ab-w"><label class="fl" for="${id('w' + k)}">${label}</label><div class="fe-pct"><input id="${id('w' + k)}" data-w="${k}" type="number" inputmode="numeric" min="1" max="99" step="1" value="${v}"><span aria-hidden="true">%</span></div></div>`;
    body.innerHTML = `<div><label class="fl" for="${id('name')}">Name</label><input id="${id('name')}" type="text" maxlength="${NAME_MAX}" autocomplete="off" placeholder="Pricing headline"></div>
      <div class="fx-sec"><h3>Pages</h3><p>Pick a page from the list or type its path. The variant pages must already be live.</p>
        <div class="ab-paths">${field('ctl', 'Original page', '/pricing')}${field('b', 'Variant B page', '/pricing-b')}${field('c', 'Variant C page (optional)', 'Leave blank for two pages')}</div>
        <datalist id="${id('pages')}"></datalist>
        <p class="fe-help">${NOINDEX}</p></div>
      <div class="fx-sec"><h3>Split</h3><p>The share of visitors each page gets.</p>
        <div class="ab-ws">${w('a', 'Original', 50)}${w('b', 'Variant B', 50)}${w('c', 'Variant C', 0)}</div><p class="fe-help" id="${id('sum')}" aria-live="polite"></p></div>`;
    const nameEl = body.querySelector('#' + id('name')), ctlEl = body.querySelector('#' + id('ctl')), bEl = body.querySelector('#' + id('b')), cEl = body.querySelector('#' + id('c'));
    const weightEls = () => [...body.querySelectorAll('[data-w]')];
    const cBox = body.querySelector(`#${id('wc')}`).closest('.ab-w'), sum = body.querySelector('#' + id('sum'));
    const fieldEl = f => {
      if (f === 'name') return nameEl;
      if (f === 'controlPath' || f === 'variants.0.path') return ctlEl;
      const m = /^variants\.(\d)\.(path|weight)$/.exec(f || '');
      if (m) return m[2] === 'path' ? [ctlEl, bEl, cEl][+m[1]] || bEl : weightEls()[+m[1]] || null;
      return f === 'variants' ? bEl : null;
    };
    // The split follows the number of pages until someone changes it: 50/50, or 34/33/33 with a third page.
    const sync = () => {
      const three = !!cEl.value.trim(), [wa, wb, wc] = weightEls();
      cBox.hidden = !three;
      if (!st.touched) { wa.value = three ? 34 : 50; wb.value = three ? 33 : 50; wc.value = three ? 33 : 0; }
      const total = (three ? [wa, wb, wc] : [wa, wb]).reduce((a, el) => a + (Number(el.value) || 0), 0);
      sum.textContent = total === 100 ? 'Adds up to 100%.' : `Adds up to ${total}%. Make it 100%.`;
    };
    cEl.addEventListener('input', sync);
    weightEls().forEach((el, i) => el.addEventListener('input', () => {
      st.touched = true;
      // With two pages, the other share follows.
      if (!cEl.value.trim() && i < 2 && /^\d+$/.test(el.value) && +el.value >= 1 && +el.value <= 99) weightEls()[1 - i].value = 100 - +el.value;
      sync();
    }));
    sync();
    // The pages to pick from: the site's sitemap, then the pages with clicks.
    const dl = body.querySelector('#' + id('pages'));
    const fill = list => { dl.innerHTML = [...new Set(list)].slice(0, 300).map(p => `<option value="${c.esc(p)}"></option>`).join(''); };
    const known = (x && Array.isArray(x.tests) ? x.tests.map(t => t.controlPath) : []);
    fill(known);
    (Proto.sitePages ? Proto.sitePages() : Promise.resolve({ paths: [] })).then(r => fill(known.concat(r && Array.isArray(r.paths) ? r.paths : []))).catch(() => {});
    return s;
  }

  // ---------- Start, Stop, Declare winner, Delete draft ----------
  async function act(id, action, body, said) {
    const r = await Proto.abAction(id, action, body);
    flash = r.ok ? said : (r.message || 'Could not do that. Try again.');
    reload();
  }
  function openWinner(opener, x) {
    const c = Proto.c, t = x.test, R = x.results || {}, u = ++seq;
    const vs = Array.isArray(R.variants) && R.variants.length ? R.variants : (t.variants || []);
    const pick = (R.verdict && R.verdict.winner) || (vs.slice().sort((a, b) => (Number(b.pBest) || 0) - (Number(a.pBest) || 0))[0] || {}).key;
    const s = Proto.sheet({ opener, title: 'Declare a winner?', saveLabel: 'Declare winner', rerender: false, onSave: ({ err }) => {
      const on = s.body.querySelector('input[name="ab-win"]:checked');
      if (!on) { err('Pick the page that won.'); return false; }
      act(t.id, 'winner', { key: on.value }, `${labelOf(t, on.value)} is marked as the winner. Make it the control in the site's code, then stop the test.`);
      return true;
    } });
    s.host.querySelector('.fx').classList.add('fx-small');
    s.body.innerHTML = `<p class="pg-ab-p">The test ends and everyone sees the original page again until the site's code changes.</p>
      <fieldset class="gsc-props ab-win"><legend class="sr-only">The page that won</legend>${vs.map(v => `<label class="gsc-prop" for="ab${u}-${c.esc(v.key)}"><input type="radio" name="ab-win" id="ab${u}-${c.esc(v.key)}" value="${c.esc(v.key)}"${v.key === pick ? ' checked' : ''}><span><b>${c.esc(v.label)}</b><small>${c.esc(v.path)}${v.pBest != null ? `, ${O().pct(v.pBest)} likely best` : ''}</small></span></label>`).join('')}</fieldset>`;
    return s;
  }

  function hydrate(root, ctx) {
    if (ctx.group !== 'optimize' || ctx.page !== 'ab' || !ctx.x) return;
    const x = ctx.x, t = x.test;
    const on = (sel, fn) => root.querySelectorAll(sel).forEach(b => b.addEventListener('click', () => fn(b)));
    on('[data-ab-new]', b => openNew(b, x));
    if (!t) return;
    const pages = (t.variants || []).map(v => v.path).join(', ');
    on('[data-ab-start]', b => Proto.confirm({ opener: b, title: 'Start this test?', confirmLabel: 'Start test',
      text: `Visitors to <code>${Proto.c.esc(t.controlPath)}</code> are split between ${Proto.c.esc(pages)} from now on. Check that every variant page is live, noindex, and has a canonical link to the original page.`,
      onConfirm: () => act(t.id, 'start', undefined, 'The test is running. Results show as visitors arrive.') }));
    on('[data-ab-stop]', b => Proto.confirm({ opener: b, title: 'Stop this test?', confirmLabel: 'Stop test',
      text: 'Everyone sees the original page again. The results so far are kept.', onConfirm: () => act(t.id, 'stop', undefined, 'The test is stopped. Everyone sees the original page.') }));
    on('[data-ab-delete]', b => Proto.confirm({ opener: b, title: 'Delete this draft?', confirmLabel: 'Delete draft',
      text: 'It has not run, so no results are lost. This cannot be undone.',
      onConfirm: async () => {
        const r = await Proto.deleteAbTest(t.id);
        flash = r.ok ? `Deleted the draft ${t.name}.` : (r.message || 'Could not delete. Try again.');
        if (r.ok) Proto.navigate('optimize/ab'); else reload();
      } }));
    on('[data-ab-winner]', b => openWinner(b, x));
  }

  function load(page) {
    if (page !== 'ab') return null;
    const id = (Proto.query || {}).id;
    return id && /^[a-z0-9]{1,40}$/.test(id) ? Proto.abTest(id) : Proto.abTests();
  }

  Proto.addPages('optimize', { pages: { ab: abPage }, hydrate, load });
})();
