// 0.8.0 follow-ups from a live Preview test:
//   A  Suggest prompts on Target prompts: the cost and the cap left before anything runs, a checklist with nothing
//      ticked, only the ticked ones added; a reason it cannot run said plainly. Keyboard, axe, 390px.
//   C  On a Preview with no site domain, What the checks look for says the checks look for this address and offers to
//      set the real domain.
//   D  Search Console with the API turned off in the Cloud project: the remedy is Turn on the API (a link to Google's
//      console with the project), Connect again stays as a second action, the error is said once, and nothing says the
//      first sync is coming or that a new site takes weeks; the same after a Sync now that failed. A user who can see
//      one property that is not Your site gets it in one click.
//   E  Search Console in Settings, Connections: connect (back to Settings), the fix, Sync now, Connect again and
//      Disconnect, and the reason when Google sent the person back without connecting.
// The mock answers only when the state carries b2. Screenshots: b2-*.png in the screenshot folder.
import path from 'node:path';
import { liveAnswer } from '../tests/prompts-fixture.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const PROJECT = '123456789012';
const ACTIVATE = `https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=${PROJECT}`;
const OFF_TEXT = `Turn on the Google Search Console API in Google Cloud project ${PROJECT}, wait a few minutes, then select Sync now.`;
const QUOTE = { cost: 0.0078, most: 0.0126, left: 4.58, cap: 5, error: null };
const SUGGESTIONS = ['Which company near me is best for this kind of work?', 'How much does a typical project cost?', 'What should I ask before hiring a provider?'];

const promptsWith = over => ({ ...liveAnswer(), suggest: QUOTE, ...over });
const searchAnswer = over => ({ ok: true, configured: true, connected: true, property: null, error: null, fix: null, reconnect: false, properties: [], siteFromHost: false,
  lastSyncAt: null, syncing: false, days: 28, from: '2026-09-21', to: '2026-10-18', prevFrom: '2026-08-24', prevTo: '2026-09-20',
  totals: { clicks: 0, impressions: 0, ctr: 0, position: null, prev: { clicks: 0, impressions: 0, ctr: 0, position: null } },
  byDay: Array(28).fill(0), queries: [], pages: [], devices: [], movers: { up: [], down: [] }, ...over });
const mod = (key, name, settings, o) => ({ key, name, settings, uses: `What ${name} turns on.`, ok: false, configured: false, set: false, detail: `Off. What ${name} turns on.`, ...o });
const modules = google => [
  mod('monid', 'Monid', 'MONID_API_KEY', { ok: true, configured: true, set: true, detail: 'Set.' }),
  mod('google', 'Google Search Console', 'GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET', google),
  mod('dataforseo', 'DataForSEO', 'DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD', { ok: true, configured: true, detail: 'Uses Monid.' })
];
const GOOGLE_OFF = { ok: false, configured: true, set: true, connected: true, property: null, account: 'owner@sample.test', lastSyncAt: null,
  detail: `${OFF_TEXT} ${ACTIVATE}`, fix: { text: OFF_TEXT, url: ACTIVATE }, reconnect: false, properties: [], siteFromHost: false };

