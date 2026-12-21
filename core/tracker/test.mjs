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

const page_html = (title, attrs = '') => `<!doctype html><html><head><title>${title}</title></head><body>
<h1>${title}</h1>
<a id="tel" href="tel:+16145550123">Call</a>
<a id="mail" href="mailto:hello@example.com?subject=Hi">Email</a>
<a id="plain" href="/about">About</a>
<a id="share" href="mailto:?subject=Video%20team&amp;body=Have%20a%20look">Send this page</a>
<a id="share2" href="mailto:">Mail</a>
<script src="/a.js" defer data-endpoint="/api/a/collect" ${attrs}></script>
</body></html>`;

// A tall page for heatmaps. /heat-off and /heat-none load the tracker with heat off or sampled out.
const heat_html = (attrs) => `<!doctype html><html><head><title>Heat</title>
<style>body{margin:0;font:16px sans-serif}#hero{padding:40px}#hero button{width:200px;height:100px;border:0;padding:0}
section{padding:20px}span{display:inline-block;width:100px;height:40px}.spacer{height:3000px}</style></head><body>
<div id="hero"><button type="button">Book</button></div>
<section data-block="cta"><p>Text <span>Go</span></p></section>
<form><input id="name-field" type="text"><input type="password" class="pw"><textarea></textarea><div contenteditable="true">edit me</div></form>
<a id="tel" href="tel:+16145550123">Call</a>
<div class="spacer"></div>
<script src="/a.js" defer data-endpoint="/api/a/collect" ${attrs}></script>
</body></html>`;

const server = createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (p === '/a.js') { res.setHeader('content-type', 'text/javascript'); return res.end(js); }
  res.setHeader('content-type', 'text/html');
  if (p === '/heat') return res.end(heat_html(''));
  if (p === '/heat-off') return res.end(heat_html('data-heat="off"'));
  if (p === '/heat-none') return res.end(heat_html('data-heat-sample="0"'));
  if (p.startsWith('/consent')) return res.end(page_html('Consent', 'data-consent="required"'));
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

// 2b. An ad click id with no UTMs counts as paid search; the id itself is never sent or stored
console.log('ad click ids');
{
  const google = { referer: 'https://www.google.com/' };
  const cases = [
    ['gclid', '/?campaignid=12345&keyword=repair&gclid=SECRETID', google, { utm_source: 'google', utm_medium: 'cpc', utm_campaign: '12345' }],
    ['gbraid', '/?gbraid=SECRETID', google, { utm_source: 'google', utm_medium: 'cpc', utm_campaign: undefined }],
    ['wbraid, no referrer', '/?wbraid=SECRETID', {}, { utm_source: 'google', utm_medium: 'cpc', referrer_host: undefined }],
    ['msclkid', '/?msclkid=SECRETID', { referer: 'https://www.bing.com/' }, { utm_source: 'bing', utm_medium: 'cpc', referrer_host: 'bing.com' }],
    ['a campaignid that is not a number is left out', '/?gclid=SECRETID&campaignid=%7Bcampaignid%7D', google, { utm_source: 'google', utm_campaign: undefined }],
    ['explicit UTMs win', '/?utm_source=google&utm_medium=organic&utm_campaign=gbp&campaignid=1&gclid=SECRETID', google, { utm_source: 'google', utm_medium: 'organic', utm_campaign: 'gbp' }],
    ['a lone utm_source wins', '/?utm_source=flyer&gclid=SECRETID', google, { utm_source: 'flyer', utm_medium: undefined }],
    ['a lone utm_campaign is kept', '/?utm_campaign=spring&campaignid=1&gclid=SECRETID', google, { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'spring' }],
    ['an empty gclid is not an ad', '/?gclid=&campaignid=1', google, { utm_source: undefined, utm_medium: undefined, utm_campaign: undefined, referrer_host: 'google.com' }],
    ['a plain Google visit stays untagged', '/', google, { utm_source: undefined, utm_medium: undefined, referrer_host: 'google.com' }]
  ];
  for (const [name, path, opts, want] of cases) {
    const { ctx, page, events, errors } = await open();
    await page.goto(base + path, opts);
    await sleep(200);
    await astroNav(page, '/about', 'About');
    await sleep(200);
    await page.click('#tel');
    await sleep(200);
    ok(events.length >= 3 && events.every((e) => Object.entries(want).every(([k, v]) => e[k] === v)), `${name}: on every event of the session`, events);
    const stored = await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]));
    ok(!JSON.stringify(events).includes('SECRETID') && !stored.includes('SECRETID'), `${name}: click id not sent or stored`);
    ok(errors.length === 0, `${name}: no page errors`, errors);
    await ctx.close();
  }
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
  ok(leads.every((l) => !('lead_ref' in l)), 'a lead has no lead_ref when the site sends no ref', leads);
  const ref = '3f2504e0-4f89-41d3-9a0c-0305e82c3301', seen = leads.length;
  await page.evaluate((r) => {
    for (const x of [r, 'x'.repeat(5000), '', null]) window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'contact', ref: x } }));
  }, ref);
  await page.click('#tel');
  await sleep(200);
  const withRef = events.filter((e) => e.type === 'lead').slice(seen);
  ok(withRef.length === 5 && withRef[0].lead_ref === ref, 'a form lead carries the site\'s ref', withRef);
  ok(withRef[1] && withRef[1].lead_ref.length === 40, 'a ref that is too long is cut, so the event still fits', withRef[1]);
  ok(withRef.slice(2).every((l) => !('lead_ref' in l)), 'an empty ref and a call send none', withRef);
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

