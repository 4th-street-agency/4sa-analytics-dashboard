// Browser check for the live dashboard. Usage: node core/admin/check.mjs [screenshot dir]
// Serves core/admin with a tiny static server, mocks /admin/api/* with page.route (shapes from docs/mvp-contract.md,
// numbers from fixtures/sample-data.js), and checks sign-in, Summary, period refetch, error and empty states, page errors,
// axe on Summary, Leads and Traffic in light and dark, and the funnel editor (read only when /me says canEditFunnels is false;
// New funnel, Edit and Delete otherwise, by keyboard, with axe in light and dark, at phone width and with reduced motion). Playwright and axe-core load from ANALYTICS_TEST_MODULES (a node_modules folder), else from this repo's own node_modules.
// After its own sections it runs every core/admin/checks/*.mjs in name order (see checks/README.md): each exports
// run(H), and may export mock(), which the mock API asks first for every request.
import { createRequire } from 'node:module'; import vm from 'node:vm'; import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http'; import os from 'node:os'; import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadSample, mvp, zero, metaFor } from './tests/variants.mjs';
import { liveAnswer, detailOf, promptShapes } from './tests/prompts-fixture.mjs';
const MODULES = process.env.ANALYTICS_TEST_MODULES || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules');
const require = createRequire(path.join(MODULES, 'x.js'));
const { chromium } = require('playwright');
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] || path.join(os.tmpdir(), 'admin-check');
// The brand comes from this folder's own config.js, so the checks pass on a branded install (analytics/admin in a site)
// as well as on this repo's neutral one. The expected monogram follows the same rule as proto-app.js.
const SITE = (() => { const g = { location: { hostname: '127.0.0.1' } }; vm.runInNewContext(fs.readFileSync(path.join(here, 'config.js'), 'utf8'), g); return g.AdminConfig; })();
const INITIALS = String(SITE.name || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => Array.from(w)[0]).join('').toUpperCase() || 'A';
const ACCENT_RGB = (() => {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(SITE.accent || '').trim());
  const h = m ? (m[1].length === 3 ? m[1].split('').map(x => x + x).join('') : m[1]) : '5E6673';
  return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`;
})();
fs.mkdirSync(OUT, { recursive: true });
// The per-workstream checks, loaded before anything runs so their mocks apply to every section.
const CHECK_DIR = path.join(here, 'checks');
const CHECKS = [];
for (const f of fs.existsSync(CHECK_DIR) ? fs.readdirSync(CHECK_DIR).filter(f => f.endsWith('.mjs')).sort() : []) {
  CHECKS.push({ name: f, mod: await import(pathToFileURL(path.join(CHECK_DIR, f)).href) });
}

// ---- static server for core/admin ----
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  // The dashboard lives at /admin and its assets at absolute /admin/... paths, as on a site.
  if (u === '/' || u === '/admin' || u === '/admin/') u = '/index.html';
  else u = u.replace(/^\/admin(?=\/)/, '');
  const f = path.join(here, u);
  if (!f.startsWith(here) || !fs.existsSync(f) || fs.statSync(f).isDirectory() || /\/(fixtures|tests|checks)\//.test(u)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const BASE = `${ORIGIN}/admin`; // no trailing slash, as sites with trailingSlash: 'never' serve it

// ---- mock API ----
const sample = loadSample();
const ymd = tz => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const yday = (() => { const d = new Date(ymd('America/Chicago') + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
const live = p => mvp(sample(p), p, { to: yday, lastEventAt: new Date(Date.now() - 4 * 60000).toISOString() });
const dead = p => zero(mvp(sample(p), p, { to: yday, lastEventAt: null }), true);
const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const answer = (status, body) => ({ status, body });
// The router.ts stubs (core/server/router.ts ROUTES): 503 Not built yet, as on the server.
const ROLLUP_STUBS = ['google/connect', 'google/callback', 'content/search', 'content/suggestions', 'content/calendar', 'content/keywords',
  'content/competitors', 'content/health', 'content/summary', 'ai/audit', 'ai/answers', 'mcp'];
// status.modules as core/server/keys.ts sends it: one of each state. Monid is listed too; the page keeps its own Monid row.
const mod = (key, name, settings, o) => ({ key, name, settings, uses: `What ${name} turns on.`, ok: false, configured: false, set: false, detail: `Off. What ${name} turns on.`, ...o });
const STATUS_MODULES = [
  mod('monid', 'Monid', 'MONID_API_KEY', { ok: true, configured: true, set: true, detail: 'Set.' }),
  mod('google', 'Google Search Console', 'GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET', { ok: true, configured: true, set: true, detail: 'Reads sc-domain:sample.test. Connected by owner@sample.test.' }),
  // Keyword data and embeddings run through Monid: On. Keyword data and Site crawl have no row of their own.
  mod('dataforseo', 'Keyword data', 'MONID_API_KEY', { ok: true, configured: true, detail: 'Uses Monid.' }),
  mod('firecrawl', 'Site crawl', 'MONID_API_KEY', { configured: true, set: true, detail: 'The site crawl refused the key (401).' }),
  mod('pagespeed', 'PageSpeed Insights', 'PAGESPEED_API_KEY', { ok: true, configured: true, detail: 'Without a key, at low volume.' }),
  mod('notion', 'Notion', 'NOTION_TOKEN'),
  mod('embeddings', 'Embeddings', 'OPENAI_API_KEY or GEMINI_API_KEY', { ok: true, configured: true, detail: 'Uses Monid.' }),
  mod('mcp', 'Agent access', 'ANALYTICS_MCP_KEY')
];

function mockApi(page, s) {
  s.hits = []; s.logins = []; s.logouts = 0; s.writes = []; s.saved = []; s.edits = {}; s.deleted = [];
  return page.route('**/admin/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), ep = url.pathname.replace(/^.*\/admin\/api\//, '');
    s.hits.push(`${req.method()} ${ep}${url.search}`);
    // A check module's mock answers first: mock(ep, req, url, s, answer) returns answer(status, body), or undefined to pass.
    for (const { mod } of CHECKS) {
      if (typeof mod.mock !== 'function') continue;
      const a = await mod.mock(ep, req, url, s, answer);
      if (a !== undefined) return json(route, a.status || 200, a.body);
    }
    if (ep === 'me') return s.signedIn ? json(route, 200, { signedIn: true, email: 'owner@sample.test', env: s.env || 'production', canEditFunnels: !!s.editor }) : json(route, 401, { signedIn: false });
    if (ep === 'funnels') {
      let b = null; try { b = req.postDataJSON(); } catch (err) { /* DELETE has no body */ }
      const id = url.searchParams.get('id');
      s.writes.push({ method: req.method(), id, body: b, type: req.headers()['content-type'] || '' });
      if (!s.editor) return json(route, 403, { ok: false, message: 'You cannot change funnels.' });
      if (req.method() === 'POST') {
        if (b.name === 'Taken') return json(route, 409, { ok: false, message: 'A funnel with that name already exists. Pick another name.', field: 'name' });
        const f = { id: 'fnew' + s.saved.length, name: b.name, target: b.target, pinned: false, stepDefs: b.steps };
        s.saved.push(f); return json(route, 201, { ok: true, funnel: f });
      }
      if (req.method() === 'PUT') { s.edits[id] = b; return json(route, 200, { ok: true, funnel: { id, ...b, pinned: id === 'default', stepDefs: b.steps } }); }
      if (req.method() === 'DELETE') { s.deleted.push(id); s.saved = s.saved.filter(f => f.id !== id); return json(route, 200, { ok: true }); }
    }
    if (ep === 'leads') {
      const id = url.searchParams.get('id'), b = req.postDataJSON();
      (s.leadWrites = s.leadWrites || []).push({ method: req.method(), id, ...b });
      s.removedLeads = s.removedLeads || new Set();
      if (b.removed) s.removedLeads.add(id); else s.removedLeads.delete(id);
      return json(route, 200, { ok: true, removed: b.removed });
    }
    if (ep === 'prompts') {
      const id = url.searchParams.get('id'), action = url.searchParams.get('action'), m = req.method();
      let b = null; try { b = req.postDataJSON(); } catch (err) { /* GET and DELETE have no body */ }
      s.pr = s.pr || JSON.parse(JSON.stringify(s.prompts || liveAnswer()));
      if (m !== 'GET') (s.promptWrites = s.promptWrites || []).push({ method: m, id, action, body: b });
      if (s.promptsStatus) return json(route, s.promptsStatus, { ok: false, message: 'Target prompts need the database migration.' });
      const find = () => s.pr.prompts.find(x => x.id === id);
      if (m === 'GET' && id) { const d = detailOf(id); return json(route, 200, { ...d, prompt: { ...d.prompt, ...find(), latest: undefined, trend: undefined, instead: undefined } }); }
      if (m === 'GET') return json(route, 200, s.pr);
      if (m === 'POST' && action === 'run') { await new Promise(r => setTimeout(r, 300)); return json(route, 200, { ok: true, results: find().engines.map(e => ({ engine: e, state: 'cited', error: null })), capped: 0 }); }
      if (m === 'POST') {
        const p = { id: 'pnew' + s.pr.prompts.length + 'abcd', text: b.text.trim(), topic: b.topic || '', engines: b.engines, active: true, createdBy: 'owner@sample.test', createdAt: new Date().toISOString(), latest: {}, lastCheckedAt: null, trend: [], instead: [] };
        s.pr.prompts.push(p); return json(route, 201, { ok: true, prompt: p });
      }
      if (m === 'PUT' && action === 'settings') {
        // Only the fields sent change, as on the server: Target prompts sends cadence, Settings sends Your site.
        const st = s.pr.settings;
        if (b.brands !== undefined) st.brands = String(b.brands).split(',').map(x => x.trim()).filter(Boolean);
        if (b.country !== undefined) st.country = String(b.country).toUpperCase();
        if (b.cadence !== undefined) st.cadence = b.cadence;
        if (b.cadence !== undefined && s.pr.schedule) s.pr.schedule.cadence = b.cadence;
        if (b.domain !== undefined) { st.domain = b.domain || st.domain; st.domainFrom = b.domain ? 'settings' : st.domainFrom; }
        return json(route, 200, { ok: true, settings: st });
      }
      if (m === 'PUT') { const p = find(); Object.assign(p, b); return json(route, 200, { ok: true, prompt: p }); }
      if (m === 'DELETE') { s.pr.prompts = s.pr.prompts.filter(x => x.id !== id); return json(route, 200, { ok: true }); }
    }
    if (ep === 'login') { s.logins.push(req.postDataJSON()); return json(route, 200, { ok: true }); }
    if (ep === 'logout') { s.logouts++; s.signedIn = false; return json(route, 200, { ok: true }); }
    if (ep === 'status') return json(route, 200, { tracking: { ok: true, lastEventAt: new Date(Date.now() - 4 * 60000).toISOString() }, database: { ok: true }, email: { ok: false },
      timezone: s.tzUnset ? { ok: false, zone: 'America/Chicago', detail: 'Not set. Days are counted in America/Chicago until ANALYTICS_TIMEZONE is set.' } : { ok: true, zone: 'America/Chicago', detail: 'Days are counted in America/Chicago.' },
      internal: s.internalBad ? { ok: false, rules: 1, invalid: 1, visitors28: 3, detail: '1 address rule in ANALYTICS_INTERNAL_IPS. 1 entry could not be read and is ignored.' }
        : { ok: true, rules: 1, invalid: 0, visitors28: 3, detail: '1 address rule in ANALYTICS_INTERNAL_IPS. 3 internal visitors in the last 28 days.' },
      monid: s.monidOff ? { ok: false, configured: false, balance: null, spentMonth: 0, cap: 5, detail: 'Off. Add MONID_API_KEY, the site\'s own Monid key, to check target prompts in AI answers.' }
        : { ok: true, configured: true, balance: 2.5, spentMonth: 0.42, cap: 5, detail: '$0.42 of the $5.00 monthly cap spent this month. Wallet balance $2.50.' },
      modules: s.modules || STATUS_MODULES,
      // Your site and the scheduled jobs (0.8.1), with the state's own when it sets them.
      site: s.site === undefined ? { ok: true, domain: 'sample.test', domainFrom: 'site', brands: ['Sample Co'], country: 'US' } : s.site,
      cron: s.cron === undefined ? { ok: true, set: true, lastRunAt: new Date(Date.now() - 5 * 3600e3).toISOString() } : s.cron });
    if (ep === 'data') {
      if (!s.signedIn) return json(route, 401, { error: 'signed out' });
      if (s.dataStatus && s.dataStatus !== 200) return json(route, s.dataStatus, { error: 'boom' });
      if (s.delay) await new Promise(r => setTimeout(r, s.delay));
      const p = url.searchParams.get('p') ? +url.searchParams.get('p') : null;
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      const days = p || Math.round((new Date(to + 'T12:00:00Z') - new Date(from + 'T12:00:00Z')) / 864e5) + 1;
      const d = (s.zero ? dead : live)(days);
      if (!p) d.meta = metaFor(days, { to, range: { from, to }, lastEventAt: d.meta.lastEventAt });
      // Funnels the editor saved, edited or deleted in this test, as the server would return them.
      const T = d.traffic, label = st => st.kind === 'event' ? 'Became a lead' : st.value === '*' ? 'Visited the site' : `Viewed ${st.value}`;
      T.funnels = T.funnels.filter(f => !s.deleted.includes(f.id)).map(f => s.edits[f.id] ? { ...f, name: s.edits[f.id].name, target: s.edits[f.id].target, stepDefs: s.edits[f.id].steps, steps: s.edits[f.id].steps.map((st, i) => [label(st), i ? 0 : T.visitors]) } : f)
        .concat(s.saved.map(f => ({ ...f, steps: f.stepDefs.map((st, i) => [label(st), i ? 0 : T.visitors]) })));
      if (s.mutate) s.mutate(d, days);
      return json(route, 200, d);
    }
    // The rollup routes answer as the server does until their workstream lands.
    if (ROLLUP_STUBS.includes(ep)) return json(route, 503, { ok: false, message: 'Not built yet.' });
    return json(route, 404, {});
  });
}

// ---- tiny test harness ----
const results = []; const errors = [];
const ok = (name, pass, info = '') => { results.push([pass ? 'PASS' : 'FAIL', name, info]); };
const browser = await chromium.launch();
// routes(page) adds a test's own page.route mocks before the page loads, so the page never asks for them first.
async function open(w, h, state, { scheme = 'light', url = BASE, motion = 'no-preference', init = null, routes = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, reducedMotion: motion });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  await mockApi(page, state);
  if (routes) await routes(page);
  await page.goto(url);
  return { ctx, page };
}
const text = page => page.locator('body').innerText();
const SENT = 'If that address can sign in, a link is on its way. It expires in 15 minutes.';
const L28 = live(28).leads.total, L7 = live(7).leads.total;
const fmt = n => n.toLocaleString('en-US');

try {
  // 1. Signed out: the sign-in card
  {
    const s = { signedIn: false }; const { ctx, page } = await open(1440, 900, s);
    await page.waitForSelector('#signin');
    const t = await text(page);
    ok('signed out shows the sign-in card', t.includes('Sign in to your analytics') && t.includes(SITE.name) && await page.getByRole('button', { name: 'Email me a sign-in link' }).count() === 1 && await page.getByLabel('Email address').count() === 1);
    const mono = await page.evaluate(() => { const l = document.querySelector('.si-brand .logo'), cs = getComputedStyle(l);
      const lum = c => { const v = c.match(/[\d.]+/g).slice(0, 3).map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
      const a = lum(cs.backgroundColor), b = lum(cs.color), img = l.querySelector('img'); return { text: l.textContent, img: img ? img.getAttribute('src') : null, bg: cs.backgroundColor, radius: cs.borderRadius, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }; });
    if (SITE.logoUrl) ok('with a logoUrl the mark is the site logo, 12px radius', mono.img === SITE.logoUrl && mono.radius === '12px', JSON.stringify(mono));
    else ok(`with no logoUrl the mark is a monogram (${INITIALS}) on the accent, 12px radius, 4.5:1 text`, mono.text === INITIALS && mono.bg === ACCENT_RGB && mono.radius === '12px' && mono.ratio >= 4.5, JSON.stringify(mono));
    const assets = await page.evaluate(() => ({ sheets: [...document.querySelectorAll('link[rel=stylesheet]')].every(l => l.sheet && l.sheet.cssRules.length > 0), app: !!(window.Proto && window.Proto.c) }));
    ok('served at /admin with no trailing slash, every stylesheet and script loads', assets.sheets && assets.app, JSON.stringify(assets));
    ok('signed out hides the menu and the period control', !(await page.locator('#side').isVisible()) && !(await page.locator('#period').isVisible()));
    await page.screenshot({ path: path.join(OUT, 'signin-1440.png') });
    const msgs = [];
    for (const addr of ['owner@sample.test', 'nobody@example.org']) {
      await page.getByLabel('Email address').fill(addr);
      await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
      await page.waitForFunction(m => document.querySelector('#si-msg').textContent === m, SENT);
      msgs.push(await page.locator('#si-msg').innerText());
    }
    ok('a login POST sends { email } and shows the same message for any address', s.logins.length === 2 && s.logins[0].email === 'owner@sample.test' && s.logins[1].email === 'nobody@example.org' && msgs[0] === SENT && msgs[1] === SENT, JSON.stringify(msgs));
    await ctx.close();
    const sm = { signedIn: false }; const m = await open(390, 844, sm);
    await m.page.waitForSelector('#signin'); await m.page.screenshot({ path: path.join(OUT, 'signin-390.png') });
    await m.ctx.close();
    // expired link
    const se = { signedIn: false }; const e = await open(1440, 900, se, { url: BASE + '?signin=expired' });
    await e.page.waitForSelector('#signin');
    ok('?signin=expired shows the expired line with the email field ready', (await e.page.locator('#si-msg').innerText()) === 'That link has expired or was already used. Send a new one.' && await e.page.locator('#si-email').evaluate(el => document.activeElement === el) && !e.page.url().includes('signin='), e.page.url());
    await e.ctx.close();
  }

  // 2. Signed in: Summary with the mocked numbers, chrome, sign out
  {
    const s = { signedIn: true }; const { ctx, page } = await open(1440, 900, s);
    await page.waitForSelector('.tiles .v');
    const t = await text(page);
    ok('signed in renders Summary with the mocked numbers', t.includes(fmt(L28)) && t.includes(fmt(live(28).traffic.visitors)) && /Summary/.test(await page.locator('#title').innerText()), `leads ${L28}`);
    ok('Live dot replaces the sample chip, and no "Sample data" anywhere', (await page.locator('#live').innerText()).includes('Live') && !/sample data/i.test(t));
    ok('freshness line names the window and the last visit', /Through yesterday\. Changes are against the 28 days before\. Last visit recorded 4 minutes ago\./.test(await page.locator('#fresh').innerText()), await page.locator('#fresh').innerText());
    ok('client name and signed-in email show in the menu', (await page.locator('#brandname').innerText()) === SITE.name && (await page.locator('#who').innerText()).includes('owner@sample.test') && await page.getByRole('button', { name: 'Sign out', exact: true }).count() === 1);
    const groups = await page.locator('#tree .item .lbl').allInnerTexts();
    ok('menu lists only MVP pages', ['Summary', 'Leads', 'Traffic', 'AI search', 'Settings'].every(g => groups.includes(g)) && !groups.some(g => /Search$/.test(g) && g !== 'AI search') && !groups.includes('Improve'), groups.join(', '));
    ok('no prototype control bar', await page.locator('.controls').count() === 0 && await page.locator('#role').count() === 0);
    await page.screenshot({ path: path.join(OUT, 'summary-live-1440.png') });
    ok('hidden cards: no search, crawler or ideas cards on Summary', !/Google clicks|Page speed|What to change next|crawler/i.test(t));
    // Settings
    await page.goto(BASE + '#/settings/people'); await page.waitForSelector('.pg-settings');
    const peopleText = await text(page);
    await page.goto(BASE + '#/settings/connections'); await page.waitForSelector('.pgs-list');
    const st = peopleText + ' ' + await text(page);
    // The prototype's Agent access, Digest and Data sections are not built. The optional module rows (one of them is
    // the Agent access key) are Connections rows, and the Connections section titles (one of them is Agent access) are
    // built, so both are left out of this test.
    const sections = await page.evaluate(() => { const el = document.querySelector('.pg-settings').cloneNode(true); el.querySelectorAll('[data-module], .pgs-sec-h').forEach(x => x.remove()); return el.innerText; });
    ok('Settings shows People and Connections from status, and not Agent access, Digest or Data', /People/.test(st) && /ANALYTICS_ALLOWLIST/.test(st) && /Tracking/.test(st) && /Last event 4 minutes ago/.test(st) && /Database/.test(st) && /Email/.test(st) && !/Agent access|digest|Retention/i.test(sections));
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.waitForSelector('#signin');
    ok('Sign out POSTs /admin/api/logout and shows the sign-in card', s.logouts === 1);
    await ctx.close();
    const sm = { signedIn: true }; const m = await open(390, 844, sm);
    await m.page.waitForSelector('.tiles .v'); await m.page.screenshot({ path: path.join(OUT, 'summary-live-390.png') });
    await m.ctx.close();
  }

  // 2b. Settings, People: Add person and Remove (sample.test addresses only)
  {
    const PEOPLE = [
      { email: 'owner@sample.test', source: 'hosting', lastSignIn: 'Dec 2, 9:00 AM' },
      { email: '@agency.sample.test', source: 'hosting', lastSignIn: '' },
      { email: 'staff@agency.sample.test', source: 'domain', lastSignIn: 'Dec 1, 4:10 PM' },
      { email: 'guest@sample.test', source: 'added', lastSignIn: '', addedBy: 'owner@sample.test', addedAt: 'Dec 3, 8:15 AM' }
    ];
    const axeP = async page => { await page.addScriptTag({ content: AXE }); return page.evaluate(async () => (await axe.run(document.querySelector('.pg-settings'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`)); };
    const rowOf = (page, who) => page.locator('.pgs-item', { hasText: who });
    const peopleUrl = BASE + '#/settings/people';
    const s = { signedIn: true, meExtra: { people: PEOPLE } };
    const writes = [];
    const { ctx, page } = await open(1280, 900, s, { url: peopleUrl, routes: p => p.route('**/admin/api/people**', async route => {
      const req = route.request(); let body = null; try { body = req.postDataJSON(); } catch (err) { /* DELETE */ }
      writes.push({ method: req.method(), url: req.url(), body, type: req.headers()['content-type'] || '' });
      if (req.method() === 'POST' && body && body.email === 'bad') return json(route, 400, { ok: false, message: 'Add one full email address. Domain rules are set in hosting.' });
      if (req.method() === 'POST') return json(route, 200, { ok: true, message: 'Added new@sample.test. They can sign in at their next visit.', people: [...PEOPLE, { email: body.email, source: 'added', lastSignIn: '', addedBy: 'owner@sample.test', addedAt: 'Dec 3, 9:30 AM' }] });
      return json(route, 200, { ok: true, people: PEOPLE.filter(x => x.email !== 'guest@sample.test') });
    }) });
    await page.waitForSelector('.pg-settings [data-people-card] .pgs-item');
    const hostRow = await rowOf(page, 'owner@sample.test').first().innerText(), domRow = await rowOf(page, 'Anyone with an').innerText();
    ok('People shows Set in hosting with no Remove for hosting entries', /Set in hosting\. Last sign-in Dec 2, 9:00 AM/.test(hostRow) && /Domain rule\. Each person signs in on their own\./.test(domRow) && /Last sign-in Dec 1, 4:10 PM/.test(await rowOf(page, 'staff@agency.sample.test').innerText()) && await rowOf(page, 'owner@sample.test').first().locator('[data-people-remove]').count() === 0 && await page.locator('[data-people-remove]').count() === 1, hostRow);
    const addRow = await rowOf(page, 'guest@sample.test').innerText();
    ok('An added person shows Added by and a Remove button', /Added by owner@sample\.test, Dec 3, 8:15 AM/.test(addRow) && !/Last sign-in/.test(addRow) && await page.locator('[data-people-remove="guest@sample.test"]').count() === 1, addRow);
    const shape = await page.evaluate(() => { const i = document.querySelector('[data-people-email]'); return { type: i.type, ac: i.autocomplete, label: document.querySelector('label[for="' + i.id + '"]').textContent, help: document.querySelector('[data-people-add]').innerText, status: document.querySelector('[data-people-add] .pgs-msg').getAttribute('role') }; });
    ok('the Add person form has its label, help line and a polite status line', shape.type === 'email' && shape.ac === 'off' && shape.label === 'Add person' && /They can sign in at their next visit with a link sent to this address\. No email is sent now\./.test(shape.help) && shape.status === 'status', JSON.stringify(shape));
    await page.screenshot({ path: path.join(OUT, 'people-light-1280.png') });
    { const v = await axeP(page); ok('axe on People (light): 0 violations', v.length === 0, v.join(', ')); }
    { const dk = await open(1280, 900, { signedIn: true, meExtra: { people: PEOPLE } }, { url: peopleUrl, scheme: 'dark' });
      await dk.page.waitForSelector('.pg-settings [data-people-card] .pgs-item'); await dk.page.waitForTimeout(450);
      await dk.page.screenshot({ path: path.join(OUT, 'people-dark-1280.png') });
      const v = await axeP(dk.page); ok('axe on People (dark): 0 violations', v.length === 0, v.join(', ')); await dk.ctx.close(); }
    await page.locator('[data-people-email]').fill('new@sample.test'); await page.locator('[data-people-add] button[type=submit]').click();
    await page.waitForSelector('.pgs-item:has-text("new@sample.test")');
    const w = writes.find(x => x.method === 'POST');
    ok('Add person posts { email } and redraws from the answer', !!w && JSON.stringify(w.body) === '{"email":"new@sample.test"}' && /application\/json/.test(w.type) && /Added by owner@sample\.test, Dec 3, 9:30 AM/.test(await rowOf(page, 'new@sample.test').innerText()) && /Added new@sample\.test/.test(await page.locator('[data-people-add] .pgs-msg').innerText()), JSON.stringify(w));
    await page.locator('[data-people-email]').fill('bad'); await page.locator('[data-people-add] button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('[data-people-add] .pgs-msg').textContent.length > 0 && /Domain rules/.test(document.querySelector('[data-people-add] .pgs-msg').textContent));
    ok('A refused add shows its message in the status line', (await page.locator('[data-people-add] .pgs-msg').innerText()) === 'Add one full email address. Domain rules are set in hosting.' && await page.locator('.pgs-item:has-text("bad")').count() === 0);
    let asked = [];
    page.on('dialog', d => { asked.push(d.message()); d.accept(); });
    await page.locator('[data-people-remove="guest@sample.test"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-people-remove="guest@sample.test"]'));
    const d = writes.find(x => x.method === 'DELETE');
    ok('Remove asks once, then sends DELETE with the email', asked.length === 1 && asked[0] === 'Remove guest@sample.test? They are signed out on their next visit.' && !!d && /\/people\?email=guest%40sample\.test$/.test(d.url), JSON.stringify({ asked, url: d && d.url }));
    await ctx.close();
    // The review site: the list shows, the form and Remove do not.
    const r = { signedIn: true, meExtra: { people: PEOPLE, reviewSite: true } };
    const rv = await open(1280, 900, r, { url: peopleUrl });
    await rv.page.waitForSelector('.pg-settings [data-people-card] .pgs-item');
    ok('On the review site the list shows and the form and Remove do not', await rv.page.locator('.pgs-item').count() >= 4 && await rv.page.locator('[data-people-add]').count() === 0 && await rv.page.locator('[data-people-remove]').count() === 0);
    await rv.ctx.close();
    // The signed-in person's own added row has no Remove. A Remove answered 404 drops that row and shows the message.
    {
      const SELF = [
        { email: 'Owner@sample.test', source: 'added', lastSignIn: '', addedBy: 'staff@agency.sample.test', addedAt: 'Dec 3, 8:00 AM' },
        { email: 'gone@sample.test', source: 'added', lastSignIn: '', addedBy: 'staff@agency.sample.test', addedAt: 'Dec 3, 8:15 AM' }
      ];
      const g = await open(1280, 900, { signedIn: true, meExtra: { people: SELF } }, { url: peopleUrl, routes: p => p.route('**/admin/api/people**', route => json(route, 404, { ok: false, message: 'That person was not added here.' })) });
      await g.page.waitForSelector('.pg-settings [data-people-card] .pgs-item');
      ok('An added entry for the signed-in address has no Remove', await rowOf(g.page, 'Owner@sample.test').count() === 1 && await rowOf(g.page, 'Owner@sample.test').locator('[data-people-remove]').count() === 0 && await g.page.locator('[data-people-remove]').count() === 1);
      g.page.on('dialog', d => d.accept());
      await g.page.locator('[data-people-remove="gone@sample.test"]').click();
      await g.page.waitForFunction(() => (document.querySelector('[data-people-add] .pgs-msg') || {}).textContent === 'That person was not added here.', null, { timeout: 5000 }).catch(() => {});
      ok('A Remove answered 404 drops that row and shows the message', await rowOf(g.page, 'gone@sample.test').count() === 0 && await rowOf(g.page, 'Owner@sample.test').count() === 1 && (await g.page.locator('[data-people-add] .pgs-msg').innerText()) === 'That person was not added here.');
      await g.ctx.close();
    }
    // No list from the server: the allowlist note stays, and the form is there.
    const n = await open(390, 800, { signedIn: true, meExtra: { people: null } }, { url: peopleUrl });
    await n.page.waitForSelector('.pg-settings [data-people-card]');
    const nt = await n.page.locator('.pg-settings').innerText();
    ok('With no people list the allowlist note stays, with a line about adding one person and the form', /ANALYTICS_ALLOWLIST/.test(nt) && /You can also add one person at a time below\./.test(nt) && await n.page.locator('[data-people-add]').count() === 1 && await n.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await n.ctx.close();
  }

  // 3. Period switch refetches, and the period lives in the URL
  {
    const s = { signedIn: true }; const { ctx, page } = await open(1440, 900, s);
    await page.waitForSelector('.tiles .v');
    const before = s.hits.filter(h => h.startsWith('GET data')).length;
    ok('first load fetches /admin/api/data?p=28', s.hits.includes('GET data?p=28'), s.hits.join(' | '));
    await Promise.all([page.waitForResponse(r => r.url().includes('/data?p=7')), page.getByRole('button', { name: '7D' }).click()]);
    await page.waitForSelector('.tiles .v');
    await page.waitForFunction(() => document.querySelector('#fresh').textContent.includes('7 days before'));
    ok('a period switch refetches with p=7 and keeps it in the URL', s.hits.filter(h => h.startsWith('GET data')).length === before + 1 && s.hits.includes('GET data?p=7') && page.url().includes('p=7'), s.hits.join(' | '));
    await page.getByRole('button', { name: '28D' }).click();
    await page.waitForFunction(() => document.querySelector('#fresh').textContent.includes('28 days before'));
    ok('going back to a period fetched a minute ago reuses the cache', s.hits.filter(h => h.startsWith('GET data')).length === before + 1);
    await ctx.close();
  }

  // 3b. Header: the period control only on group summaries, the crumb names the parent, Live sits centered on the title, pages crossfade
  {
    const s = { signedIn: true }; const { ctx, page } = await open(1440, 900, s);
    await page.waitForSelector('.tiles .v');
    const head = () => page.evaluate(() => { const t = $$t('#title'), l = $$t('#live'); return { period: !document.querySelector('#period').hidden, crumb: document.querySelector('#crumb').textContent.trim(), off: Math.abs((t.top + t.height / 2) - (l.top + l.height / 2)) };
      function $$t(q) { return document.querySelector(q).getBoundingClientRect(); } });
    const sum = await head();
    await page.evaluate(() => { location.hash = '#/traffic/funnels'; });
    const ghost = await page.waitForSelector('.ghost', { state: 'attached', timeout: 2000 }).then(() => true, () => false);
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Funnels' && !document.querySelector('.ghost'));
    const sub = await head(), fresh = await page.locator('#fresh').innerText();
    ok('the period control shows on a group summary and hides on its sub pages', sum.period && !sub.period, JSON.stringify({ sum, sub }));
    ok('a sub page names the period it uses and links to change it', /^Last 28 days, through yesterday\./.test(fresh) && /Change the period on Traffic$/.test(fresh), fresh);
    ok('the crumb on a sub page names its group', sub.crumb === 'Traffic', sub.crumb);
    ok('the Live chip is centered on the title', sum.off < 0.5 && sub.off < 0.5, JSON.stringify({ sum: sum.off, sub: sub.off }));
    ok('switching pages crossfades through a layer that removes itself', ghost);
    await ctx.close();
  }

  // 3c. Today, a Preview deploy's own events, and Uses or Needs on Connections
  {
    const TODAY = ymd(SITE.timezone || 'America/Chicago');
    const s = { signedIn: true }; const { ctx, page } = await open(1440, 900, s);
    await page.waitForSelector('.tiles .v');
    ok('a production deploy reads production: no env on data or status, and the chip says Live', !s.hits.some(h => /env=/.test(h)) && (await page.locator('#live').innerText()).trim() === 'Live', s.hits.join(' | '));
    await Promise.all([page.waitForResponse(r => r.url().includes(`/data?from=${TODAY}&to=${TODAY}`)), page.getByRole('button', { name: 'Today' }).click()]);
    await page.waitForFunction(() => document.querySelector('#fresh').textContent.startsWith('Today so far.'));
    const fr = await page.locator('#fresh').innerText();
    ok('Today asks for today so far and says it is against all of yesterday', /^Today so far\. Changes are against all of yesterday\./.test(fr) && page.url().includes(`from=${TODAY}`) && await page.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed') === 'true', fr);
    await page.evaluate(() => { location.hash = '#/settings/connections'; }); await page.waitForSelector('.pgs-list');
    const conn = await page.locator('.pgs-list').innerText();
    ok('Connections says Uses for a connected setting and Needs only for a missing one', /Uses DATABASE_URL/.test(conn) && /Needs RESEND_API_KEY and ADMIN_EMAIL_FROM/.test(conn) && !/Needs DATABASE_URL/.test(conn), conn.replace(/\s+/g, ' '));
    ok('a set time zone shows as Set, with Uses ANALYTICS_TIMEZONE', /Time zone\s*Set/.test(conn) && /Uses ANALYTICS_TIMEZONE/.test(conn), conn.replace(/\s+/g, ' '));
    const mods = await page.evaluate(() => [...document.querySelectorAll('.pgs-item[data-module]')].map(x => [x.dataset.module, x.querySelector('.pill').textContent.trim(), x.querySelector('.sub').textContent.replace(/\s+/g, ' ').trim()]));
    const byKey = Object.fromEntries(mods.map(m => [m[0], m]));
    ok('Connections has one row per listed optional module (no Keyword data, Site crawl or Notion), Monid once, a Monid route as On with its own keys optional and Off as neutral',
      mods.map(m => m[0]).join() === 'embeddings,pagespeed,mcp' && (conn.match(/^Monid$/gm) || []).length === 1
        && byKey.embeddings[1] === 'On' && /Uses Monid\.\s*Optional OPENAI_API_KEY or GEMINI_API_KEY/.test(byKey.embeddings[2]) && byKey.mcp[1] === 'Off'
        && !byKey.firecrawl && !byKey.dataforseo && byKey.pagespeed[1] === 'On'
        && await page.locator('.pgs-item[data-module="mcp"] .pill.neutral').count() === 1, JSON.stringify(mods));
    await ctx.close();

    const st = { signedIn: true, tzUnset: true }; const tz = await open(1440, 900, st);
    await tz.page.waitForSelector('.tiles .v');
    await tz.page.evaluate(() => { location.hash = '#/settings/connections'; }); await tz.page.waitForSelector('.pgs-list');
    await tz.page.waitForFunction(() => !document.querySelector('.ghost') && /Time zone/.test(document.querySelector('.pgs-list').textContent));
    const tzc = (await tz.page.locator('.pgs-list').innerText()).replace(/\s+/g, ' ');
    ok('a missing time zone shows Needs attention and Needs ANALYTICS_TIMEZONE', /Time zone Needs attention/.test(tzc) && /Needs ANALYTICS_TIMEZONE/.test(tzc) && /Not set\./.test(tzc), tzc);
    await tz.page.screenshot({ path: path.join(OUT, 'connections-timezone-1440.png') });
    await tz.ctx.close();

    const sp = { signedIn: true, env: 'preview' }; const pv = await open(1440, 900, sp);
    await pv.page.waitForSelector('.tiles .v');
    await pv.page.evaluate(() => { location.hash = '#/settings/connections'; }); await pv.page.waitForSelector('.pgs-list');
    ok('a Preview deploy reads its own events: data and status ask for env=preview, and the chip says Preview data', sp.hits.includes('GET data?p=28&env=preview') && sp.hits.includes('GET status?env=preview') && (await pv.page.locator('#live').innerText()).trim() === 'Preview data', sp.hits.join(' | '));
    await pv.page.evaluate(() => { location.hash = '#/summary'; }); await pv.page.waitForSelector('.tiles .v'); await pv.page.waitForTimeout(400);
    await pv.page.locator('#top').screenshot({ path: path.join(OUT, 'header-preview.png') });
    await pv.ctx.close();

    // Internal traffic: signing in tags this browser; Settings can stop the tag and count internal traffic in figures.
    const si = { signedIn: true }; const it = await open(1440, 900, si);
    await it.page.waitForSelector('.tiles .v');
    ok('signing in tags this browser as internal (localStorage _4sa_i is 1)', await it.page.evaluate(() => localStorage.getItem('_4sa_i')) === '1');
    ok('figures leave internal traffic out by default: no internal=1 on the data request, no chip', si.hits.includes('GET data?p=28') && !si.hits.some(h => h.includes('internal=1')) && await it.page.locator('#intchip').count() === 0, si.hits.join(' | '));
    await it.page.evaluate(() => { location.hash = '#/settings/connections'; }); await it.page.waitForSelector('[data-int="show"]');
    const ic = (await it.page.locator('.pgs-list').innerText()).replace(/\s+/g, ' ');
    ok('Connections shows Internal traffic as Left out, with the rule count, Uses ANALYTICS_INTERNAL_IPS and this device tagged', /Internal traffic Left out/.test(ic) && /1 address rule/.test(ic) && /Uses ANALYTICS_INTERNAL_IPS/.test(ic) && /This device: tagged as internal/.test(ic) && /\?internal=1/.test(ic), ic);
    // Internal traffic is the last row now, below the fold at 900px: let the page finish sliding in, then bring the
    // control into view as a person would.
    await it.page.waitForTimeout(500);
    await it.page.evaluate(() => document.querySelector('[data-int="show"]').scrollIntoView({ block: 'center' }));
    await it.page.locator('[data-int="show"]').click();
    await it.page.waitForSelector('#intchip');
    const back = await it.page.waitForSelector('.pg-settings [data-int="show"][aria-checked="true"]', { state: 'visible', timeout: 5000 }).then(() => true, () => false);
    await it.page.waitForTimeout(400);
    const sw = back ? await it.page.locator('[data-int="show"]').getAttribute('aria-checked') : 'page did not come back';
    const chip = await it.page.locator('#intchip').innerText();
    await it.page.screenshot({ path: path.join(OUT, 'connections-internal-1440.png') });
    await it.page.evaluate(() => { location.hash = '#/summary'; }); await it.page.waitForSelector('.tiles .v');
    ok('Show internal traffic turns on, adds the Internal included chip, and the data request asks for internal=1', sw === 'true' && chip.trim() === 'Internal included' && si.hits.includes('GET data?p=28&internal=1'), `${sw} ${chip} ${si.hits.join(' | ')}`);
    await it.page.evaluate(() => { location.hash = '#/settings/connections'; }); await it.page.waitForSelector('[data-int="device-off"]');
    await it.page.waitForTimeout(500);
    await it.page.evaluate(() => document.querySelector('[data-int="device-off"]').scrollIntoView({ block: 'center' }));
    await it.page.locator('[data-int="device-off"]').click();
    await it.page.waitForSelector('[data-int="device-on"]');
    // Focus moves to the redrawn control once the page has redrawn, so give it a moment.
    const focused = await it.page.waitForFunction(() => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.int === 'device-on', null, { timeout: 2000 }).then(() => true, () => false);
    const devInfo = await it.page.evaluate(() => ({ tag: localStorage.getItem('_4sa_i'), active: document.activeElement ? document.activeElement.outerHTML.slice(0, 80) : null }));
    ok('Stop tagging this device clears the tag to 0 and keeps focus on the device control', devInfo.tag === '0' && /not tagged/.test(await it.page.locator('[data-conn="internal"] .pgs-int').first().innerText()) && focused, JSON.stringify(devInfo));
    await it.ctx.close();
    const cleared = { signedIn: true }; const cl = await open(1440, 900, cleared, { init: () => { try { localStorage.setItem('_4sa_i', '0'); } catch (e) {} } });
    await cl.page.waitForSelector('.tiles .v');
    ok('a browser cleared on purpose is not tagged again at sign-in', await cl.page.evaluate(() => localStorage.getItem('_4sa_i')) === '0');
    await cl.ctx.close();
    // Both chips at once (Preview data and Internal included) must fit a phone: the title line wraps.
    const wide = [];
    for (const [w, env] of [[320, 'preview'], [360, 'preview'], [390, 'preview'], [320, 'production']]) {
      for (const hash of ['#/summary', '#/settings/connections']) {
        const sw2 = { signedIn: true, env }; const ch = await open(w, 800, sw2, { url: BASE + hash, init: () => { try { localStorage.setItem('_4sa_admin_internal', '1'); } catch (e) {} } });
        await ch.page.waitForSelector('#intchip');
        await ch.page.waitForTimeout(300);
        const m = await ch.page.evaluate(() => { const r = document.querySelector('#intchip').getBoundingClientRect(), main = document.querySelector('main') || document.documentElement;
          return { right: Math.round(r.right), win: innerWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth, main: main.scrollWidth - main.clientWidth }; });
        if (m.right > m.win || m.page > 0 || m.main > 0) wide.push({ w, env, hash, ...m });
        if (w === 320 && env === 'preview' && hash === '#/summary') await ch.page.locator('#top').screenshot({ path: path.join(OUT, 'header-internal-preview-320.png') });
        await ch.ctx.close();
      }
    }
    ok('with Preview data and Internal included both showing, the header fits 320, 360 and 390px phones with no sideways scroll', wide.length === 0, JSON.stringify(wide));
    const bad = { signedIn: true, internalBad: true }; const bd = await open(390, 844, bad, { url: BASE + '#/settings/connections' });
    await bd.page.waitForSelector('[data-int="show"]');
    const bc = (await bd.page.locator('.pgs-list').innerText()).replace(/\s+/g, ' ');
    const over = await bd.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok('an unreadable address rule shows Needs attention, and the row fits a 390px phone', /Internal traffic Needs attention/.test(bc) && over <= 0, `${bc} overflow ${over}`);
    await bd.page.screenshot({ path: path.join(OUT, 'connections-internal-390.png') });
    await bd.ctx.close();
  }

  // 4. Loading state, then a 500 on data shows Retry on every card
  {
    const s = { signedIn: true, delay: 600 }; const { ctx, page } = await open(1440, 900, s);
    await page.waitForSelector('.skbar');
    const bars = await page.locator('.skbar').count();
    const anim = await page.locator('.skbar').first().evaluate(el => getComputedStyle(el).animationName);
    ok('while loading each card shows a flat gray bar, no shimmer', bars >= 12 && anim === 'none', `${bars} bars, animation ${anim}`);
    await page.waitForSelector('.tiles .v'); await ctx.close();
    const s2 = { signedIn: true, dataStatus: 500 }; const o = await open(1440, 900, s2);
    await o.page.waitForSelector('.card.err');
    const cards = await o.page.locator('.card.err').count(), retries = await o.page.getByRole('button', { name: 'Retry' }).count();
    const chip500 = (await o.page.locator('#live').innerText()).trim();
    ok('a 500 on data shows one page error with Retry, not one per card, and the chip says Not loaded instead of Live',
      cards === 1 && retries === 1 && (await text(o.page)).includes('Could not load this page.') && chip500 === 'Not loaded' && await o.page.locator('#live.off').count() === 1, `${cards} cards, ${retries} Retry, chip ${chip500}`);
    await o.page.screenshot({ path: path.join(OUT, 'data-500-summary-1440.png') });
    s2.dataStatus = 200;
    await o.page.getByRole('button', { name: 'Retry' }).first().click();
    await o.page.waitForSelector('.tiles .v');
    ok('Retry refetches and renders the page, and the chip says Live again', (await text(o.page)).includes(fmt(L28)) && (await o.page.locator('#live').innerText()).trim() === 'Live' && await o.page.locator('#live.off').count() === 0, (await text(o.page)).slice(0, 300));
    await o.ctx.close();
    // 401 on data
    const s3 = { signedIn: true, dataStatus: 401 }; const u = await open(1440, 900, s3);
    await u.page.waitForSelector('#signin');
    ok('a 401 on data shows the sign-in card', true);
    await u.ctx.close();
  }

  // 5. Zero data: empty states and zeros printed as zeros
  {
    const s = { signedIn: true, zero: true }; const { ctx, page } = await open(1440, 900, s);
    await page.waitForSelector('.tiles .v');
    const t = await text(page);
    ok('zero data shows plain empty states and zeros', t.includes('No visits recorded yet.') && /\n?0\n/.test(t) && !/NaN|undefined|Infinity/.test(t), '');
    ok('zero data freshness line says no visits yet', /No visits recorded yet\./.test(await page.locator('#fresh').innerText()));
    await page.screenshot({ path: path.join(OUT, 'summary-zero-1440.png') });
    for (const r of ['leads', 'leads/all', 'leads/forms', 'leads/calls', 'leads/emails', 'traffic', 'traffic/sources', 'traffic/pages', 'traffic/funnels', 'traffic/audience', 'ai', 'ai/referrals', 'settings', 'settings/people', 'settings/connections']) {
      await page.evaluate(h => { location.hash = h; }, `#/${r}?p=28`); await page.waitForTimeout(250);
      const x = await text(page);
      if (/NaN|undefined|Infinity|\[object/.test(x) || /This page failed/.test(x)) ok(`zero data renders ${r} cleanly`, false, x.slice(0, 200));
    }
    ok('every page renders with zero data', !results.some(r => r[0] === 'FAIL' && /^zero data renders/.test(r[1])));
    await ctx.close();
    const sm = { signedIn: true, zero: true }; const m = await open(390, 844, sm);
    await m.page.waitForSelector('.tiles .v'); await m.page.screenshot({ path: path.join(OUT, 'summary-zero-390.png') });
    await m.ctx.close();
  }

  // 6. axe on Summary, Leads and Traffic, light and dark
  for (const scheme of ['light', 'dark']) {
    const s = { signedIn: true }; const { ctx, page } = await open(1440, 900, s, { scheme });
    await page.waitForSelector('.tiles .v'); await page.addScriptTag({ content: AXE });
    for (const r of ['summary', 'leads', 'traffic']) {
      await page.evaluate(h => { location.hash = h; }, `#/${r}?p=28`); await page.waitForTimeout(450);
      const v = await page.evaluate(async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map(x => ({ id: x.id, nodes: x.nodes.map(n => n.target.join(' ')).slice(0, 3) })));
      ok(`axe ${r} ${scheme}: 0 violations`, v.length === 0, v.map(x => `${x.id}: ${x.nodes.join(' | ')}`).join('; '));
    }
    await ctx.close();
  }

  // 7. Funnels: read only when /me says canEditFunnels is false; New funnel, Edit and Delete otherwise, by keyboard, in light and dark
  {
    const axeIn = async (page, sel) => page.evaluate(async s => (await axe.run(document.querySelector(s), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), sel);
    const active = page => page.evaluate(() => { const a = document.activeElement; return a ? (a.getAttribute('aria-label') || a.id || a.textContent.trim()) : ''; });
    const toFunnels = async page => { await page.evaluate(() => { location.hash = '#/traffic/funnels?p=28'; }); await page.waitForSelector('.pg-traffic .flist'); await page.waitForTimeout(700); };

    const sc = { signedIn: true }; const cl = await open(1440, 900, sc);
    await cl.page.waitForSelector('.tiles .v'); await toFunnels(cl.page);
    ok('when /me says canEditFunnels is false, funnels are read only: no New funnel, Edit or Delete', await cl.page.getByRole('button', { name: 'New funnel' }).count() === 0 && await cl.page.locator('[data-funnel-edit], [data-funnel-del]').count() === 0 && (await text(cl.page)).includes('Service to lead'));
    await cl.ctx.close();

    for (const scheme of ['light', 'dark']) {
      const s = { signedIn: true, editor: true }; const { ctx, page } = await open(1440, 900, s, { scheme });
      await page.waitForSelector('.tiles .v'); await page.addScriptTag({ content: AXE }); await toFunnels(page);
      const newBtn = page.getByRole('button', { name: 'New funnel' });
      ok(`${scheme}: the team sees New funnel in the Funnels card and Edit and Delete per saved funnel`, await newBtn.count() === 1 && await page.getByRole('button', { name: 'Edit Service to lead' }).count() === 1 && await page.getByRole('button', { name: 'Delete Services to contact' }).count() === 1);
      const pv = await axeIn(page, '#content');
      ok(`axe traffic/funnels with edit controls ${scheme}: 0 violations`, pv.length === 0, pv.join('; '));
      if (scheme === 'light') await page.screenshot({ path: path.join(OUT, 'funnels-team-1440.png') });

      // New funnel, keyboard only
      await newBtn.focus(); await page.keyboard.press('Enter');
      const dlg = page.getByRole('dialog', { name: 'New funnel' });
      await dlg.waitFor(); await page.waitForTimeout(450);
      ok(`${scheme}: New funnel opens the editor with focus on Name`, (await active(page)).endsWith('-name'), await active(page));
      ok(`${scheme}: the editor starts with 2 steps, step 1 any page`, await dlg.locator('.fe-step').count() === 2 && await dlg.getByLabel('Step 1 type').inputValue() === 'any');
      await dlg.getByRole('button', { name: 'Create funnel' }).click();
      ok(`${scheme}: saving with no name says so and marks the field`, (await dlg.locator('.fx-foot .err').innerText()) === 'Give the funnel a name.' && await dlg.getByLabel('Name').getAttribute('aria-invalid') === 'true' && (await active(page)).endsWith('-name'));
      await page.keyboard.type('Pricing to call');
      ok(`${scheme}: fixing the field clears its message`, (await dlg.locator('.fx-foot .err').innerText()) === '' && await dlg.getByLabel('Name').getAttribute('aria-invalid') === null);
      await dlg.getByLabel('Overall target').fill('2.5');
      await dlg.getByLabel('Step 2 page path').fill('/pricing');
      await dlg.getByRole('button', { name: 'Add step' }).focus(); await page.keyboard.press('Enter');
      ok(`${scheme}: Add step adds step 3 and moves focus to its type`, await dlg.locator('.fe-step').count() === 3 && (await active(page)).endsWith('-s2-kind'));
      await dlg.getByLabel('Step 3 type').selectOption('event');
      await dlg.getByLabel('Step 3 lead event').selectOption('lead_phone_clicked');
      await dlg.getByRole('button', { name: 'Move step 3 up' }).focus(); await page.keyboard.press('Enter');
      await page.waitForTimeout(100);
      const liveText = await dlg.locator('[aria-live="polite"].sr-only').innerText();
      ok(`${scheme}: Move up reorders, keeps focus on the moved step, and says so`, await dlg.getByLabel('Step 2 type').inputValue() === 'event' && await dlg.getByLabel('Step 3 page path').inputValue() === '/pricing' && (await active(page)) === 'Move step 2 down' && liveText === 'Step 3 moved up. It is now step 2.', `${await active(page)} / ${liveText}`);
      ok(`${scheme}: step 1 any page cannot move, and nothing moves above it`, await dlg.getByRole('button', { name: 'Move step 1 down' }).isDisabled() && await dlg.getByRole('button', { name: 'Move step 2 up' }).isDisabled());
      await dlg.getByRole('button', { name: 'Move step 2 down' }).click();
      await dlg.getByRole('button', { name: 'Add step' }).click();
      await dlg.getByRole('button', { name: 'Remove step 4' }).click();
      ok(`${scheme}: Remove step takes a step out`, await dlg.locator('.fe-step').count() === 3);
      await dlg.getByLabel('Step 2 target, percent who go on from step 1').fill('40');
      const ev = await axeIn(page, '.fx-host');
      ok(`axe funnel editor ${scheme}: 0 violations`, ev.length === 0, ev.join('; '));
      await page.screenshot({ path: path.join(OUT, `funnel-editor-${scheme}-1440.png`) });
      await dlg.getByLabel('Step 3 lead event').focus(); await page.keyboard.press('Escape');
      const closed = await page.waitForFunction(() => !document.querySelector('.fx-host'), null, { timeout: 2000 }).then(() => true, () => false);
      ok(`${scheme}: Escape closes the editor and focus goes back to New funnel`, closed && (await active(page)) === 'New funnel', await active(page));

      // Save for real: a server refusal stays in the sheet, then a good save closes it and lists the funnel.
      await newBtn.click(); await dlg.waitFor(); await page.waitForTimeout(450);
      await dlg.getByLabel('Name').fill('Taken'); await dlg.getByLabel('Overall target').fill('3'); await dlg.getByLabel('Step 2 page path').fill('/pricing');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => /already exists/.test(document.querySelector('.fx-host .fx-foot .err').textContent));
      ok(`${scheme}: a refused save keeps the editor open with the server's message on the named field`, await dlg.isVisible() && (await active(page)).endsWith('-name'));
      await dlg.getByLabel('Name').fill('Pricing to call');
      await dlg.getByLabel('Step 2 match').selectOption('starts');
      await dlg.getByRole('button', { name: 'Create funnel' }).click();
      await page.waitForFunction(() => !document.querySelector('.fx-host:not(.fx-closing)'));
      await page.waitForSelector('[data-funnel-pick="fnew0"]');
      const post = s.writes.filter(w => w.method === 'POST').pop();
      ok(`${scheme}: Create funnel POSTs JSON with the cleaned steps`, post && post.type.startsWith('application/json') && JSON.stringify(post.body) === JSON.stringify({ name: 'Pricing to call', target: 3, steps: [{ kind: 'page', value: '*' }, { kind: 'page', value: '/pricing', match: 'starts' }] }), JSON.stringify(post && post.body));
      ok(`${scheme}: the new funnel is listed, selected, and has focus`, (await page.locator('.fitem.on').innerText()).includes('Pricing to call') && (await active(page)).startsWith('Pricing to call'), await active(page));

      // Edit the default funnel: fields filled in, suggested step targets shown, PUT on save.
      await page.getByRole('button', { name: 'Edit Service to lead' }).click();
      const ed = page.getByRole('dialog', { name: 'Edit funnel' }); await ed.waitFor(); await page.waitForTimeout(450);
      const ph = await ed.getByLabel('Step 3 target, percent who go on from step 2').getAttribute('placeholder');
      ok(`${scheme}: Edit fills in the saved funnel and shows suggested step targets`, await ed.getByLabel('Name').inputValue() === 'Service to lead' && await ed.getByLabel('Overall target').inputValue() === '3' && await ed.locator('.fe-step').count() === 4 && await ed.getByLabel('Step 2 page path').inputValue() === '/services' && await ed.getByLabel('Step 2 match').inputValue() === 'starts' && /^\d+$/.test(ph || ''), `placeholder ${ph}`);
      await page.screenshot({ path: path.join(OUT, `funnel-edit-${scheme}-1440.png`) });
      await ed.getByLabel('Overall target').fill('4');
      await ed.getByRole('button', { name: 'Save changes' }).click();
      await page.waitForFunction(() => !document.querySelector('.fx-host:not(.fx-closing)'));
      ok(`${scheme}: Save changes PUTs to ?id=default`, !!s.edits.default && s.edits.default.target === 4 && s.edits.default.steps.length === 4);

      // Delete: a confirm that starts on Cancel, then DELETE.
      await page.getByRole('button', { name: 'Delete Pricing to call' }).click();
      const del = page.getByRole('dialog', { name: 'Delete funnel' }); await del.waitFor(); await page.waitForTimeout(450);
      ok(`${scheme}: Delete asks first, with focus on Cancel`, (await del.innerText()).includes('Pricing to call') && (await active(page)) === 'Cancel', await active(page));
      await del.getByRole('button', { name: 'Delete funnel' }).click();
      await page.waitForFunction(() => !document.querySelector('[data-funnel-pick="fnew0"]'));
      ok(`${scheme}: Delete funnel DELETEs it and the list updates, focus on New funnel`, s.deleted.includes('fnew0') && (await active(page)) === 'New funnel', await active(page));
      await ctx.close();
    }

    // No visits yet: saved funnels are still listed, with New funnel in the empty state too.
    const sz = { signedIn: true, editor: true, zero: true }; const z = await open(1440, 900, sz);
    await z.page.waitForSelector('.tiles .v'); await z.page.evaluate(() => { location.hash = '#/traffic/funnels?p=28'; }); await z.page.waitForSelector('.pg-traffic .flist'); await z.page.waitForTimeout(700);
    const zt = await text(z.page);
    ok('with no visits, saved funnels are listed with New funnel, Edit and Delete', zt.includes('No visits recorded yet. Funnels fill in as visitors come in.') && zt.includes('Service to lead') && await z.page.getByRole('button', { name: 'New funnel' }).count() === 1 && await z.page.getByRole('button', { name: 'Edit Service to lead' }).count() === 1);
    await z.page.screenshot({ path: path.join(OUT, 'funnels-novisits-team-1440.png') });
    await z.ctx.close();

    // Phone width, reduced motion: the sheet rises without a transform and the steps stack.
    const sm = { signedIn: true, editor: true }; const m = await open(390, 844, sm, { motion: 'reduce' });
    await m.page.waitForSelector('.tiles .v'); await m.page.evaluate(() => { location.hash = '#/traffic/funnels?p=28'; }); await m.page.waitForSelector('.pg-traffic .flist');
    await m.page.getByRole('button', { name: 'Edit Service to lead' }).click();
    await m.page.getByRole('dialog', { name: 'Edit funnel' }).waitFor(); await m.page.waitForTimeout(100);
    const tf = await m.page.locator('.fx').evaluate(el => getComputedStyle(el).transform);
    const fits = await m.page.evaluate(() => [...document.querySelectorAll('.fx .fe-step')].every(li => li.scrollWidth <= li.clientWidth + 1));
    ok('reduced motion: the editor opens with no transform, and at 390px every step fits', tf === 'none' && fits, `transform ${tf}, fits ${fits}`);
    await m.page.waitForTimeout(400);
    await m.page.screenshot({ path: path.join(OUT, 'funnel-editor-390.png') });
    await m.ctx.close();
  }

  // 7b. Page picker: page steps list the site's sitemap (robots.txt, then a sitemap index, then its sitemap)
  {
    const SITE_PATHS = ['/', '/about', '/contact', '/pricing', '/services/install', '/services/repair', ...Array.from({ length: 70 }, (_, i) => `/blog/post-${i + 1}`)];
    const xml = (route, b) => route.fulfill({ status: 200, contentType: 'application/xml', body: `<?xml version="1.0" encoding="UTF-8"?>${b}` });
    const s = { signedIn: true, editor: true }; const { ctx, page } = await open(1440, 900, s);
    await page.route('**/robots.txt', r => r.fulfill({ status: 200, contentType: 'text/plain', body: 'User-agent: *\nDisallow: /admin\nSitemap: https://sample.test/sitemap-index.xml\n' }));
    await page.route('**/sitemap-index.xml', r => xml(r, '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://sample.test/sitemap-0.xml</loc></sitemap></sitemapindex>'));
    await page.route('**/sitemap-0.xml', r => xml(r, `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${SITE_PATHS.map(p => `<url><loc>https://sample.test${p}</loc></url>`).join('')}</urlset>`));
    await page.waitForSelector('.tiles .v'); await page.evaluate(() => { location.hash = '#/traffic/funnels?p=28'; }); await page.waitForSelector('.pg-traffic .flist');
    await page.getByRole('button', { name: 'New funnel' }).click();
    const dlg = page.getByRole('dialog', { name: 'New funnel' }); await dlg.waitFor(); await page.waitForTimeout(450);
    const box = dlg.getByRole('combobox', { name: 'Step 2 page path' });
    await box.click(); await page.waitForFunction(() => document.querySelectorAll('.fe-list [role=option]').length > 0);
    const listed = () => dlg.locator('.fe-pop:not([hidden]) [role=listbox] [role=option]').evaluateAll(l => l.map(x => x.textContent));
    const opts = await listed();
    ok('the page picker lists the sitemap, found through robots.txt and a sitemap index: sections, then top-level pages, then the rest in number order', opts[0].startsWith('Any page in /blog/') && opts.slice(2, 6).join() === '/,/about,/contact,/pricing' && opts.indexOf('/blog/post-2') < opts.indexOf('/blog/post-10'), opts.slice(0, 8).join(' | '));
    await box.fill('serv');
    const narrowed = await listed();
    ok('typing narrows the list', JSON.stringify(narrowed) === JSON.stringify(['Any page in /services/2 pages', '/services/install', '/services/repair']), narrowed.join(' | '));
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
    const ad = await box.getAttribute('aria-activedescendant');
    await page.keyboard.press('Enter');
    ok('arrow keys and Enter pick a page without saving, and the list closes', await box.inputValue() === '/services/install' && !!ad && await box.getAttribute('aria-expanded') === 'false' && await dlg.count() === 1 && s.writes.length === 0, `${await box.inputValue()} ${ad}`);
    await box.fill('blog'); await dlg.getByRole('listbox').getByRole('option', { name: /Any page in \/blog\// }).click();
    ok('picking a section sets the path and Starts with', await box.inputValue() === '/blog/' && await dlg.getByLabel('Step 2 match').inputValue() === 'starts');
    await box.click(); await page.keyboard.press('Escape');
    ok('Escape closes the list and leaves the editor open', await box.getAttribute('aria-expanded') === 'false' && await dlg.isVisible());
    await box.fill('/landing/spring'); await page.keyboard.press('Tab');
    ok('a path the sitemap does not list can still be typed', await box.inputValue() === '/landing/spring');
    await ctx.close();

    const s2 = { signedIn: true, editor: true }; const o = await open(1440, 900, s2);
    await o.page.waitForSelector('.tiles .v'); await o.page.evaluate(() => { location.hash = '#/traffic/funnels?p=28'; }); await o.page.waitForSelector('.pg-traffic .flist');
    await o.page.getByRole('button', { name: 'New funnel' }).click(); await o.page.waitForTimeout(450);
    await o.page.getByRole('combobox', { name: 'Step 2 page path' }).click();
    await o.page.waitForFunction(() => /No sitemap found/.test(document.querySelector('.fe-pop:not([hidden]) .fe-lnote').textContent));
    ok('with no sitemap the picker says to type the path', true);
    await o.ctx.close();
  }

  // 8. Responsive stress: long names, big numbers and narrow cards (found by the 2026-10-26 stress tests)
  {
    // Long site name: the Collapse button stays inside the sidebar, and the name ends in an ellipsis.
    const ln = await open(1440, 900, { signedIn: true }, { init: () => { window.AdminConfig = { name: 'Same Day Garage Door Services of the Greater Phoenix Valley' }; } });
    await ln.page.waitForSelector('.tiles .v');
    const side = await ln.page.evaluate(() => { const s = document.querySelector('#side').getBoundingClientRect(), b = document.querySelector('#collapse').getBoundingClientRect(), n = document.querySelector('#brandname');
      return { inside: b.left >= s.left && b.right <= s.right, ellipsis: n.scrollWidth > n.clientWidth && getComputedStyle(n).textOverflow === 'ellipsis', title: n.title }; });
    ok('a long site name ends in an ellipsis and the Collapse button stays inside the sidebar', side.inside && side.ellipsis && side.title.startsWith('Same Day'), JSON.stringify(side));
    await ln.ctx.close();

    // Big numbers: 7 to 8 digit tiles, 6 digit funnel steps, a 40,000 chart peak, long step names.
    const big = (d) => {
      d.leads.total = 1234567; d.traffic.visitors = 98765432;
      d.leads.byDay = d.leads.byDay.map(v => v * 20000);
      for (const f of d.traffic.funnels) f.steps = f.steps.map(([n, c, t], i) => [i === 1 ? 'Viewed a service page about garage door spring replacement' : n, c * 100, t].filter(x => x !== undefined));
    };
    for (const w of [320, 390]) {
      const b = await open(w, 800, { signedIn: true, mutate: big });
      await b.page.waitForSelector('.tiles .v');
      const m = await b.page.evaluate(() => ({
        tiles: [...document.querySelectorAll('.tiles .v')].map(v => ({ t: v.textContent, h: v.getBoundingClientRect().height, fs: parseFloat(getComputedStyle(v).fontSize), over: v.scrollWidth > v.clientWidth + 1 })),
        axis: [...document.querySelectorAll('.chart .gl span')].map(s => Math.round(s.getBoundingClientRect().height)),
        steps: [...document.querySelectorAll('.hf-row.n b')].map(x => Math.round(x.getBoundingClientRect().height))
      }));
      ok(`at ${w}px, 7 and 8 digit KPI values stay on one line and inside the tile`, m.tiles.length > 0 && m.tiles.every(x => x.h <= x.fs * 1.3 && !x.over), JSON.stringify(m.tiles));
      ok(`at ${w}px, chart axis labels up to 40,000 stay on one line`, m.axis.length > 0 && Math.max(...m.axis) <= 16, m.axis.join(','));
      ok(`at ${w}px, 6 digit counts in the Target half funnel stay on one line`, m.steps.length > 0 && Math.max(...m.steps) <= 26, m.steps.join(','));
      await b.ctx.close();
    }

    // The pinned funnel on Traffic: nothing spills or is cut to a few letters, from tablet to desktop widths.
    for (const w of [981, 1024, 1180, 1280, 1440]) {
      const f = await open(w, 900, { signedIn: true, mutate: big }, { url: BASE + '#/traffic?p=28' });
      await f.page.waitForSelector('.hf');
      // The half funnel: every count and step name stays inside the card, and the names keep room to read.
      const m = await f.page.evaluate(() => { const card = document.querySelector('.hf').closest('.card').getBoundingClientRect(); return {
        spill: [...document.querySelectorAll('.hf-row span')].filter(x => { const r = x.getBoundingClientRect(); return r.left < card.left - 1 || r.right > card.right + 1; }).length,
        name: Math.min(...[...document.querySelectorAll('.hf-row.l span')].map(x => x.getBoundingClientRect().width)),
        card: Math.round(document.querySelector('.hf').getBoundingClientRect().width)
      }; });
      ok(`at ${w}px, the pinned funnel's rows do not spill and its step names keep room (card ${m.card}px)`, m.spill === 0 && m.name >= 60, JSON.stringify(m));
      if (w === 1024) await f.page.screenshot({ path: path.join(OUT, 'stress-funnel-1024.png') });
      await f.ctx.close();
    }

    // Word and path values in KPI tiles (Even, Tie, a long page path) and their captions wrap: no page scrolls sideways.
    const longPath = d => { const lp = '/contact/blog/how-to-plan-a-brand-launch-for-a-small-creative-studio-without-a-big-budget-in-2026';
      d.leads.emailPages = [[lp, 4], ['/about', 2]]; d.leads.callPages = [[lp, 6], ['/services', 3]]; };
    for (const [w, mutate] of [[320, null], [360, null], [390, null], [600, longPath], [768, longPath], [1024, longPath]]) {
      for (const route of ['leads/calls', 'leads/emails']) {
        const v = await open(w, 800, { signedIn: true, mutate }, { url: BASE + `#/${route}?p=28` });
        await v.page.waitForSelector('.tiles .v');
        const m = await v.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, main: document.querySelector('#main').scrollWidth > document.querySelector('#main').clientWidth + 1,
          out: [...document.querySelectorAll('.tiles .v, .tiles .v small')].filter(x => x.getBoundingClientRect().right > x.closest('.card').getBoundingClientRect().right + 1).length }));
        ok(`at ${w}px${mutate ? ' with a long page path' : ''}, ${route} does not scroll sideways and tile text stays in its tile`, m.doc <= m.vw && !m.main && m.out === 0, JSON.stringify(m));
        if (w === 390 && route === 'leads/emails') await v.page.screenshot({ path: path.join(OUT, 'stress-emails-390.png') });
        await v.ctx.close();
      }
    }

    // Phones: the page picker stays on screen, and Edit, Delete and sort headers are 24px targets that do not overlap.
    for (const w of [320, 390]) {
      const p = await open(w, 760, { signedIn: true, editor: true });
      await p.page.route('**/robots.txt', r => r.fulfill({ status: 404, body: '' }));
      await p.page.route('**/sitemap*.xml', r => r.fulfill({ status: 200, contentType: 'application/xml', body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Array.from({ length: 40 }, (_, i) => `<url><loc>https://sample.test/services/garage-door-spring-replacement-in-the-east-valley-${i}</loc></url>`).join('')}</urlset>` }));
      await p.page.waitForSelector('.tiles .v'); await p.page.evaluate(() => { location.hash = '#/traffic/funnels?p=28'; }); await p.page.waitForSelector('.pg-traffic .flist');
      const tap = await p.page.evaluate(() => {
        const bs = [...document.querySelectorAll('.pg-traffic .fact .btn')].map(b => b.getBoundingClientRect());
        const picks = [...document.querySelectorAll('.pg-traffic .fpick')].map(b => b.getBoundingClientRect());
        const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        return { n: bs.length, minH: Math.min(...bs.map(b => b.height)), overlap: bs.some(b => picks.some(q => hit(b, q))) };
      });
      ok(`at ${w}px, funnel Edit and Delete are at least 24px tall and clear of the funnel tile`, tap.n > 0 && tap.minH >= 24 && !tap.overlap, JSON.stringify(tap));
      await p.page.getByRole('button', { name: 'New funnel' }).click();
      const dlg = p.page.getByRole('dialog', { name: 'New funnel' }); await dlg.waitFor(); await p.page.waitForTimeout(450);
      await dlg.getByRole('combobox', { name: 'Step 2 page path' }).click();
      await p.page.waitForFunction(() => document.querySelectorAll('.fe-pop:not([hidden]) [role=option]').length > 0);
      const pop = await p.page.evaluate(() => { const r = document.querySelector('.fe-pop:not([hidden])').getBoundingClientRect(), b = document.querySelector('.fx-body');
        return { left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth, sideways: b.scrollWidth > b.clientWidth + 1 }; });
      ok(`at ${w}px, the page picker list stays on screen and the sheet does not scroll sideways`, pop.left >= 0 && pop.right <= pop.vw && !pop.sideways, JSON.stringify(pop));
      if (w === 320) await p.page.screenshot({ path: path.join(OUT, 'stress-picker-320.png') });
      await p.ctx.close();
      const t = await open(w, 760, { signedIn: true }, { url: BASE + '#/leads/all?p=28' });
      await t.page.waitForSelector('.tbl .thb');
      const th = await t.page.evaluate(() => Math.min(...[...document.querySelectorAll('.tbl .thb')].filter(b => b.getClientRects().length).map(b => b.getBoundingClientRect().height)));
      ok(`at ${w}px, table sort headers are at least 24px tall`, th >= 24, `min ${th}px`);
      await t.ctx.close();
    }
  }

  // 9. Site pages (AdminConfig.pages): a site's own sidebar item, its script loaded once, mounted into the content area
  //    and unmounted on the way out. A dummy canvas page stands in for a real one.
  {
    const PAGES = [
      { id: 'site-check', label: 'Site check', icon: 'map', script: '/admin/site/site-check.js', layout: 'full' },
      { id: 'site-notes', label: 'Site notes', script: '/admin/site/site-notes.js' },
      { id: 'site-broken', label: 'Site broken', script: '/admin/site/site-broken.js', layout: 'full' },
      { id: 'site-throws', label: 'Site throws', script: '/admin/site/site-throws.js' },
      { id: 'leads', label: 'Taken id', script: '/admin/site/x.js' },
      { id: 'site-away', label: 'Site away', script: 'https://example.org/x.js' },
      { id: 'Bad Id', label: 'Bad id', script: '/admin/site/x.js' }
    ];
    // The dummy canvas: a wheel listener on window (capture, not passive) that only acts inside its element, a document
    // keydown listener removed through ctx.signal, and an unmount that removes the wheel listener.
    const CANVAS = `Proto.sitePage('site-check', { mount(el, ctx) {
      const t = window.__site = window.__site || { mounts: 0, unmounts: 0, wheel: 0, keys: 0 };
      t.mounts++; t.ctx = { id: ctx.id, email: ctx.me.email, api: ctx.api, theme: ctx.theme, signal: ctx.signal instanceof AbortSignal, aborted: ctx.signal.aborted };
      t.signal = ctx.signal;
      el.innerHTML = '<div class="cv" style="position:absolute;inset:0;background:var(--raised)"><button type="button" id="cv-fit">Fit</button></div>';
      const onWheel = e => { if (el.contains(e.target)) { e.preventDefault(); t.wheel++; } };
      window.addEventListener('wheel', onWheel, { capture: true, passive: false });
      document.addEventListener('keydown', e => { if (e.key === 'f') t.keys++; }, { signal: ctx.signal });
      return () => { t.unmounts++; window.removeEventListener('wheel', onWheel, { capture: true }); };
    } });`;
    const NOTES = `Proto.sitePage('site-notes', { mount(el) { el.innerHTML = '<div class="card"><p id="notes-p">Notes from the site.</p></div>'; } });`;
    const THROWS = `Proto.sitePage('site-throws', { mount() { throw new Error('site check: this page throws'); } });`;
    const sitePage = async (w, h, url, opts = {}) => {
      const s = { signedIn: true, siteHits: {} };
      const init = `window.AdminConfig = { pages: ${JSON.stringify(PAGES)} }; window.__warns = []; { const w = console.warn; console.warn = (...a) => { window.__warns.push(a.join(' ')); w.apply(console, a); }; }`;
      // The site scripts are mocked before the page loads. Mocked after, a page whose load event waits on something
      // else (a site's logo, say) can ask for its script first and get the test server's 404.
      const o = await open(w, h, s, { url, init, ...opts, routes: page => page.route('**/admin/site/*.js', r => {
        const f = new URL(r.request().url()).pathname.split('/').pop();
        s.siteHits[f] = (s.siteHits[f] || 0) + 1;
        const body = { 'site-check.js': CANVAS, 'site-notes.js': NOTES, 'site-throws.js': THROWS }[f];
        if (f === 'site-broken.js' && !s.brokenFixed) return r.fulfill({ status: 404, body: 'not found' });
        return r.fulfill({ status: 200, contentType: 'text/javascript', body: f === 'site-broken.js' ? CANVAS.replace("'site-check'", "'site-broken'") : body });
      }) });
      return { ...o, s };
    };
    const geo = page => page.evaluate(() => {
      const el = document.querySelector('.site-page'), m = document.querySelector('#main'), r = el && el.getBoundingClientRect(), mr = m.getBoundingClientRect();
      return { el: !!el, top: r && Math.round(r.top), bottom: r && Math.round(r.bottom), right: r && Math.round(r.right), left: r && Math.round(r.left), h: r && Math.round(r.height),
        mainBottom: Math.round(mr.bottom), mainRight: Math.round(mr.right), vw: innerWidth, vh: innerHeight, mainScrolls: m.scrollHeight > m.clientHeight + 1, doc: document.documentElement.scrollWidth,
        full: document.querySelector('#app').classList.contains('fullpage'), period: !document.querySelector('#period').hidden, fresh: !document.querySelector('#fresh').hidden,
        ghost: !!document.querySelector('#main .ghost'), anim: document.querySelector('#content').className };
    });
    const { ctx, page, s } = await sitePage(1440, 900, BASE + '#/summary?p=28');
    await page.waitForSelector('.tiles .v');
    const nav = await page.evaluate(() => [...document.querySelectorAll('#tree > *')].map(n => n.matches('.sep') ? '|' : n.querySelector('a[data-nav]').textContent.trim() + ' ' + n.querySelector('a[data-nav]').getAttribute('href')));
    const want = ['Summary', 'Leads', 'Traffic', 'AI search', 'Content', 'Optimize', 'Page map', 'Site check','Site notes', 'Site broken', 'Site throws', '|', 'Settings'];
    ok('site pages are listed before the separator, with a hash link that carries no period, and invalid entries are left out',
      JSON.stringify(nav.map(x => x.split(' #')[0])) === JSON.stringify(want) && nav.includes('Site check #/site-check') && !nav.some(x => /Taken id|Site away|Bad id/.test(x)), JSON.stringify(nav));
    ok('no site script loads before its page is opened', Object.keys(s.siteHits).length === 0, JSON.stringify(s.siteHits));
    await page.getByRole('link', { name: 'Site check' }).click();
    await page.waitForFunction(() => window.__site && window.__site.mounts === 1);
    const g1 = await geo(page);
    const t1 = await page.evaluate(() => window.__site.ctx);
    ok('opening a site page loads its script and calls mount with me, the API base, the theme and a live signal',
      s.siteHits['site-check.js'] === 1 && t1.id === 'site-check' && t1.email === 'owner@sample.test' && t1.api === '/admin/api' && t1.theme === 'light' && t1.signal && !t1.aborted, JSON.stringify({ hits: s.siteHits, t1 }));
    ok('the title is the site page label, the hash has no period, and the period control and freshness line are hidden',
      await page.locator('#title').innerText() === 'Site check' && await page.evaluate(() => location.hash) === '#/site-check' && !g1.period && !g1.fresh, JSON.stringify(g1));
    ok('a full layout page fills main to its right and bottom edges, and main does not scroll',
      g1.full && g1.el && g1.bottom === g1.mainBottom && g1.right === g1.mainRight && g1.h >= g1.vh - 140 && !g1.mainScrolls, JSON.stringify(g1));
    ok('a full layout page does not crossfade in', !g1.ghost && !/in-/.test(g1.anim), JSON.stringify(g1));
    await page.screenshot({ path: path.join(OUT, 'site-page-full-1440.png') });
    const box = await page.locator('.site-page').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, 400);
    await page.locator('#cv-fit').focus(); await page.keyboard.press('f');
    const t2 = await page.evaluate(() => ({ wheel: window.__site.wheel, keys: window.__site.keys, scroll: document.querySelector('#main').scrollTop }));
    ok('the page gets its own wheel and keys, and main stays put', t2.wheel >= 1 && t2.keys === 1 && t2.scroll === 0, JSON.stringify(t2));
    await page.getByRole('link', { name: 'Summary' }).click();
    await page.waitForSelector('.tiles .v');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, 200);
    await page.locator('#title').focus(); await page.keyboard.press('f');
    const t3 = await page.evaluate(() => ({ unmounts: window.__site.unmounts, aborted: window.__site.signal.aborted, wheel: window.__site.wheel, keys: window.__site.keys, full: document.querySelector('#app').classList.contains('fullpage'), period: !document.querySelector('#period').hidden, gone: !document.querySelector('.site-page') }));
    ok('leaving the page unmounts it once, aborts its signal, and its window and document listeners stop',
      t3.unmounts === 1 && t3.aborted && t3.wheel === t2.wheel && t3.keys === 1 && !t3.full && t3.period && t3.gone, JSON.stringify(t3));
    await page.getByRole('link', { name: 'Site check' }).click();
    await page.waitForFunction(() => window.__site.mounts === 2);
    ok('coming back mounts again without loading the script again', s.siteHits['site-check.js'] === 1, JSON.stringify(s.siteHits));
    await page.getByRole('link', { name: 'Site notes' }).click();
    await page.waitForSelector('#notes-p');
    const g2 = await geo(page);
    const pad = await page.evaluate(() => getComputedStyle(document.querySelector('#main')).paddingRight);
    ok('moving to another site page unmounts the first, and a page layout keeps the normal padding with no period control',
      await page.evaluate(() => window.__site.unmounts) === 2 && !g2.full && pad === '30px' && !g2.period && await page.locator('#title').innerText() === 'Site notes', JSON.stringify({ g2, pad }));
    // The hash changes before hashchange fires, so wait for this page's title as well as an error card.
    const errFor = (h, t) => page.waitForFunction(([x, y]) => location.hash === x && document.querySelector('#title').textContent === y && !!document.querySelector('#content .card.err [data-retry]'), [h, t]);
    await page.getByRole('link', { name: 'Site throws' }).click();
    await errFor('#/site-throws', 'Site throws');
    ok('a site page whose mount throws shows the error card with Retry', (await page.locator('#content').innerText()).includes('Could not load this.'));
    await page.getByRole('link', { name: 'Site broken' }).click();
    await errFor('#/site-broken', 'Site broken');
    const g3 = await geo(page);
    ok('a site script that fails to load shows the error card with Retry, in the full layout', g3.full && (await page.locator('#content').innerText()).includes('Could not load this.'), JSON.stringify(g3));
    s.brokenFixed = true;
    await page.locator('#content [data-retry]').click();
    await page.waitForSelector('.site-page[data-site-page="site-broken"] #cv-fit');
    ok('Retry loads the script again and mounts the page', s.siteHits['site-broken.js'] === 2 && g3.full, JSON.stringify(s.siteHits));
    const warnings = await page.evaluate(() => window.__warns);
    ok('each invalid entry is named in a console warning', ['"leads"', '"site-away"', '"Bad Id"'].every(id => warnings.some(w => w.includes(id))), JSON.stringify(warnings));
    await ctx.close();
    for (const scheme of ['light', 'dark']) {
      const a = await sitePage(1440, 900, BASE + '#/site-check', { scheme });
      await a.page.waitForFunction(() => window.__site && window.__site.mounts === 1); await a.page.waitForTimeout(450); await a.page.addScriptTag({ content: AXE });
      const v = await a.page.evaluate(async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`));
      const theme = await a.page.evaluate(() => window.__site.ctx.theme);
      ok(`axe on a full layout site page, ${scheme}: 0 violations, and ctx.theme is ${scheme}`, v.length === 0 && theme === scheme, `${theme} ${v.join('; ')}`);
      await a.ctx.close();
    }

    // Phones: the full page spans the width, the header keeps its gutter, and nothing scrolls sideways.
    for (const w of [320, 390]) {
      const p = await sitePage(w, 760, BASE + '#/site-check');
      await p.page.waitForFunction(() => window.__site && window.__site.mounts === 1);
      const g = await geo(p.page);
      const top = await p.page.evaluate(() => Math.round(document.querySelector('#menu').getBoundingClientRect().left));
      ok(`at ${w}px, a full layout site page spans the width to the bottom edge, and nothing scrolls sideways`,
        g.left === 0 && g.right === g.vw && g.bottom === g.mainBottom && !g.mainScrolls && g.doc <= g.vw && top >= 8, JSON.stringify({ ...g, menuLeft: top }));
      if (w === 390) await p.page.screenshot({ path: path.join(OUT, 'site-page-full-390.png') });
      await p.page.locator('#menu').click(); await p.page.waitForTimeout(450);
      ok(`at ${w}px, the menu opens over a site page and lists it as the current page`, await p.page.locator('#side a[aria-current="page"]').innerText() === 'Site check');
      await p.ctx.close();
    }
    // The expected errors from the throwing and missing pages are not page faults.
    for (let i = errors.length - 1; i >= 0; i--) if (/site check: this page throws|site-broken\.js/.test(errors[i])) errors.splice(i, 1);
  }

  // 10. Lead kinds (ANALYTICS_LEAD_KINDS=form): Leads names only form submits as leads, and the clicks pages say they are not leads.
  {
    const formsOnly = d => { d.leads.kinds = ['form']; };
    for (const w of [1440, 390, 320]) {
      const k = await open(w, 900, { signedIn: true, mutate: formsOnly }, { url: BASE + '#/leads?p=28' });
      await k.page.waitForSelector('.pg-leads .tiles .v');
      const m = await k.page.evaluate(() => ({
        tiles: [...document.querySelectorAll('.pg-leads .tiles .lab > span')].map(x => x.textContent.trim()),
        note: (document.querySelector('.pg-leads .note:last-child') || {}).textContent || '',
        doc: document.documentElement.scrollWidth, vw: innerWidth
      }));
      ok(`at ${w}px, with only forms counted, Leads shows Leads and Lead rate, the note about clicks, and no sideways scroll`,
        JSON.stringify(m.tiles) === JSON.stringify(['Leads', 'Lead rate']) && /only form submits count as leads/.test(m.note) && m.doc <= m.vw, JSON.stringify(m));
      if (w !== 320) await k.page.screenshot({ path: path.join(OUT, `leads-forms-only-${w}.png`) });
      await k.ctx.close();
    }
    for (const scheme of ['light', 'dark']) {
      const n = await open(1440, 900, { signedIn: true, mutate: formsOnly }, { url: BASE + '#/leads?p=28', scheme });
      await n.page.waitForSelector('.pg-leads .note a'); await n.page.waitForTimeout(450);
      const c = await n.page.evaluate(() => { const a = document.querySelector('.pg-leads .note a'), probe = document.createElement('span');
        probe.style.color = 'var(--acc-ink)'; a.parentNode.appendChild(probe); const want = getComputedStyle(probe).color; probe.remove(); return { got: getComputedStyle(a).color, want }; });
      ok(`the links in the lead kinds note use the accent ink, ${scheme}`, c.got === c.want, JSON.stringify(c));
      await n.ctx.close();
    }
    const e = await open(1440, 900, { signedIn: true, mutate: formsOnly }, { url: BASE + '#/leads/emails?p=28' });
    await e.page.waitForSelector('.pg-leads .card.hl');
    ok('with only forms counted, the Emails page says email clicks are not counted as leads', /not counted as leads/.test(await e.page.locator('.pg-leads .card.hl').innerText()));
    await e.ctx.close();
  }

  // 11. Removing a lead: Remove on a lead log row, a confirm sheet with an optional note, the Removed card, Restore.
  {
    // The mock gives each lead an id and applies the removals the page sent, as the server would.
    const withIds = s => d => {
      d.leads.log.forEach((l, i) => { l.id = String(i + 1); });
      const out = d.leads.log.filter(l => s.removedLeads && s.removedLeads.has(l.id));
      d.leads.log = d.leads.log.filter(l => !out.includes(l));
      d.leads.total -= out.length;
      d.leads.removed = out.map(l => ({ id: l.id, when: l.when, type: l.type, page: l.page, removedBy: 'owner@sample.test', removedWhen: 'Oct 28, 9:00 AM', note: 'A test' }));
    };
    const s = { signedIn: true }; s.mutate = withIds(s);
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/leads/all?p=28' });
    await page.waitForSelector('.pg-leads-log [data-lead-remove]');
    const total0 = await page.evaluate(() => document.querySelector('.pg-leads .card.hl strong').textContent);
    const first = page.locator('.pg-leads-log [data-pane]:not([hidden]) [data-lead-remove]').first();
    const label = await first.getAttribute('aria-label');
    await first.click();
    const dlg = page.getByRole('dialog', { name: 'Remove this lead?' }); await dlg.waitFor(); await page.waitForTimeout(450);
    ok('Remove opens a confirm sheet that names the lead and focuses the note field', /left out of every lead figure/.test(await dlg.innerText()) && await page.evaluate(() => document.activeElement.id) === 'lead-note', label);
    await page.keyboard.type('A test');
    await dlg.getByRole('button', { name: 'Remove lead' }).click();
    await page.waitForSelector('.pg-leads-removed');
    const after = await page.evaluate(() => ({ total: document.querySelector('.pg-leads .card.hl strong').textContent, rows: document.querySelectorAll('.pg-leads-removed tbody tr').length, focus: document.activeElement && (document.activeElement.dataset.leadRemove || document.activeElement.dataset.leadRestore || document.activeElement.tagName) }));
    ok('removing sends PUT { removed: true, note }, lists the lead under Removed from leads, lowers the count and keeps focus on a lead control',
      JSON.stringify(s.leadWrites) === JSON.stringify([{ method: 'PUT', id: '1', removed: true, note: 'A test' }]) && after.rows === 1 && after.total !== total0 && /^\d+$/.test(after.focus), JSON.stringify({ total0, after, writes: s.leadWrites }));
    await page.locator('.pg-leads-removed').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(OUT, 'leads-removed-1440.png') });
    await page.addScriptTag({ content: AXE });
    const v = await page.evaluate(async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`));
    ok('axe on All leads with a removed lead: 0 violations', v.length === 0, v.join('; '));
    await page.getByRole('button', { name: /^Restore the / }).click();
    await page.waitForFunction(() => !document.querySelector('.pg-leads-removed'));
    // The closed Remove sheet stays in the page for its closing animation; wait for it to go before opening another.
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('Restore sends PUT { removed: false } and the lead is counted again', s.leadWrites[1] && s.leadWrites[1].removed === false && s.leadWrites[1].id === '1' && await page.evaluate(() => document.querySelector('.pg-leads .card.hl strong').textContent) === total0, JSON.stringify(s.leadWrites));
    await first.click(); await dlg.waitFor(); await page.waitForTimeout(450);
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    ok('Escape closes the sheet without removing anything', s.leadWrites.length === 2 && await dlg.count() === 0);
    await ctx.close();
    // A table's visually hidden column label (Restore) is positioned absolutely; it must stay inside the table's scroll box.
    {
      // Long landing page paths, as on a real site, make the Removed table wider than its card.
      const ws = { signedIn: true, removedLeads: new Set(['1', '2']) };
      ws.mutate = d => { withIds(ws)(d); d.leads.removed.forEach(r => { r.page = '/lp/corporate-videos-for-growing-teams-near-you'; r.removedBy = 'someone.with.a.long.address@an-agency-name.example'; r.note = 'A share button on the landing page, not a real enquiry'; }); };
      const bad = [], seen = [];
      for (const w of [700, 721, 760, 800, 900]) {
        const t = await open(w, 900, ws, { url: BASE + '#/leads/all?p=28' });
        await t.page.waitForSelector('.pg-leads-removed tbody tr');
        const m = await t.page.evaluate(() => { const mn = document.querySelector('#main'), wrap = document.querySelector('.pg-leads-removed .tblwrap');
          return { doc: document.documentElement.scrollWidth, vw: innerWidth, main: mn.scrollWidth, mainBox: mn.clientWidth, wrap: [wrap.clientWidth, wrap.scrollWidth] }; });
        seen.push(`${w}: ${JSON.stringify(m)}`);
        if (m.doc > m.vw || m.main > m.mainBox) bad.push(`${w}: ${JSON.stringify(m)}`);
        await t.ctx.close();
      }
      // The case only exists when the table is wider than its scroll box, so that is checked too.
      const overflows = seen.some(x => { const m = JSON.parse(x.slice(x.indexOf('{'))); return m.wrap[1] > m.wrap[0] + 1; });
      ok('from 700 to 900px, All leads with removed lead rows wider than their box does not scroll sideways', !bad.length && overflows, (bad.length ? bad : seen).join(' | '));
    }
    for (const w of [390, 320]) {
      const ps = { signedIn: true }; ps.mutate = withIds(ps);
      const p = await open(w, 800, ps, { url: BASE + '#/leads/all?p=28' });
      await p.page.waitForSelector('.pg-leads-log [data-lead-remove]');
      const m = await p.page.evaluate(() => ({ minH: Math.min(...[...document.querySelectorAll('[data-lead-remove]')].filter(b => b.getClientRects().length).map(b => b.getBoundingClientRect().height)), doc: document.documentElement.scrollWidth, vw: innerWidth }));
      ok(`at ${w}px, Remove buttons are at least 24px tall and the page does not scroll sideways`, m.minH >= 24 && m.doc <= m.vw, JSON.stringify(m));
      if (w === 390) await p.page.screenshot({ path: path.join(OUT, 'leads-remove-390.png') });
      await p.ctx.close();
    }
  }
  // 12. Target prompts (AI search > Target prompts): the page, Add, the prompt sheet (Run now, Edit, Pause, Delete),
  //     what the checks look for, the locked state without a key, a missing migration, the AI summary tile and the
  //     Settings row, axe in light and dark, phones.
  {
    const PR = BASE + '#/ai/prompts';
    const axeAll = async (page, sel = null) => { await page.addScriptTag({ content: AXE }); return page.evaluate(async s => (await axe.run(s ? document.querySelector(s) : document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), sel); };
    const s = { signedIn: true };
    const { ctx, page } = await open(1440, 900, s, { url: PR });
    await page.waitForSelector('.pg-pr .tiles');
    const m0 = await page.evaluate(() => ({ tiles: [...document.querySelectorAll('.pg-pr .tiles .lab > span:first-child')].map(x => x.textContent.trim()), cited: !!document.querySelector('.pg-pr .pill.cited') && /Cited, #2/.test(document.querySelector('.pg-pr table.gt').innerText),
      period: !document.querySelector('#period').hidden, fresh: !document.querySelector('#fresh').hidden, data: performance.getEntriesByType('resource').some(r => /\/admin\/api\/data/.test(r.name)) }));
    ok('Target prompts shows Cited, Named and Spent this month, a cited answer with its place, the last and next check, and no period control',
      JSON.stringify(m0.tiles) === JSON.stringify(['Cited in AI answers', 'Named in AI answers', 'Spent this month']) && m0.cited && !m0.period && m0.fresh, JSON.stringify(m0));
    ok('Target prompts does not load the period data', !s.hits.some(h => / data\?/.test(h)), s.hits.join(', '));
    await page.screenshot({ path: path.join(OUT, 'prompts-1440.png'), fullPage: true });
    let v = await axeAll(page);
    ok('axe on Target prompts, light: 0 violations', v.length === 0, v.join('; '));

    // Add a prompt, by keyboard.
    await page.locator('[data-pop="add"]').focus(); await page.keyboard.press('Enter');
    await page.locator('.pop [data-pr-add]').click();
    let dlg = page.getByRole('dialog', { name: 'Add a prompt' }); await dlg.waitFor(); await page.waitForTimeout(450);
    ok('Add a prompt opens a sheet with the question field focused and the three default engines on',
      await page.evaluate(() => document.activeElement.id) === 'pr-text' && await dlg.locator('[data-eng][aria-pressed="true"]').count() === 3);
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
    await dlg.getByRole('button', { name: 'Add prompt' }).click();
    ok('saving with no question marks the field and sends nothing', await page.evaluate(() => document.querySelector('#pr-text').getAttribute('aria-invalid')) === 'true' && !(s.promptWrites || []).length);
    await page.locator('#pr-text').fill('Best video studio for a product launch');
    await page.keyboard.press('Tab'); await page.keyboard.type('Launch');
    await dlg.locator('[data-eng="copilot"]').focus(); await page.keyboard.press('Space');
    const cost = await dlg.locator('#pr-cost').innerText();
    await dlg.getByRole('button', { name: 'Add prompt' }).focus(); await page.keyboard.press('Enter');
    await page.waitForSelector('[data-pr-open="pnew4abcd"]');
    await page.waitForTimeout(100);
    const w0 = s.promptWrites[0];
    ok('Add sends POST { text, topic, engines }, the prompt is listed, and focus moves to it',
      w0.method === 'POST' && w0.body.text === 'Best video studio for a product launch' && w0.body.topic === 'Launch' && JSON.stringify(w0.body.engines) === JSON.stringify(['chatgpt', 'gemini', 'ai-mode', 'copilot'])
      && await page.evaluate(() => document.activeElement.dataset.prOpen) === 'pnew4abcd' && /a month/.test(cost), JSON.stringify({ w0, cost }));

    // The prompt sheet.
    await page.locator('[data-pr-open="pk1a2b3c4d"]').click();
    dlg = page.getByRole('dialog', { name: 'Target prompt' }); await dlg.waitFor(); await dlg.locator('.pg-pr-eng').first().waitFor(); await page.waitForTimeout(450);
    const d0 = await dlg.evaluate(el => ({ you: [...el.querySelectorAll('.pg-pr-src li')].some(li => /sample\.test/.test(li.textContent) && /You/.test(li.textContent)), none: /left out of both shares/.test(el.innerText), hist: el.querySelectorAll('.tbl tbody tr').length,
      ext: [...el.querySelectorAll('.pg-pr-src a')].every(a => a.target === '_blank' && /noopener/.test(a.rel)) }));
    ok('the prompt sheet lists each engine\'s sources with your site marked, a failed call as left out, the history, and safe outside links', d0.you && d0.none && d0.hist === 4 && d0.ext, JSON.stringify(d0));
    await page.screenshot({ path: path.join(OUT, 'prompts-sheet-1440.png') });
    v = await axeAll(page, '.fx');
    ok('axe on the prompt sheet: 0 violations', v.length === 0, v.join('; '));
    // The whole answer: shown on demand, formatted safely, and folded again.
    {
      const more = dlg.getByRole('button', { name: 'Show the full answer' });
      const a0 = await dlg.evaluate(el => ({ buttons: el.querySelectorAll('[data-pr-ans]').length, fullHidden: el.querySelector('[data-pr-full]').hidden,
        oldNote: /Only the start of this answer was kept/.test(el.innerText), shortCut: /\.\.\.$/.test(el.querySelector('[data-pr-short]').textContent) }));
      await more.click();
      const a1 = await dlg.evaluate(el => { const f = el.querySelector('[data-pr-full]'), b = el.querySelector('[data-pr-ans]');
        return { shown: !f.hidden && f.getClientRects().length > 0, shortHidden: el.querySelector('[data-pr-short]').hidden, exp: b.getAttribute('aria-expanded'), label: b.textContent,
          ctl: b.getAttribute('aria-controls') === f.id, last: /The last line of the answer\./.test(f.textContent), bold: [...f.querySelectorAll('strong')].map(x => x.textContent),
          noMd: !/\*\*|\]\(|^#/m.test(f.textContent), noLink: f.querySelectorAll('a').length === 0 && !/https:/.test(f.textContent), lines: getComputedStyle(f).whiteSpace,
          focus: document.activeElement === b }; });
      ok('Show the full answer opens the whole answer with its line breaks, bold and headings, links as plain text, and keeps focus on the button',
        a0.buttons === 1 && a0.fullHidden && a0.oldNote && a0.shortCut && a1.shown && a1.shortHidden && a1.exp === 'true' && a1.label === 'Show less' && a1.ctl && a1.last
          && a1.bold.join('|') === 'Corporate film studios|Sample Co|Rival Co' && a1.noMd && a1.noLink && a1.lines === 'pre-line' && a1.focus, JSON.stringify({ a0, a1 }));
      await page.screenshot({ path: path.join(OUT, 'prompts-sheet-answer-1440.png') });
      v = await axeAll(page, '.fx');
      ok('axe on the prompt sheet with the whole answer open: 0 violations', v.length === 0, v.join('; '));
      await dlg.getByRole('button', { name: 'Show less' }).click();
      await dlg.locator('blockquote[data-pr-short]').first().click();
      const a2 = await dlg.evaluate(el => ({ open: !el.querySelector('[data-pr-full]').hidden, focus: document.activeElement === el.querySelector('[data-pr-ans]') }));
      await dlg.getByRole('button', { name: 'Show less' }).click();
      const a3 = await dlg.evaluate(el => ({ hidden: el.querySelector('[data-pr-full]').hidden, short: !el.querySelector('[data-pr-short]').hidden, label: el.querySelector('[data-pr-ans]').textContent }));
      ok('a click on the shortened answer opens it too, and Show less folds it back', a2.open && a2.focus && a3.hidden && a3.short && a3.label === 'Show the full answer', JSON.stringify({ a2, a3 }));
    }
    await dlg.getByRole('button', { name: 'Run now' }).click();
    await page.waitForFunction(() => /Checked\./.test(document.querySelector('.fx .pg-pr-status').textContent));
    ok('Run now sends POST ?action=run, says it is running, then Checked, and keeps focus on Run now',
      s.promptWrites.some(w => w.method === 'POST' && w.action === 'run' && w.id === 'pk1a2b3c4d') && await page.evaluate(() => document.activeElement.textContent.trim()) === 'Run now');
    await dlg.getByRole('button', { name: 'Pause' }).click();
    await page.waitForFunction(() => /Paused\./.test(document.querySelector('.fx .pg-pr-status').textContent));
    ok('Pause sends PUT { active: false } and the sheet offers Resume', s.promptWrites.some(w => w.method === 'PUT' && w.id === 'pk1a2b3c4d' && w.body.active === false) && await dlg.getByRole('button', { name: 'Resume' }).count() === 1);
    await dlg.getByRole('button', { name: 'Edit' }).click();
    const ed = page.getByRole('dialog', { name: 'Edit prompt' }); await ed.waitFor(); await page.waitForTimeout(450);
    await page.locator('#pr-text').fill('Who makes the best corporate films near me');
    await ed.getByRole('button', { name: 'Save' }).click();
    await page.waitForFunction(() => /corporate films/.test(document.querySelector('.fx .pg-pr-q').textContent));
    ok('Edit sends PUT with the new text and the prompt sheet shows it', s.promptWrites.some(w => w.method === 'PUT' && w.body.text === 'Who makes the best corporate films near me'));
    await page.keyboard.press('Escape'); await page.waitForTimeout(350);
    ok('Escape closes the prompt sheet and focus returns to the prompt', await dlg.count() === 0 && await page.evaluate(() => document.activeElement.dataset.prOpen) === 'pk1a2b3c4d');
    await page.locator('[data-pr-open="pk1a2b3c4d"]').click(); await dlg.waitFor(); await dlg.locator('.pg-pr-eng').first().waitFor(); await page.waitForTimeout(450);
    await dlg.getByRole('button', { name: 'Delete' }).click();
    const cf = page.getByRole('dialog', { name: 'Delete this prompt?' }); await cf.waitFor(); await page.waitForTimeout(450);
    await cf.getByRole('button', { name: 'Delete prompt' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-pr-open="pk1a2b3c4d"]') && !document.querySelector('.fx-host:not(.fx-closing)'));
    ok('Delete asks first, sends DELETE, closes both sheets and removes the row', s.promptWrites.some(w => w.method === 'DELETE' && w.id === 'pk1a2b3c4d'));

    // Schedule: a popover of three radios with the monthly cost of each, saved on pick; Your site is set on Settings, Company.
    await page.locator('[data-pop="sched"]').click();
    const pop = page.getByRole('dialog', { name: 'Schedule' }); await pop.waitFor(); await page.waitForTimeout(450);
    ok('Schedule opens a popover of Weekly, Daily and Off with a monthly cost on each, and the next check', await pop.locator('input[name="pr-cad"]').count() === 3 && /a month/.test(await pop.innerText()) && /Next check/.test(await pop.innerText()));
    v = await axeAll(page, '.pop');
    await pop.locator('input[value="daily"]').click();
    await page.waitForFunction(() => /Daily/.test(document.querySelector('[data-pop="sched"]').textContent));
    const sw = s.promptWrites.find(w => w.action === 'settings');
    ok('picking Daily sends PUT ?action=settings with the cadence only, and the button shows it; axe 0 violations', sw && JSON.stringify(sw.body) === '{"cadence":"daily"}' && v.length === 0, JSON.stringify({ sw, v }));
    await ctx.close();

    // Dark mode.
    const dk = await open(1440, 900, { signedIn: true }, { url: PR, scheme: 'dark' });
    await dk.page.waitForSelector('.pg-pr .tiles'); await dk.page.waitForTimeout(450);
    v = await axeAll(dk.page);
    ok('axe on Target prompts, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();

    // No key yet, a missing migration, and the summary tile.
    const shapes = Object.fromEntries(promptShapes());
    const off = await open(1440, 900, { signedIn: true, prompts: shapes.off, monidOff: true }, { url: PR });
    await off.page.waitForSelector('.pg-pr .locked');
    ok('without MONID_API_KEY the page says how to turn checks on, lists the written prompts and still offers Add a prompt',
      /MONID_API_KEY/.test(await off.page.locator('.pg-pr .locked').innerText()) && await off.page.locator('[data-pr-open]').count() === 2 && await off.page.locator('[data-pop="add"]').count() === 1);
    v = await axeAll(off.page);
    ok('axe on Target prompts without a key: 0 violations', v.length === 0, v.join('; '));
    await off.page.goto(BASE + '#/settings/connections'); await off.page.waitForSelector('.pg-settings .pgs-item');
    const row = await off.page.evaluate(() => [...document.querySelectorAll('.pgs-item')].find(x => /Monid/.test(x.querySelector('.name').textContent)).innerText);
    ok('Settings > Connections shows Monid as Off with the one step that turns it on', /Off/.test(row) && /Add MONID_API_KEY in your hosting settings, then redeploy\./.test(row.replace(/\s+/g, ' ')), row);
    await off.ctx.close();
    const mig = await open(1440, 900, { signedIn: true, promptsStatus: 503 }, { url: PR });
    await mig.page.waitForSelector('.pg-pr .locked');
    ok('before the migration the page says to run it', /database update/.test(await mig.page.locator('.pg-pr').innerText()));
    await mig.ctx.close();
    const sum = await open(1440, 900, { signedIn: true }, { url: BASE + '#/ai?p=28' });
    await sum.page.waitForSelector('.tiles [data-go="ai/prompts"]');
    ok('the AI search summary has a Cited in AI answers tile that leads to Target prompts', /Cited in AI answers/.test(await sum.page.locator('.tiles [data-go="ai/prompts"]').first().innerText()));
    await sum.page.goto(BASE + '#/settings/connections'); await sum.page.waitForSelector('.pg-settings .pgs-item');
    const row2 = await sum.page.evaluate(() => [...document.querySelectorAll('.pgs-item')].find(x => /Monid/.test(x.querySelector('.name').textContent)).innerText);
    ok('with a key, Settings > Connections shows Monid as Connected with the spend and the balance', /Connected/.test(row2) && /\$0\.42 of the \$5\.00/.test(row2), row2);
    await sum.ctx.close();

    // Phones.
    for (const w of [390, 320]) {
      const p = await open(w, 800, { signedIn: true }, { url: PR });
      await p.page.waitForSelector('.pg-pr .tiles');
      const m = await p.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, minH: Math.min(...[...document.querySelectorAll('.pg-pr .btn, .pg-pr-open')].filter(b => b.getClientRects().length).map(b => b.getBoundingClientRect().height)) }));
      ok(`at ${w}px, Target prompts does not scroll sideways and its controls are at least 24px tall`, m.doc <= m.vw && m.minH >= 24, JSON.stringify(m));
      if (w === 390) await p.page.screenshot({ path: path.join(OUT, 'prompts-390.png'), fullPage: true });
      await p.page.locator('[data-pr-open="pk5e6f7g8h"]').click();
      const sh = p.page.getByRole('dialog', { name: 'Target prompt' }); await sh.waitFor(); await sh.locator('.pg-pr-eng').first().waitFor(); await p.page.waitForTimeout(450);
      const f = await p.page.evaluate(() => { const b = document.querySelector('.fx-body'); return { sideways: b.scrollWidth > b.clientWidth + 1, doc: document.documentElement.scrollWidth, vw: innerWidth }; });
      ok(`at ${w}px, the prompt sheet fits the width`, !f.sideways && f.doc <= f.vw, JSON.stringify(f));
      if (w === 390) await p.page.screenshot({ path: path.join(OUT, 'prompts-sheet-390.png') });
      await p.ctx.close();
    }
  }

  // 13 onward: the per-workstream checks (core/admin/checks/*.mjs), in name order.
  const H = { open, ok, BASE, OUT, AXE, errors, json };
  for (const { name, mod } of CHECKS) {
    if (typeof mod.run !== 'function') { ok(`checks/${name} exports run(H)`, false); continue; }
    try { await mod.run(H); } catch (err) { ok(`checks/${name} runs to the end`, false, err && err.stack ? err.stack.split('\n').slice(0, 4).join(' | ') : String(err)); }
  }
} finally {
  await browser.close(); server.close();
}
ok('no page errors or console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
let fail = 0;
for (const [st, name, info] of results) { if (st === 'FAIL') fail++; console.log(`${st}  ${name}${info && st === 'FAIL' ? '\n      ' + info : ''}`); }
console.log(`\n${results.length - fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
