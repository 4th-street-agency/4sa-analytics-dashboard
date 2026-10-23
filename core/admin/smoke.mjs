// Smoke test for the live dashboard's page modules. Usage: node core/admin/smoke.mjs
// Loads the components and every page module in index.html (not the pages that are hidden for the MVP), then runs
// every builder against the fixture in fixtures/sample-data.js at 7, 28 and 90 days, in these shapes:
//   mvp    the fixture trimmed to what /admin/api/data sends (no search, AI crawlers or reads, Improve, settings beyond site)
//   full   the whole fixture (a superset, so a page never depends on the trim)
//   zero   every count is 0, the lists keep their names (what a brand new site can look like)
//   empty  every count is 0 and every list of rows is empty (the other way a server may answer a new site)
// Every build runs twice: read only (me.canEditFunnels false) and as a funnel editor (me.canEditFunnels true).
// It fails on a throw, a non-string, "undefined", "NaN", "[object Object]", a dash, "Sample data", or a missing sub page.
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import { variants } from './tests/variants.mjs';
const dir = path.dirname(fileURLToPath(import.meta.url));
const files = path.join(dir, 'files');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
// index.html loads from absolute /admin/ paths; the files sit in this folder.
const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1].replace(/^\/admin\//, '')).filter(s => /files\/(proto-components|page-[a-z]+)\.js$/.test(s));
const ctx = vm.createContext({ console, globalThis: null }); ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(dir, 'fixtures', 'sample-data.js'), 'utf8'), ctx, { filename: 'sample-data.js' });
const sample = ctx.Proto.data; // admin-data.js replaces Proto.data with the live getter
for (const f of ['config.js', 'files/admin-data.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(dir, s), 'utf8'), ctx, { filename: s });
const SUBS = { summary: [], leads: ['all', 'forms', 'calls', 'emails'], traffic: ['sources', 'pages', 'funnels', 'audience'], ai: ['referrals'], settings: ['people', 'connections'] };
const status = { connections: [{ key: 'tracking', name: 'Tracking', ok: true, lastEventAt: '2026-10-21T15:00:00Z', detail: '' }, { key: 'database', name: 'Database', ok: true, detail: '' }, { key: 'email', name: 'Email', ok: false, detail: '' }], people: null };

// Read only and a funnel editor, so both versions of every page are built.
const MES = [{ signedIn: true, email: 'a@b.co', people: null, canEditFunnels: false }, { signedIn: true, email: 'a@b.co', people: null, canEditFunnels: true }];
let fail = 0, runs = 0;
const pages = ctx.Proto.pages;
for (const g of Object.keys(pages)) if (!SUBS[g]) { console.log(`FAIL page module "${g}" is not part of the MVP`); fail++; }
for (const g of Object.keys(SUBS)) if (!pages[g]) { console.log(`FAIL page module "${g}" is missing`); fail++; }
for (const [group, mod] of Object.entries(pages)) {
  const want = SUBS[group] || [];
  for (const id of want) if (!mod.pages || typeof mod.pages[id] !== 'function') { console.log(`FAIL ${group}/${id} missing`); fail++; }
  for (const id of Object.keys(mod.pages || {})) if (!want.includes(id)) { console.log(`FAIL ${group}/${id} is not an MVP page`); fail++; }
  const builders = [['summary', mod.summary], ...Object.entries(mod.pages || {})];
  let bad = 0;
  for (const [vname, make] of variants({ data: sample })) for (const p of [7, 28, 90]) for (const me of MES) {
    const d = ctx.Proto.normalize(make(p), p);
    for (const [id, fn] of builders) {
      runs++;
      try {
        const out = fn({ p, d, c: ctx.Proto.c, role: 'team', group, page: id === 'summary' ? null : id, query: {}, status, me });
        if (typeof out !== 'string' || out.length < 50) throw new Error('returned no HTML');
        for (const x of ['undefined', 'NaN', '[object Object]', '—', '–', 'Sample data', 'SAMPLE']) if (out.includes(x)) throw new Error(`output contains ${JSON.stringify(x)}`);
      } catch (e) { console.log(`FAIL ${group}/${id} ${vname} p=${p}: ${e.message}`); fail++; bad++; }
    }
  }
  console.log(`${bad ? 'FAIL' : 'ok  '} ${group}: ${builders.length} builders x 4 shapes x 3 periods x 2 viewers`);
}
// Funnel editing: the team sees New funnel, Edit and Delete (also with no visits yet); a client sees none of them.
const failBefore = fail;
for (const [vname, make] of variants({ data: sample })) {
  const d = ctx.Proto.normalize(make(28), 28), fn = pages.traffic.pages.funnels;
  const html = me => fn({ p: 28, d, c: ctx.Proto.c, role: 'team', group: 'traffic', page: 'funnels', query: {}, status, me });
  const team = html(MES[1]), client = html(MES[0]);
  const live = vname !== 'full'; // the full fixture has no ids or stepDefs, so only New funnel shows there
  const want = ['data-funnel-new', ...(live ? ['data-funnel-edit="default"', 'data-funnel-del="default"', 'data-funnel-edit="f1"'] : [])];
  const missing = want.filter(x => !team.includes(x)), leaked = ['data-funnel-new', 'data-funnel-edit', 'data-funnel-del'].filter(x => client.includes(x));
  runs++;
  if (missing.length || leaked.length) { console.log(`FAIL traffic/funnels ${vname}: team is missing ${missing.join(', ') || 'nothing'}, client sees ${leaked.join(', ') || 'nothing'}`); fail++; }
  if (vname === 'zero' && !team.includes('Visit') && !team.includes(d.traffic.funnels[0].name)) { console.log(`FAIL traffic/funnels zero: saved funnels are not listed with no visits`); fail++; }
}
console.log(`${fail > failBefore ? 'FAIL' : 'ok  '} traffic/funnels: edit controls only when canEditFunnels, in 4 shapes`);
console.log(`${runs} page builds, ${fail} failures`);
process.exit(fail ? 1 : 0);
