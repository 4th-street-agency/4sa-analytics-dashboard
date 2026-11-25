// An item opens its own card, never the page that lists it: a prompt on the AI search summary (its text or anywhere on
// its row) and under Cited instead of you, a suggestion on the Content summary, a query on Search Console, a page
// anywhere (its card on the Page map), and the pinned funnel. Also: Cited instead of you shows the top 3 sites and opens
// the rest in place, and a sheet opened away from its own page is styled there too.
import path from 'node:path';
import { promptsLive } from '../fixtures/round2.mjs';
import { mapFull } from '../fixtures/page-map.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
/** Five sites, the first cited for four prompts. */
export function promptsInstead() {
  const base = promptsLive(), texts = ['Who installs display walls near me?', 'How much does a display wall cost?', 'Who repairs display walls?', 'Which display wall lasts longest?', 'Do I need a permit for a display wall?'];
  const sites = [['a-rival.test', 4], ['b-rival.test', 3], ['c-rival.test', 2], ['d-rival.test', 1], ['e-rival.test', 1]];
  const prompts = texts.map((text, i) => ({ ...base.prompts[0], id: `il${String(i).padStart(8, '0')}`, text, topic: 'Walls', sub: 'Anywhere', instead: sites.filter(([, n]) => i < n).map(([d]) => d), competitors: [] }));
  return { ...base, prompts, losing: [], wins: {} };
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const axeRun = async page => { await page.addScriptTag({ content: AXE }); await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
  const hash = page => page.evaluate(() => location.hash.split('?')[0]);
  const closeSheet = async page => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.fx-host')); };
  const sheet = async page => { await page.waitForSelector('.fx-host.fx-open .fx'); await page.waitForTimeout(350); return page.locator('.fx').innerText(); };
  const small = (page, sel) => page.evaluate(s => Math.min(...[...document.querySelectorAll(s)].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().height))), sel);

  // AI search summary.
  for (const scheme of ['light', 'dark']) {
    const s = { signedIn: true, cs: 'full', u2: { prompts: promptsInstead() } };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai?p=28', scheme });
    await page.waitForSelector('.pg-ai-mini tbody tr');
    const first = page.locator('.pg-ai-mini tbody tr').first(), id = await first.locator('[data-pr-open]').getAttribute('data-pr-open');
    await first.locator('[data-pr-open]').click();
    await sheet(page);
    ok(`item links: a prompt on the AI search summary opens that prompt's card, on the same page (${scheme})`, /Target prompt/.test(await page.locator('.fx-head').innerText()) && await hash(page) === '#/ai' && s.hits.some(h => h.includes(`prompts?id=${id}`)), JSON.stringify([await hash(page), s.hits.slice(-3)]));
    await closeSheet(page);
    await first.locator('td').nth(1).click();
    await sheet(page);
    ok(`item links: a click anywhere else on its row does the same (${scheme})`, await hash(page) === '#/ai' && await page.locator('.fx').count() === 1);
    await closeSheet(page);
    ok(`item links: the Target prompts link still opens the list (${scheme})`, await page.locator('.pg-ai-sum a[href="#/ai/prompts"]').count() >= 1);
    const card = page.locator('.pz-instead');
    const t = await card.innerText();
    ok(`cited instead: three sites, two prompts each, and the count of all five (${scheme})`, /5 sites/.test(t) && (await card.locator('.pz-ci').count()) === 3 && (await card.locator('.pz-ci-p').count()) === 6 && /a-rival\.test\s*4 prompts/.test(t) && !/d-rival/.test(t), t);
    await card.locator('.pz-ci-p').first().click();
    await sheet(page);
    ok(`cited instead: a prompt opens that prompt's card (${scheme})`, await hash(page) === '#/ai' && /Target prompt/.test(await page.locator('.fx-head').innerText()));
    await closeSheet(page);
    await page.locator('[data-pr-instead]').click();
    ok(`cited instead: Show all 5 sites opens every site and prompt in place, and focus stays on the button (${scheme})`, (await card.locator('.pz-ci').count()) === 5 && (await card.locator('.pz-ci-p').count()) === 11
      && (await page.evaluate(() => document.activeElement.textContent)) === 'Show fewer' && await hash(page) === '#/ai');
    await page.screenshot({ path: path.join(OUT, `item-links-ai-all-${scheme}.png`), fullPage: true });
    await page.locator('[data-pr-instead]').click();
    ok(`cited instead: Show fewer closes it again (${scheme})`, (await card.locator('.pz-ci').count()) === 3 && /Show all 5 sites/.test(await card.innerText()));
    const pill = await page.evaluate(() => { const p = document.querySelector('.pg-ai-sum .pg-au-fr .pill'); if (!p) return null; const r = document.createRange(); r.selectNodeContents(p); return Math.round(p.getBoundingClientRect().width - r.getBoundingClientRect().width); });
    ok(`item links: a finding's severity pill is as wide as its text (${scheme})`, pill !== null && pill <= 24, String(pill));
    ok(`item links: every prompt target is 24px or more (${scheme})`, (await small(page, '.pg-ai-mini [data-pr-open], .pz-ci-p')) >= 24);
    await page.screenshot({ path: path.join(OUT, `item-links-ai-${scheme}.png`), fullPage: true });
    const v = await axeRun(page);
    ok(`item links: axe on the AI search summary, ${scheme}: 0 violations`, v.length === 0, v.join('; '));
    // Review all, opened on a page that is not the audit's own.
    await page.locator('[data-sum-review]').click();
    await sheet(page);
    await page.locator('.fx [data-next]').click(); // the second finding lists pages
    await page.waitForSelector('.fx .au-fs li a');
    const css = await page.evaluate(() => { const b = document.querySelector('.fx .au-fs'), ul = b.querySelector('ul'), a = b.querySelector('li a'); const g = e => e && getComputedStyle(e); return { gap: g(b).rowGap, list: g(ul).listStyleType, deco: g(a).textDecorationLine, h3: g(b.querySelector('h3')).fontSize, dup: (b.innerText.match(/Why it matters/g) || []).length }; });
    ok(`finding sheet: Review all on the AI search summary is laid out as on the audit page (${scheme})`, css.gap === '10px' && css.list === 'none' && css.deco === 'none' && css.h3 === '17px', JSON.stringify(css));
    await page.screenshot({ path: path.join(OUT, `item-links-finding-${scheme}.png`) });
    await ctx.close();
  }

  // Phone: the same card and row work, with no sideways scroll.
  {
    const { ctx, page } = await open(390, 844, { signedIn: true, cs: 'full', u2: { prompts: promptsInstead() } }, { url: BASE + '#/ai?p=28' });
    await page.waitForSelector('.pg-ai-mini tbody tr');
    const w = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok('item links: at 390px the AI search summary does not scroll sideways', w <= 0, String(w));
    await page.screenshot({ path: path.join(OUT, 'item-links-ai-390.png'), fullPage: true });
    await ctx.close();
  }

  // Content summary: a suggestion and a published item.
  {
    const s = { signedIn: true, cs: 'full', sg: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/content' });
    await page.waitForSelector('[data-cs-open]');
    const id = await page.locator('[data-cs-open]').first().getAttribute('data-cs-open');
    await page.locator('.pg-cs-items li').first().locator('.pill').click({ force: true });
    await sheet(page);
    ok('item links: a suggestion on the Content summary opens that suggestion, on the same page', /Suggestion/.test(await page.locator('.fx-head').innerText()) && await hash(page) === '#/content' && s.hits.some(h => h.includes(`content/suggestions?id=${id}`)), JSON.stringify(s.hits.slice(-4)));
    const styled = await page.evaluate(() => [...document.head.querySelectorAll('style[data-sheet]')].map(x => x.dataset.sheet));
    ok('item links: its sheet is styled there', styled.includes('suggestions'), JSON.stringify(styled));
    await page.screenshot({ path: path.join(OUT, 'item-links-suggestion-1440.png') });
    await closeSheet(page);
    ok('item links: every open suggestion and published item opens its own card', await page.evaluate(() => [...document.querySelectorAll('.pg-cs-items li')].every(li => li.querySelector('[data-cs-open]'))));
    await page.waitForTimeout(200);
    const v = await axeRun(page);
    ok('item links: axe on the Content summary: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
  }

  // Search Console: a query opens its card, a page goes to its card on the Page map.
  {
    const s = { signedIn: true, search: 'full' };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/content/search' });
    await page.waitForSelector('[data-gsc-q]');
    const q = await page.locator('[data-gsc-q]').first().getAttribute('data-gsc-q');
    await page.locator('[data-gsc-q]').first().click();
    await page.waitForSelector('.fx .mp-det');
    const t = await sheet(page);
    ok('item links: a query on Search Console opens that query\'s card', t.includes(q) && /Position/.test(t) && await hash(page) === '#/content/search', t.slice(0, 200));
    await closeSheet(page);
    ok('item links: the movers open theirs', await page.evaluate(() => [...document.querySelectorAll('.pg-gsc table')].filter(x => /Before/.test(x.textContent)).every(x => [...x.querySelectorAll('tbody tr')].every(r => r.querySelector('[data-gsc-q]')))));
    ok('item links: each page goes to its card on the Page map', await page.evaluate(() => [...document.querySelectorAll('.pg-gsc a.itemlink')].length > 0 && [...document.querySelectorAll('.pg-gsc a.itemlink')].every(a => /^#\/page-map\?page=%2F/.test(a.getAttribute('href')))));
    const v = await axeRun(page);
    ok('item links: axe on Search Console: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
  }

  // A page: from the Summary's Top pages to its card on the Page map, once.
  {
    const want = mapFull().pages.find(p => p.path !== '/').path;
    const s = { signedIn: true, pageMap: 'full' };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + `#/page-map?page=${encodeURIComponent(want.toUpperCase().toLowerCase() + '/')}` });
    await page.waitForSelector('.fx-detail');
    ok('item links: a link to a page opens that page\'s card on the Page map, a trailing slash or not', (await page.locator('.fx-head h2').innerText()) === want && !(await page.evaluate(() => location.hash)).includes('page='), await page.evaluate(() => location.hash));
    await closeSheet(page);
    await page.evaluate(() => Proto.rerender());
    await page.waitForTimeout(250);
    ok('item links: a redraw does not open it again', await page.locator('.fx-host').count() === 0);
    await page.evaluate(() => { location.hash = '#/page-map?page=%2Fnot-a-page'; });
    await page.waitForSelector('.fx-host.fx-open .fx');
    ok('item links: a page the map does not have says so', /not on the page map/.test(await page.locator('.fx').innerText()));
    await ctx.close();
    const sum = await open(1440, 900, { signedIn: true, pageMap: 'full' }, { url: BASE + '#/summary?p=28' });
    await sum.page.waitForSelector('.rows .itemlink');
    const r = await sum.page.evaluate(() => { const l = document.querySelector('.rows .itemlink'), row = l.closest('.r').getBoundingClientRect(), el = document.elementFromPoint(row.right - 4, row.top + 8); return { href: l.getAttribute('href'), whole: el === l }; });
    ok('item links: the whole row of a Top page is its link', /^#\/page-map\?page=/.test(r.href) && r.whole, JSON.stringify(r));
    await sum.page.locator('.rows .itemlink').first().click();
    await sum.page.waitForFunction(() => location.hash.startsWith('#/page-map'));
    ok('item links: it opens the Page map, not the Pages list', true);
    await sum.ctx.close();
  }

  // The pinned funnel: its card opens that funnel, even after another one was picked.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true }, { url: BASE + '#/summary?p=28' });
    await page.waitForSelector('.card[data-go^="traffic/funnels"]');
    const go = await page.locator('.card[data-go^="traffic/funnels"]').first().getAttribute('data-go');
    const name = (await page.locator('.card[data-go^="traffic/funnels"] .tg-name, .card[data-go^="traffic/funnels"] .fname').first().innerText()).trim();
    await page.evaluate(() => { location.hash = '#/traffic/funnels'; });
    await page.waitForSelector('[data-funnel-pick]');
    await page.locator('[data-funnel-pick]').last().click();
    await page.evaluate(() => { location.hash = '#/summary'; });
    await page.waitForSelector('.card[data-go^="traffic/funnels"]');
    await page.locator('.card[data-go^="traffic/funnels"] .lab').first().click();
    // The page before may still be fading out, so wait for this one's own state.
    const landed = await page.waitForFunction(n => location.hash.startsWith('#/traffic/funnels') && [...document.querySelectorAll('.fitem.on b')].some(b => b.textContent.trim() === n), name, { timeout: 8000 }).then(() => true, () => false);
    ok('item links: the pinned funnel\'s card opens that funnel', /funnel=/.test(go) && landed, JSON.stringify([go, name, await page.locator('.fitem.on b').allInnerTexts()]));
    await ctx.close();
  }
}
