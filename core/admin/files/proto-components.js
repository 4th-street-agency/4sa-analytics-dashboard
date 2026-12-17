/* Shared components for the prototype. Pure string builders, no DOM, so node can smoke-test pages.

   Page modules register like this (one file per group, see page-*.js):

     Proto.register('traffic', {
       summary(ctx) { return html },                 // group summary page
       pages: { sources(ctx) { return html }, ... }, // one builder per sub page id
       hydrate(root, ctx) { }                        // optional, local interactivity after render
     });

   ctx = { p: days (7, 28, 90 or a custom 1 to 365), d: Proto.data(p), c: Proto.c, role: 'team'|'client', group, page, query }
   ctx.query (also Proto.query) is the URL query as an object, for example #/improve/ideas?idea=i4&p=28 gives { idea: 'i4', p: '28' }.

   Navigation: give any element data-go="group" or data-go="group/page" and the app navigates on click.
   data-go may carry its own query (data-go="improve/ideas?idea=i4"); the app keeps it and adds the current period.
   A card is clickable ONLY when it opens a sub page or a modal. Pass go to card() and it gets the hover.

   Shell helpers in proto-app.js:
     Proto.sheet({opener, title, saveLabel, onSave})   onSave({err}) returns true to close. err(message) shows the message;
                                                    err(message, field) also marks that field invalid and focuses it.
     Proto.confirm({opener, title, text, confirmLabel, onConfirm})
     Proto.redraw(container, html)                  sets innerHTML, hydrates, and puts focus back on the element with the
                                                    same id or data-k it had before (use instead of innerHTML + hydrate)
     Proto.hydrate(root)  Proto.rerender()  Proto.query
     Optional module hook badges(ctx) returns { pageId: count } for the menu badges of that group.

   Components (all return HTML strings):
     c.hl(html)                                   Highlights card, html may contain <strong>
     c.tiles([tile,...])                          grid of up to 4 tiles (3 or 2 also fine)
     c.tile({label, icon, value, unit, delta, spark, go})   delta = ['up'|'down'|'flat', 'Up 8'] or ['up', 'Up 6, small sample', 'small']
     c.card({title, icon, go, link, body, cls, right})      generic card; link = text before the chevron
     c.row('21'|'12'|'11'|'111'|'1', ...cards)    layout row
     c.bars({series, unit:'day'|'week'|'hour', noun:'lead', short, stack:[{name, values}]})  bar chart body; says "Each bar is one week" for week
     c.byUnit(unit)                               'by day' | 'by week' | 'by hour', for card titles such as `Leads ${c.byUnit(d.unit)}`
     c.list(rows, {max})                          rows = [[name, value, sub?]] ranked list with inline bars
     c.table({cols, rows, max, sort})             cols = [{label, num, bar, strong, srOnly}], rows = [[...]] (raw values; strings or numbers)
                                                  srOnly: the header label is read by screen readers but not shown.
                                                  Below a 640px frame each row becomes two lines: the first text column and
                                                  the key number (bar column, else sort column, else first number) on line 1,
                                                  every other field with its label on line 2.
     c.seg(name, options, active)                 segmented control; panes are elements with data-pane="name:value"
     c.pill(kind, text)                           kind = good|warn|bad|neutral|acc
     c.ring(score)                                0 to 100 score ring, colored by Google thresholds
     c.delta(pair)                                inline delta; a third element 'small' renders it gray with its arrow
     c.target({rate, target, steps, name})        Target card body: the rate and its pill, then c.halfFunnel(steps) from 2
                                                  steps; steps = [[name, count, targetPct?]]; name = a line above the rate
     c.halfFunnel(steps, {h, big})                the funnel left to right, one image with the whole funnel as its label
     c.scoreRing(score)                           small 0 to 100 ring: green from 40, amber 20 to 39, red under 20, None for null
     c.dot(state) c.resultPill(state, position, answer)   cited | named | absent | none | unchecked, as a dot or a pill
                                                  ("Cited, #2"). answer = { place, placeOf, cited }: with a place (1 is the
                                                  first business the answer recommends) the pill is "1st", "2nd" and so on,
                                                  with a link icon when the answer also cites the site
     c.placePill(answer)                          that "1st" pill, or '' when there is no place
     c.ordinal(n)                                 1st, 2nd, 3rd, 11th
     c.resultRank(answer)                         a number to sort answers by, the best highest. Follows the points of one
                                                  answer: first or cited, then second or third, then named, then not found
     c.bestAnswer(prompt)                         the prompt's best latest answer, { state } alone when it has none
     c.propLabel(id)                              a Search Console property as people read it
     c.copyBtn(text, {kind})                      "Copy prompt for agent"; the app copies text to the clipboard
     c.removedList({removed, operators})          the removed keywords with Put back (data-kw-restore), 12 and the rest on request,
                                                  and the count of operator queries left out; empty string for none
     c.sourceBar(counts, {check, counts})         visits by source as one bar and Google's share; counts in the order of
                                                  c.SOURCES (Google, Bing, AI, Direct, Other); counts: true lists them too
     c.posLine(weeks)                             position by week as a line, better is higher; empty string for no weeks
     c.posDelta(cur, prev) c.numDelta(cur, prev)  position change (a smaller number is up) and count change
     c.groupTable({cls, cols, groups, sort})      grouped table with a sticky header and sticky group bands (see below)
     c.funnel(steps)                              steps = [[name, count, targetPct?]]
     c.note(text) c.muted(text) c.empty(text)
     c.locked({title, body, action, level})       locked or not-configured state; level = heading level, default 3
     c.setup(key, text)                           the one step that unlocks a locked card: a link to that connection on
                                                  Settings, Connections (#/settings/connections?setup=key), which scrolls
                                                  to its row; key 'site' opens Your site
     c.btn(text, {kind, team, icon, attrs})       kind = primary|quiet; team = true hides it for Client
     c.icon(name)                                 names in Proto.ICONS
     c.pageLink(path)                             a page's path, linked to that page's card on the Page map; text when it is
                                                  not a path. In c.list, the first column may be { html } (c.pageLink's)
     Proto.sheetStyle(id, style)                  a page's <style>, kept on the document once, so a sheet that can open from
                                                  another page is styled there too
     c.fmt(n)                                     1,302
   Copy rule: plain words, no em or en dashes. */
