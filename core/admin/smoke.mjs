// Smoke test for the live dashboard's page modules. Usage: node core/admin/smoke.mjs
// Loads the components and every page module in index.html (not the pages that are hidden for the MVP), then runs
// every builder against the fixture in fixtures/sample-data.js at 7, 28 and 90 days, in these shapes:
//   mvp    the fixture trimmed to what /admin/api/data sends (no search, AI crawlers or reads, Improve, settings beyond site)
//   full   the whole fixture (a superset, so a page never depends on the trim)
//   zero   every count is 0, the lists keep their names (what a brand new site can look like)
//   empty  every count is 0 and every list of rows is empty (the other way a server may answer a new site)
// Every build runs twice: read only (me.canEditFunnels false) and as a funnel editor (me.canEditFunnels true).
// It fails on a throw, a non-string, "undefined", "NaN", "[object Object]", a dash, "Sample data", or a missing sub page.
// Then, for each core/admin/fixtures/*.mjs (see fixtures/README.md), it builds every shape that file's shapes() returns:
// [name, { group, page, x, err }] is that page with ctx.x = x and Proto.loadError() = err (default 0), at 28 days in
// the 4 data shapes, with the same rules plus "null".
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath, pathToFileURL } from 'node:url';
import { variants } from './tests/variants.mjs';
import { promptShapes } from './tests/prompts-fixture.mjs';
const dir = path.dirname(fileURLToPath(import.meta.url));
const files = path.join(dir, 'files');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
// index.html loads from absolute /admin/ paths; the files sit in this folder.
const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1].replace(/^\/admin\//, '')).filter(s => /files\/(proto-components|page-[a-z-]+)\.js$/.test(s));
const ctx = vm.createContext({ console, globalThis: null }); ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(dir, 'fixtures', 'sample-data.js'), 'utf8'), ctx, { filename: 'sample-data.js' });
const sample = ctx.Proto.data; // admin-data.js replaces Proto.data with the live getter
for (const f of ['config.js', 'files/admin-data.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(dir, s), 'utf8'), ctx, { filename: s });
const SUBS = { summary: [], leads: ['all', 'forms', 'calls', 'emails'], traffic: ['sources', 'pages', 'funnels', 'audience'], ai: ['referrals', 'prompts', 'audit'],
  content: ['search', 'keywords', 'competitors', 'health', 'suggestions', 'calendar'], settings: ['people', 'connections'] };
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
        for (const x of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', 'Sample data', 'SAMPLE']) if (out.includes(x)) throw new Error(`output contains ${JSON.stringify(x)}`);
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
// Lead kinds: with only some kinds counted (ANALYTICS_LEAD_KINDS), the Leads pages name only those as leads, list the
// others as clicks, and never print a broken value.
const failKinds = fail;
for (const kinds of [['form'], ['form', 'call']]) for (const [vname, make] of variants({ data: sample })) {
  const d = ctx.Proto.normalize(make(28), 28); d.leads.kinds = kinds;
  const L = pages.leads, args = id => ({ p: 28, d, c: ctx.Proto.c, role: 'team', group: 'leads', page: id, query: {}, status, me: MES[0] });
  const out = { summary: L.summary(args(null)), all: L.pages.all(args('all')), calls: L.pages.calls(args('calls')), emails: L.pages.emails(args('emails')) };
  runs += 4;
  const why = [];
  for (const [k, html] of Object.entries(out)) for (const x of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013']) if (html.includes(x)) why.push(`${k} contains ${x}`);
  if (out.summary.includes('label="Email clicks"') || /data-go="leads\/emails"/.test(out.summary)) why.push('summary shows an Email clicks tile');
  if (kinds.length === 1 && /data-go="leads\/(calls|forms)"/.test(out.summary)) why.push('summary shows a kind tile with one kind counted');
  if (!out.summary.includes('count as leads')) why.push('summary has no note about the kinds left out');
  if (!out.emails.includes('not counted as leads')) why.push('Emails page does not say email clicks are not leads');
  if (kinds.length === 1 && out.all.includes('data-seg="type"')) why.push('All leads shows a type filter with one kind counted');
  if (why.length) { console.log(`FAIL leads with kinds ${kinds} ${vname}: ${why.join('; ')}`); fail++; }
}
console.log(`${fail > failKinds ? 'FAIL' : 'ok  '} leads: only the counted kinds are leads, in 4 shapes x 2 settings`);
// Target prompts: the AI search summary and the Target prompts page with every /admin/api/prompts shape, and with
// none (a failed read). Configured pages show the four tiles; the page without a key shows the locked card.
const failPrompts = fail;
for (const [pname, P] of [['none', null], ...promptShapes()]) for (const [vname, make] of variants({ data: sample })) {
  const d = ctx.Proto.normalize(make(28), 28), A = pages.ai;
  const args = id => ({ p: 28, d, c: ctx.Proto.c, role: 'team', group: 'ai', page: id, query: {}, status, me: MES[0], prompts: P });
  const out = { summary: A.summary(args(null)), prompts: A.pages.prompts(args('prompts')) };
  runs += 2;
  const why = [];
  for (const [k, html] of Object.entries(out)) for (const x of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', 'null']) if (html.includes(x)) why.push(`${k} contains ${x}`);
  if (!P && !out.prompts.includes('data-retry')) why.push('a failed read has no Retry');
  if (P && !P.configured && !out.prompts.includes('MONID_API_KEY')) why.push('no key, but the page does not say to add MONID_API_KEY');
  if (P && P.configured && (out.prompts.match(/class="card go|class="card /g) || []).length < 4) why.push('the page is missing cards');
  if (P && P.configured && !out.prompts.includes('Spent this month')) why.push('no spend tile');
  if (pname === 'live' && !/Cited, #2/.test(out.prompts)) why.push('a cited answer does not show its place');
  if (pname === 'live' && !out.summary.includes('data-go="ai/prompts"')) why.push('the summary has no way to Target prompts');
  if (pname === 'capped' && !out.prompts.includes('cap is reached')) why.push('the capped month is not explained');
  if (why.length) { console.log(`FAIL ai/prompts ${pname} ${vname}: ${why.join('; ')}`); fail++; }
}
console.log(`${fail > failPrompts ? 'FAIL' : 'ok  '} ai/prompts: 7 answers x 4 shapes`);
// The per-workstream fixtures: each file's shapes() of a page's own endpoint answer (ctx.x).
const FIX = path.join(dir, 'fixtures');
for (const f of fs.readdirSync(FIX).filter(f => f.endsWith('.mjs')).sort()) {
  const failFix = fail;
  let shapes = [];
  try { const mod = await import(pathToFileURL(path.join(FIX, f)).href); shapes = mod.shapes(); if (!Array.isArray(shapes)) throw new Error('shapes() did not return a list'); }
  catch (e) { console.log(`FAIL fixtures/${f}: ${e.message}`); fail++; continue; }
  for (const [sname, sh] of shapes) for (const [vname, make] of variants({ data: sample })) {
    const { group, page = null, x = null, err = 0 } = sh || {};
    const mod = pages[group], fn = mod && (page ? mod.pages && mod.pages[page] : mod.summary);
    runs++;
    if (typeof fn !== 'function') { console.log(`FAIL fixtures/${f} ${sname}: there is no page ${group}${page ? '/' + page : ''}`); fail++; break; }
    ctx.Proto.loadError = () => err;
    try {
      const d = ctx.Proto.normalize(make(28), 28);
      const out = fn({ p: 28, d, c: ctx.Proto.c, role: 'team', group, page, query: {}, status, me: MES[0], prompts: null, x });
      if (typeof out !== 'string' || out.length < 50) throw new Error('returned no HTML');
      for (const bad of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', 'Sample data', 'SAMPLE', 'null']) if (out.includes(bad)) throw new Error(`output contains ${JSON.stringify(bad)}`);
    } catch (e) { console.log(`FAIL fixtures/${f} ${sname} ${vname}: ${e.message}`); fail++; }
  }
  ctx.Proto.loadError = () => 0;
  console.log(`${fail > failFix ? 'FAIL' : 'ok  '} fixtures/${f}: ${shapes.length} shapes x 4 data shapes`);
}
console.log(`${runs} page builds, ${fail} failures`);
process.exit(fail ? 1 : 0);
