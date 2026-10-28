// Run: node core/tracker/test.mjs
// Loads tracker.js into a local test page in Chromium and checks what it sends to the collect endpoint.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Playwright comes from ANALYTICS_TEST_MODULES (a node_modules folder) when set, else from this repo.
const require = createRequire(process.env.ANALYTICS_TEST_MODULES ? process.env.ANALYTICS_TEST_MODULES.replace(/\/?$/, '/') + '../package.json' : import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const js = readFileSync(join(here, 'tracker.js'));

const page_html = (title) => `<!doctype html><html><head><title>${title}</title></head><body>
<h1>${title}</h1>
<a id="tel" href="tel:+16145550123">Call</a>
<a id="mail" href="mailto:hello@example.com?subject=Hi">Email</a>
<a id="plain" href="/about">About</a>
<a id="share" href="mailto:?subject=Video%20team&amp;body=Have%20a%20look">Send this page</a>
<a id="share2" href="mailto:">Mail</a>
<script src="/a.js" defer data-endpoint="/api/a/collect"></script>
</body></html>`;

const server = createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (p === '/a.js') { res.setHeader('content-type', 'text/javascript'); return res.end(js); }
  res.setHeader('content-type', 'text/html');
  res.end(page_html(p === '/' ? 'Home' : p.replace(/\W+/g, ' ').trim()));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let pass = 0, fail = 0;
const ok = (cond, name, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' ' + JSON.stringify(extra) : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch();

async function open({ gpc = false, clock = false } = {}) {
  const ctx = await browser.newContext();
  if (gpc) await ctx.addInitScript(() => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true }));
  const page = await ctx.newPage();
  const events = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/api/a/collect', async (route) => {
    try { events.push(JSON.parse(route.request().postData())); } catch { events.push({ bad: true }); }
    await route.fulfill({ status: 204, body: '' });
  });
  if (clock) await page.clock.install();
  return { ctx, page, events, errors };
}
const hide = (page, hidden) => page.evaluate((h) => {
  Object.defineProperty(document, 'visibilityState', { get: () => (h ? 'hidden' : 'visible'), configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
// What Astro's router does: pushState, swap the document, fire astro:page-load.
const astroNav = (page, path, title) => page.evaluate(([p, t]) => {
  history.pushState({}, '', p);
  document.title = t;
  document.dispatchEvent(new Event('astro:page-load'));
}, [path, title]);

// 1. One pageview on load, with the contract's keys
console.log('pageview');
{
  const { ctx, page, events, errors } = await open();
  await page.goto(base + '/');
  await sleep(300);
  const pv = events.filter((e) => e.type === 'pageview');
  ok(pv.length === 1, 'one pageview on load', events);
  ok(pv[0] && pv[0].path === '/' && pv[0].title === 'Home', 'path and title', pv[0]);
  ok(pv[0] && /^[0-9a-f]{24}$/.test(pv[0].visitor) && /^[0-9a-f]{24}$/.test(pv[0].session), 'visitor and session ids present', pv[0]);
  ok(pv[0] && pv[0].visitor !== pv[0].session, 'visitor differs from session without GPC');
  ok(!('test' in (pv[0] || {})), 'no test flag on real events');
  const stored = await page.evaluate(() => localStorage.getItem('_4sa_v'));
  ok(stored === (pv[0] && pv[0].visitor), 'visitor id kept in localStorage');
  ok(errors.length === 0, 'no page errors', errors);
  await ctx.close();
}

// 2. UTMs and referrer carried across the session
console.log('utms and referrer');
{
  const { ctx, page, events } = await open();
  await page.goto(base + '/?utm_source=google&utm_medium=cpc&utm_campaign=spring&utm_term=blinds&utm_content=ad1',
    { referer: 'https://www.google.com/search?q=x' });
  await sleep(200);
  await astroNav(page, '/about', 'About');
  await sleep(200);
  await page.click('#tel');
  await sleep(200);
  const want = { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'spring', utm_term: 'blinds', utm_content: 'ad1', referrer_host: 'google.com' };
  const withAll = events.filter((e) => Object.entries(want).every(([k, v]) => e[k] === v));
  ok(events.length >= 3 && withAll.length === events.length, 'every event of the session carries utms and referrer_host', events);
  ok(new Set(events.map((e) => e.session)).size === 1, 'one session id across events');
  await ctx.close();
}

// 3 and 4. Call, email and form leads
console.log('leads');
{
  const { ctx, page, events } = await open();
  await page.goto(base + '/');
  await sleep(200);
  await page.evaluate(() => document.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.preventDefault())));
  await page.click('#tel');
  await page.click('#mail');
  await page.click('#plain');
  await page.click('#share');
  await page.click('#share2');
  await sleep(200);
  let leads = events.filter((e) => e.type === 'lead');
  ok(leads.length === 2, 'plain link gives no lead', leads);
  ok(!leads.some((l) => l.lead_target === '' || String(l.lead_target).startsWith('?')), 'a mailto with no address (a share link) gives no lead', leads);
  ok(leads[0] && leads[0].lead_kind === 'call' && leads[0].lead_target === '+16145550123', 'tel click gives a call lead', leads[0]);
  ok(leads[1] && leads[1].lead_kind === 'email' && leads[1].lead_target === 'hello@example.com?subject=Hi', 'mailto click gives an email lead', leads[1]);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'contact' } })));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'call', target: 'x' } })));
  await sleep(200);
  leads = events.filter((e) => e.type === 'lead');
  ok(leads.length === 3 && leads[2].lead_kind === 'form' && leads[2].lead_target === 'contact', 'custom event gives a form lead (and only kind form)', leads);
  ok(leads.every((l) => l.path === '/'), 'leads carry path');
  await ctx.close();
}

