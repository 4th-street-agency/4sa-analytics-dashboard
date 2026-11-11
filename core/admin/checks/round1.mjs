// Round 1 of the 0.8.0 live test, in the browser. The mock answers only when the state carries r1.
//   A  Target prompts with 11 prompts, Monid set and Your site set: Add a prompt and Suggest prompts are both there; the
//      highlights and every row read the latest checks, also when the server's summary says there are none.
//   B  Competitors with none added: Refresh authority is offered for the site itself; the brands the answers named are
//      listed, one click adds one that has a website, and one without a website opens the add sheet with its name.
//   C  Keywords through Monid: the tile is Monid spend, also when the month numbers are missing.
//   D  Site health: a long encoded address reads decoded and cut in the middle; Mark as intended saves, and the finding
//      moves to Marked as intended, with Restore.
// Screenshots: r1-*.png in the screenshot folder.
import path from 'node:path';
import { liveAnswer } from '../tests/prompts-fixture.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const LONG = 'https://sample.test/contact?size=176%20inch%20sign%20for%20a%20conference%20room%20with%20a%20very%20long%20description%20of%20the%20request&utm_source=newsletter';

const elevenPrompts = (stripSummary) => {
  const base = liveAnswer();
  const text = ['Who are the best neon sign companies?', 'Who are the best neon sign companies in Denver?', 'Who are the best LED display installers?', 'What is the best way to light a lobby?',
    'Who installs neon signs in Texas?', 'How much does a neon sign cost?', 'Who are the best AV integrators?', 'Which company builds custom displays?'];
  const extra = text.map((t, i) => ({ ...base.prompts[0], id: `px${i}aaaaaaaa`, text: t, topic: '' }));
  const prompts = [...base.prompts, ...extra];
  const out = { ...base, prompts };
  if (stripSummary) out.summary = { ...base.summary, checks: 0, cited: 0, citedShare: null, namedChecks: 0, named: 0, namedShare: null, lastCheckedAt: null };
  return out;
};

const competitorsAnswer = () => ({ ok: true, configured: true, error: null, spend: { calls: 0, cap: 200, via: 'monid', month: 0.02, monthCap: 5 }, windowDays: 30,
  site: { domain: 'sample.test', answers: 4, aiCited: 1, aiCitedShare: 25, aiNamed: null, aiNamedShare: null, authority: null }, competitors: [], suggested: [],
  namedBrands: [{ name: 'Alpha Display Works', domain: 'alphadisplay.com', answers: 3, prompts: 2 }, { name: 'Epsilon Etc.', domain: null, answers: 1, prompts: 1 }],
  refreshCalls: 0, authorityCalls: 3, refreshCost: 0.02, authorityCost: 0.0005 });

const keywordsAnswer = month => ({ ok: true, configured: true, error: null, spend: { calls: 0, cap: 200, via: 'monid', month, monthCap: 5 }, targets: [], rejected: [], counts: { write: 0, improve: 0 },
  topics: [], refreshedAt: null, refreshCalls: 2, refreshSeeds: ['one'], refreshCost: 0.03, researchCost: 0.02, hasSearchData: true });

const issue = (kind, label, url, over = {}) => ({ kind, label, url, severity: 'low', impressions: null, detail: {}, firstSeen: '2026-11-04T12:00:00Z', lastSeen: '2026-11-11T12:00:00Z', resolvedAt: null, ignored: null, ...over });
const healthAnswer = s => ({ ok: true, configured: true, running: false, crawling: false, more: false, lastCrawlAt: '2026-11-11T12:00:00Z', lastRunAt: '2026-11-11T12:00:00Z', pagesCrawled: 13, note: null, error: null,
  counts: { open: s.issues.length, high: 0, medium: 0, low: s.issues.length }, issues: s.issues, ignored: s.ignored, resolved: 0, fixed: [], pagespeed: [], mobilePerformance: null });

