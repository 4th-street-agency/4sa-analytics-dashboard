/* Summary: high level from every group. Reference example for the other page modules. */
(function () {
// Page speed status is the worst of score, LCP, INP and CLS, by Google's thresholds (same rule as page-search.js).
const grade = ([, score, , lcp, inp, cls]) =>
  (score < 50 || lcp > 4 || inp > 500 || cls > 0.25) ? 'Poor' : (score < 90 || lcp > 2.5 || inp > 200 || cls > 0.1) ? 'Needs work' : 'Good';
Proto.register('summary', {
  summary({ d, c }) {
    const L = d.leads, T = d.traffic, S = d.search, A = d.ai, I = d.improve;
    const topSource = T.sources[0];
    return [
      c.hl(`You got <strong>${L.total} leads</strong> in the last ${d.label}, ${L.dTotal[1].split(',')[0].toLowerCase()} from the ${d.label} before. ${topSource[0]} brought the most visitors, and <strong>${A.visits} visits</strong> came from AI answers. ${I.ideas.length} ideas are waiting.`, 'Highlights', c.btn(`Review ${I.ideas.length} ideas`, { kind: 'primary', attrs: 'data-go="improve/ideas"' })),
      c.tiles([
        c.tile({ label: 'Leads', icon: 'leads', value: L.total, delta: L.dTotal, spark: L.byDay, go: 'leads' }),
        c.tile({ label: 'Visitors', icon: 'users', value: T.visitors, delta: T.dVisitors, spark: T.byDay, go: 'traffic' }),
        c.tile({ label: 'Google clicks', icon: 'search', value: S.clicks, delta: S.dClicks, spark: S.byDay, go: 'search' }),
        c.tile({ label: 'Visits from AI', icon: 'ai', value: A.visits, delta: A.dVisits, spark: A.byDay, go: 'ai' })
      ]),
      c.row('21',
        c.card({ title: 'Leads by day', right: d.label, body: c.bars({ series: L.byDay, unit: d.unit, noun: 'lead' }) }),
        c.card({ title: 'Target', go: 'traffic/funnels', link: 'Funnels', body: c.target({ rate: L.rate, target: L.target, steps: (Proto.pinnedFunnel ? Proto.pinnedFunnel(d).steps : T.funnels[0].steps).slice(1) }) })
      ),
      c.row('111',
        c.card({ title: 'What to change next', icon: 'idea', go: 'improve', link: 'Improve', body:
          c.list(I.ideas.slice(0, 5).map(x => [x.title, x.impact])) }),
        c.card({ title: `Page speed, ${S.speed.filter(r => grade(r) !== 'Good').length} need work`, icon: 'bolt', go: 'search/speed', link: 'Page speed', body:
          c.list(S.speed.slice(0, 5).map(r => [`${r[0]}  \u00b7  ${grade(r)}`, r[1]])) }),
        c.card({ title: 'Top Google searches', icon: 'search', go: 'search/google', link: 'Google search', body: c.list(S.queries.slice(0, 5).map(q => [q[0], q[1]])) })
      )
    ].join('');
  }
});
})();