// 5. Nothing under /admin
console.log('admin');
{
  const { ctx, page, events } = await open();
  await page.goto(base + '/admin/');
  await sleep(300);
  await page.evaluate(() => { history.pushState({}, '', '/admin/leads'); document.dispatchEvent(new Event('astro:page-load')); });
  await sleep(300);
  ok(events.length === 0, 'no events under /admin', events);
  ok(await page.evaluate(() => typeof window.__4saAnalytics) === 'undefined', 'no global under /admin');
  await ctx.close();
}

// 6. Engage on hide
console.log('engage');
{
  const { ctx, page, events } = await open();
  await page.goto(base + '/');
  await sleep(600);
  await hide(page, true);
  await sleep(200);
  const eng = events.filter((e) => e.type === 'engage');
  ok(eng.length === 1, 'one engage on visibilitychange hidden', events);
  ok(eng[0] && eng[0].engaged_ms >= 400 && eng[0].engaged_ms < 5000 && eng[0].path === '/', 'engaged_ms is focused visible time', eng[0]);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await sleep(150);
  ok(events.filter((e) => e.type === 'engage').length === 1, 'pagehide after hide adds no empty engage');
  await hide(page, false);
  await sleep(400);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await sleep(200);
  const eng2 = events.filter((e) => e.type === 'engage');
  ok(eng2.length === 2 && eng2[1].engaged_ms >= 250, 'time after returning is sent on pagehide', eng2);
  await ctx.close();
}

// 7. Session renews after 30 minutes idle
console.log('session renewal');
{
  const { ctx, page, events } = await open({ clock: true });
  await page.goto(base + '/?utm_source=newsletter');
  await page.clock.runFor(1000);
  const first = events.find((e) => e.type === 'pageview');
  await page.clock.runFor(29 * 60 * 1000);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'a' } })));
  await page.clock.runFor(100);
  const sameSession = events.find((e) => e.type === 'lead');
  ok(first && sameSession && sameSession.session === first.session, 'same session at 29 minutes', events);
  await page.clock.runFor(31 * 60 * 1000);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'b' } })));
  await page.clock.runFor(100);
  const after = events.filter((e) => e.type === 'lead').pop();
  ok(after && after.session !== first.session, 'new session after 31 idle minutes', events);
  ok(after && after.visitor === first.visitor, 'visitor id survives the new session');
  const pvs = events.filter((e) => e.type === 'pageview');
  ok(pvs.length === 2 && pvs[1].session === after.session, 'new session starts with its own pageview', pvs);
  ok(!events.some((e) => e.engaged_ms > 30 * 60 * 1000), 'engaged_ms capped at 30 minutes');
  await ctx.close();
}

// 8. GPC drops the visitor id
console.log('global privacy control');
{
  const { ctx, page, events } = await open({ gpc: true });
  await page.goto(base + '/');
  await sleep(300);
  await page.click('#tel').catch(() => {});
  await sleep(100);
  const e0 = events[0];
  ok(e0 && e0.visitor === e0.session, 'visitor equals the session id under GPC', events);
  ok(await page.evaluate(() => localStorage.getItem('_4sa_v')) === null, 'nothing written to localStorage under GPC');
  ok(new Set(events.map((e) => e.visitor)).size === 1, 'still counted per session');
  await ctx.close();
}