(function (G) {
  const P = G.Proto = G.Proto || {};
  P.pages = P.pages || {};
  P.register = (group, def) => { P.pages[group] = def; };

  P.sheetStyle = (id, style) => {
    if (typeof document === 'undefined' || !document.head || document.head.querySelector(`style[data-sheet="${id}"]`)) return;
    const el = document.createElement('style'); el.dataset.sheet = id; el.textContent = String(style).replace(/<\/?style>/g, '');
    document.head.appendChild(el);
  };

  const ICONS = P.ICONS = {
    sum: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
    leads: '<rect x="3.5" y="5.5" width="17" height="13" rx="3"/><path d="M4 7.5l8 5.5 8-5.5"/>',
    form: '<path d="M6 3h9l4 4v14H6z"/><path d="M9 12h7M9 16h5"/>',
    phone: '<path d="M5 4h3l2 5-2.5 1.5a11 11 0 0 0 6 6L15 14l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="3"/><path d="M4 7.5l8 5.5 8-5.5"/>',
    traffic: '<path d="M4 19V10M10 19V5M16 19v-6M20 19H3"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    cursor: '<path d="M5 3l14 7-6 2-2 6z"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    rank: '<path d="M8 21V11M16 21V5M12 21v-6M4 21h16"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    ai: '<path d="M12 3.5l1.8 5 5 1.8-5 1.8-1.8 5-1.8-5-5-1.8 5-1.8z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
    bot: '<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/>',
    improve: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/>',
    idea: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
    flame: '<path d="M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-3 2-4 2-7 1.5 1 2 2 2 3 1-1.5 1-4 1-6z"/>',
    play: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    link: '<path d="M10 14a4.5 4.5 0 0 0 6.5.3l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.5-.3l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    // A gear, not a sun: a toothed ring around the hub.
    gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.5 4.5L20 16"/><path d="M20 21v-5h-5"/>',
    star: '<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z"/>',
    chevR: '<path d="M9 6l6 6-6 6"/>',
    device: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18h2"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    map: '<path d="M9 4.5L3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5z"/><path d="M9 4.5v13M15 6.5v13"/>',
    page: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/>'
  };
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const fmt = x => typeof x === 'number' ? x.toLocaleString('en-US') : x;
  const arrow = d => d === 'up' ? '&#9650;' : d === 'down' ? '&#9660;' : '&#9644;';
  // The result words, the same everywhere: [pill kind, word].
  const RESULT = { cited: ['cited', 'Cited'], named: ['named', 'Named'], absent: ['neutral', 'Not found'], none: ['warn', 'No answer'], unchecked: ['', 'Not checked'] };

  const isPlace = n => Number.isInteger(n) && n > 0;
  const isCited = a => a.cited === true || a.state === 'cited';

  const c = P.c = {
    esc, fmt,
    icon: (name, cls = 'ic2') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`,
    // pair = [dir, text] or [dir, text, 'small']; the small form is gray but keeps the direction's arrow.
    delta: pair => pair ? `<span class="delta ${esc(pair[0])}${pair[2] === 'small' ? ' small' : ''}"><span aria-hidden="true">${arrow(pair[0])}</span> ${esc(pair[1])}</span>` : '',
    byUnit: unit => unit === 'week' ? 'by week' : unit === 'hour' ? 'by hour' : 'by day',
    hl: (html, label = 'Highlights', action) => `<div class="card hl"><div><small>${esc(label)}</small><p>${html}</p></div>${action ? `<div class="hl-act">${action}</div>` : ''}</div>`,
    tiles: arr => `<div class="tiles${arr.length === 3 ? ' n3' : arr.length === 2 ? ' n2' : ''}">${arr.join('')}</div>`,
    tile: ({ label, icon, value, unit, delta, spark, go }) => {
      // A number never breaks and shrinks to fit its tile; a word or path value (Even, Tie, /contact) and the caption wrap.
      const num = typeof value === 'number';
      // KPI tiles keep sparklines, overriding the no-sparkline rule for app screens.
      const sp = spark && spark.length ? (() => { const s = spark.slice(-14), m = Math.max(...s, 1); return `<div class="spark">${s.map(v => `<i style="transform:scaleY(${Math.max(v / m, 0.08).toFixed(3)})"></i>`).join('')}</div>`; })() : '';
      return c.card({ title: label, icon, go, link: go ? '' : null, body: `<div class="v${num ? ' num' : ''}"${num ? ` style="--len:${String(fmt(value)).length}"` : ''}><span class="vn">${esc(fmt(value))}</span>${unit ? `<small>${esc(unit)}</small>` : ''}</div><div class="tfoot">${c.delta(delta)}${sp}</div>`, bodyRaw: true });
    },
    card: ({ title, icon, go, link, body, cls = '', right, bodyRaw }) => {
      const r = go ? `<span class="r">${link ? esc(link) : ''}${c.icon('chevR', '')}</span>` : (right ? `<span class="r">${right}</span>` : '');
      const head = title ? `<div class="lab"><span>${icon ? c.icon(icon) : ''}${esc(title)}</span>${r}</div>` : '';
      return `<div class="card${go ? ' go' : ''} ${cls}"${go ? ` data-go="${esc(go)}" role="link" tabindex="0"` : ''}>${head}${bodyRaw ? body : `<div class="cbody">${body || ''}</div>`}</div>`;
    },
    row: (layout, ...cards) => `<div class="row l${layout}">${cards.join('')}</div>`,
    bars: ({ series, unit = 'day', noun = 'lead', short, stack, end = '2026-10-20' }) => {
      const data = stack ? { stack } : { series };
      const dense = (stack ? stack[0].values.length : series.length) > 40;
      const legend = stack ? `<div class="legend">${stack.map((s, i) => `<span><i class="s${i}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
      const note = unit === 'week' ? '<p class="cunit">Each bar is one week</p>' : '';
      // The drawn parts are aria-hidden; the app adds a visually hidden data table and a live region when it draws.
      return `<div class="chart${short ? ' short' : ''}${dense ? ' dense' : ''}" data-chart='${esc(JSON.stringify(data))}' data-unit="${unit}" data-noun="${esc(noun)}" data-end="${end}"><div class="gl" aria-hidden="true"></div><div class="bars" aria-hidden="true"></div><div class="xl" aria-hidden="true"></div><div class="tip" aria-hidden="true"></div></div>${note}${legend}`;
    },
    pageLink: path => (typeof path === 'string' && path.startsWith('/') ? `<a class="itemlink" href="#/page-map?page=${esc(encodeURIComponent(path))}">${esc(path)}</a>` : esc(path == null ? '' : path)),
    list: (rows, { max } = {}) => {
      const top = max ? rows.slice(0, max) : rows, m = Math.max(...top.map(r => +String(r[1]).replace(/[^0-9.]/g, '') || 0), 1);
      return `<div class="rows">${top.map(([name, v, sub]) => `<div class="r"><span>${name && typeof name === 'object' ? name.html : esc(name)}</span><b>${esc(fmt(v))}</b><div class="bar"><i style="transform:scaleX(${((+String(v).replace(/[^0-9.]/g, '') || 0) / m).toFixed(3)})"></i></div>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>`).join('')}</div>`;
    },
    table: ({ cols, rows, max, sort }) => {
      const barCol = cols.findIndex(col => col.bar);
      const bm = barCol >= 0 ? Math.max(...rows.map(r => +r[barCol] || 0), 1) : 1;
      // Two-line rows on narrow frames: identity is the first text column, the key number is the bar column,
      // else the sorted column when it is a number, else the first number column.
      const idCol = Math.max(0, cols.findIndex(col => !col.num));
      let keyCol = barCol >= 0 ? barCol : (typeof sort === 'number' && cols[sort] && cols[sort].num ? sort : cols.findIndex(col => col.num));
      if (keyCol === idCol) keyCol = -1;
      const body = rows.map((r, ri) => `<tr${max && ri >= max ? ' hidden data-more' : ''}>${r.map((v, i) => {
        const col = cols[i] || {};
        const cls = [col.num ? 'num' : '', i === barCol ? 'barcell' : '', col.strong ? 'strong' : '', i === idCol ? 'k-id' : i === keyCol ? 'k-key' : ''].filter(Boolean).join(' ');
        const style = i === barCol ? ` style="--w:${((+v || 0) / bm * 100).toFixed(1)}%"` : '';
        const raw = v && typeof v === 'object' && 'html' in v ? v.html : esc(fmt(v));
        const sortv = typeof v === 'object' && v && 'sort' in v ? v.sort : v;
        const lab = i !== idCol && i !== keyCol && col.label && !col.srOnly ? ` data-label="${esc(col.label)}"` : '';
        return `<td${cls ? ` class="${cls}"` : ''}${style}${lab} data-v="${esc(sortv)}">${raw}</td>`;
      }).join('')}</tr>`).join('');
      const head = cols.map((col, i) => {
        const inner = !col.label ? '' : col.srOnly ? `<span class="sr-only">${esc(col.label)}</span>` : `<button type="button" class="thb">${esc(col.label)}</button>`;
        return `<th scope="col"${col.num ? ' class="num"' : ''}${sort === i ? ' aria-sort="descending"' : ''} data-col="${i}">${inner}</th>`;
      }).join('');
      const more = max && rows.length > max ? `<button class="more" data-showmore>Show all ${rows.length}</button>` : '';
      return `<div class="tblwrap"><table class="tbl tl" data-sortable><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${more}`;
    },
    // Segmented control: a group of toggle buttons (aria-pressed). One tab stop; Left and Right move between options.
    seg: (name, options, active) => `<div class="lseg" data-seg="${esc(name)}" role="group"><span class="thumb" aria-hidden="true"></span>${options.map(o => { const [val, lab] = Array.isArray(o) ? o : [o, o]; const on = String(val) === String(active); return `<button type="button" data-val="${esc(val)}"${on ? ' class="on"' : ''} aria-pressed="${on}" tabindex="${on ? 0 : -1}">${esc(lab)}</button>`; }).join('')}</div>`,
    pill: (kind, text) => `<span class="pill ${kind}">${esc(text)}</span>`,
    ring: score => `<span class="ring ${score >= 90 ? '' : score >= 50 ? 'warn' : 'bad'}" style="--s:${score}" title="Score ${score} of 100">${score}</span>`,
    // Target card body: the rate and its pill, then the funnel as a half funnel read left to right.
    // steps = [[name, count, targetPct?], ...]; name is a line above the rate, such as the pinned funnel's name.
    target: ({ rate, target, steps, name }) => {
      const ok = rate >= target;
      const head = `${name ? `<p class="tg-name">${esc(name)}</p>` : ''}<div class="tg-top"><div class="big2">${rate}<small>%</small></div>${ok ? c.pill('good', '\u2713 On target') : c.pill('warn', `\u25BC Under ${target}% target`)}</div>`;
      return !steps || steps.length < 2 ? head : head + c.halfFunnel(steps, { h: 92 });
    },
    // Half funnel, left to right. Each step is a bar as tall as its count; the slope between two bars is who continued.
    // Over each later step: its count and the rate that continued, amber with an arrow when under that step's target
    // (big adds "target n%" under the rate). The drawing is one image; its aria-label says the whole funnel in words.
    halfFunnel: (steps, { h = 96, big = false } = {}) => {
      const n = steps.length, first = steps[0][1] || 1;
      const bw = 100 / (n + 0.8 * (n - 1)), g = bw * 0.8;
      const x = i => i * (bw + g), hp = v => Math.min(v / first, 1) * 100;
      const al = i => i === 0 ? 'a0' : i === n - 1 ? 'a1' : 'am';
      // Each count and name sits in its own cell, centered on its bar and split from its neighbors at the midpoint between
      // bars, so neighboring words never overlap: the first and last cells start and end at the card's edges.
      const mid = i => x(i) + bw / 2 + (bw + g) / 2, cols = steps.map((s, i) => ((i === n - 1 ? 100 : mid(i)) - (i ? mid(i - 1) : 0)).toFixed(2) + '%').join(' ');
      const rateOf = i => Math.round(steps[i][1] / (steps[i - 1][1] || 1) * 100);
      const sentence = steps.map((s, i) => `${s[0]} ${fmt(s[1])}` + (i ? ` (${rateOf(i)}% continued${s[2] ? `, target ${s[2]}%` : ''})` : '')).join(', then ');
      let slopes = '', bars = '';
      steps.forEach(([name, count], i) => {
        bars += `<div class="hf-bar${count ? '' : ' zero'}" style="left:${x(i).toFixed(2)}%;width:${bw.toFixed(2)}%;height:${hp(count).toFixed(2)}%" data-tip="${esc(`<b>${esc(fmt(count))}</b> ${esc(name)}`)}"></div>`;
        if (i < n - 1) {
          const x0 = x(i) + bw, x1 = x(i + 1), y0 = 100 - hp(count), y1 = 100 - hp(steps[i + 1][1]), t = steps[i + 1][2];
          slopes += `<polygon class="slope" points="${x0.toFixed(2)},${y0.toFixed(2)} ${x1.toFixed(2)},${y1.toFixed(2)} ${x1.toFixed(2)},100 ${x0.toFixed(2)},100" data-tip="${esc(`<b>${rateOf(i + 1)}%</b> continued to ${esc(steps[i + 1][0])}${t ? `, target ${t}%` : ''}`)}"></polygon>`;
        }
      });
      const pillOf = i => {
        if (!i) return '';
        const r = rateOf(i), t = steps[i][2], under = t && r < t;
        return `<em class="hf-pill${under ? ' under' : ''}">${under ? '&#9660;' : ''}${r}%</em>${big && t ? `<small class="hf-tgt">target ${t}%</small>` : ''}`;
      };
      const nums = steps.map((s, i) => `<span class="${al(i)}"><b>${esc(fmt(s[1]))}</b>${pillOf(i)}</span>`).join('');
      const names = steps.map((s, i) => `<span class="${al(i)}">${esc(s[0])}</span>`).join('');
      return `<div class="hf" role="img" aria-label="${esc(sentence)}" style="--hfc:${cols}"><div class="hf-row n" aria-hidden="true">${nums}</div><div class="hf-plot" style="--hfh:${h}px" aria-hidden="true"><svg viewBox="0 0 100 100" preserveAspectRatio="none">${slopes}</svg>${bars}</div><div class="hf-row l" aria-hidden="true">${names}</div></div>`;
    },
    // Score ring for a topic or a query: green from 40, amber 20 to 39, red under 20, "None" when there is no score.
    scoreRing: s => s == null || isNaN(s) ? '<span class="muted">None</span>' : `<span class="ring sm ${s >= 40 ? '' : s >= 20 ? 'warn' : 'bad'}" style="--s:${+s}" title="Score ${+s} of 100">${+s}</span>`,
    // A result dot: cited, named, absent (Not found), none (No answer) or unchecked (Not checked), with the word for screen readers.
    dot: state => `<span class="sd ${esc(RESULT[state] ? state : 'unchecked')}" aria-hidden="true"></span><span class="sr-only">${(RESULT[state] || RESULT.unchecked)[1]}</span>`,
    // The result as a pill, "Cited, #2" when cited with a position. No answer and Not checked are plain words.
    ordinal: n => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'),
    placePill: a => {
      if (!a || !isPlace(a.place)) return '';
      const nth = c.ordinal(a.place), of = isPlace(a.placeOf) && a.placeOf >= a.place ? ` of ${a.placeOf}` : '', cited = isCited(a);
      return `<span class="pill ${a.place === 1 || cited ? 'cited' : 'named'}" title="Recommended ${nth}${of}${cited ? ', website cited' : ''}"><span class="sr-only">Recommended </span>${nth}${cited ? `${c.icon('link', 'pill-ic')}<span class="sr-only">, website cited</span>` : ''}</span>`;
    },
    // Equal points keep the better place first, and a place above a plain citation.
    resultRank: a => {
      const st = (a && a.state) || 'unchecked';
      if (st === 'unchecked' || !RESULT[st]) return -1;
      if (st === 'none') return 0;
      const n = isPlace(a.place) ? a.place : 0;
      const points = n === 1 || isCited(a) ? 100 : n === 2 || n === 3 ? 75 : n || st === 'named' ? 50 : 1;
      return points + (n ? 1 / n : 0);
    },
    bestAnswer: p => {
      const on = Array.isArray(p.engines) ? p.engines : null, latest = p.latest || {};
      return Object.keys(latest).filter(e => latest[e] && (!on || on.includes(e))).map(e => latest[e])
        .reduce((a, b) => (c.resultRank(b) > c.resultRank(a) ? b : a), { state: p.best || 'unchecked' });
    },
    resultPill: (state, position, answer) => {
      const placed = state === 'none' ? '' : c.placePill(answer);
      if (placed) return placed;
      const r = RESULT[state] || RESULT.unchecked;
      if (state === 'none') return '<span class="na warn">No answer</span>';
      if (!RESULT[state] || state === 'unchecked') return '<span class="na">Not checked</span>';
      return c.pill(r[0], state === 'cited' && position ? `Cited, #${position}` : r[1]);
    },
    // A Search Console property as people read it: the stored id keeps its format, the label drops it.
    propLabel: id => { const s = String(id || ''); return s.startsWith('sc-domain:') ? s.slice(10) : `${s.replace(/^https?:\/\//, '').replace(/\/$/, '')} (URL prefix)`; },
    // Copy prompt for agent: the app's hydrate copies data-copy to the clipboard.
    copyBtn: (text, { kind = '' } = {}) => `<button type="button" class="btn${kind ? ' ' + esc(kind) : ''}" data-copy="${esc(text)}">${c.icon('copy', '')}<span>Copy prompt for agent</span></button>`,
    // The removed keywords, the same on Keywords and the Keyword map. The page binds data-kw-restore.
    removedList: ({ removed, operators } = {}) => {
      const list = Array.isArray(removed) ? removed : [], ops = Number(operators) || 0, MAX = 12;
      const ul = l => `<ul class="kw-removed">${l.map(k => `<li><span>${esc(k)}</span>${c.btn('Put back', { kind: 'quiet', attrs: `type="button" data-kw-restore="${esc(k)}" aria-label="${esc('Put back ' + k)}"` })}</li>`).join('')}</ul>`;
      return (list.length ? ul(list.slice(0, MAX)) : '')
        + (list.length > MAX ? `<details class="kw-more"><summary>Show ${fmt(list.length - MAX)} more</summary>${ul(list.slice(MAX))}</details>` : '')
        + (ops > 0 ? c.muted(ops === 1 ? '1 search operator query is left out automatically.' : `${fmt(ops)} search operator queries are left out automatically.`) : '');
    },
    // Visits by source and position by week, the same on the Keyword map and the keyword card.
    SOURCES: [['google', 'Google'], ['bing', 'Bing'], ['ai', 'AI'], ['direct', 'Direct'], ['other', 'Other']],
    sourceBar: (v, { check = '', counts = false } = {}) => {
      const total = v.reduce((a, b) => a + b, 0), share = total ? Math.round(v[0] / total * 100) : 0;
      const tip = total ? c.SOURCES.map(([, l], i) => `${l} ${v[i]}`).join(', ') : 'No tracked visits';
      const bar = total ? `<span class="kw-sbar" role="img" aria-label="${esc(tip)}" data-tip="${esc(esc(tip))}">${c.SOURCES.map(([k], i) => v[i] ? `<i class="kw-s-${k}" style="flex:${v[i]}"></i>` : '').join('')}</span>` : `<span class="kw-sbar none" role="img" aria-label="No tracked visits" data-tip="No tracked visits"></span>`;
      const chk = check ? `<span class="pill warn kw-chk" tabindex="0" aria-label="${esc('Check: ' + check)}" data-tip="${esc(esc(check))}">Check</span>` : '';
      const list = counts ? `<ul class="kw-slist">${c.SOURCES.map(([k, l], i) => `<li><i class="kw-s-${k}"></i>${l}<b>${v[i]}</b></li>`).join('')}</ul>` : '';
      return `<span class="kw-src">${bar}<span class="kw-sg">Google ${share}%</span>${chk}</span>${list}`;
    },
    posLine: vals => {
      const fin = v => typeof v === 'number' && isFinite(v), pts = (Array.isArray(vals) ? vals : []).map((v, i) => [i, v]).filter(p => fin(p[1]));
      if (!pts.length) return '';
      const W = 260, H = 64, n = Math.max(vals.length - 1, 1), lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1])), span = Math.max(hi - lo, 4);
      const X = i => 6 + i / n * (W - 12), Y = v => 6 + (v - lo) / span * (H - 12);
      const d = pts.map((p, k) => `${k ? 'L' : 'M'} ${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(' '), lp = pts[pts.length - 1];
      return `<svg class="kw-spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc('Average position by week: ' + vals.map(v => fin(v) ? v : 'none').join(', '))}"><path d="${d}"/><circle cx="${X(lp[0]).toFixed(1)}" cy="${Y(lp[1]).toFixed(1)}" r="3.5"/></svg>`;
    },
    // Position change: a smaller number is better, so a drop in the number is up and green. No earlier position: "New".
    posDelta: (cur, prev) => {
      if (cur == null || prev == null || isNaN(cur) || isNaN(prev)) return c.delta(['flat', 'New', 'small']);
      const d = Math.round((prev - cur) * 10) / 10;
      return c.delta(d > 0 ? ['up', `${d}`] : d < 0 ? ['down', `${-d}`] : ['flat', '0']);
    },
    // Grouped table: one <tbody> per group, its band first (score ring, title, sub, and a cell per column when the group
    // has one), then its rows. The header and the bands stick while .main scrolls (Proto.stickNow sets --thh); under a
    // 720px table each row stacks and every cell shows its column label (data-label). Sortable headers are buttons with
    // data-sort; the page sorts inside each group and redraws.
    //   cols   [{ key, label, num, sortKey, srOnly, cls }]   the first column holds the band's title and each row's identity
    //   groups [{ id, ring, title, sub, cells: { key: html }, rows: [{ id, attrs, cells: { key: html } }] }]   ring left out: no ring
    //   sort   { key, dir } (dir -1 is descending) or null
    groupTable: ({ cls = '', cols, groups, sort = null }) => {
      const lab = col => ` data-label="${col.srOnly ? '' : esc(col.label || '')}"`;
      const head = cols.map(col => {
        const cl = [col.num ? 'num' : '', col.cls || ''].filter(Boolean).join(' '), clA = cl ? ` class="${esc(cl)}"` : '';
        if (col.sortKey) {
          const on = !!sort && sort.key === col.sortKey, dir = on ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none';
          return `<th scope="col"${clA} aria-sort="${dir}"><button type="button" class="gt-sort${on ? ' on' : ''}" data-sort="${esc(col.sortKey)}">${esc(col.label)}<span class="ar" aria-hidden="true">${on ? (sort.dir < 0 ? '&#9660;' : '&#9650;') : ''}</span></button></th>`;
        }
        return `<th scope="col"${clA}>${col.srOnly ? `<span class="sr-only">${esc(col.label || '')}</span>` : esc(col.label || '')}</th>`;
      }).join('');
      const body = groups.map(g => {
        const ring = Object.prototype.hasOwnProperty.call(g, 'ring') ? c.scoreRing(g.ring) : '';
        const band = cols.map((col, i) => {
          if (!i) return `<td class="gq"${lab(col)}><div class="gh">${ring}<div><b>${esc(g.title)}</b>${g.sub ? `<span>${esc(g.sub)}</span>` : ''}</div></div></td>`;
          const v = g.cells && g.cells[col.key];
          const cl = ['gcc', col.num ? 'num' : '', col.cls || '', v == null || v === '' ? 'ge' : ''].filter(Boolean).join(' ');
          return `<td class="${esc(cl)}"${lab(col)}>${v == null ? '' : v}</td>`;
        }).join('');
        const rows = (g.rows || []).map(r => `<tr${r.attrs ? ' ' + r.attrs : ''}>${cols.map((col, i) => {
          const cl = [i ? '' : 'qc', col.num ? 'num' : '', col.cls || ''].filter(Boolean).join(' ');
          const v = r.cells && r.cells[col.key];
          return `<td${cl ? ` class="${esc(cl)}"` : ''}${lab(col)}>${v == null ? '' : v}</td>`;
        }).join('')}</tr>`).join('');
        return `<tbody data-group="${esc(g.id)}"><tr class="grp">${band}</tr>${rows}</tbody>`;
      }).join('');
      return `<div class="tblwrap stick"><table class="gt${cls ? ' ' + esc(cls) : ''}"><thead><tr>${head}</tr></thead>${body}</table></div>`;
    },
    numDelta: (cur, prev) => { const d = (cur || 0) - (prev || 0); return d ? c.delta(d > 0 ? ['up', fmt(d)] : ['down', fmt(-d)]) : c.delta(['flat', '0', 'small']); },
    // A real funnel, read top to bottom, drawn as one continuous shape: each slice is as wide as its count
    // (a 6% floor keeps the last steps visible), and the outline curves smoothly from one slice into the next.
    // The fill fades from the accent at the top to a lighter tint at the bottom, slice by slice (requested,
    // so this chart is the one place a gradient is used). Rows have fixed heights so the
    // shape and the words beside it line up without measuring. A step under its target says so in amber, in words.
    funnelShape: steps => {
      const id = 'fv' + (c._fv = (c._fv || 0) + 1);
      const first = steps[0][1] || 1, n = steps.length;
      const STEP = 44, LINK = 36, H = n * STEP + (n - 1) * LINK;
      const w = v => Math.max(v / first * 100, 6);
      const top = i => i * (STEP + LINK);
      // Outline: down the left edge, across the bottom, back up the right edge. Each link is an S-curve.
      let left = `M ${(50 - w(steps[0][1]) / 2).toFixed(2)} 0`, right = '';
      steps.forEach(([, count], i) => {
        const x = 50 - w(count) / 2, y0 = top(i), y1 = y0 + STEP;
        left += ` L ${x.toFixed(2)} ${y1}`;
        if (i < n - 1) {
          const nx = 50 - w(steps[i + 1][1]) / 2, y2 = top(i + 1), mid = (y1 + y2) / 2;
          left += ` C ${x.toFixed(2)} ${mid} ${nx.toFixed(2)} ${mid} ${nx.toFixed(2)} ${y2}`;
        }
      });
      for (let i = n - 1; i >= 0; i--) {
        const x = 50 + w(steps[i][1]) / 2, y0 = top(i), y1 = y0 + STEP;
        right += ` L ${x.toFixed(2)} ${y1} L ${x.toFixed(2)} ${y0}`;
        if (i > 0) {
          const px = 50 + w(steps[i - 1][1]) / 2, yp = top(i - 1) + STEP, mid = (yp + y0) / 2;
          right += ` C ${x.toFixed(2)} ${mid} ${px.toFixed(2)} ${mid} ${px.toFixed(2)} ${yp}`;
        }
      }
      // Fill: solid within each slice, fading across each link into the next slice's tint.
      const alpha = i => (1 - 0.5 * (n > 1 ? i / (n - 1) : 0)).toFixed(3);
      const stops = steps.map((_, i) => `<stop offset="${(top(i) / H).toFixed(4)}" stop-color="var(--accent)" stop-opacity="${alpha(i)}"/><stop offset="${((top(i) + STEP) / H).toFixed(4)}" stop-color="var(--accent)" stop-opacity="${alpha(i)}"/>`).join('');
      const svg = `<svg class="fv-svg" viewBox="0 0 100 ${H}" preserveAspectRatio="none" aria-hidden="true" style="height:${H}px"><defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${H}">${stops}</linearGradient></defs><path d="${left}${right} Z" fill="url(#${id})"/></svg>`;
      const text = steps.map(([name, count, tgt], i) => {
        const row = `<div class="fv-text"><b>${fmt(count)}</b><span>${esc(name)}</span></div>`;
        if (!i) return row;
        const r = Math.round(count / (steps[i - 1][1] || 1) * 100), under = tgt && r < tgt;
        // The long copy, and a short one shown only when the funnel is very narrow.
        const long = `${r}% continued${tgt ? (under ? `, under the ${tgt}% target` : `, target ${tgt}%`) : ''}`;
        const short = `${r}%${tgt ? (under ? `, under ${tgt}%` : `, target ${tgt}%`) : ''}`;
        return `<div class="fv-rate${under ? ' under' : ''}"><span class="l">${long}</span><span class="s" aria-hidden="true">${short}</span></div>${row}`;
      }).join('');
      return `<div class="fvbox"><div class="fvert" role="img" aria-label="${esc(steps.map((s, i) => `${s[0]} ${s[1]}` + (i ? ` (${Math.round(s[1] / (steps[i - 1][1] || 1) * 100)}% continued)` : '')).join(', then '))}"><div class="fv-shape">${svg}</div><div class="fv-words">${text}</div></div></div>`;
    },
    funnel: steps => {
      const first = steps[0][1] || 1;
      return `<div class="funnel">${steps.map(([name, count, tgt], i) => {
        const prev = i ? steps[i - 1][1] : count; const rate = i ? Math.round(count / (prev || 1) * 100) : 100;
        const flag = i && tgt ? (rate >= tgt ? c.pill('good', 'On target') : c.pill('warn', `Under ${tgt}% target`)) : '';
        return `<div class="fstep"><span>${esc(name)}</span><b>${fmt(count)}</b><div class="fb"><i style="width:${Math.max(count / first * 100, 1.5).toFixed(1)}%"></i></div>${i ? `<div class="meta">${rate}% continued ${flag}</div>` : ''}</div>`;
      }).join('')}</div>`;
    },
    note: t => `<div class="note">${t}</div>`,
    muted: t => `<p class="muted">${t}</p>`,
    empty: t => `<div class="empty">${esc(t)}</div>`,
    locked: ({ title, body, action, level = 3 }) => { const h = 'h' + Math.min(6, Math.max(2, +level || 3)); return `<div class="locked"><div class="lk">${c.icon('lock', '')}</div><${h} class="lk-h">${esc(title)}</${h}><p>${body}</p>${action || ''}</div>`; },
    setup: (key, text) => `<a class="btn primary" href="#/settings/connections?setup=${esc(key)}" data-setup="${esc(key)}">${esc(text)}</a>`,
    btn: (text, { kind = '', team, icon, attrs = '' } = {}) => `<button class="btn ${kind}"${team ? ' data-role="team"' : ''} ${attrs}>${icon ? c.icon(icon, '') : ''}${esc(text)}</button>`
  };
})(globalThis);