export function mock(ep, req, url, s, answer) {
  if (!s.b2) return undefined;
  const m = req.method(), action = url.searchParams.get('action');
  if (ep === 'prompts' && m === 'POST' && action === 'suggest') {
    s.suggests = (s.suggests || 0) + 1;
    return s.b2.suggestFail ? answer(502, { ok: false, message: s.b2.suggestFail })
      : answer(200, { ok: true, suggestions: SUGGESTIONS, alreadyTracked: 1, understanding: 'A service business.', locality: '', pages: 3, cost: 0.0078, room: 48 });
  }
  if (ep === 'content/keywords' && s.b2.keywords && m === 'GET') return answer(200, s.b2.keywords);
  if (ep === 'content/search' && s.b2.search) {
    let b = null; try { b = req.postDataJSON(); } catch (err) { /* no body */ }
    if (m !== 'GET') (s.searchWrites = s.searchWrites || []).push({ method: m, action, body: b, query: url.search });
    if (m === 'POST' && action === 'sync') return answer(502, { ok: false, message: `The sync failed: ${OFF_TEXT} ${ACTIVATE}` });
    if (m === 'POST' && action === 'property') return answer(200, { ok: true, property: b.property, domain: 'sample.test' });
    if (m === 'DELETE') return answer(200, { ok: true });
    return answer(200, s.b2.search);
  }
  return undefined;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const axeOn = async (page, sel) => {
    await page.waitForTimeout(450);
    if (!(await page.evaluate(() => typeof axe !== 'undefined'))) await page.addScriptTag({ content: AXE });
    return page.evaluate(async ([s, tags]) => (await axe.run(document.querySelector(s) || document, { runOnly: { type: 'tag', values: tags } })).violations
      .map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), [sel, AXE_TAGS]);
  };
  const fits = page => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
  const PR = BASE + '#/ai/prompts';

  // ---------- A: Suggest prompts ----------
  {
    const s = { signedIn: true, b2: {}, prompts: promptsWith() };
    const { ctx, page } = await open(1440, 900, s, { url: PR });
    await page.waitForSelector('.pg-pr [data-pr-suggest]');
    ok('b2 A: Suggest prompts sits next to Add a prompt', await page.evaluate(() => { const a = document.querySelector('[data-pr-add]'), b = document.querySelector('[data-pr-suggest]'); return !!a && !!b && a.parentElement === b.parentElement; }));
    await page.locator('[data-pr-suggest]').focus(); await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog', { name: 'Suggest prompts' }); await dlg.waitFor(); await page.waitForTimeout(450);
    const t1 = await page.locator('.fx-host:last-child .fx').innerText();
    ok('b2 A: the confirm step names the estimated cost and what the Monid limit has left, and nothing has run',
      /Estimated cost: about \$0\.0078/.test(t1) && /at most \$0\.0126/.test(t1) && /\$4\.58 is left of this month's \$5\.00 Monid limit/.test(t1) && !s.suggests, t1);
    await page.screenshot({ path: path.join(OUT, 'b2-A-suggest-confirm-1440.png') });
    let v = await axeOn(page, '.fx');
    ok('b2 A: axe on the confirm step: 0 violations', v.length === 0, v.join('; '));
    await page.keyboard.press('Escape'); await page.waitForTimeout(350);
    ok('b2 A: Escape closes it and nothing is sent', await dlg.count() === 0 && !s.suggests);

    await page.locator('[data-pr-suggest]').click(); await dlg.waitFor(); await page.waitForTimeout(450);
    await dlg.getByRole('button', { name: 'Suggest prompts' }).click();
    await page.waitForSelector('.fx input[name="pr-sg"]');
    const boxes = page.locator('.fx input[name="pr-sg"]');
    ok('b2 A: the result is a checklist of the suggestions with none ticked, and focus on the first',
      await boxes.count() === 3 && await page.locator('.fx input[name="pr-sg"]:checked').count() === 0 && await page.evaluate(() => document.activeElement && document.activeElement.name === 'pr-sg'));
    ok('b2 A: it says how many pages it read, what it cost, and that a tracked one was left out', /Read 3 pages of your site\. It cost \$0\.0078\. 1 suggestion was already tracked/.test(await dlg.innerText()));
    v = await axeOn(page, '.fx');
    ok('b2 A: axe on the checklist: 0 violations', v.length === 0, v.join('; '));
    await page.locator('.fx [data-save]').click(); await page.waitForTimeout(150);
    ok('b2 A: adding with nothing ticked says so and adds nothing', /Tick at least one prompt/.test(await page.locator('.fx .err').innerText()) && !(s.promptWrites || []).some(w => w.method === 'POST' && !w.action));
    // Keyboard: Space ticks the focused box, Tab moves to the next.
    await boxes.nth(0).focus(); await page.keyboard.press('Space'); await page.keyboard.press('Tab'); await page.keyboard.press('Space');
    ok('b2 A: the button names how many are ticked', (await page.locator('.fx [data-save]').innerText()) === 'Add 2 prompts', await page.locator('.fx [data-save]').innerText());
    ok('b2 A: ticking a box clears the "Tick at least one" error', (await page.locator('.fx .err').innerText()).trim() === '' && await page.locator('.fx input[name="pr-sg"][aria-invalid]').count() === 0, await page.locator('.fx .err').innerText());
    await page.screenshot({ path: path.join(OUT, 'b2-A-suggest-checklist-1440.png') });
    await page.locator('.fx [data-save]').click();
    await page.waitForFunction(() => /Added 2 prompts/.test((document.querySelector('[data-pr-msg]') || {}).textContent || ''));
    const adds = (s.promptWrites || []).filter(w => w.method === 'POST' && !w.action).map(w => w.body.text);
    ok('b2 A: only the two ticked questions are added, with the default engines', adds.length === 2 && adds[0] === SUGGESTIONS[0] && adds[1] === SUGGESTIONS[1]
      && (s.promptWrites || []).filter(w => w.method === 'POST' && !w.action).every(w => w.body.engines.join() === 'chatgpt,perplexity,ai-mode'), JSON.stringify(adds));
    await ctx.close();

    // Dark, then the reasons it cannot run.
    const dk = await open(1440, 900, { signedIn: true, b2: {}, prompts: promptsWith() }, { scheme: 'dark', url: PR });
    await dk.page.waitForSelector('[data-pr-suggest]'); await dk.page.locator('[data-pr-suggest]').click();
    await dk.page.getByRole('dialog', { name: 'Suggest prompts' }).waitFor();
    v = await axeOn(dk.page, '.fx');
    ok('b2 A: axe on the confirm step, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();

    const nokey = await open(1440, 900, { signedIn: true, b2: {}, prompts: promptsWith({ suggest: { ...QUOTE, error: 'Add MONID_API_KEY in the hosting settings first. Suggestions are written by an AI engine on the site\'s own Monid account.' } }) }, { url: PR });
    await nokey.page.waitForSelector('[data-pr-suggest]'); await nokey.page.locator('[data-pr-suggest]').click();
    await nokey.page.waitForSelector('.fx .pg-pr-alert');
    ok('b2 A: without a Monid key the sheet says so plainly, with no button to run it', /Add MONID_API_KEY/.test(await nokey.page.locator('.fx .pg-pr-alert').innerText())
      && await nokey.page.locator('.fx [data-save]').isHidden() && (await nokey.page.locator('.fx-foot .quiet').innerText()) === 'Close');
    await nokey.ctx.close();

    const fail = await open(390, 800, { signedIn: true, b2: { suggestFail: 'The home page could not be read, so there is nothing to base suggestions on.' }, prompts: promptsWith() }, { url: PR });
    await fail.page.waitForSelector('[data-pr-suggest]'); await fail.page.locator('[data-pr-suggest]').click();
    await fail.page.getByRole('dialog', { name: 'Suggest prompts' }).waitFor(); await fail.page.waitForTimeout(450);
    const f0 = await fits(fail.page);
    ok('b2 A: at 390px the confirm step fits the width', f0.doc <= f0.vw, JSON.stringify(f0));
    await fail.page.locator('.fx [data-save]').click();
    await fail.page.waitForSelector('.fx .pg-pr-alert');
    ok('b2 A: a home page that cannot be read is said plainly', /The home page could not be read/.test(await fail.page.locator('.fx .pg-pr-alert').innerText()));
    await fail.ctx.close();

    const phone = await open(390, 800, { signedIn: true, b2: {}, prompts: promptsWith() }, { url: PR });
    await phone.page.waitForSelector('[data-pr-suggest]'); await phone.page.locator('[data-pr-suggest]').click();
    await phone.page.getByRole('dialog', { name: 'Suggest prompts' }).waitFor(); await phone.page.waitForTimeout(450);
    await phone.page.locator('.fx [data-save]').click(); await phone.page.waitForSelector('.fx input[name="pr-sg"]'); await phone.page.waitForTimeout(300);
    const m = await phone.page.evaluate(() => { const b = document.querySelector('.fx-body'); return { sideways: b.scrollWidth > b.clientWidth + 1, doc: document.documentElement.scrollWidth, vw: innerWidth,
      minH: Math.min(...[...document.querySelectorAll('.fx .pg-pr-checks label')].map(l => l.getBoundingClientRect().height)) }; });
    ok('b2 A: at 390px the checklist fits the width and each row is at least 24px tall', !m.sideways && m.doc <= m.vw && m.minH >= 24, JSON.stringify(m));
    await phone.page.screenshot({ path: path.join(OUT, 'b2-A-suggest-checklist-390.png') });
    await phone.ctx.close();
  }

  // ---------- B: the empty state names a neutral example and Suggest prompts ----------
  {
    const e = await open(1440, 900, { signedIn: true, b2: {}, prompts: promptsWith({ prompts: [], summary: { checks: 0 } }) }, { url: PR });
    await e.page.waitForSelector('.pg-pr .empty, .pg-pr [data-pr-suggest]');
    const t = await e.page.locator('.pg-pr').innerText();
    ok('b2 B: the empty state gives a neutral example and points to Suggest prompts', /which company near me is best for this kind of work/.test(t) && /Suggest prompts reads your own site/.test(t) && !/corporate videos/.test(t), t.slice(0, 400));
    await e.ctx.close();
  }

  // ---------- C: the Preview hint ----------
  {
    const preview = promptsWith({ settings: { domain: 'my-branch-abc123.vercel.app', domainFrom: 'host', brands: ['Sample Co'], country: 'US', cadence: 'weekly' } });
    const s = { signedIn: true, b2: {}, env: 'preview', prompts: preview, site: { ok: false, domain: 'my-branch-abc123.vercel.app', domainFrom: 'host', brands: ['Sample Co'], country: 'US' } };
    const { ctx, page } = await open(1440, 900, s, { url: PR });
    await page.waitForSelector('[data-pr-preview]');
    const t = await page.locator('[data-pr-preview]').innerText();
    ok('b2 C: on a Preview, the checks card says they look for this address and to set the real domain', /looks like a preview address/.test(t) && /my-branch-abc123\.vercel\.app/.test(t) && /Set your real domain/.test(t), t);
    await page.locator('[data-pr-preview]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT, 'b2-C-preview-hint-1440.png'), fullPage: true });
    const v = await axeOn(page, '.pg-pr');
    ok('b2 C: axe on Target prompts with the hint: 0 violations', v.length === 0, v.join('; '));
    // Your site is set in one place, Settings, Connections: the hint's link goes there and opens it, focus on the domain.
    await page.locator('[data-pr-preview] a[data-setup="site"]').focus(); await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'Your site' }).waitFor(); await page.waitForTimeout(450);
    ok('b2 C: Set your site goes to Settings, Connections and opens Your site with focus on the domain',
      /#\/settings\/connections/.test(page.url()) && !/setup=/.test(page.url()) && await page.evaluate(() => document.activeElement && document.activeElement.id === 'site-domain'), page.url());
    await ctx.close();
    const prod = await open(1440, 900, { signedIn: true, b2: {}, prompts: promptsWith() }, { url: PR });
    await prod.page.waitForSelector('.pg-pr-kv');
    ok('b2 C: on production with the site domain set there is no hint', await prod.page.locator('[data-pr-preview]').count() === 0);
    await prod.ctx.close();
    const phone = await open(390, 800, { ...s, b2: {} }, { url: PR });
    await phone.page.waitForSelector('[data-pr-preview]');
    const f = await fits(phone.page);
    ok('b2 C: at 390px the hint fits the width', f.doc <= f.vw, JSON.stringify(f));
    await phone.ctx.close();
  }

  // ---------- D: Search Console with the API turned off ----------
  {
    const SC = BASE + '#/content/search';
    const off = searchAnswer({ error: `${OFF_TEXT} ${ACTIVATE}`, fix: { text: OFF_TEXT, url: ACTIVATE } });
    const s = { signedIn: true, b2: { search: off } };
    const { ctx, page } = await open(1440, 900, s, { url: SC });
    await page.waitForSelector('.pg-gsc-alert');
    const t = await page.locator('#content').innerText();
    const href = await page.locator('[data-gsc-fix]').getAttribute('href');
    ok('b2 D: the remedy is Turn on the Search Console API, linking to the console with the project kept', href === ACTIVATE && /Turn on the Search Console API/.test(t), href);
    ok('b2 D: Connect again stays as a second action', await page.locator('.pg-gsc-alert [data-gsc-reconnect]').count() === 1 && !(await page.locator('[data-gsc-reconnect]').getAttribute('class')).includes('primary'));
    const once = (t.match(/Turn on the Google Search Console API in Google Cloud project/g) || []).length;
    ok('b2 D: the error is said once, without the raw link text', once === 1 && !t.includes(ACTIVATE), `${once} times`);
    ok('b2 D: nothing says the first sync is coming or that a new site takes weeks', !/first sync runs/.test(t) && !/few weeks/.test(t) && /Nothing to show until a sync finishes/.test(t), t.slice(0, 500));
    await page.screenshot({ path: path.join(OUT, 'b2-D-api-off-1440.png'), fullPage: true });
    let v = await axeOn(page, '#content');
    ok('b2 D: axe on the API turned off state: 0 violations', v.length === 0, v.join('; '));
    // Sync now that Google refuses: the page is drawn again, the reason still once, Connect again still there.
    await page.locator('[data-gsc-sync]').click();
    await page.waitForFunction(() => /The sync did not finish/.test((document.querySelector('.pg-gsc-sync-msg') || {}).textContent || ''));
    const t2 = await page.locator('#content').innerText();
    ok('b2 D: after a failed Sync now, Connect again is still there and the reason is said once',
      await page.locator('[data-gsc-reconnect]').count() === 1 && (t2.match(/Turn on the Google Search Console API in Google Cloud project/g) || []).length === 1 && !/The sync failed:/.test(t2), t2.slice(0, 500));
    await ctx.close();
    const phone = await open(390, 800, { signedIn: true, b2: { search: off } }, { url: SC });
    await phone.page.waitForSelector('.pg-gsc-alert');
    const f = await fits(phone.page);
    ok('b2 D: at 390px the API off state fits the width', f.doc <= f.vw, JSON.stringify(f));
    await phone.page.screenshot({ path: path.join(OUT, 'b2-D-api-off-390.png'), fullPage: true });
    await phone.ctx.close();

    // One visible property that is not Your site, and Your site still this address: one click uses it and sets Your site.
    const pick = searchAnswer({ error: 'No Search Console property matches Your site, my-branch-abc123.vercel.app. This Google user can see sc-domain:sample.test. Pick one of them, or set Your site to the domain you track.',
      properties: ['sc-domain:sample.test'], siteFromHost: true });
    const p = { signedIn: true, b2: { search: pick } };
    const pp = await open(1440, 900, p, { url: SC });
    await pp.page.waitForSelector('[data-gsc-use]');
    const pt = await pp.page.locator('.pg-gsc-alert').innerText();
    ok('b2 D: one property is offered in one click, saying it also sets Your site, and never asks to give a preview access', /Use sc-domain:sample\.test/.test(pt) && /also sets Your site to sample\.test/.test(pt) && !/Give it access/.test(pt), pt);
    v = await axeOn(pp.page, '#content');
    ok('b2 D: axe on the property offer: 0 violations', v.length === 0, v.join('; '));
    await pp.page.screenshot({ path: path.join(OUT, 'b2-D-one-property-1440.png'), fullPage: true });
    await pp.page.locator('[data-gsc-use]').click();
    await pp.page.waitForFunction(() => /Using sc-domain:sample\.test\. Your site is now sample\.test/.test(document.querySelector('#content').innerText));
    const w = (p.searchWrites || []).find(x => x.action === 'property');
    ok('b2 D: the click keeps the property and sets Your site, with no new Connect', !!w && w.body.property === 'sc-domain:sample.test' && w.body.site === true, JSON.stringify(p.searchWrites));
    await pp.ctx.close();
  }

  // ---------- F: Keywords through Monid count dollars ----------
  {
    const kw = { ok: true, configured: true, error: null, spend: { calls: 0, cap: 200, via: 'monid', month: 0.42, monthCap: 5 }, targets: [], rejected: [], counts: { write: 0, improve: 0 },
      topics: [], refreshedAt: null, refreshCalls: 4, refreshSeeds: ['one', 'two', 'three'], refreshCost: 0.144, researchCost: 0.018, hasSearchData: true };
    const { ctx, page } = await open(1440, 900, { signedIn: true, b2: { keywords: kw } }, { url: BASE + '#/content/keywords' });
    await page.waitForSelector('[data-kw-refresh]');
    const t = await page.locator('.pg-kw').innerText();
    ok('b2 F: through Monid the tile is the month\'s Monid spend against the cap, not DataForSEO calls', /Monid spend\s*\$0\.42\s*of \$5\.00 this month/.test(t) && !/DataForSEO calls/.test(t), t.slice(0, 300));
    await page.locator('[data-kw-refresh]').click();
    await page.getByRole('dialog', { name: 'Refresh keyword targets?' }).waitFor(); await page.waitForTimeout(450);
    const d = await page.locator('.fx-host:last-child .fx').innerText();
    ok('b2 F: the Refresh confirm estimates dollars from the shared Monid month', /about \$0\.14 of Monid credit/.test(d) && /\$0\.42 spent so far, \$4\.58 left/.test(d) && !/200 a month/.test(d)
      && (await page.locator('.fx [data-save]').innerText()) === 'Refresh, about $0.14', d);
    await page.screenshot({ path: path.join(OUT, 'b2-F-keywords-monid-1440.png') });
    await ctx.close();
  }

  // ---------- E: Search Console in Settings ----------
  {
    const CONN = BASE + '#/settings/connections';
    const s = { signedIn: true, b2: { search: searchAnswer({}) }, modules: modules(GOOGLE_OFF) };
    const { ctx, page } = await open(1440, 900, s, { url: CONN });
    await page.waitForSelector('[data-module="google"] [data-gsc-sync]');
    const row = page.locator('[data-module="google"]');
    const t = await row.innerText();
    ok('b2 E: the Search Console row shows the fix, Sync now, Connect again and Disconnect', await row.locator('[data-gsc-fix]').getAttribute('href') === ACTIVATE
      && await row.locator('[data-gsc-sync]').count() === 1 && await row.locator('[data-gsc-off]').count() === 1
      && (await row.locator('[data-gsc-reconnect]').getAttribute('href')).endsWith('/google/connect?to=settings'), t);
    ok('b2 E: the row says the fix in words, who connected it and that it has not synced, without the raw link', t.includes(OFF_TEXT) && /Connected by owner@sample\.test/.test(t) && /Not synced yet/.test(t) && !t.includes(ACTIVATE), t);
    await page.screenshot({ path: path.join(OUT, 'b2-E-settings-api-off-1440.png'), fullPage: true });
    let v = await axeOn(page, '.pg-settings');
    ok('b2 E: axe on Settings with the Search Console controls: 0 violations', v.length === 0, v.join('; '));
    await row.locator('[data-gsc-off]').focus(); await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog', { name: 'Disconnect Search Console?' }); await dlg.waitFor(); await page.waitForTimeout(450);
    await page.keyboard.press('Escape'); await page.waitForTimeout(350);
    ok('b2 E: Escape cancels Disconnect and nothing is sent', await dlg.count() === 0 && !(s.searchWrites || []).some(w => w.method === 'DELETE'));
    await row.locator('[data-gsc-off]').click(); await dlg.waitFor(); await page.waitForTimeout(450);
    await dlg.getByRole('button', { name: 'Disconnect' }).click();
    await page.waitForFunction(() => /Disconnected\./.test(document.querySelector('.pg-settings').innerText));
    ok('b2 E: confirming Disconnect sends DELETE content/search?grant=1', (s.searchWrites || []).some(w => w.method === 'DELETE' && w.query === '?grant=1'), JSON.stringify(s.searchWrites));
    await ctx.close();

    // Set up, not connected, back from Google with a refusal.
    const nc = await open(1440, 900, { signedIn: true, modules: modules({ ok: false, configured: false, set: true, connected: false, detail: 'The settings are in. Connect Search Console here or on Content, Search Console.' }) }, { url: CONN + '?google=denied' });
    await nc.page.waitForSelector('[data-gsc-connect]');
    ok('b2 E: not connected yet, Connect Search Console starts here and comes back to Settings', (await nc.page.locator('[data-gsc-connect]').getAttribute('href')).endsWith('/google/connect?to=settings'));
    ok('b2 E: back from Google without connecting, Settings says why', /The Google sign in was cancelled/.test(await nc.page.locator('.pg-settings').innerText()));
    v = await axeOn(nc.page, '.pg-settings');
    ok('b2 E: axe on Settings, not connected: 0 violations', v.length === 0, v.join('; '));
    await nc.ctx.close();

    const phone = await open(390, 800, { signedIn: true, b2: { search: searchAnswer({}) }, modules: modules(GOOGLE_OFF) }, { url: CONN });
    await phone.page.waitForSelector('[data-module="google"] [data-gsc-sync]');
    const m = await phone.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth,
      minH: Math.min(...[...document.querySelectorAll('[data-module="google"] .btn')].map(b => b.getBoundingClientRect().height)) }));
    ok('b2 E: at 390px the Search Console row fits the width and its controls are at least 24px', m.doc <= m.vw && m.minH >= 24, JSON.stringify(m));
    await phone.page.screenshot({ path: path.join(OUT, 'b2-E-settings-390.png'), fullPage: true });
    // Dark.
    await phone.ctx.close();
    const dk = await open(1440, 900, { signedIn: true, b2: { search: searchAnswer({}) }, modules: modules(GOOGLE_OFF) }, { scheme: 'dark', url: CONN });
    await dk.page.waitForSelector('[data-module="google"] [data-gsc-sync]');
    v = await axeOn(dk.page, '.pg-settings');
    ok('b2 E: axe on Settings with the Search Console controls, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
  }
}