// 9. View transitions and history count once per page
console.log('navigation');
{
  const { ctx, page, events } = await open();
  await page.goto(base + '/');
  await sleep(300);
  // Astro fires astro:page-load on first load too
  await page.evaluate(() => document.dispatchEvent(new Event('astro:page-load')));
  await sleep(250);
  ok(events.filter((e) => e.type === 'pageview').length === 1, 'astro:page-load on the first load does not double count', events);
  await astroNav(page, '/about', 'About');
  await sleep(350);
  let pv = events.filter((e) => e.type === 'pageview');
  ok(pv.length === 2 && pv[1].path === '/about' && pv[1].title === 'About', 'view transition counts once (pushState plus page-load)', pv);
  await astroNav(page, '/contact', 'Contact');
  await sleep(350);
  pv = events.filter((e) => e.type === 'pageview');
  ok(pv.length === 3 && pv[2].path === '/contact', 'second navigation counts once', pv);
  const eng = events.filter((e) => e.type === 'engage');
  ok(eng.length >= 2 && eng[0].path === '/' && eng[1].path === '/about', 'engage for the page left is sent on navigation', eng);
  // plain History API navigation with no Astro event
  await page.evaluate(() => { history.pushState({}, '', '/spa'); });
  await sleep(350);
  pv = events.filter((e) => e.type === 'pageview');
  ok(pv.length === 4 && pv[3].path === '/spa', 'plain pushState counts once', pv);
  // back button: popstate (and Astro would add page-load)
  await page.evaluate(() => { history.back(); setTimeout(() => document.dispatchEvent(new Event('astro:page-load')), 10); });
  await sleep(450);
  pv = events.filter((e) => e.type === 'pageview');
  ok(pv.length === 5 && pv[4].path === '/contact', 'history back counts once', pv.map((e) => e.path));
  // same URL again is not a new page
  await page.evaluate(() => { history.replaceState({}, '', location.pathname); });
  await sleep(350);
  ok(events.filter((e) => e.type === 'pageview').length === 5, 'replaceState to the same URL does not count');
  await ctx.close();
}

// 10. test() and fallback transport
console.log('test() and transport');
{
  const { ctx, page, events } = await open();
  await page.goto(base + '/about');
  await sleep(250);
  const r = await page.evaluate(() => window.__4saAnalytics.test());
  await sleep(100);
  const t = events.filter((e) => e.test === true);
  ok(t.length === 1 && t[0].type === 'pageview' && t[0].path === '/about', 'test() sends one event with test:true', events);
  ok(r && r.ok === true && r.status === 204, 'test() resolves with the response status', r);
  await ctx.close();
  const b = await open();
  await b.ctx.addInitScript(() => { navigator.sendBeacon = () => false; });
  const b2 = await open();
  await b2.page.addInitScript(() => { navigator.sendBeacon = () => false; });
  await b2.page.goto(base + '/');
  await sleep(300);
  ok(b2.events.filter((e) => e.type === 'pageview').length === 1, 'falls back to fetch keepalive when sendBeacon refuses', b2.events);
  await b.ctx.close(); await b2.ctx.close();
}

// 10b. Internal device tag: ?internal=1 tags this browser, ?internal=0 clears it, the tag persists across pages
console.log('internal device tag');
{
  const { ctx, page, events, errors } = await open();
  await page.goto(base + '/');
  await sleep(250);
  ok(events.length >= 1 && events.every((e) => !('internal' in e)), 'an untagged browser sends no internal flag', events);
  await page.goto(base + '/?internal=1');
  await sleep(250);
  await page.goto(base + '/about');
  await sleep(250);
  const after = events.slice(1);
  ok(after.length >= 2 && after.filter((e) => e.type === 'pageview').every((e) => e.internal === true), '?internal=1 tags this and later pageviews', after);
  ok(await page.evaluate(() => localStorage.getItem('_4sa_i')) === '1', 'the tag is kept in localStorage as 1');
  await page.click('#tel');
  await sleep(150);
  const lead = events.find((e) => e.type === 'lead');
  ok(lead && lead.internal === true, 'leads from a tagged browser carry the flag', lead);
  const n = events.length;
  await page.goto(base + '/?internal=0');
  await sleep(250);
  ok(events.slice(n).filter((e) => e.type === 'pageview').every((e) => !('internal' in e)), '?internal=0 clears the tag', events.slice(n));
  ok(await page.evaluate(() => localStorage.getItem('_4sa_i')) === '0', 'the cleared tag is kept as 0, so sign-in does not re-tag it');
  ok(errors.length === 0, 'no page errors', errors);
  await ctx.close();
}

// 11. Size
console.log('size');
{
  const gz = gzipSync(js, { level: 9 }).length;
  console.log(`  tracker.js: ${js.length} bytes raw, ${gz} bytes gzip`);
  ok(gz < 3072, 'gzip size under 3 KB', gz);
  ok(!/[–—]/.test(js.toString()), 'no dashes in the script');
}

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
