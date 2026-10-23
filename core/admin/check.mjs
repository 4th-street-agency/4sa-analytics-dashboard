// Browser check for the live dashboard. Usage: node core/admin/check.mjs [screenshot dir]
// Serves core/admin with a tiny static server, mocks /admin/api/* with page.route (shapes from docs/mvp-contract.md,
// numbers from fixtures/sample-data.js), and checks sign-in, Summary, period refetch, error and empty states, page errors,
// and axe on Summary, Leads and Traffic in light and dark. Playwright and axe-core load from ANALYTICS_TEST_MODULES (a node_modules folder), else from this repo's own node_modules.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http'; import os from 'node:os'; import { fileURLToPath } from 'node:url';
import { loadSample, mvp, zero, metaFor } from './tests/variants.mjs';
const MODULES = process.env.ANALYTICS_TEST_MODULES || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules');
const require = createRequire(path.join(MODULES, 'x.js'));
const { chromium } = require('playwright');
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] || path.join(os.tmpdir(), 'admin-check');
fs.mkdirSync(OUT, { recursive: true });

// ---- static server for core/admin ----
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (u === '/' || u === '/admin' || u === '/admin/') u = '/index.html';
  const f = path.join(here, u);
  if (!f.startsWith(here) || !fs.existsSync(f) || fs.statSync(f).isDirectory() || /\/(fixtures|tests)\//.test(u)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

// ---- mock API ----
const sample = loadSample();
const ymd = tz => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const yday = (() => { const d = new Date(ymd('America/Chicago') + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
const live = p => mvp(sample(p), p, { to: yday, lastEventAt: new Date(Date.now() - 4 * 60000).toISOString() });
const dead = p => zero(mvp(sample(p), p, { to: yday, lastEventAt: null }), true);
const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

function mockApi(page, s) {
  s.hits = []; s.logins = []; s.logouts = 0;
  return page.route('**/admin/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), ep = url.pathname.replace(/^.*\/admin\/api\//, '');
    s.hits.push(`${req.method()} ${ep}${url.search}`);
    if (ep === 'me') return s.signedIn ? json(route, 200, { signedIn: true, email: 'owner@sample.test' }) : json(route, 401, { signedIn: false });
    if (ep === 'login') { s.logins.push(req.postDataJSON()); return json(route, 200, { ok: true }); }
    if (ep === 'logout') { s.logouts++; s.signedIn = false; return json(route, 200, { ok: true }); }
    if (ep === 'status') return json(route, 200, { tracking: { ok: true, lastEventAt: new Date(Date.now() - 4 * 60000).toISOString() }, database: { ok: true }, email: { ok: false } });
    if (ep === 'data') {
      if (!s.signedIn) return json(route, 401, { error: 'signed out' });
      if (s.dataStatus && s.dataStatus !== 200) return json(route, s.dataStatus, { error: 'boom' });
      if (s.delay) await new Promise(r => setTimeout(r, s.delay));
      const p = url.searchParams.get('p') ? +url.searchParams.get('p') : null;
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      const days = p || Math.round((new Date(to + 'T12:00:00Z') - new Date(from + 'T12:00:00Z')) / 864e5) + 1;
      const d = (s.zero ? dead : live)(days);
      if (!p) d.meta = metaFor(days, { to, range: { from, to }, lastEventAt: d.meta.lastEventAt });
      return json(route, 200, d);
    }
    return json(route, 404, {});
  });
}

// ---- tiny test harness ----
const results = []; const errors = [];
const ok = (name, pass, info = '') => { results.push([pass ? 'PASS' : 'FAIL', name, info]); };
const browser = await chromium.launch();
async function open(w, h, state, { scheme = 'light', url = BASE } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  await mockApi(page, state);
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
    ok('signed out shows the sign-in card', t.includes('Sign in to your analytics') && t.includes('Your site') && await page.getByRole('button', { name: 'Email me a sign-in link' }).count() === 1 && await page.getByLabel('Email address').count() === 1);
    const mono = await page.evaluate(() => { const l = document.querySelector('.si-brand .logo'), cs = getComputedStyle(l);
      const lum = c => { const v = c.match(/[\d.]+/g).slice(0, 3).map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
      const a = lum(cs.backgroundColor), b = lum(cs.color); return { text: l.textContent, bg: cs.backgroundColor, radius: cs.borderRadius, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }; });
    ok('with no logoUrl the mark is a monogram on the accent, 12px radius, 4.5:1 text', mono.text === 'YS' && mono.bg === 'rgb(94, 102, 115)' && mono.radius === '12px' && mono.ratio >= 4.5, JSON.stringify(mono));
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
    ok('client name and signed-in email show in the menu', (await page.locator('#brandname').innerText()) === 'Your site' && (await page.locator('#who').innerText()).includes('owner@sample.test') && await page.getByRole('button', { name: 'Sign out' }).count() === 1);
    const groups = await page.locator('#tree .item .lbl').allInnerTexts();
    ok('menu lists only MVP pages', ['Summary', 'Leads', 'Traffic', 'AI search', 'Settings'].every(g => groups.includes(g)) && !groups.some(g => /Search$/.test(g) && g !== 'AI search') && !groups.includes('Improve'), groups.join(', '));
    ok('no prototype control bar', await page.locator('.controls').count() === 0 && await page.locator('#role').count() === 0);
    await page.screenshot({ path: path.join(OUT, 'summary-live-1440.png') });
    ok('hidden cards: no search, crawler or ideas cards on Summary', !/Google clicks|Page speed|What to change next|crawler/i.test(t));
    // Settings
    await page.goto(BASE + '#/settings'); await page.waitForSelector('.pg-settings');
    const st = await text(page);
    ok('Settings shows People and Connections from status, and not Agent access, Digest or Data', /People/.test(st) && /ANALYTICS_ALLOWLIST/.test(st) && /Tracking/.test(st) && /Last event 4 minutes ago/.test(st) && /Database/.test(st) && /Email/.test(st) && !/Agent access|digest|Retention/i.test(st));
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForSelector('#signin');
    ok('Sign out POSTs /admin/api/logout and shows the sign-in card', s.logouts === 1);
    await ctx.close();
    const sm = { signedIn: true }; const m = await open(390, 844, sm);
    await m.page.waitForSelector('.tiles .v'); await m.page.screenshot({ path: path.join(OUT, 'summary-live-390.png') });
    await m.ctx.close();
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
    ok('a 500 on data shows "Could not load this." and Retry on each card', cards >= 8 && retries === cards && (await text(o.page)).includes('Could not load this.'), `${cards} cards, ${retries} Retry`);
    s2.dataStatus = 200;
    await o.page.getByRole('button', { name: 'Retry' }).first().click();
    await o.page.waitForSelector('.tiles .v');
    ok('Retry refetches and renders the page', (await text(o.page)).includes(fmt(L28)), (await text(o.page)).slice(0, 300));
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
} finally {
  await browser.close(); server.close();
}
ok('no page errors or console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
let fail = 0;
for (const [st, name, info] of results) { if (st === 'FAIL') fail++; console.log(`${st}  ${name}${info && st === 'FAIL' ? '\n      ' + info : ''}`); }
console.log(`\n${results.length - fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
