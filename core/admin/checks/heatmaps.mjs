// Optimize and Heatmaps (#/optimize, #/optimize/heatmaps; page-optimize.js and page-heatmaps.js over
// GET /admin/api/heatmaps). The mock answers only when the state carries heat, from fixtures/optimize.mjs. A small test
// page is served at /pricing through page.route, so the frame loads and the heat is drawn; /denied answers with
// X-Frame-Options: DENY, so the framing-refused message shows. Covers the menu order, the summary cards, the frame, the
// canvas, the fallback note, the fold lines, the side list, the page picker and the device toggle (each refetches),
// the names (from the answer, then refined from the open page, never from a field's value), the notes, the sizes per
// device, the small sample and running test lines, an answer without the new fields, the 503 and empty states, axe in
// light and dark, and 390 px with no sideways scroll.
import path from 'node:path';
import { groupRows } from '../../server/heat-elements.ts';
import { treeOf } from '../../server/html-tree.ts';
import { abList, heatEmpty, heatFull, heatOld, heatSmall } from '../fixtures/optimize.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
// iframes: false, so axe does not wait on the site's page in the frame (it is the site's, not the dashboard's).
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run({ exclude: [['iframe']] }, { iframes: false, runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const wide = page => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
// The test page's clicks over its four pages, as the fixture sums them.
const PAGES_TOTAL = heatFull().pages.reduce((a, p) => a + p.clicks, 0);
const DEV = heatFull().devices;
const MIGRATE = 'Heatmaps need the database migration. Run it (INSTALL.md step 3), then reload.';

const TEST_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pricing</title><style>
body { margin: 0; font: 16px/1.4 system-ui, sans-serif; color: #111; }
nav { display: flex; gap: 24px; padding: 20px 32px; } .hero { height: 520px; display: grid; place-items: center; background: #eef1f6; }
#hero-cta { padding: 14px 26px; background: #111; color: #fff; text-decoration: none; border-radius: 8px; }
.plans { height: 900px; padding: 40px 32px; } [data-plan] { width: 260px; padding: 20px; border: 1px solid #ccc; border-radius: 12px; }
form { padding: 40px 32px; } footer { height: 600px; background: #f4f4f4; }
</style></head><body><nav><a href="/">Home</a><a href="/pricing">Pricing</a><a href="/contact">Contact</a><button type="button" aria-label="Open menu"><svg width="10" height="10"></svg></button></nav>
<p>&lt;b&gt;Bold&lt;/b&gt;</p>
<section class="hero"><a id="hero-cta" href="/contact">Get a quote</a></section>
<section class="plans"><div data-plan="pro"><h2>Pro</h2><button type="button">Choose</button></div></section>
<form><label>Email address <input name="n" placeholder="you@sample.test" value="typed@sample.test"></label></form><footer><a href="/contact">Contact us</a><a href="/book"><span>Book</span><span>Book a call</span></a></footer>
<div id="parity"><label>Phone <input id="p1" aria-label="Mobile phone"></label>
<label for="b">Billing <input id="a"></label><label for="a">Address</label><input id="b">
<details><summary>Menu <input id="p4" aria-label="Search"></summary></details>
<section><h2></h2><h3>Plans</h3><a id="p5" href="#">Compare</a></section>
<a id="p6" href="#" title="Home"><img alt=" " src="data:,"><img alt="Logo" src="data:,"></a>
<a id="p7" href="#">${'word '.repeat(40)}</a>
<a id="p8" href="#">Visible<script>var hidden = 1;</script><template>tpl</template></a></div></body></html>`;

export function mock(ep, req, url, s, answer) {
  if (!s.heat || ep !== 'heatmaps') return undefined;
  const device = url.searchParams.get('device') || 'desktop', p = url.searchParams.get('path') || '/pricing';
  (s.heatGets = s.heatGets || []).push({ device, path: url.searchParams.get('path'), p: url.searchParams.get('p'), labels: url.searchParams.get('labels') });
  if (s.heatStatus) return answer(s.heatStatus, { ok: false, message: MIGRATE });
  if (s.heatEmpty) return answer(200, heatEmpty(device));
  if (s.heatAns) return answer(200, s.heatAns(device, p));
  return answer(200, s.heatSmall ? heatSmall(p) : s.heatOld ? heatOld(device, p) : heatFull(device, p, s.heatExtra || []));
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
// The middle of the heat from the top of the page, in page px.
const heatCenter = page => page.evaluate(() => {
  const cv = document.querySelector('[data-hm-heat]'), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let sum = 0, n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i]) { sum += Math.floor(i / 4 / cv.width); n++; }
  return n ? Math.round(sum / n * parseFloat(cv.style.height) / cv.height) : -1;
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
      m.cards.length === 2 && /^Heatmaps Open/.test(m.cards[0]) && m.cards[0].includes(`${PAGES_TOTAL.toLocaleString('en-US')} clicks on 4 pages`) && /^A\/B tests Open/.test(m.cards[1]) && /1 test running, of 5 at once\. 1 draft, 1 finished\./.test(m.cards[1]) && /Variant B, 87% likely to be best/.test(m.cards[1]),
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
    ok('heatmaps: fold lines at 25, 50, 75 and 100%, with the share of pageviews', m.folds.join('|') === '92% of pageviews reached here|61% of pageviews reached here|34% of pageviews reached here|18% of pageviews reached here', m.folds.join('|'));
    // The names: from the answer, then refined from the open page. Counts and order never change.
    await page.waitForFunction(() => [...document.querySelectorAll('.hm-el-n')].some(x => x.textContent === 'Pricing (top menu)'), null, { timeout: 5000 }).catch(() => {});
    const L = await page.evaluate(() => ({
      rows: [...document.querySelectorAll('.hm-el')].map(b => ({ name: b.querySelector('.hm-el-n').textContent, count: b.querySelector('.hm-el-v b').textContent, notes: (b.querySelector('.hm-el-note') || { textContent: '' }).textContent, path: b.querySelector('.hm-el-s').textContent, bold: b.querySelectorAll('.hm-el-n b').length })),
      sizes: (document.querySelector('[data-hm-sizes]') || { innerText: '' }).innerText.replace(/\s+/g, ' ').trim(),
      pick: [...document.querySelectorAll('[data-hm-page] option')].map(o => o.textContent),
      small: !!document.querySelector('[data-hm-small]'), running: (document.querySelector('[data-hm-running]') || { innerText: '' }).innerText.replace(/\s+/g, ' ').trim(),
      hint: (document.querySelector('.hm-hint') || { textContent: '' }).textContent, text: document.querySelector('#content').innerText, html: document.querySelector('.pg-hm').outerHTML,
      rowText: [...document.querySelectorAll('.hm-el')].map(b => b.innerText.replace(/\s+/g, ' '))
    }));
    const by = n => L.rows.find(r => r.name === n);
    const want = heatFull('desktop', '/pricing').elements;
    ok('heatmaps: each row shows the name the server gave, and the path under it', by('Get a quote') && by('Get a quote').path === '#hero-cta' && L.rows[0].name === 'Get a quote', JSON.stringify(L.rows.slice(0, 3)));
    ok('heatmaps: a name the page can give replaces an approximate one: top menu link, footer link, section button, field by its label',
      !!by('Pricing (top menu)') && !!by('Contact (top menu)') && !!by('Contact us (footer)') && !!by('Choose (Pro)') && !!by('Email address'), L.rows.map(r => r.name).join(' | '));
    ok('heatmaps: counts and order are the server\'s, however the names were refined', L.rows.map(r => r.count).join() === want.map(e => e.count.toLocaleString('en-US')).join() && L.rows.map(r => r.path).join() === want.map(e => e.s).join(), L.rows.map(r => `${r.name}=${r.count}`).join(' | '));
    ok('heatmaps: a name that stays approximate says "Approximate name", a refined or exact one does not',
      /Approximate name/.test(by('Link 1, in section 1').notes) && !/Approximate name/.test(by('Pricing (top menu)').notes) && !/Approximate name/.test(by('Get a quote').notes), JSON.stringify(L.rows.map(r => [r.name, r.notes])));
    ok('heatmaps: a click on a non-interactive element says so, in words', /Clicks on a non-interactive element/.test(by('<b>Bold</b>').notes) && !/non-interactive/.test(by('Get a quote').notes), JSON.stringify(by('<b>Bold</b>')));
    ok('heatmaps: a name holding markup shows as text, with no element made from it', by('<b>Bold</b>').bold === 0 && L.rows.some(r => r.name === '<b>Bold</b>'), JSON.stringify(by('<b>Bold</b>')));
    ok('heatmaps: a form field is named from its label, and what was typed never reaches the dashboard', !!by('Email address') && !/typed@/.test(L.html) && !/typed@/.test(L.text), L.html.length + '');
    ok('heatmaps: the sizes line, per device, under the device buttons', L.sizes === `Desktop ${DEV.desktop.clicks} clicks, ${DEV.desktop.views} pageviews. Tablet ${DEV.tablet.clicks} clicks, ${DEV.tablet.views} pageviews. Mobile ${DEV.mobile.clicks} clicks, ${DEV.mobile.views} pageviews.`, L.sizes);
    ok('heatmaps: the page picker says the clicks are for all devices', L.pick[0] === `/pricing, ${DEV.desktop.clicks + DEV.tablet.clicks + DEV.mobile.clicks} clicks, all devices` && L.pick.every(t => /clicks, all devices$/.test(t)), L.pick.join(' | '));
    ok('heatmaps: no small sample note with enough data; the running test is named', !L.small && L.running === 'The A/B test Pricing headline is running on this page, so clicks on its versions are mixed here.', JSON.stringify({ small: L.small, running: L.running }));
    // A name built in the frame is the name the server builds from the same HTML.
    const PARITY = [['nav:nth-of-type(1) > a:nth-of-type(2)', false], ['footer:nth-of-type(1) > a:nth-of-type(1)', false], ['section:nth-of-type(2) > div:nth-of-type(1) > button:nth-of-type(1)', false], ['form:nth-of-type(1) > label:nth-of-type(1) > input:nth-of-type(1)', true], ['#hero-cta', false], ['footer:nth-of-type(1) > a:nth-of-type(2)', false], ['nav:nth-of-type(1) > button:nth-of-type(1)', false], ['#p1', true], ['#a', true], ['#p4', true], ['#p5', false], ['#p6', false], ['#p7', false], ['#p8', false]];
    const server = PARITY.map(([sel, field]) => { const r = groupRows([{ s: sel, field, n: 1 }], 1, treeOf(TEST_PAGE)); return r[0].labelExact ? r[0].label : null; });
    const browser = await page.evaluate(sels => { const f = document.querySelector('[data-hm-frame]').contentDocument; return sels.map(sel => Proto.opt.nameOf(f, f.querySelector(sel))); }, PARITY.map(p => p[0]));
    ok('heatmaps: a name built in the frame equals the server\'s for the same HTML: top menu link, footer link, section button, field, id, two labels in one link, a button with only an aria-label, a field named as itself in a label or a summary, label[for] before the wrapping label, the first heading with text, the first alt that is not blank, a name cut at 80, and no text from script or template', server.every(Boolean) && JSON.stringify(server) === JSON.stringify(browser), JSON.stringify({ server, browser }));
    // The figures agree with each other on screen: three devices make the page, the chosen device makes the list, and the
    // list makes the total.
    const N = t => +String(t).replace(/,/g, '');
    const sz = /Desktop ([\d,]+) clicks, ([\d,]+) pageviews\. Tablet ([\d,]+) clicks, ([\d,]+) pageviews\. Mobile ([\d,]+) clicks, ([\d,]+) pageviews\./.exec(L.sizes) || [];
    const pg = /, ([\d,]+) clicks, all devices$/.exec(L.pick[0]) || [];
    const head = await page.evaluate(() => ({ list: (document.querySelector('.hm-side .card .chead, .hm-side .card header') || document.querySelector('.hm-side .card')).innerText, scroll: [...document.querySelectorAll('.hm-side .card')][1].innerText }));
    const listTotal = N((/([\d,]+) clicks/.exec(head.list) || [])[1]), views = N((/([\d,]+) pageviews/.exec(head.scroll) || [])[1]);
    ok('heatmaps: on screen, three devices add up to the page, the chosen device to the list, and the list rows to its total, with its pageviews in the scroll card',
      N(sz[1]) + N(sz[3]) + N(sz[5]) === N(pg[1]) && N(sz[1]) === listTotal && L.rows.reduce((a, r) => a + N(r.count), 0) === listTotal && N(sz[2]) === views, JSON.stringify({ sz: sz.slice(1), pg: pg[1], listTotal, views }));
    ok('heatmaps: the hint under the list', L.hint === 'Names come from the page as it is now. Select one to find it on the page.', L.hint);
    ok('heatmaps: pageviews, never visits, anywhere on the page', !/\bvisit/i.test(L.text), (L.text.match(/.{20}\bvisit.{10}/i) || [''])[0]);
    ok('heatmaps: nothing shows undefined, NaN or null', !/undefined|NaN|\bnull\b/.test(L.text), L.text.slice(0, 200));
    ok('heatmaps: this page asks for names (labels=1) on every read; the Optimize summary read above is exactly heatmaps?p=28', s.heatGets.length > 0 && s.heatGets.every(g => g.labels === '1'), JSON.stringify(s.heatGets));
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

  // After a redesign: a complete path is looked for from body only, and a click row never takes a field's name.
  {
    const DEEP = 'div:nth-of-type(1) > button:nth-of-type(1)';
    const extra = [
      { s: DEEP, rx: 0.5, ry: 0.5, x: 0.5, y: 900, h: 2400, n: 5, meta: { label: 'Button 1, in box 1', labelExact: false, interactive: 'unknown' } },
      { s: 'form:nth-of-type(1) > label:nth-of-type(1) > input:nth-of-type(1)', rx: 0.5, ry: 0.5, x: 0.4, y: 1860, h: 2400, n: 4, meta: { label: 'Field 1, in label', labelExact: false, interactive: 'unknown' } }
    ];
    const s = { signedIn: true, heat: true, heatExtra: extra };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/optimize/heatmaps?path=/pricing', routes: routes(abList()) });
    await drawn(page);
    await page.waitForFunction(() => [...document.querySelectorAll('.hm-el-n')].some(x => x.textContent === 'Pricing (top menu)'), null, { timeout: 5000 }).catch(() => {});
    const rows = await page.evaluate(() => [...document.querySelectorAll('.hm-el')].map(b => ({ name: b.querySelector('.hm-el-n').textContent, notes: (b.querySelector('.hm-el-note') || { textContent: '' }).textContent, path: b.querySelector('.hm-el-s').textContent })));
    const deep = rows.find(r => r.path === DEEP);
    const field = rows.filter(r => r.path.endsWith('input:nth-of-type(1)'));
    ok('heatmaps: a complete path whose only match is deeper in the page stays approximate, with the server\'s words', !!deep && deep.name === 'Button 1, in box 1' && /Approximate name/.test(deep.notes), JSON.stringify(deep));
    ok('heatmaps: a click row whose path now leads to an input stays approximate, and so does a field row it cannot be told from', field.length === 2 && field.every(r => r.name === 'Field 1, in label' && /Approximate name/.test(r.notes)), JSON.stringify(field));
    await page.locator('.hm-el', { has: page.locator(`.hm-el-s:text-is("${DEEP}")`) }).click();
    const note = await page.locator('[data-hm-notes]').innerText();
    ok('heatmaps: selecting a complete path with no match from body says it is not on the page any more, and outlines nothing', /Button 1, in box 1 is not on the page any more/.test(note) && await page.evaluate(() => document.querySelector('[data-hm-mark]').hidden), note);
    await ctx.close();
  }

  // ---- Names and outlines only from the right page, and only when the page agrees ----
  {
    const origin = new URL(BASE).origin;
    const doc = b => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><style>body{margin:0}a,button,div,p{display:block;min-height:24px}</style></head><body>${b}</body></html>`;
    const D = 'div:nth-of-type(1) > ';
    const el = (s, label, o = {}) => ({ s, count: o.count || 5, share: 0.1, label, labelExact: !!o.exact, interactive: o.interactive || 'unknown' });
    const answer = (p, elements, o = {}) => (device, asked) => ({ ...heatFull(device, p), path: p, elements, names: o.names || 'page', small: false, runningTest: null,
      clicks: (o.clicks || elements.map(e => ({ s: e.s, rx: 0.5, ry: 0.5, x: 0.5, y: 100, h: 1000, n: e.count }))), total: elements.reduce((a, e) => a + e.count, 0), ...(o.over || {}) });
    // One scenario: open the page for the answer, let the frame settle (and any late script), read every row.
    const scene = async (p, elements, routes, o = {}) => {
      const s = { signedIn: true, heat: true, heatAns: answer(p, elements, o) };
      const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/optimize/heatmaps?path=' + p, routes: async pg => { await routes(pg); await abRoute(abList())(pg); } });
      await page.waitForFunction(() => { const st = document.querySelector('[data-hm-stage]'); return st && st.classList.contains('ready'); }, null, { timeout: 9000 });
      await page.waitForTimeout(o.wait || 1000);
      const rows = await page.evaluate(() => [...document.querySelectorAll('.hm-el')].map(b => ({ name: b.querySelector('.hm-el-n').textContent, note: (b.querySelector('.hm-el-note') || { textContent: '' }).textContent, path: b.querySelector('.hm-el-s').textContent, count: b.querySelector('.hm-el-v b').textContent })));
      return { ctx, page, rows, notes: await page.locator('[data-hm-notes]').innerText() };
    };
    const at = (u, body, status = 200) => pg => pg.route(`${origin}${u}**`, r => r.fulfill({ status, contentType: 'text/html', body: doc(body) }));
    const MAIN = 'main:nth-of-type(1) > a:nth-of-type(1)';

    // 1. The frame ended on another page: nothing is taken from it.
    {
      const r = await scene('/old', [el(MAIN, 'Link 1, in main area')], async pg => {
        // The page moves on by itself: a mocked 301 would send the browser to the real server, which has no /new.
        await pg.route(`${origin}/old**`, x => x.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><script>location.replace("/new")</script>' }));
        await at('/new', '<main><a href="/">Back to home</a><p style="height:900px">New page</p></main>')(pg);
      }, { clicks: [{ s: MAIN, rx: 0.5, ry: 0.5, x: 0.5, y: 500, h: 1000, n: 5 }] });
      ok('heatmaps: a page that redirected to another page gives no names: the row stays as sent, approximate, and the page says where it ended',
        r.rows[0].name === 'Link 1, in main area' && /Approximate name/.test(r.rows[0].note) && /ended on \/new, not \/old/.test(r.notes), JSON.stringify({ rows: r.rows, notes: r.notes }));
      ok('heatmaps: the redirect check really shows the other page', await r.page.evaluate(() => document.querySelector('[data-hm-frame]').contentDocument.querySelector('main > a').textContent) === 'Back to home');
      // The link sits in the top 24 px of /new; the click was recorded at 500 px.
      const y = await heatCenter(r.page);
      ok('heatmaps: after a redirect a click is drawn at its recorded page position, not at the other page\'s element', Math.abs(y - 500) < 12, String(y));
      await r.ctx.close();
    }
    // 1b. The server could not read the page (a 404, say): the frame's page is not trusted either.
    {
      const r = await scene('/gone', [el(MAIN, 'Link 1, in main area')], at('/gone', '<main><h1>Page not found</h1><a href="/">Back to home</a></main>', 404), { names: 'path' });
      ok('heatmaps: when the server could not read the page (names is path), the frame gives no names, even on a page that answered', r.rows[0].name === 'Link 1, in main area' && /Approximate name/.test(r.rows[0].note), JSON.stringify(r.rows));
      await r.ctx.close();
    }
    // 2. A click row whose path now leads to an input, with no field row to match it.
    {
      const r = await scene('/f', [el('#email', '#email')], at('/f', '<form><div><input id="email" aria-label="Email address"></div></form>'));
      ok('heatmaps: a lone click row whose path now leads to an input is not named after the input', r.rows[0].name === '#email' && /Approximate name/.test(r.rows[0].note), JSON.stringify(r.rows));
      await r.ctx.close();
    }
    // 3. An exact name the open page contradicts keeps the server's label and says approximate.
    {
      const r = await scene('/ban', [el('nav:nth-of-type(1) > a:nth-of-type(1)', 'Pricing (top menu)', { exact: true }), el('nav:nth-of-type(1) > a:nth-of-type(2)', 'Pricing (top menu)', { exact: true, count: 4 })],
        at('/ban', '<nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav>'));
      ok('heatmaps: an exact name the page contradicts keeps the server\'s label, with the note; one the page agrees with has none',
        r.rows[0].name === 'Pricing (top menu)' && /Approximate name/.test(r.rows[0].note) && r.rows[1].name === 'Pricing (top menu)' && !/Approximate name/.test(r.rows[1].note), JSON.stringify(r.rows));
      await r.ctx.close();
    }
    // 4. Two cards with deep buttons share one path: select one, and the other is never outlined.
    {
      const card = t => `<section>${'<div>'.repeat(5)}<button>${t}</button>${'</div>'.repeat(5)}</section>`;
      const S = D.repeat(5) + 'button:nth-of-type(1)';
      const outline = async (page, i) => { await page.locator('.hm-el').nth(i).click(); await page.waitForTimeout(250);
        return page.evaluate(() => { const m = document.querySelector('[data-hm-mark]'), d = document.querySelector('[data-hm-frame]').contentDocument; const t = parseFloat(m.style.top) + 4;
          return { hidden: m.hidden, hit: [...d.querySelectorAll('button')].filter(b => Math.abs(b.getBoundingClientRect().top - t) < 2).map(b => b.textContent), notes: document.querySelector('[data-hm-notes]').innerText }; }); };
      const r = await scene('/cards', [el(S, 'Buy Basic', { exact: true }), el(S, 'Buy Pro', { exact: true, count: 3 })], at('/cards', card('Buy Basic') + card('Buy Pro')));
      const second = await outline(r.page, 1), first = await outline(r.page, 0);
      ok('heatmaps: with two matches, the outline is the one the row names (Buy Pro, then Buy Basic), never the other', !second.hidden && second.hit.join() === 'Buy Pro' && !first.hidden && first.hit.join() === 'Buy Basic', JSON.stringify({ second, first }));
      await r.ctx.close();
      const t = await scene('/twins', [el(S, 'Buy', { exact: true }), el(S, 'Buy', { exact: true, count: 3 })], at('/twins', card('Buy') + card('Buy')));
      const none = await outline(t.page, 0);
      ok('heatmaps: with two matches that share the name, nothing is outlined and the page says why', none.hidden && /This path matches more than one place on the page, so it cannot be pointed out\./.test(none.notes), JSON.stringify(none));
      await t.ctx.close();
    }
    // 6. A path unique at load and ambiguous a moment later goes back to the server's row.
    {
      const body = `<section>${'<div>'.repeat(5)}<a>First</a>${'</div>'.repeat(5)}</section><script>setTimeout(()=>{const s=document.querySelector("section");const c=s.cloneNode(true);c.querySelector("a").textContent="Second";document.body.appendChild(c)},250)</script>`;
      const r = await scene('/late', [el(D.repeat(5) + 'a:nth-of-type(1)', 'Link 1, in box 1')], at('/late', body), { wait: 1800 });
      ok('heatmaps: a path that was unique at load and matches twice later shows the server\'s name again, with the note', r.rows[0].name === 'Link 1, in box 1' && /Approximate name/.test(r.rows[0].note), JSON.stringify(r.rows));
      await r.ctx.close();
    }
    // 7. A path with an attribute value dropped has a length we do not know: left as sent.
    {
      const S = 'div[data-loader-instance-id] > a:nth-of-type(1)';
      const r = await scene('/w', [el(S, 'Link 1, in [data-loader-instance-id]', { interactive: 'no' })], at('/w', '<div data-loader-instance-id="q1"><a href="/">Widget link</a></div>'));
      ok('heatmaps: a path with a dropped attribute value is not refined or corrected', r.rows[0].name === 'Link 1, in [data-loader-instance-id]' && /Approximate name/.test(r.rows[0].note) && /non-interactive/.test(r.rows[0].note), JSON.stringify(r.rows));
      await r.ctx.close();
    }
    // 8. More things that act as controls: the note is corrected, never the name or the grouping.
    {
      const body = '<div id="t1" tabindex="0">Tab target</div><div id="t2" onclick="void 0">Click target</div><div role="tab"><span id="t3">Tab label</span></div><div id="t4">Plain</div><area id="t5" href="/x">';
      const r = await scene('/act', ['#t1', '#t2', '#t3', '#t4'].map((s, i) => el(s, s, { interactive: 'no', count: 9 - i })), at('/act', body));
      const note = id => r.rows.find(x => x.path === id).note;
      ok('heatmaps: tabindex, onclick and a tab role (on the element or an ancestor) are interactive, a plain div is not',
        !/non-interactive/.test(note('#t1')) && !/non-interactive/.test(note('#t2')) && !/non-interactive/.test(note('#t3')) && /non-interactive/.test(note('#t4')), JSON.stringify(r.rows));
      await r.ctx.close();
    }
    // 9. Clicks with no pageviews recorded: never "0 pageviews".
    {
      const r = await scene('/y', [el(MAIN, 'Go', { exact: true, count: 60 })], at('/y', '<main><a>Go</a></main>'), { over: {
        devices: { desktop: { clicks: 60, views: 0 }, tablet: { clicks: 0, views: 0 }, mobile: { clicks: 0, views: 0 } }, small: true,
        scroll: { views: 0, bands: [25, 50, 75, 100].map(pct => ({ pct, reached: 0, share: 0 })), reach: [{ pct: 10, reached: null, share: null }, { pct: 20, reached: null, share: null }] } } });
      const t = await r.page.evaluate(() => ({ sizes: document.querySelector('[data-hm-sizes]').innerText.replace(/\s+/g, ' '), small: document.querySelector('[data-hm-small]').innerText.replace(/\s+/g, ' '), text: document.querySelector('#content').innerText }));
      ok('heatmaps: a device with clicks and no pageviews says "pageviews not recorded", in the sizes line and the small sample note, with null reach accepted',
        /^Desktop 60 clicks, pageviews not recorded\. Tablet 0 clicks, 0 pageviews\./.test(t.sizes) && t.small === 'Small sample: pageviews not recorded and 60 clicks. Treat this as a hint, not a result.' && !/undefined|NaN|\bnull\b/.test(t.text) && !/\b60 clicks, 0 pageview/.test(t.sizes), JSON.stringify(t));
      await r.ctx.close();
    }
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

  // 390 px: no sideways scroll on the summary and the page. The page shows the most it can: a small sample and a running test.
  {
    const s = { signedIn: true, heat: true, heatSmall: true };
    const { ctx, page } = await open(390, 844, s, { url: BASE + '#/optimize', routes: routes(abList()) });
    await page.waitForSelector('.pg-op-area');
    const a = await wide(page);
    await go(page, '#/optimize/heatmaps?path=/pricing&device=mobile');
    await drawn(page);
    await page.waitForFunction(() => !document.querySelector('#main .ghost'));
    await page.waitForFunction(() => [...document.querySelectorAll('.hm-el-n')].some(x => x.textContent === 'Pricing (top menu)'), null, { timeout: 5000 }).catch(() => {});
    const b = await wide(page);
    const t = await page.evaluate(() => ({ small: (document.querySelector('[data-hm-small]') || { innerText: '' }).innerText.replace(/\s+/g, ' ').trim(), text: document.querySelector('#content').innerText,
      cut: [...document.querySelectorAll('.hm-el')].filter(e => e.scrollWidth > e.clientWidth + 1).length }));
    ok('optimize: 390 px wide, no sideways scroll on the summary or Heatmaps', a.doc <= a.vw && b.doc <= b.vw, JSON.stringify({ a, b }));
    ok('heatmaps: a small sample says so, with the numbers for the device', t.small === `Small sample: 75 pageviews and ${heatSmall().devices.mobile.clicks} clicks. Treat this as a hint, not a result.`, t.small);
    ok('heatmaps: at 390 px no row is wider than its card', t.cut === 0, String(t.cut));
    await page.screenshot({ path: path.join(OUT, 'heatmaps-390.png'), fullPage: true });
    await ctx.close();
  }

  // An answer without the new fields (a server before page names): the page works, and no undefined, NaN or null shows.
  {
    const s = { signedIn: true, heat: true, heatOld: true };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/optimize/heatmaps?path=/pricing', routes: routes(abList()) });
    await drawn(page);
    await page.waitForTimeout(500);
    const t = await page.evaluate(() => ({ text: document.querySelector('#content').innerText, rows: [...document.querySelectorAll('.hm-el-n')].map(x => x.textContent), n: document.querySelectorAll('.hm-el').length,
      sizes: !!document.querySelector('[data-hm-sizes]'), small: !!document.querySelector('[data-hm-small]'), running: !!document.querySelector('[data-hm-running]'), pick: document.querySelector('[data-hm-page] option').textContent }));
    ok('heatmaps: an answer without names, sizes or reach still draws the list and the page, with no undefined, NaN or null', t.n === 8 && !/undefined|NaN|\bnull\b/.test(t.text) && t.rows.every(r => r.length > 0), JSON.stringify(t.rows));
    ok('heatmaps: an answer without the new fields shows no sizes line, small note or running test note', !t.sizes && !t.small && !t.running, JSON.stringify(t));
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