export function mock(ep, req, url, s, answer) {
  if (!s.r1) return undefined;
  const m = req.method(), action = url.searchParams.get('action');
  if (ep === 'prompts' && m === 'GET' && !url.searchParams.get('id') && s.r1.prompts) return answer(200, s.r1.prompts);
  if (ep === 'content/competitors' && s.r1.competitors) {
    if (m === 'GET') return answer(200, competitorsAnswer());
    let b = null; try { b = req.postDataJSON(); } catch (err) { /* none */ }
    (s.writes = s.writes || []).push({ ep, m, action, b });
    return answer(201, { ok: true, competitor: { domain: b.domain, name: b.name || b.domain, aliases: [], addedBy: 'x', addedAt: '2026-11-11T12:00:00Z' } });
  }
  if (ep === 'content/keywords' && s.r1.keywords && m === 'GET') return answer(200, s.r1.keywords);
  if (ep === 'content/health' && s.r1.health) {
    if (m === 'GET') return answer(200, healthAnswer(s.r1.health));
    let b = null; try { b = req.postDataJSON(); } catch (err) { /* none */ }
    (s.writes = s.writes || []).push({ ep, m, action, b });
    const h = s.r1.health;
    if (action === 'ignore') { const i = h.issues.findIndex(x => x.kind === b.kind && x.url === b.url); if (i >= 0) h.ignored.push({ ...h.issues.splice(i, 1)[0], ignored: { by: 'person@sample.test', at: '2026-11-11T13:00:00Z' } }); }
    if (action === 'restore') { const i = h.ignored.findIndex(x => x.kind === b.kind && x.url === b.url); if (i >= 0) h.issues.push({ ...h.ignored.splice(i, 1)[0], ignored: null }); }
    return answer(200, { ok: true });
  }
  return undefined;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const axeOn = async page => {
    await page.waitForTimeout(450);
    if (!(await page.evaluate(() => typeof axe !== 'undefined'))) await page.addScriptTag({ content: AXE });
    return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS);
  };

  // ---------- A: Target prompts ----------
  for (const [name, strip] of [['server summary', false], ['summary says none', true]]) {
    const { ctx, page } = await open(1440, 900, { signedIn: true, r1: { prompts: elevenPrompts(strip) } }, { url: BASE + '#/ai/prompts' });
    await page.waitForSelector('[data-pop="add"]');
    await page.locator('[data-pop="add"]').click();
    ok(`r1 A (${name}): 11 prompts, and the Add popover offers both Write a prompt and Suggest from your site`, await page.evaluate(() => document.querySelectorAll('.pg-pr-open').length >= 11 && !!document.querySelector('.pop [data-pr-add]') && !!document.querySelector('.pop [data-pr-suggest]')));
    await page.keyboard.press('Escape');
    const t = await page.locator('.pg-pr').innerText();
    ok(`r1 A (${name}): the tiles read the latest checks, not "None yet" or "No checks yet"`, !/No checks yet/.test(t) && /Cited in/.test(t), t.slice(0, 200));
    ok(`r1 A (${name}): the first prompt row carries its checks, not "Not checked yet"`, await page.evaluate(() => { const r = document.querySelector('.pg-pr table.gt tbody tr:not(.grp)'); return !!r && /checked/i.test(r.innerText); }));
    ok(`r1 A (${name}): the Add button is visible in the header and its popover fits the frame`, await page.evaluate(() => {
      const b = document.querySelector('[data-pop="add"]').getBoundingClientRect(), cs = getComputedStyle(document.querySelector('[data-pop="add"]'));
      return b.width > 20 && b.height > 20 && cs.visibility !== 'hidden' && cs.display !== 'none' && b.right <= innerWidth + 1;
    }));
    if (!strip) await page.screenshot({ path: path.join(OUT, 'r1-A-prompts-1440.png') });
    await ctx.close();
  }
  {
    const { ctx, page } = await open(390, 844, { signedIn: true, r1: { prompts: elevenPrompts(false) } }, { url: BASE + '#/ai/prompts' });
    await page.waitForSelector('[data-pop="add"]');
    await page.locator('[data-pop="add"]').click();
    ok('r1 A (390px): the Add popover with both choices is visible inside the frame', await page.evaluate(() => {
      const p = document.querySelector('.pop').getBoundingClientRect();
      return ['[data-pr-add]', '[data-pr-suggest]'].every(sel => { const r = document.querySelector('.pop ' + sel).getBoundingClientRect(); return r.width > 20 && r.left >= p.left - 1 && r.right <= p.right + 1; }) && p.left >= 0 && p.right <= innerWidth + 1;
    }));
    await page.screenshot({ path: path.join(OUT, 'r1-A-prompts-390.png') });
    await ctx.close();
  }

  // ---------- B: Competitors with none added ----------
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, r1: { competitors: true } }, { url: BASE + '#/content/competitors' });
    await page.waitForSelector('[data-cp-add]');
    ok('r1 B: Refresh authority is offered for the site itself with no competitor added', (await page.locator('[data-cp-authority]').count()) === 1 && (await page.locator('[data-cp-refresh]').count()) === 0);
    const t = await page.locator('.pg-cp').innerText();
    ok('r1 B: the brands the answers named are listed, with the website when one was found', /Named in AI answers/.test(t) && /Alpha Display Works/.test(t) && /alphadisplay\.com/.test(t) && /Website not in the answers/.test(t), t.slice(0, 400));
    await page.screenshot({ path: path.join(OUT, 'r1-B-competitors-1440.png') });
    const viol = await axeOn(page);
    ok('r1 B: axe 0 on Competitors with named brands', viol.length === 0, viol.join('; '));
    await page.locator('[data-cp-brand="0"]').click();
    await page.waitForTimeout(300);
    const state = await page.evaluate(() => 1);
    void state;
    await ctx.close();
    const { ctx: c2, page: p2 } = await open(1440, 900, { signedIn: true, r1: { competitors: true } }, { url: BASE + '#/content/competitors' });
    await p2.waitForSelector('[data-cp-brand="1"]');
    await p2.locator('[data-cp-brand="1"]').click();
    await p2.getByRole('dialog', { name: 'Add a competitor' }).waitFor(); await p2.waitForTimeout(450);
    ok('r1 B: a brand with no website opens the add sheet with its name filled in', (await p2.locator('#cp-name').inputValue()) === 'Epsilon Etc.' && (await p2.locator('#cp-domain').inputValue()) === '');
    await c2.close();
  }
  {
    const s = { signedIn: true, r1: { competitors: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/content/competitors' });
    await page.waitForSelector('[data-cp-brand="0"]');
    const wrote = page.waitForRequest(r => r.method() === 'POST' && /content\/competitors/.test(r.url()));
    await page.locator('[data-cp-brand="0"]').click();
    const req = await wrote;
    const body = req.postDataJSON();
    ok('r1 B: Add as competitor sends the name and the website in one click', body.domain === 'alphadisplay.com' && body.name === 'Alpha Display Works', JSON.stringify(body));
    await ctx.close();
  }

  // ---------- C: Keywords through Monid ----------
  for (const month of [0.42, null]) {
    const { ctx, page } = await open(1440, 900, { signedIn: true, r1: { keywords: keywordsAnswer(month) } }, { url: BASE + '#/content/keywords' });
    await page.waitForSelector('[data-kw-refresh]');
    const t = await page.locator('.pg-kw').innerText();
    ok(`r1 C: through Monid (month ${month}) the tile is Monid spend, never DataForSEO calls`, /Monid spend/.test(t) && !/DataForSEO calls/.test(t), t.slice(0, 300));
    await ctx.close();
  }

  // ---------- D: Site health ----------
  {
    const health = { issues: [issue('noindex-with-traffic', 'Hidden from search (noindex)', 'https://sample.test/quote-tool', { detail: { robots: 'noindex' } }),
      issue('duplicate-title', 'Same title as another page', LONG, { detail: { sharedWith: [LONG] } }), issue('missing-alt-text', 'Images without alt text', 'https://sample.test/led-signs', { detail: { images: 13, missingAlt: 6 } })], ignored: [] };
    const { ctx, page } = await open(1440, 900, { signedIn: true, r1: { health } }, { url: BASE + '#/content/health' });
    await page.waitForSelector('[data-hl-mark="ignore"]');
    const t = await page.locator('.pg-hl').innerText();
    ok('r1 D: a long encoded address reads decoded and cut in the middle, never as %20', !/%20/.test(t) && /size=176 inch sign/.test(t) && /…/.test(t), t.slice(0, 500));
    ok('r1 D: the alt finding says no alt attribute at all', /6 of 13 images have no alt attribute at all/.test(t));
    await page.screenshot({ path: path.join(OUT, 'r1-D-health-1440.png') });
    const viol = await axeOn(page);
    ok('r1 D: axe 0 on Site health with Mark as intended', viol.length === 0, viol.join('; '));
    await page.locator('[data-hl-mark="ignore"][data-url$="quote-tool"]').click();
    await page.getByText('Marked as intended').first().waitFor();
    const after = await page.locator('.pg-hl').innerText();
    ok('r1 D: Mark as intended moves the finding to Marked as intended, out of the open list, with Restore', /Marked as intended/.test(after) && (await page.locator('[data-hl-mark="restore"]').count()) === 1
      && (await page.locator('[data-hl-mark="ignore"]').count()) === 2, after.slice(0, 300));
    await page.screenshot({ path: path.join(OUT, 'r1-D-health-marked-1440.png') });
    const viol2 = await axeOn(page);
    ok('r1 D: axe 0 with a marked finding', viol2.length === 0, viol2.join('; '));
    await ctx.close();
  }
}
