// Smoke test for page modules. Usage: node proto-smoke.mjs page-traffic.js [page-leads.js ...]
// Loads data and components, runs every builder for 7, 28 and 90 days, and fails on throw,
// non-string output, "undefined", "NaN", "[object Object]", em or en dashes, or a missing sub page.
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
const dir = path.dirname(fileURLToPath(import.meta.url));
const ctx = vm.createContext({ console, globalThis: null }); ctx.globalThis = ctx;
for (const f of ['proto-data.js', 'proto-components.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
const SUBS = { summary: [], leads: ['all', 'forms', 'calls', 'emails'], traffic: ['sources', 'pages', 'funnels', 'audience'], search: ['google', 'paid', 'speed', 'research'], ai: ['referrals', 'crawlers', 'reads'], improve: ['ideas', 'tests', 'heatmaps', 'recordings'], site: ['map', 'feedback', 'page'], settings: ['people', 'connections', 'agents', 'digest', 'data'] };
let fail = 0;
for (const f of process.argv.slice(2)) {
  vm.runInContext(fs.readFileSync(path.resolve(f), 'utf8'), ctx, { filename: f });
}
const pages = ctx.Proto.pages;
for (const [group, mod] of Object.entries(pages)) {
  const want = SUBS[group]; if (!want) { console.log(`FAIL unknown group "${group}"`); fail++; continue; }
  for (const id of want) if (!mod.pages || typeof mod.pages[id] !== 'function') { console.log(`FAIL ${group}/${id} missing`); fail++; }
  const builders = [['summary', mod.summary], ...Object.entries(mod.pages || {})];
  for (const p of [7, 28, 90]) for (const role of ['team', 'client']) for (const [id, fn] of builders) {
    if (typeof fn !== 'function') { console.log(`FAIL ${group}/${id} not a function`); fail++; continue; }
    try {
      const out = fn({ p, d: ctx.Proto.data(p), c: ctx.Proto.c, role, group, page: id === 'summary' ? null : id });
      if (typeof out !== 'string' || out.length < 50) throw new Error('returned no HTML');
      for (const bad of ['undefined', 'NaN', '[object Object]', '—', '–']) if (out.includes(bad)) throw new Error(`output contains ${JSON.stringify(bad)}`);
    } catch (e) { console.log(`FAIL ${group}/${id} p=${p} role=${role}: ${e.message}`); fail++; }
  }
  console.log(`ok   ${group}: ${builders.length} builders`);
}
process.exit(fail ? 1 : 0);
