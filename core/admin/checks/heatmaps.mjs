// Optimize and Heatmaps (#/optimize, #/optimize/heatmaps; page-optimize.js and page-heatmaps.js over
// GET /admin/api/heatmaps). The mock answers only when the state carries heat, from fixtures/optimize.mjs. A small test
// page is served at /pricing through page.route, so the frame loads and the heat is drawn; /denied answers with
// X-Frame-Options: DENY, so the framing-refused message shows. Covers the menu order, the summary cards, the frame, the
// canvas, the fallback note, the fold lines, the side list, the page picker and the device toggle (each refetches),
// the 503 and empty states, axe in light and dark, and 390 px with no sideways scroll.
import path from 'node:path';
import { abList, heatEmpty, heatFull } from '../fixtures/optimize.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
// iframes: false, so axe does not wait on the site's page in the frame (it is the site's, not the dashboard's).
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run({ exclude: [['iframe']] }, { iframes: false, runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const wide = page => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
const MIGRATE = 'Heatmaps need the database migration. Run it (INSTALL.md step 3), then reload.';

const TEST_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pricing</title><style>
body { margin: 0; font: 16px/1.4 system-ui, sans-serif; color: #111; }
nav { display: flex; gap: 24px; padding: 20px 32px; } .hero { height: 520px; display: grid; place-items: center; background: #eef1f6; }
#hero-cta { padding: 14px 26px; background: #111; color: #fff; text-decoration: none; border-radius: 8px; }
.plans { height: 900px; padding: 40px 32px; } [data-plan] { width: 260px; padding: 20px; border: 1px solid #ccc; border-radius: 12px; }
form { padding: 40px 32px; } footer { height: 600px; background: #f4f4f4; }
</style></head><body><nav><a href="/">Home</a><a href="/pricing">Pricing</a><a href="/contact">Contact</a></nav>
<section class="hero"><a id="hero-cta" href="/contact">Get a quote</a></section>
<section class="plans"><div data-plan="pro"><h2>Pro</h2><button type="button">Choose</button></div></section>
<form><input name="n" aria-label="Name"></form><footer>Footer</footer></body></html>`;

export function mock(ep, req, url, s, answer) {
  if (!s.heat || ep !== 'heatmaps') return undefined;
  const device = url.searchParams.get('device') || 'desktop', p = url.searchParams.get('path') || '/pricing';
  (s.heatGets = s.heatGets || []).push({ device, path: url.searchParams.get('path'), p: url.searchParams.get('p') });
  if (s.heatStatus) return answer(s.heatStatus, { ok: false, message: MIGRATE });
  return answer(200, s.heatEmpty ? heatEmpty(device) : heatFull(device, p));
}

// The site's own pages, same origin as the dashboard: /pricing frames, /denied refuses.
const sitePages = base => async page => {
  const origin = new URL(base).origin;
  await page.route(`${origin}/pricing**`, r => r.fulfill({ status: 200, contentType: 'text/html', body: TEST_PAGE }));
  await page.route(`${origin}/denied**`, r => r.fulfill({ status: 200, contentType: 'text/html', headers: { 'x-frame-options': 'DENY' }, body: TEST_PAGE }));
};
// The ab list for the summary, when a state asks for it without the A/B checks' own mock.
const abRoute = list => page => page.route('**/admin/api/ab', r => list === 503
  ? r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, message: 'A/B tests need the database migration. Run it (INSTALL.md step 3), then reload.' }) })
  : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(list) }));

const heatPixels = page => page.evaluate(() => {
  const cv = document.querySelector('[data-hm-heat]'); if (!cv || !cv.width) return 0;
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
  return n;
});
const drawn = page => page.waitForFunction(() => { const s = document.querySelector('[data-hm-stage]'); return s && s.classList.contains('ready') && !!document.querySelector('.hm-fold'); }, null, { timeout: 8000 });

export async function run({ open, ok, BASE, OUT, AXE, errors }) {
  const go = (page, hash) => page.evaluate(h => { location.hash = h; }, hash);
  const routes = list => async page => { await sitePages(BASE)(page); await abRoute(list)(page); };

  // The menu and the Optimize summary, at 1440.
  {
    const s = { signedIn: true, heat: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/optimize', routes: routes(abList()) });
    await page.waitForSelector('.pg-op-area');
    const m = await page.evaluate(() => ({
      nav: [...document.querySelectorAll('#tree > .grp')].map(g => g.querySelector('.lbl').textContent.trim()),
      kids: [...document.querySelectorAll('#kids-optimize .lbl')].map(x => x.textContent.trim()),
      icon: !!document.querySelector('#tree [data-grp="optimize"] svg path'),
      cards: [...document.querySelectorAll('.pg-op-area')].map(c => c.innerText.replace(/\s+/g, ' ')),
      period: !document.querySelector('#period').hidden, title: document.querySelector('#title').textContent
    }));
    const i = m.nav.indexOf('Content');
    ok('optimize: the menu runs Content, Optimize, Page map, with the Optimize icon', i >= 0 && m.nav[i + 1] === 'Optimize' && m.nav[i + 2] === 'Page map' && m.icon, m.nav.join(', '));
    ok('optimize: Optimize lists Heatmaps and A/B tests', m.kids.join() === 'Heatmaps,A/B tests', m.kids.join());
    ok('optimize: the summary has one card per page, each a link, with its figures',
      m.cards.length === 2 && /^Heatmaps Open/.test(m.cards[0]) && /731 clicks on 4 pages/.test(m.cards[0]) && /^A\/B tests Open/.test(m.cards[1]) && /1 test running, of 5 at once\. 1 draft, 1 finished\./.test(m.cards[1]) && /Variant B, 87% likely to be best/.test(m.cards[1]),
      m.cards.join(' | '));
    ok('optimize: the summary keeps the period control, and reads heatmaps for it and the test list', m.period && m.title === 'Optimize' && s.hits.some(h => h === 'GET heatmaps?p=28') && s.hits.some(h => /^GET data\?/.test(h)), s.hits.join(' | '));
    await page.locator('.pg-op-area').first().click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Heatmaps');
    ok('optimize: the Heatmaps card opens the Heatmaps page', true);
    await ctx.close();
  }

  // Heatmaps at 1440: the frame, the heat, the fallback note, the fold lines, the side list.
  {
    const s = { signedIn: true, heat: true };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/optimize/heatmaps?path=/pricing', routes: routes(abList()) });
    await drawn(page);
    const m = await page.evaluate(() => {
      const f = document.querySelector('[data-hm-frame]');
      return { title: document.querySelector('#title').textContent, period: !document.querySelector('#period').hidden, name: f.name, src: f.getAttribute('src'), sandbox: f.hasAttribute('sandbox'),
        width: f.style.width, folds: [...document.querySelectorAll('.hm-fold span')].map(x => x.textContent), notes: document.querySelector('[data-hm-notes]').innerText,
        els: [...document.querySelectorAll('.hm-el-n')].map(x => x.textContent), scroll: [...document.querySelectorAll('.pg-hm .rows .r')].length,
        fresh: document.querySelector('#fresh').innerText, scale: document.querySelector('[data-hm-scale]').style.transform };
    });
    ok('heatmaps: the title, and the period control on the page itself (not in TIMELESS)', m.title === 'Heatmaps' && m.period && !/Change the period/.test(m.fresh), JSON.stringify({ period: m.period, fresh: m.fresh }));
    ok('heatmaps: the frame is <path>?_4sa_nt=1, named _4sa_nt, no sandbox, 1280 px wide, scaled to fit', m.src === '/pricing?_4sa_nt=1' && m.name === '_4sa_nt' && !m.sandbox && m.width === '1280px' && /scale\(0\.\d+\)/.test(m.scale), JSON.stringify(m));
    ok('heatmaps: the page is read for the period, path and device', s.heatGets.some(g => g.p === '28' && g.path === '/pricing' && g.device === 'desktop'), JSON.stringify(s.heatGets));
    ok('heatmaps: the canvas draws the heat', (await heatPixels(page)) > 500, String(await heatPixels(page)));
    ok('heatmaps: a selector that no longer matches is drawn at its page position, and said', /9 clicks drawn at their page position because the element changed\./.test(m.notes), m.notes);
    ok('heatmaps: form field clicks are drawn at their page position, and said', /18 clicks on form fields drawn at their page position/.test(m.notes), m.notes);
    ok('heatmaps: fold lines at 25, 50, 75 and 100%, with the share of visits', m.folds.join('|') === '92% of visits reached here|61% of visits reached here|34% of visits reached here|18% of visits reached here', m.folds.join('|'));
    ok('heatmaps: the side list names each element in a short form, with the scroll bands beside it',
      m.els[0] === '#hero-cta' && m.els.includes('Link 2, in menu bar') && m.els.includes('Button, in [data-plan="pro"]') && m.scroll === 4, m.els.join(' | '));
    const hidden = await page.evaluate(() => !!document.querySelector('[data-hm-mark]').hidden);
    await page.locator('.hm-el').first().click();
    const mark = await page.evaluate(() => { const k = document.querySelector('[data-hm-mark]'); return { hidden: k.hidden, w: parseFloat(k.style.width), pressed: document.querySelector('.hm-el').getAttribute('aria-pressed') }; });
    ok('heatmaps: selecting an element in the list outlines it on the page', hidden && !mark.hidden && mark.w > 50 && mark.pressed === 'true', JSON.stringify(mark));
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'heatmaps-1440.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('heatmaps: axe, light: 0 violations', v.length === 0, v.join('; '));

    // The device toggle refetches and redraws at the device's width.
    const before = s.heatGets.length;
    await page.locator('.lseg[data-seg="hm-device"] button[data-val="mobile"]').click();
    await page.waitForFunction(() => { const f = document.querySelector('[data-hm-frame]'); return f && f.style.width === '390px'; });
    await drawn(page);
    ok('heatmaps: the device toggle refetches with device=mobile and draws the page 390 px wide',
      s.heatGets.length === before + 1 && s.heatGets[s.heatGets.length - 1].device === 'mobile' && /device=mobile/.test(page.url()), JSON.stringify(s.heatGets.slice(before)));
    ok('heatmaps: the mobile frame is not scaled down in a wide column', (await page.evaluate(() => document.querySelector('[data-hm-scale]').style.transform)) === 'scale(1)');
    // The page picker reads another page.
    await page.selectOption('[data-hm-page]', '/');
    await page.waitForFunction(() => /path=%2F(&|$)/.test(location.hash));
    ok('heatmaps: the page picker refetches for the page picked, on the same device', s.heatGets[s.heatGets.length - 1].path === '/' && s.heatGets[s.heatGets.length - 1].device === 'mobile', JSON.stringify(s.heatGets.slice(-1)));
    // The period control on the page refetches too.
    await page.locator('#period button[data-p="7"]').click();
    await page.waitForFunction(() => /p=7/.test(location.hash));
    await page.waitForTimeout(200);
    ok('heatmaps: the period control refetches with p=7', s.heatGets[s.heatGets.length - 1].p === '7', JSON.stringify(s.heatGets.slice(-1)));
    await ctx.close();
  }

  // Dark mode: axe and a screenshot.
  {
    const s = { signedIn: true, heat: true };
    const { ctx, page } = await open(1440, 1000, s, { scheme: 'dark', url: BASE + '#/optimize/heatmaps?path=/pricing', routes: routes(abList()) });
    await drawn(page);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'heatmaps-1440-dark.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('heatmaps: axe, dark: 0 violations', v.length === 0, v.join('; '));
    await go(page, '#/optimize');
    await page.waitForSelector('.pg-op-area');
    const v2 = await axeRun(page);
    ok('optimize: summary axe, dark: 0 violations', v2.length === 0, v2.join('; '));
    await ctx.close();
  }

  // Framing refused: /denied sends X-Frame-Options: DENY. The browser logs the refusal as a console error; it is the
  // site's header doing its job, so this section takes it back out of the error list.
  {
    const s = { signedIn: true, heat: true };
    const mark = errors.length;
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/optimize/heatmaps?path=/denied', routes: routes(abList()) });
    await page.waitForSelector('[data-hm-refused]:not([hidden])', { timeout: 8000 });
    const m = await page.evaluate(() => ({ text: document.querySelector('[data-hm-refused]').innerText, stage: document.querySelector('[data-hm-stage]').hidden,
      list: document.querySelectorAll('.hm-el').length, scroll: document.querySelectorAll('.pg-hm .rows .r').length }));
    ok('heatmaps: a page that refuses framing says so in plain words, with the SAMEORIGIN fix',
      m.stage && /refuse to be shown in a frame/.test(m.text) && /X-Frame-Options: SAMEORIGIN/.test(m.text) && /frame-ancestors 'self'/.test(m.text), m.text);
    ok('heatmaps: with framing refused, the side list and the scroll bands still show', m.list > 0 && m.scroll === 4, JSON.stringify(m));
    await page.screenshot({ path: path.join(OUT, 'heatmaps-refused-1440.png') });
    await ctx.close();
    for (let i = errors.length - 1; i >= mark; i--) if (/X-Frame-Options|refused to (display|frame)/i.test(errors[i])) errors.splice(i, 1);
  }

  // 390 px: no sideways scroll on the summary and the page.
  {
    const s = { signedIn: true, heat: true };
    const { ctx, page } = await open(390, 844, s, { url: BASE + '#/optimize', routes: routes(abList()) });
    await page.waitForSelector('.pg-op-area');
    const a = await wide(page);
    await go(page, '#/optimize/heatmaps?path=/pricing');
    await drawn(page);
    await page.waitForFunction(() => !document.querySelector('#main .ghost'));
    const b = await wide(page);
    ok('optimize: 390 px wide, no sideways scroll on the summary or Heatmaps', a.doc <= a.vw && b.doc <= b.vw, JSON.stringify({ a, b }));
    await page.screenshot({ path: path.join(OUT, 'heatmaps-390.png'), fullPage: true });
    await ctx.close();
  }

  // Empty, 503 and failed reads.
  {
    const s = { signedIn: true, heat: true, heatEmpty: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/optimize/heatmaps', routes: routes(abList('empty')) });
    await page.waitForSelector('.pg-hm .empty');
    const t = await page.locator('#content').innerText();
    ok('heatmaps: no clicks yet is a plain empty state, with the device toggle still there', /No clicks recorded on any page in this period/.test(t) && await page.locator('.lseg[data-seg="hm-device"]').count() === 1 && !/undefined|NaN|null/.test(t), t.slice(0, 200));
    await go(page, '#/optimize'); await page.waitForSelector('.pg-op-area');
    const t2 = await page.locator('#content').innerText();
    ok('optimize: the summary with no data says what comes next', /No clicks recorded in this period yet/.test(t2) && /No tests yet/.test(t2), t2.slice(0, 300));
    await ctx.close();
  }
  {
    const s = { signedIn: true, heat: true, heatStatus: 503 };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/optimize/heatmaps', routes: routes(503) });
    await page.waitForSelector('.pg-hm .locked');
    const t = await page.locator('#content').innerText();
    ok('heatmaps: before the migration, the page says it needs a database update', /Heatmaps need a database update/.test(t) && /INSTALL\.md step 3/.test(t), t);
    await go(page, '#/optimize'); await page.waitForSelector('.pg-op .locked');
    const t2 = await page.locator('#content').innerText();
    ok('optimize: before the migration, the summary says Optimize needs a database update', /Optimize needs a database update/.test(t2), t2);
    await ctx.close();
  }
  {
    const s = { signedIn: true, heat: true, heatStatus: 503 };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/optimize', routes: routes(abList()) });
    await page.waitForSelector('.pg-op-area');
    const t = await page.locator('#content').innerText();
    ok('optimize: one read before the migration shows on its own card, the other card keeps its figures', /Needs a database update/.test(t) && /1\s+test running/.test(t), t);
    await ctx.close();
  }
  {
    const s = { signedIn: true, heat: true, heatStatus: 500 };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/optimize/heatmaps', routes: routes(abList()) });
    await page.waitForSelector('.pg-hm .card.err [data-retry]');
    ok('heatmaps: a failed read shows Retry', true);
    await ctx.close();
  }
}
