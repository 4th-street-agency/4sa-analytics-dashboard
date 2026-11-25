/* Summary: the high level from every group that ships in the MVP (Leads, Traffic, AI search).
   A card whose data field is missing is left out, never an error (the MVP data has no search or AI crawler fields). */
(function () {
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
const has = (o, k) => o != null && o[k] != null;

// The pinned funnel (page-traffic.js defines Proto.pinnedFunnel; the node smoke test falls back to the data).
function pinned(d) {
  if (Proto.pinnedFunnel) return Proto.pinnedFunnel(d);
  const all = d.traffic && d.traffic.funnels;
  const f = all && (all.find(x => x.pinned) || all[0]);
  return f ? { name: f.name, target: f.target, steps: f.steps } : null;
}
// Target card body: the pinned funnel's completion (first step to last, the same figure as Funnels) against its own target.
const funnelGo = f => 'traffic/funnels' + (f.id ? `?funnel=${encodeURIComponent(f.id)}` : '');
function targetCard(c, f) {
  const steps = f.steps, first = steps[0][1], last = steps[steps.length - 1][1];
  if (!first) return c.empty('No visits recorded yet.');
  const rate = first ? Math.round(last / first * 1000) / 10 : 0;
  return c.target({ rate, target: f.target, name: f.name, steps });
}

// "up 8 from the 28 days before", or the plain counts when either period is a small sample.
function change(cur, prev, pair, label) {
  if (!pair) return `against ${plural(prev, 'lead')} in the ${label} before`;
  if (pair[2] === 'small') return `${cur === prev ? 'the same as' : 'against'} ${plural(prev, 'lead')} in the ${label} before`;
  return pair[0] === 'flat' ? `the same as the ${label} before` : `${pair[1].split(',')[0].toLowerCase()} from the ${label} before`;
}

const STYLE = `<style>
  .pg-summary .chart + .legend { margin-top: 14px; }
</style>`;
const wrap = parts => `${STYLE}<div class="pg-summary" style="display:flex;flex-direction:column;gap:12px;min-width:0">${parts.join('')}</div>`;

// The lead kinds a site counts (d.leads.kinds; all three when missing), so the chart splits the way Leads does.
const KINDS = [['form', 'forms', 'Form submits'], ['call', 'calls', 'Phone clicks'], ['email', 'emails', 'Email clicks']];
const stackOf = L => {
  const ks = KINDS.filter(k => !Array.isArray(L.kinds) || L.kinds.includes(k[0]));
  const ok = ks.length > 1 && ks.every(k => Array.isArray(L[k[1] + 'ByDay']) && L[k[1] + 'ByDay'].length === L.byDay.length);
  return ok ? ks.map(k => ({ name: k[2], values: L[k[1] + 'ByDay'] })) : null;
};

Proto.register('summary', {
  summary({ d, c }) {
    const L = d.leads, T = d.traffic, A = d.ai;
    const parts = [];
    // Highlights: one sentence per group that has data.
    const bits = [];
    if (has(L, 'total')) {
      const prev = L.prev ? L.prev.total : 0;
      bits.push(L.total
        ? `You got <strong>${plural(L.total, 'lead')}</strong> in the last ${d.label}${L.prev ? ', ' + change(L.total, prev, L.dTotal, d.label) : ''}.`
        : `No leads in the last ${d.label}.`);
    }
    const sources = T && Array.isArray(T.sources) ? T.sources.filter(s => s[1] > 0).sort((a, b) => b[1] - a[1]) : [];
    if (has(T, 'visitors')) {
      if (!T.visitors) bits.push('No visits recorded yet.');
      else if (sources[0]) bits.push(`${c.esc(sources[0][0])} brought the most visitors.`);
    }
    if (has(A, 'visits') && A.visits) bits.push(`<strong>${plural(A.visits, 'visit')}</strong> came from AI answers.`);
    if (bits.length) parts.push(c.hl(bits.join(' ')));

    // Tiles
    const tiles = [];
    if (has(L, 'total')) tiles.push(c.tile({ label: 'Leads', icon: 'leads', value: L.total, delta: L.dTotal, spark: L.byDay, go: 'leads' }));
    if (has(T, 'visitors')) tiles.push(c.tile({ label: 'Visitors', icon: 'users', value: T.visitors, delta: T.dVisitors, spark: T.byDay, go: 'traffic' }));
    if (has(A, 'visits')) tiles.push(c.tile({ label: 'Visits from AI', icon: 'ai', value: A.visits, delta: A.dVisits, spark: A.byDay, go: 'ai' }));
    if (tiles.length) parts.push(c.tiles(tiles));

    // Chart and target
    const pf = T && T.funnels && T.funnels.length ? pinned(d) : null;
    const chart = has(L, 'byDay') ? c.card({ title: `Leads ${c.byUnit(d.unit)}`, right: d.label, body: L.total ? c.bars(Object.assign({ series: L.byDay, unit: d.unit, noun: 'lead' }, stackOf(L) ? { stack: stackOf(L) } : {})) : c.empty('No leads yet.') }) : '';
    const target = pf ? c.card({ title: 'Target', go: funnelGo(pf), link: 'Funnels', body: targetCard(c, pf) }) : '';
    if (chart && target) parts.push(c.row('21', chart, target));
    else if (chart || target) parts.push(c.row('1', chart || target));

    // Lists
    const lists = [];
    if (sources.length || has(T, 'sources')) lists.push(c.card({ title: 'Top sources', icon: 'traffic', go: 'traffic/sources', link: 'Sources', body: sources.length ? c.list(sources.slice(0, 5).map(s => [s[0], s[1], plural(s[2] || 0, 'lead')])) : c.empty('No visits recorded yet.') }));
    if (T && Array.isArray(T.pages)) {
      const byViews = T.pages.filter(r => r[1] > 0).sort((a, b) => b[1] - a[1]);
      lists.push(c.card({ title: 'Top pages', icon: 'eye', go: 'traffic/pages', link: 'Pages', body: byViews.length ? c.list(byViews.slice(0, 5).map(p => [{ html: c.pageLink(p[0]) }, p[1], `views, from ${plural(p[2] || 0, 'visitor')}`])) : c.empty('No page views recorded yet.') }));
    }
    if (A && Array.isArray(A.platforms)) {
      const plats = A.platforms.filter(r => r[1] > 0).sort((a, b) => b[1] - a[1]);
      lists.push(c.card({ title: 'AI platforms', icon: 'ai', go: 'ai/referrals', link: 'AI referrals', body: plats.length ? c.list(plats.slice(0, 5).map(r => [r[0], r[1], plural(r[3] || 0, 'lead')])) : c.empty('No visits from AI answers yet.') }));
    }
    if (lists.length === 3) parts.push(c.row('111', ...lists));
    else if (lists.length === 2) parts.push(c.row('11', ...lists));
    else if (lists.length === 1) parts.push(c.row('1', lists[0]));

    return parts.length ? wrap(parts) : c.card({ body: c.empty('No data yet.') });
  }
});
})();
