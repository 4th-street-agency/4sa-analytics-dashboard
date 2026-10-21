/* Summary: high level from every group. Reference example for the other page modules. */
(function () {
// Page speed status is the worst of score, LCP, INP and CLS, by Google's thresholds (same rule as page-search.js).
const grade = ([, score, , lcp, inp, cls]) =>
  (score < 50 || lcp > 4 || inp > 500 || cls > 0.25) ? 'Poor' : (score < 90 || lcp > 2.5 || inp > 200 || cls > 0.1) ? 'Needs work' : 'Good';
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;

// The pinned funnel (page-traffic.js defines Proto.pinnedFunnel; the node smoke test falls back to the data).
function pinned(d) {
  if (Proto.pinnedFunnel) return Proto.pinnedFunnel(d);
  const f = d.traffic.funnels.find(x => x.pinned) || d.traffic.funnels[0];
  return { name: f.name, target: f.target, steps: f.steps };
}
// Target card body: the pinned funnel's completion (first step to last, the same figure as Funnels) against
// that funnel's own target, then every step (2 to 6) with the share that continued, against each step target.
function targetBody(c, f) {
  const steps = f.steps, first = steps[0][1], last = steps[steps.length - 1][1];
  const rate = first ? Math.round(last / first * 1000) / 10 : 0, ok = rate >= f.target;
  const scale = Math.max(f.target * 1.33, rate * 1.05, 0.1);
  const w = Math.min(rate / scale * 100, 100), t = Math.min(f.target / scale * 100, 100);
  const ladder = steps.map(([name, count, tgt], i) => {
    const row = `<div class="tg-step"><b>${c.fmt(count)}</b><span>${c.esc(name)}</span></div>`;
    if (!i) return row;
    const r = Math.round(count / (steps[i - 1][1] || 1) * 100), under = tgt && r < tgt;
    return `<div class="tg-link${under ? ' under' : ''}"><i></i><span>${r}% continued${tgt ? (under ? `, under the ${tgt}% target` : `, target ${tgt}%`) : ''}</span></div>${row}`;
  }).join('');
  return `<p style="font-size:13px;font-weight:600;margin-top:2px">${c.esc(f.name)}</p>
    <div class="tg-head"><div class="big2">${rate}<small>%</small></div><div class="tg-meta">${ok ? c.pill('good', '✓ On target') : c.pill('warn', '▼ Under target')}<span class="muted">Target ${f.target}%</span></div></div>
    <p class="muted tg-sub">${c.fmt(last)} of ${c.fmt(first)} finished all ${steps.length} steps</p>
    <div class="tg-bar"><b style="width:${w.toFixed(1)}%"></b><em style="left:${t.toFixed(1)}%"></em></div>
    <div class="tg-funnel">${ladder}</div>`;
}

// "up 8 from the 28 days before", or the plain counts when either period is a small sample.
function change(cur, prev, pair, label) {
  if (pair[2] === 'small') return `${cur === prev ? 'the same as' : 'against'} ${plural(prev, 'lead')} in the ${label} before`;
  return pair[0] === 'flat' ? `the same as the ${label} before` : `${pair[1].split(',')[0].toLowerCase()} from the ${label} before`;
}

Proto.register('summary', {
  summary({ d, c }) {
    const L = d.leads, T = d.traffic, S = d.search, A = d.ai, I = d.improve;
    const topSource = T.sources.slice().sort((a, b) => b[1] - a[1])[0];
    return [
      c.hl(`You got <strong>${plural(L.total, 'lead')}</strong> in the last ${d.label}, ${change(L.total, L.prev.total, L.dTotal, d.label)}. ${topSource[0]} brought the most visitors, and <strong>${plural(A.visits, 'visit')}</strong> came from AI answers. ${plural(I.ideas.length, 'idea is', 'ideas are')} waiting.`, 'Highlights', c.btn(`Review ${I.ideas.length} ideas`, { kind: 'primary', attrs: 'data-go="improve/ideas"' })),
      c.tiles([
        c.tile({ label: 'Leads', icon: 'leads', value: L.total, delta: L.dTotal, spark: L.byDay, go: 'leads' }),
        c.tile({ label: 'Visitors', icon: 'users', value: T.visitors, delta: T.dVisitors, spark: T.byDay, go: 'traffic' }),
        c.tile({ label: 'Google clicks', icon: 'search', value: S.clicks, delta: S.dClicks, spark: S.byDay, go: 'search' }),
        c.tile({ label: 'Visits from AI', icon: 'ai', value: A.visits, delta: A.dVisits, spark: A.byDay, go: 'ai' })
      ]),
      c.row('21',
        c.card({ title: 'Leads ' + (d.unit === 'week' ? 'by week' : 'by day'), right: d.label, body: c.bars({ series: L.byDay, unit: d.unit, noun: 'lead' }) }),
        c.card({ title: 'Target', go: 'traffic/funnels', link: 'Funnels', body: targetBody(c, pinned(d)) })
      ),
      c.row('111',
        c.card({ title: 'What to change next', icon: 'idea', go: 'improve', link: 'Improve', body:
          c.list(I.ideas.slice(0, 5).map(x => [x.title, x.impact])) }),
        c.card({ title: `Page speed, ${S.speed.filter(r => grade(r) !== 'Good').length} need work`, icon: 'bolt', go: 'search/speed', link: 'Page speed', body:
          c.list(S.speed.slice(0, 5).map(r => [`${r[0]}  ·  ${grade(r)}`, r[1]])) }),
        c.card({ title: 'Top Google searches', icon: 'search', go: 'search/google', link: 'Google search', body: c.list(S.queries.slice().sort((a, b) => b[1] - a[1]).slice(0, 5).map(q => [q[0], q[1]])) })
      )
    ].join('');
  }
});
})();