// 12. Heatmap clicks
console.log('heat clicks');
const heats = (events) => events.filter((e) => e.type === 'heat');
const heatClicks = (events) => heats(events).flatMap((e) => e.clicks || []);
{
  const { ctx, page, events, errors } = await open();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base + '/heat?utm_source=x');
  await sleep(250);
  await page.click('#hero button', { position: { x: 50, y: 25 } });
  await page.click('section span', { position: { x: 10, y: 30 } });
  await sleep(150);
  ok(heats(events).length === 0, 'clicks wait in a buffer until 10 or the flush', heats(events));
  await hide(page, true);
  await sleep(200);
  const hb = heats(events);
  ok(hb.length === 1, 'one heat beacon at the flush', hb);
  const h = hb[0] || {};
  const pvEv = events.find((e) => e.type === 'pageview');
  ok(/^[0-9a-f]{24}$/.test(h.pv) && h.path === '/heat' && h.device === 'desktop' && h.session === pvEv.session && h.visitor === pvEv.visitor,
    'heat carries pv, path without query, device, visitor and session', h);
  const [c1, c2] = h.clicks || [];
  ok(c1 && c1.s === '#hero > button:nth-of-type(1)', 'an id stops the selector walk, then tag:nth-of-type', c1);
  ok(c1 && c1.rx === 0.25 && c1.ry === 0.25, 'rx and ry are the place inside the element', c1);
  ok(c1 && c1.x > 0 && c1.x < 1 && Number.isInteger(c1.y) && c1.y > 0 && Number.isInteger(c1.h) && c1.h > 3000, 'x is a share of the width, y and h are page px', c1);
  ok(c2 && c2.s === 'section[data-block="cta"] > p:nth-of-type(1) > span:nth-of-type(1)', 'a short data attribute names an element', c2);
  ok(c1 && Object.keys(c1).sort().join() === 'h,rx,ry,s,x,y', 'a click carries only s, rx, ry, x, y, h', c1);
  ok(!JSON.stringify(h).includes('Book') && !JSON.stringify(h).includes('Go'), 'no text content in a heat beacon');
  ok(!('ab' in h), 'heat never carries ab');
  ok(errors.length === 0, 'no page errors', errors);
  await ctx.close();
}
console.log('heat form fields');
{
  const { ctx, page, events } = await open();
  await page.goto(base + '/heat');
  await sleep(200);
  await page.fill('.pw', 'hunter2secret');
  await page.fill('#name-field', 'Jane Sample');
  events.length = 0;
  await page.click('#name-field');
  await page.click('.pw');
  await page.click('textarea');
  await page.click('[contenteditable]');
  await hide(page, true);
  await sleep(200);
  const cs = heatClicks(events);
  ok(cs.length === 4 && cs.every((c) => c.f === 1 && !('rx' in c) && !('ry' in c)), 'form fields (password included) send f:1 and no rx/ry', cs);
  ok(cs[0] && cs[0].s === '#name-field', 'a field is named by its selector only', cs[0]);
  const raw = JSON.stringify(events);
  ok(!raw.includes('hunter2secret') && !raw.includes('Jane Sample'), 'never a field value', raw.slice(0, 300));
  await ctx.close();
}
console.log('heat cap and chunks');
{
  const { ctx, page, events } = await open();
  await page.goto(base + '/heat');
  await sleep(200);
  for (let i = 0; i < 10; i++) await page.click('#hero button', { position: { x: 5 + i, y: 5 } });
  await sleep(150);
  ok(heats(events).length === 1 && heats(events)[0].clicks.length === 10, 'ten buffered clicks are sent at once', heats(events));
  for (let i = 0; i < 50; i++) await page.click('#hero button', { position: { x: 5, y: 5 + (i % 50) } });
  await hide(page, true);
  await sleep(200);
  ok(heatClicks(events).length === 50, 'at most 50 clicks per pageview', heatClicks(events).length);
  ok(heats(events).every((e) => (e.clicks || []).length <= 10), 'never more than 10 clicks in one beacon');
  await astroNav(page, '/heat2', 'Heat 2');
  await sleep(300);
  const pvs = events.filter((e) => e.type === 'pageview');
  await page.click('#hero button');
  await hide(page, false); await hide(page, true);
  await sleep(200);
  const last = heats(events).pop();
  ok(last && last.path === '/heat2' && last.clicks && last.clicks.length === 1, 'the cap resets on each pageview', last);
  ok(last && heats(events)[0].pv !== last.pv && pvs.length === 2, 'a new pv id on each pageview', heats(events).map((e) => e.pv));
  await ctx.close();
}
console.log('heat scroll depth');
{
  const { ctx, page, events } = await open();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base + '/heat');
  await sleep(200);
  await page.evaluate(() => window.scrollTo(0, 1000));
  await sleep(150);
  await page.evaluate(() => window.scrollTo(0, 200));
  await sleep(150);
  ok(heats(events).length === 0, 'scroll alone sends nothing before the flush');
  await hide(page, true);
  await sleep(200);
  const docH = await page.evaluate(() => document.documentElement.scrollHeight);
  const h = heats(events)[0] || {};
  ok(h.scroll === Math.round((1000 + 800) / docH * 100), 'scroll is the deepest share seen, at the flush', { scroll: h.scroll, want: Math.round(1800 / docH * 100) });
  ok(!('clicks' in h), 'no clicks key when there were none', h);
  await hide(page, false);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await sleep(200);
  ok(heats(events).length === 1, 'scroll is not sent again when it did not grow', heats(events));
  await hide(page, false);
  await page.evaluate(() => window.scrollTo(0, 2000));
  await sleep(100);
  await hide(page, true);
  await sleep(200);
  ok(heats(events).length === 2 && heats(events)[1].scroll > h.scroll, 'scroll is sent again when it grew', heats(events));
  await ctx.close();
}
console.log('heat sampling and off');
{
  for (const p of ['/heat-off', '/heat-none']) {
    const { ctx, page, events } = await open();
    await page.goto(base + p);
    await sleep(200);
    await page.click('#hero button');
    await page.evaluate(() => window.scrollTo(0, 1500));
    await hide(page, true);
    await sleep(200);
    ok(events.some((e) => e.type === 'pageview') && heats(events).length === 0, `no heat on ${p}, other events still sent`, events.map((e) => e.type));
    const s = await page.evaluate(() => JSON.parse(sessionStorage.getItem('_4sa_s')));
    ok(s && s.h === 0, `the sampling decision is kept in the session on ${p}`, s);
    await ctx.close();
  }
  const { ctx, page } = await open();
  await page.goto(base + '/heat');
  await sleep(200);
  const s = await page.evaluate(() => JSON.parse(sessionStorage.getItem('_4sa_s')));
  ok(s && s.h === 1, 'heat on by default, kept in the session', s);
  await ctx.close();
}

