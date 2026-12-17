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
const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1].replace(/^\/admin\//, '')).filter(s => /files\/(proto-components|proto-map|answer-md|page-[a-z-]+)\.js$/.test(s));
// A page file index.html lists before its lane has built it is left out here, as the browser leaves out a 404.
const missingScripts = scripts.filter(s => !fs.existsSync(path.join(dir, s)));
for (const s of missingScripts) console.log(`note ${s} is listed in index.html and not built yet`);
const ctx = vm.createContext({ console, globalThis: null }); ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(dir, 'fixtures', 'sample-data.js'), 'utf8'), ctx, { filename: 'sample-data.js' });
const sample = ctx.Proto.data; // admin-data.js replaces Proto.data with the live getter
for (const f of ['config.js', 'files/admin-data.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
for (const s of scripts.filter(x => !missingScripts.includes(x))) vm.runInContext(fs.readFileSync(path.join(dir, s), 'utf8'), ctx, { filename: s });
const SUBS = { summary: [], leads: ['all', 'forms', 'calls', 'emails'], traffic: ['sources', 'pages', 'funnels', 'audience'], ai: ['referrals', 'prompts', 'map', 'audit'],
  content: ['search', 'keywords', 'map', 'competitors', 'health', 'suggestions', 'calendar'], settings: ['company', 'search-console', 'platforms', 'connections', 'people'], 'page-map': ['board'],
  optimize: ['heatmaps', 'ab'] };
const status = { connections: [{ key: 'tracking', name: 'Tracking', ok: true, lastEventAt: '2026-10-21T15:00:00Z', detail: '' }, { key: 'database', name: 'Database', ok: true, detail: '' }, { key: 'email', name: 'Email', ok: false, detail: '' }], people: null };


// Wording (keyword removal, Task 10): no page names Firecrawl or DataForSEO, and none names Claude except as an AI answers
// source, in the crawler rows (ClaudeBot and the like) and in the Claude Code command. Every build below is checked, and each
// distinct finding is reported once.
const WORD_OK = /claude[ -]?(bot|user|searchbot|web)|claude code|claude\.ai|(chatgpt|perplexity|gemini|copilot)[^<>]{0,60}claude|claude[^<>]{0,60}(chatgpt|perplexity|gemini|copilot)|>\s*claude\s*<|data-v="claude"/gi;
const wordSeen = new Set();
const wording = (out, where) => {
  const text = String(out);
  const at = (re, src) => { const m = re.exec(src); return m ? src.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\s+/g, ' ') : ''; };
  for (const [re, src, label] of [[/firecrawl|dataforseo/i, text, 'names a keyword or crawl vendor'], [/claude/i, text.replace(WORD_OK, ' '), 'names Claude']]) {
    if (!re.test(src)) continue;
    const key = `${where}: ${label}: ${at(re, src)}`;
    if (!wordSeen.has(key)) { wordSeen.add(key); console.log(`FAIL wording ${key}`); fail++; }
  }
};

// Read only and a funnel editor, so both versions of every page are built.
const MES = [{ signedIn: true, email: 'a@b.co', people: null, canEditFunnels: false }, { signedIn: true, email: 'a@b.co', people: null, canEditFunnels: true }];
let fail = 0, runs = 0;
// People: no list, the old { email, lastSignIn } shape, and the Person shape with a source. None may throw, and an added person has a Remove.
{
  const shapes = [null, [{ email: 'a@b.co', lastSignIn: 'Dec 2' }, { email: '@agency.test', lastSignIn: '' }, 'c@d.co'],
    [{ email: 'a@b.co', source: 'hosting', lastSignIn: 'Dec 2' }, { email: '@agency.test', source: 'hosting', lastSignIn: '' }, { email: 'e@agency.test', source: 'domain', lastSignIn: 'Dec 1' }, { email: 'g@x.test', source: 'added', lastSignIn: '', addedBy: 'a@b.co', addedAt: 'Dec 3' }]];
  for (const [i, people] of shapes.entries()) {
    try {
      const out = ctx.Proto.pages.settings.pages.people({ p: 28, d: ctx.Proto.normalize(sample(28), 28), c: ctx.Proto.c, role: 'team', group: 'settings', page: 'people', query: {}, status: { ...status, people: null }, me: { ...MES[0], people } });
      if (typeof out !== 'string' || !out.includes('People')) throw new Error('returned no People card');
      if (i === 2 && !(out.includes('data-people-remove="g@x.test"') && out.includes('Added by a@b.co, Dec 3') && out.includes('Set in hosting'))) throw new Error('new shape not drawn');
      if (i < 2 && out.includes('data-people-remove')) throw new Error('Remove on an old-shape entry');
      if (!out.includes('data-people-add')) throw new Error('no Add person form');
      runs++;
    } catch (err) { console.log(`FAIL settings/people shape ${i}: ${err.message}`); fail++; }
  }
}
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
        wording(out, `${group}/${id}`);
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
// Form entries: every Leads page with entries stored, in each data shape, with and without the cleanup warning. Markup a
// stranger typed stays text, and a site that stores none gets no name, no card and no warning.
const failEntries = fail;
{
  const E = await import(pathToFileURL(path.join(dir, 'fixtures', 'lead-entries.mjs')).href);
  const OLD = 'Old form entries are not being deleted.';
  for (const [cname, cleanup] of [['clean', null], ['stopped', { lastOk: '2026-12-12T13:00:00Z' }], ['never ran', { lastOk: null }]]) for (const on of [true, false]) for (const [vname, make] of variants({ data: sample })) {
    const d = ctx.Proto.normalize(make(28), 28), L = pages.leads, why = [];
    if (on) E.withEntries(d, E.entries(), cleanup); else Object.assign(d.leads, { entries: false, entryCleanup: null });
    const args = id => ({ p: 28, d, c: ctx.Proto.c, role: 'team', group: 'leads', page: id, query: {}, status, me: MES[0] });
    const out = { summary: L.summary(args(null)), ...Object.fromEntries(Object.keys(L.pages).map(id => [id, L.pages[id](args(id))])) };
    for (const [k, html] of Object.entries(out)) {
      runs++;
      for (const x of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', '<img', '<script']) if (html.includes(x)) why.push(`${k} contains ${x}`);
      if (html.includes(OLD) !== (on && !!cleanup)) why.push(`${k}: the warning is ${html.includes(OLD) ? 'there' : 'missing'}`);
    }
    if (out.forms.includes('pg-leads-entries"') !== on) why.push(`the Form entries card is ${on ? 'missing' : 'there'}`);
    if (d.leads.log.length && out.all.includes('>Name</button>') !== on) why.push(`the Name column is ${on ? 'missing' : 'there'}`);
    if (d.leads.log.length && on && !out.all.includes('>Dana Reed</button>')) why.push('the name is missing');
    if (why.length) { console.log(`FAIL leads with entries ${on ? 'on' : 'off'}, ${cname} ${vname}: ${[...new Set(why)].join('; ')}`); fail++; }
  }
}
console.log(`${fail > failEntries ? 'FAIL' : 'ok  '} leads: form entries on and off, 3 cleanup states x 4 shapes`);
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
// Settings, Connections: Your site, Monid, Search Console and the scheduled jobs in each state the status can carry,
// including an older server that sends none of the 0.8.1 fields. Every row has one status pill; a site that needs
// attention says so; no broken value.
const failConn = fail;
{
  const base = [{ key: 'tracking', name: 'Tracking', ok: true, lastEventAt: '2026-10-21T15:00:00Z', detail: '' }, { key: 'database', name: 'Database', ok: true, detail: '' }, { key: 'email', name: 'Email', ok: true, detail: '' }];
  const g = o => ({ key: 'google', name: 'Google Search Console', module: true, ok: true, configured: true, set: true, settings: 'GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET', uses: 'Connects Search Console.',
    detail: 'Reads sc-domain:sample.test.', connected: true, property: 'sc-domain:sample.test', account: 'a@b.co', lastSyncAt: '2026-10-21T12:00:00Z', fix: null, reconnect: false, properties: [], siteFromHost: false, ...o });
  const monid = o => ({ key: 'monid', name: 'Monid', ok: true, configured: true, detail: '$1.84 of the $5.00 monthly cap spent this month.', spent: 1.84, cap: 5, balance: 12.5, uses: 'Checks target prompts.', ...o });
  const GS = { ok: g({}), apiOff: g({ ok: false, detail: 'Turn on the Google Search Console API.', fix: { text: 'Turn on the Google Search Console API.', url: 'https://console.cloud.google.com/apis/library/searchconsole.googleapis.com' } }),
    pick: g({ ok: false, detail: 'No Search Console property matches Your site.', properties: ['sc-domain:sample.test', 'https://www.sample.test/'], siteFromHost: true }),
    revoked: g({ ok: false, detail: 'The Google grant was revoked or expired.', reconnect: true }), waiting: g({ ok: false, configured: false, connected: false, detail: 'The settings are in.' }),
    off: g({ ok: false, configured: false, set: false, connected: false, detail: 'Off.' }) };
  const MS = { on: monid({}), capped: monid({ ok: false, spent: 5.02 }), low: monid({ balance: 0.4 }), unread: monid({ ok: false, balance: null }), off: monid({ ok: false, configured: false, spent: 0 }), old: monid({ spent: null, cap: null, balance: null }) };
  const SS = { set: { ok: true, domain: 'sample.test', domainFrom: 'site', brands: ['Sample Co'], country: 'US' }, preview: { ok: false, domain: 'my-branch.vercel.app', domainFrom: 'host', brands: [], country: 'US' }, old: null };
  const CS = { on: { key: 'cron', name: 'Scheduled jobs', ok: true, set: true, lastRunAt: '2026-10-21T13:00:00Z', detail: '' }, never: { key: 'cron', name: 'Scheduled jobs', ok: true, set: true, lastRunAt: null, detail: '' }, off: { key: 'cron', name: 'Scheduled jobs', ok: false, set: false, lastRunAt: null, detail: '' }, stopped: { key: 'cron', name: 'Scheduled jobs', ok: true, set: true, lastRunAt: '2026-10-21T13:00:00Z', detail: '', entries: { lastOk: null } }, old: null };
  const S = ctx.Proto.pages.settings;
  for (const [gn, gr] of Object.entries(GS)) for (const [mn, mr] of Object.entries(MS)) for (const [sn, site] of Object.entries(SS)) for (const [cn, cron] of Object.entries(CS)) {
    const st = { connections: [...base, mr, gr, ...(cron ? [cron] : [])], people: null, site };
    runs += 2;
    const why = [];
    const A = { c: ctx.Proto.c, status: st, me: MES[0], query: {}, page: null };
    const pg = id => S.pages[id]({ ...A, page: id });
    for (const [which, html] of [['connections', pg('connections')], ['company', pg('company')], ['search-console', pg('search-console')], ['summary', S.summary(A)]]) {
      for (const x of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', 'null']) if (html.includes(x)) why.push(`${which} contains ${x}`);
      wording(html, `settings/${which}`);
      if (which === 'connections') {
        const rows = (html.match(/class="pgs-item" id="conn-/g) || []).length, pills = (html.match(/<div class="pgs-side"><span class="pill /g) || []).length, want = st.connections.length + (site ? 1 : 0);
        if (rows !== want || pills !== rows) why.push(`${rows} rows, ${pills} pills for ${want} lines`);
      }
      if (which === 'company' && site && !site.ok && !html.includes('Needs attention')) why.push('a site that needs attention does not say so');
      if (which === 'company' && !site && html.includes('pgs-site-card')) why.push('an older server still shows a Your site card');
      if (which === 'search-console' && gn === 'apiOff' && !/data-gsc-fix/.test(html)) why.push('the API fix is missing');
      if (which === 'search-console' && gn === 'pick' && !/data-gsc-pick|gsc-prop/.test(html)) why.push('the property picker is missing');
    }
    if (why.length) { console.log(`FAIL settings/connections google=${gn} monid=${mn} site=${sn} cron=${cn}: ${[...new Set(why)].join('; ')}`); fail++; }
  }
}
console.log(`${fail > failConn ? 'FAIL' : 'ok  '} settings/connections: 6 Search Console x 6 Monid x 3 Your site x 5 scheduled jobs`);
// Settings, Connections, Agent access: the row with each agent keys answer (fixtures/agent-keys.mjs), off, on with the
// master key and on with agent keys. One Revoke per live key, never a revoked one, never a hash, the name escaped, the
// create button whenever the list loaded, and never a step that sends people to the hosting settings.
const failKeys = fail;
{
  const K = await import(pathToFileURL(path.join(dir, 'fixtures', 'agent-keys.mjs')).href);
  const base = [{ key: 'tracking', name: 'Tracking', ok: true, lastEventAt: '2026-10-21T15:00:00Z', detail: '' }, { key: 'database', name: 'Database', ok: true, detail: '' }];
  const mcpRow = o => ({ key: 'mcp', name: 'Agent access', module: true, ok: false, configured: false, set: false, settings: 'ANALYTICS_MCP_KEY', uses: 'Lets agents in.', detail: 'Off. Lets agents in.', ...o });
  const ROWS = { off: mcpRow({}), master: mcpRow({ ok: true, configured: true, set: true, detail: 'Set. No agent has called yet.' }), keys: mcpRow({ ok: true, configured: true, detail: '2 agent keys. No agent has called yet.' }) };
  const X = { none: [K.keysAnswer('none'), 0], master: [K.keysAnswer('master'), 0], list: [K.keysAnswer('list'), 0], failed: [null, 404], migrate: [null, 503] };
  const S = ctx.Proto.pages.settings, keepErr = ctx.Proto.loadError;
  for (const [rn, r] of Object.entries(ROWS)) for (const [xn, [x, err]] of Object.entries(X)) {
    runs++;
    ctx.Proto.loadError = () => err;
    const why = [];
    let html = '';
    try { html = S.pages.connections({ c: ctx.Proto.c, status: { connections: [...base, r], people: null, site: null }, me: MES[0], query: {}, page: 'connections', x }); }
    catch (e) { why.push(`threw ${e.message}`); }
    for (const bad of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', 'null', 'hash']) if (html.includes(bad)) why.push(`contains ${bad}`);
    wording(html, 'settings/connections agent access');
    const live = x ? x.keys.filter(k => !k.revokedAt).length : 0;
    if ((html.match(/data-key-revoke=/g) || []).length !== live) why.push(`Revoke buttons for ${live} live keys`);
    if (x && /Old agent/.test(html)) why.push('a revoked key is listed');
    if (html.includes('<img src=x')) why.push('a key name is not escaped');
    if (!/data-mcp-url/.test(html) || !/Copy URL/.test(html)) why.push('the URL and Copy URL are missing');
    if (/Copy connect command|Give it to an agent separately|Add <code>ANALYTICS_MCP_KEY<\/code> in your hosting settings/.test(html)) why.push('the hosting setting placeholder is still there');
    if (!!x !== /data-key-create/.test(html)) why.push('Create agent key shows exactly when the list loaded');
    if (xn === 'master' && !/You can also create a key here\./.test(html)) why.push('the master key alone does not say a key can be created here');
    if (xn === 'migrate' && !/Agent keys need a database update/.test(html)) why.push('before the migration it does not say so');
    if (xn === 'failed' && !/data-retry/.test(html)) why.push('a failed read has no Retry');
    if (why.length) { console.log(`FAIL settings/connections agent access row=${rn} keys=${xn}: ${why.join('; ')}`); fail++; }
  }
  ctx.Proto.loadError = keepErr;
}
console.log(`${fail > failKeys ? 'FAIL' : 'ok  '} settings/connections: Agent access, 3 row states x 5 agent keys answers`);
// The map renderer (proto-map.js): the half ring, the card and the canvas for a model over 50 prompts, 3 prompts and
// none. Each must build without a throw and without "NaN", "undefined" or a dash.
{
  const failMap = fail;
  const { promptsMany, promptsLive } = await import(pathToFileURL(path.join(dir, 'fixtures', 'round2.mjs')).href);
  const M = ctx.Proto.maps, c = ctx.Proto.c;
  const SC = { cited: 1, named: 0.5, absent: 0 };
  const model = X => {
    const ps = (X.prompts || []).filter(p => p.active !== false), topics = [...new Set(ps.map(p => p.topic || ''))];
    const score = t => { const v = ps.filter(p => (p.topic || '') === t && p.score != null).map(p => p.score); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
    const cited = ps.filter(p => p.best === 'cited').length;
    return { key: 'ai', base: 'ai/map', title: 'Topic map', panelTitle: 'Prompt', sel: null,
      cv: { R0: 62, R1a: 66, R1b: 150, R2a: 154, R2b: 232, R3a: 238, R3b: 262, RL: 288, GAP: 22 },
      leaves: () => M.orderLeaves(ps.map(p => ({ ...p, topic: p.topic || '' })), () => topics, score, p => p.score, (a, b) => a.text.localeCompare(b.text))
        .map(p => ({ id: p.id, topic: p.topic, sub: p.sub || 'Anywhere', cls: p.best || 'unchecked', label: p.text, tip: c.esc(p.text) })),
      topicScore: score, shortTopic: t => t || 'No topic', topicLine: t => `${ps.filter(p => (p.topic || '') === t && p.best === 'cited').length} cited`,
      center: () => ({ num: `${cited} of ${ps.length}`, sub: 'prompts cited', short: 'cited', pct: ps.length ? cited / ps.length * 100 : 0 }),
      sentence: () => topics.map(t => `${t || 'No topic'}: score ${score(t) ?? 'none'}`).join('. '), summary: () => '<p>Summary</p>', legend: () => '<span>Legend</span>', detail: () => '<p>Detail</p>' };
  };
  for (const [name, X] of [['50 prompts', promptsMany(50)], ['live', promptsLive()], ['none', { prompts: [] }]]) {
    runs++;
    try {
      const m = model(X), out = M.halfRing(m) + M.card(m) + M.canvas(m);
      if (!M.cut || SC.cited !== 1) throw new Error('missing helpers');
      for (const bad of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013']) if (out.includes(bad)) throw new Error(`output contains ${JSON.stringify(bad)}`);
      if (name === '50 prompts' && (M.halfRing(m).match(/class="tick /g) || []).length !== 50) throw new Error('not one tick per prompt');
    } catch (e) { console.log(`FAIL maps ${name}: ${e.message}`); fail++; }
  }
  // The Keyword map canvas, in each answer the page can get.
  const R2 = await import(pathToFileURL(path.join(dir, 'fixtures', 'round2.mjs')).href);
  const km = ctx.Proto.pages.content && ctx.Proto.pages.content.pages && ctx.Proto.pages.content.pages.map;
  for (const [name, x] of [['full', R2.mapAnswer()], ['50 queries', R2.mapMany(50)], ['empty', R2.mapEmpty()], ['not connected', R2.mapOff()], ['failed', null]]) {
    runs++;
    try {
      const out = km({ p: 28, d: {}, c, role: 'team', group: 'content', page: 'map', query: { view: 'canvas' }, status, me: MES[0], prompts: null, x });
      for (const bad of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', 'null']) if (out.includes(bad)) throw new Error(`output contains ${JSON.stringify(bad)}`);
      if (name === '50 queries' && (out.match(/class="cv-pl/g) || []).length !== 50) throw new Error('not one label per query');
    } catch (e) { console.log(`FAIL maps keyword canvas ${name}: ${e.message}`); fail++; }
  }
  console.log(`${fail > failMap ? 'FAIL' : 'ok  '} maps: half ring, card and canvas for 50, 3 and 0 prompts; the keyword canvas in 5 answers`);
}
// The per-workstream fixtures: each file's shapes() of a page's own endpoint answer (ctx.x).
const FIX = path.join(dir, 'fixtures');
for (const f of fs.readdirSync(FIX).filter(f => f.endsWith('.mjs')).sort()) {
  const failFix = fail;
  let shapes = [];
  try { const mod = await import(pathToFileURL(path.join(FIX, f)).href); shapes = mod.shapes(); if (!Array.isArray(shapes)) throw new Error('shapes() did not return a list'); }
  catch (e) { console.log(`FAIL fixtures/${f}: ${e.message}`); fail++; continue; }
  for (const [sname, sh] of shapes) for (const [vname, make] of variants({ data: sample })) {
    const { group, page = null, x = null, err = 0, prompts = null } = sh || {};
    const mod = pages[group], fn = mod && (page ? mod.pages && mod.pages[page] : mod.summary);
    runs++;
    if (typeof fn !== 'function') { console.log(`FAIL fixtures/${f} ${sname}: there is no page ${group}${page ? '/' + page : ''}`); fail++; break; }
    ctx.Proto.loadError = () => err;
    try {
      const d = ctx.Proto.normalize(make(28), 28);
      const out = fn({ p: 28, d, c: ctx.Proto.c, role: 'team', group, page, query: {}, status, me: MES[0], prompts, x });
      if (typeof out !== 'string' || out.length < 50) throw new Error('returned no HTML');
      for (const bad of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', 'Sample data', 'SAMPLE', 'null']) if (out.includes(bad)) throw new Error(`output contains ${JSON.stringify(bad)}`);
      wording(out, `fixtures/${f} ${sname}`);
    } catch (e) { console.log(`FAIL fixtures/${f} ${sname} ${vname}: ${e.message}`); fail++; }
  }
  ctx.Proto.loadError = () => 0;
  console.log(`${fail > failFix ? 'FAIL' : 'ok  '} fixtures/${f}: ${shapes.length} shapes x 4 data shapes`);
}
// The MCP tool list (names and descriptions) names neither vendor and no Claude outside the allowed places.
{
  const failTools = fail;
  const { mcp } = await import(pathToFileURL(path.join(dir, '..', 'server', 'mcp.ts')).href);
  const key = 'k'.repeat(40);
  const res = await mcp(new Request('https://site.test/admin/api/mcp', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }), { ANALYTICS_MCP_KEY: key });
  const list = (await res.json()).result.tools;
  runs++;
  const { coreToolProblems } = await import(pathToFileURL(path.join(dir, '..', 'test', 'core-tools.mjs')).href);
  const problems = Array.isArray(list) ? coreToolProblems(list.map(t => t.name)) : { missing: ['(no list)'], twice: [] };
  if (problems.missing.length || problems.twice.length) { console.log(`FAIL tools/list: missing ${problems.missing.join(', ') || 'none'}; listed twice ${problems.twice.join(', ') || 'none'}`); fail++; }
  for (const t of list || []) wording(`${t.name} ${t.title} ${t.description}`, `tool ${t.name}`);
  console.log(`${fail > failTools ? 'FAIL' : 'ok  '} tools/list: ${list.length} tools, none names a vendor or Claude`);
}
console.log(`${runs} page builds, ${fail} failures`);
process.exit(fail ? 1 : 0);
