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
     c.target({rate, target, steps, name, sub})   target bullet body; steps = [[name, count, targetPct?]] draws the ladder
                                                  from 2 steps; name = a line above the rate; sub replaces "of visits became a lead"
     c.funnel(steps)                              steps = [[name, count, targetPct?]]
     c.note(text) c.muted(text) c.empty(text)
     c.locked({title, body, action, level})       locked or not-configured state; level = heading level, default 3
     c.setup(key, text)                           the one step that unlocks a locked card: a link to that connection on
                                                  Settings, Connections (#/settings/connections?setup=key), which scrolls
                                                  to its row; key 'site' opens Your site
     c.btn(text, {kind, team, icon, attrs})       kind = primary|quiet; team = true hides it for Client
     c.icon(name)                                 names in Proto.ICONS
     c.fmt(n)                                     1,302
   Copy rule: plain words, no em or en dashes. */
(function (G) {
  const P = G.Proto = G.Proto || {};
  P.pages = P.pages || {};
  P.register = (group, def) => { P.pages[group] = def; };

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
    lock: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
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
    list: (rows, { max } = {}) => {
      const top = max ? rows.slice(0, max) : rows, m = Math.max(...top.map(r => +String(r[1]).replace(/[^0-9.]/g, '') || 0), 1);
      return `<div class="rows">${top.map(([name, v, sub]) => `<div class="r"><span>${esc(name)}</span><b>${esc(fmt(v))}</b><div class="bar"><i style="transform:scaleX(${((+String(v).replace(/[^0-9.]/g, '') || 0) / m).toFixed(3)})"></i></div>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>`).join('')}</div>`;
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
    // Target card body: the rate against its target, then the funnel as one strip of steps with the rate between each.
    // steps = [[name, count, targetPct?], ...]; the step furthest under its target is named in the closing line.
    // Optional name (a line above the rate, such as the pinned funnel's name) and sub (replaces the line under the rate).
    target: ({ rate, target, steps, name, sub }) => {
      const ok = rate >= target, scaleMax = Math.max(target * 1.33, rate * 1.05, 0.1);
      const w = Math.min(rate / scaleMax * 100, 100), t = Math.min(target / scaleMax * 100, 100);
      const head = `${name ? `<p class="tg-name">${esc(name)}</p>` : ''}<div class="tg-head"><div class="big2">${rate}<small>%</small></div><div class="tg-meta">${ok ? c.pill('good', '\u2713 On target') : c.pill('warn', '\u25BC Under target')}<span class="muted">Target ${target}%</span></div></div>
        <p class="muted tg-sub">${esc(sub == null ? 'of visits became a lead' : sub)}</p>
        <div class="tg-bar"><b style="width:${w.toFixed(1)}%"></b><em style="left:${t.toFixed(1)}%"></em></div>`;
      if (!steps || steps.length < 2) return head;
      // The funnel as a vertical ladder: each count with its step, and between steps how many continued, against its target.
      const rows = steps.map(([name, count, tgt], i) => {
        const stepRow = `<div class="tg-step"><b>${fmt(count)}</b><span>${esc(name)}</span></div>`;
        if (!i) return stepRow;
        const r = Math.round(count / (steps[i - 1][1] || 1) * 100), under = tgt && r < tgt;
        const words = `${r}% continued${tgt ? (under ? `, under the ${tgt}% target` : `, target ${tgt}%`) : ''}`;
        return `<div class="tg-link${under ? ' under' : ''}"><i></i><span>${words}</span></div>${stepRow}`;
      }).join('');
      // The count column fits the longest count, so a 5 or 6 digit number never breaks.
      const tgw = Math.max(52, Math.max(...steps.map(s => fmt(s[1]).length)) * 11);
      return `${head}<div class="tg-funnel" style="--tgw:${tgw}px">${rows}</div>`;
    },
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