// 13. No-track flag
console.log('no-track flag');
{
  for (const how of ['query', 'window.name']) {
    const { ctx, page, events, errors } = await open();
    let hits = 0;
    page.on('request', (r) => { if (r.url().includes('/api/a/collect')) hits++; });
    if (how === 'window.name') await page.addInitScript(() => { window.name = '_4sa_nt'; });
    await page.goto(base + (how === 'query' ? '/heat?_4sa_nt=1' : '/heat'));
    await sleep(200);
    await page.click('#hero button');
    await page.click('#tel').catch(() => {});
    await page.evaluate(() => { window.scrollTo(0, 1500); window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'x' } })); });
    await astroNav(page, '/about', 'About');
    await sleep(300);
    await hide(page, true);
    await sleep(200);
    ok(hits === 0 && events.length === 0, `no-track by ${how}: zero requests`, events);
    ok(await page.evaluate(() => typeof window.__4saAnalytics) === 'undefined', `no-track by ${how}: no global`);
    ok(await page.evaluate(() => sessionStorage.getItem('_4sa_s') === null && localStorage.getItem('_4sa_v') === null), `no-track by ${how}: nothing stored`);
    ok(errors.length === 0, 'no page errors', errors);
    await ctx.close();
  }
}

// 14. A/B assignment cookies
console.log('ab cookies');
{
  const { ctx, page, events } = await open();
  const url = base + '/';
  await ctx.addCookies([
    { name: '_4sa_ab_hero01test', value: 'b', url },
    { name: '_4sa_ab_price2026', value: 'control', url },
    { name: '_4sa_ab_BAD', value: 'x', url },
    { name: '_4sa_ab_okid0001', value: 'Not Valid', url },
    { name: 'other', value: 'y', url }
  ]);
  await page.goto(url);
  await sleep(200);
  await page.evaluate(() => document.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.preventDefault())));
  await page.click('#tel');
  await hide(page, true);
  await sleep(200);
  const want = JSON.stringify({ hero01test: 'b', price2026: 'control' });
  const pvEv = events.find((e) => e.type === 'pageview'), lead = events.find((e) => e.type === 'lead'), eng = events.find((e) => e.type === 'engage');
  ok(pvEv && JSON.stringify(pvEv.ab) === want, 'pageview carries ab from valid cookies only', pvEv);
  ok(lead && JSON.stringify(lead.ab) === want, 'lead carries ab', lead);
  ok(eng && !('ab' in eng), 'engage never carries ab', eng);
  await ctx.close();
  const b = await open();
  await b.page.goto(base + '/');
  await sleep(200);
  ok(b.events.length && b.events.every((e) => !('ab' in e)), 'no ab key without cookies', b.events);
  await b.ctx.close();
}

// 10b. Consent mode: nothing stored or sent until _4sa_consent=1
console.log('consent mode');
{
  const { ctx, page, events, errors } = await open();
  const store = () => page.evaluate(() => [localStorage.getItem('_4sa_v'), sessionStorage.getItem('_4sa_s'), localStorage.getItem('_4sa_i')]);
  await page.goto(base + '/consent?internal=1');
  await sleep(300);
  await page.evaluate(() => document.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.preventDefault())));
  await page.click('#tel');
  await hide(page, true);
  await hide(page, false);
  await sleep(200);
  ok(events.length === 0, 'no events before consent', events);
  ok((await store()).every((v) => v === null), 'nothing stored before consent, not even the internal tag', await store());
  ok(await page.evaluate(() => window.__4saAnalytics.test()).then((r) => r.ok === false), 'the setup test sends nothing before consent');
  await page.evaluate(() => { document.cookie = '_4sa_consent=1; path=/'; window.dispatchEvent(new Event('4sa:consent')); });
  await sleep(200);
  let pv = events.filter((e) => e.type === 'pageview');
  ok(pv.length === 1 && pv[0].path === '/consent', 'consent starts tracking on the same page', events);
  ok(pv[0] && pv[0].ab && pv[0].ab.consent === 'late', 'that pageview is marked as served before consent', pv[0]);
  const [v, sess] = await store();
  ok(v && v === pv[0].visitor && sess, 'ids stored after consent');
  await page.evaluate(() => window.dispatchEvent(new Event('4sa:consent')));
  await sleep(100);
  ok(events.filter((e) => e.type === 'pageview').length === 1, 'a second consent event sends nothing new');
  await page.goto(base + '/consent/two');
  await sleep(200);
  pv = events.filter((e) => e.type === 'pageview');
  ok(pv.length === 2 && !pv[1].ab, 'a page served with consent is not marked', pv[1]);
  ok(pv[1] && pv[1].visitor === v, 'same visitor after consent', pv[1]);
  await page.evaluate(() => { document.cookie = '_4sa_consent=; path=/; max-age=0'; window.dispatchEvent(new Event('4sa:consent')); });
  await sleep(100);
  ok((await store()).slice(0, 2).every((x) => x === null), 'withdrawing removes the ids', await store());
  const before = events.length;
  await page.evaluate(() => document.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.preventDefault())));
  await page.click('#tel');
  await hide(page, true);
  await sleep(200);
  ok(events.length === before, 'nothing sent after withdrawal', events.slice(before));
  ok(errors.length === 0, 'no page errors', errors);
  await ctx.close();
  const b = await open();
  await b.ctx.addCookies([{ name: '_4sa_consent', value: '1', url: base + '/' }]);
  await b.page.goto(base + '/consent');
  await sleep(200);
  const p2 = b.events.filter((e) => e.type === 'pageview');
  ok(p2.length === 1 && !p2[0].ab, 'with the cookie already set, a normal pageview', p2);
  await b.ctx.close();
}

// 11. Size
console.log('size');
{
  const gz = gzipSync(js, { level: 9 }).length;
  console.log(`  tracker.js: ${js.length} bytes raw, ${gz} bytes gzip`);
  ok(gz < 4700, 'gzip size under about 4.6 KB', gz);
  ok(!/[–—]/.test(js.toString()), 'no dashes in the script');
}

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
