// Settings, Connections as the one setup surface (0.8.1), and the UI stress-test fixes that ship with it.
//   A  Your site first: Set, and Needs attention on a preview; the sheet sends domain, names and country only; typed
//      changes ask before they are discarded.
//   B  Each platform row: one status (Connected or On, Needs attention, Off), what it unlocks while off, one next step.
//      Monid shows the month's spend against the cap and the wallet, with the fix first when either runs out.
//      Scheduled jobs say whether CRON_SECRET is set.
//   C  Search Console errors show the fix first: Turn on the API, Use the property, Connect again, else Sync now. A
//      server that sends no connected field never shows Connect next to Connected.
//   D  Every locked card links to its one step on Settings (?setup=<key>), which focuses that row.
//   E  Stress-test fixes: Highlights at 768 to 850px, the AI audit form's field styles, Escape on Add a prompt.
// The mock answers only when the state carries conn. Screenshots: conn-*.png in the screenshot folder.
import path from 'node:path';
import { liveAnswer, promptShapes } from '../tests/prompts-fixture.mjs';
import { auditList, healthEmpty } from '../fixtures/health.mjs';
import { competitorsAnswer, keywordsAnswer } from '../fixtures/keywords.mjs';
import { answer as searchAnswer } from '../fixtures/search.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const PROJECT = '123456789012';
const ACTIVATE = `https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=${PROJECT}`;
const OFF_TEXT = `Turn on the Google Search Console API in Google Cloud project ${PROJECT}, wait a few minutes, then select Sync now.`;
const NOMATCH = 'No Search Console property matches Your site, my-branch-abc123.vercel.app. This Google user can see sc-domain:sample.test. Pick one of them, or set Your site to the domain you track.';
const mod = (key, name, settings, o) => ({ key, name, settings, uses: `What ${name} turns on.`, ok: false, configured: false, set: false, detail: `Off. What ${name} turns on.`, ...o });
const G_OK = { ok: true, configured: true, set: true, connected: true, property: 'sc-domain:sample.test', account: 'owner@sample.test', lastSyncAt: new Date(Date.now() - 3 * 3600e3).toISOString(),
  detail: 'Reads sc-domain:sample.test. Connected by owner@sample.test.', fix: null, reconnect: false, properties: [], siteFromHost: false };
const GOOGLE = {
  ok: G_OK,
  apiOff: { ...G_OK, ok: false, property: null, lastSyncAt: null, detail: `${OFF_TEXT} ${ACTIVATE}`, fix: { text: OFF_TEXT, url: ACTIVATE } },
  pick: { ...G_OK, ok: false, property: null, lastSyncAt: null, detail: NOMATCH, properties: ['sc-domain:sample.test'], siteFromHost: true },
  revoked: { ...G_OK, ok: false, detail: 'The Google grant was revoked or expired. Connect Search Console again.', reconnect: true },
  outage: { ...G_OK, ok: false, detail: 'Search Console did not list the properties (500: backend error). Select Sync now to try again.' },
  // A server from before 0.8.0: no connected field.
  old: { ok: true, configured: true, set: true, detail: 'Reads sc-domain:sample.test.' }
};
const modules = (google = G_OK, over = {}) => [
  mod('monid', 'Monid', 'MONID_API_KEY', { ok: true, configured: true, set: true, detail: 'Set.', uses: 'Checks target prompts in AI answers.' }),
  mod('google', 'Google Search Console', 'GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET', google),
  mod('dataforseo', 'Keyword data', 'MONID_API_KEY', { ok: true, configured: true, detail: 'Uses Monid.' }),
  mod('notion', 'Notion', 'NOTION_TOKEN', over.notion || {}),
  mod('firecrawl', 'Site crawl', 'MONID_API_KEY', over.firecrawl || {}),
  mod('embeddings', 'Embeddings', 'OPENAI_API_KEY or GEMINI_API_KEY', over.embeddings || {}),
  mod('mcp', 'Agent access', 'ANALYTICS_MCP_KEY')
];
const MONID = {
  on: { ok: true, configured: true, balance: 12.5, spentMonth: 1.84, cap: 5, detail: '$1.84 of the $5.00 monthly cap spent this month. Wallet balance $12.50.' },
  capped: { ok: false, configured: true, balance: 3.1, spentMonth: 5.02, cap: 5, detail: '$5.02 of the $5.00 monthly cap spent this month. Checks are paused until the 1st. Wallet balance $3.10.' },
  low: { ok: true, configured: true, balance: 0.4, spentMonth: 0.5, cap: 5, detail: '$0.50 of the $5.00 monthly cap spent this month. Wallet balance $0.40. Add funds at app.monid.ai.' },
  off: { ok: false, configured: false, balance: null, spentMonth: 0, cap: 5, detail: 'Off.' }
};
const SITE = { ok: true, domain: 'sample.test', domainFrom: 'site', brands: ['Sample Co'], country: 'US' };
const PREVIEW = { ok: false, domain: 'my-branch-abc123.vercel.app', domainFrom: 'host', brands: [], country: 'US' };

export function mock(ep, req, url, s, answer) {
  if (!s.conn) return undefined;
  const m = req.method(), C = s.conn;
  if (ep === 'status') return answer(200, {
    tracking: { ok: true, lastEventAt: new Date(Date.now() - 4 * 60000).toISOString() }, database: { ok: true }, email: { ok: true },
    timezone: { ok: true, zone: 'America/Chicago', detail: 'Days are counted in America/Chicago.' },
    internal: { ok: true, rules: 0, invalid: 0, visitors28: 0, detail: 'No address rules.' },
    monid: C.monid || MONID.on, modules: C.modules || modules(), site: C.site === undefined ? SITE : C.site,
    cron: C.cron || { ok: true, set: true, lastRunAt: new Date(Date.now() - 5 * 3600e3).toISOString() }
  });
  if (ep === 'prompts' && m === 'PUT' && url.searchParams.get('action') === 'settings') {
    const b = req.postDataJSON();
    (s.siteWrites = s.siteWrites || []).push(b);
    if (b.domain === 'not a domain') return answer(400, { ok: false, message: 'Enter the domain only, for example example.com.', field: 'domain' });
    const site = C.site || SITE;
    C.site = { ...site, ok: true, domain: b.domain || site.domain, domainFrom: b.domain ? 'settings' : site.domainFrom,
      brands: String(b.brands || '').split(',').map(x => x.trim()).filter(Boolean), country: String(b.country || 'US').toUpperCase() };
    return answer(200, { ok: true, settings: { ...C.site, cadence: 'weekly' } });
  }
  if (ep === 'prompts' && m === 'GET' && C.prompts) return answer(200, C.prompts);
  if (ep === 'prompts' && m === 'POST' && !url.searchParams.get('action')) { (s.promptPosts = s.promptPosts || []).push(req.postDataJSON()); return answer(201, { ok: true, prompt: { id: 'pnewabcd1234', text: 'x', engines: [] } }); }
  if (m !== 'GET') return undefined;
  if (ep === 'content/health' && C.locked) return answer(200, { ...healthEmpty(), configured: false });
  if (ep === 'ai/audit' && C.locked) return answer(200, auditList({ configured: { firecrawl: false, monid: false } }));
  if (ep === 'content/keywords') return answer(200, keywordsAnswer(C.locked ? 'locked' : 'live'));
  if (ep === 'content/competitors') return answer(200, competitorsAnswer(C.locked ? 'locked' : 'live'));
  if (ep === 'content/search' && C.locked) return answer(200, searchAnswer('off'));
  if (ep === 'ai/audit') return answer(200, auditList());
  if (ep === 'ai/answers') return answer(200, { ok: true, view: url.searchParams.get('view'), divergence: [], ideas: [] });
  return undefined;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const CONN = BASE + '#/settings/connections';
  const COMPANY = BASE + '#/settings/company';
  const SC = BASE + '#/settings/search-console';
  const axeOn = async (page, sel) => {
    await page.waitForTimeout(450);
    if (!(await page.evaluate(() => typeof axe !== 'undefined'))) await page.addScriptTag({ content: AXE });
    return page.evaluate(async ([s, tags]) => (await axe.run(document.querySelector(s) || document, { runOnly: { type: 'tag', values: tags } })).violations
      .map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), [sel, AXE_TAGS]);
  };
  const fits = page => page.evaluate(() => { const m = document.querySelector('#main') || document.documentElement; return { doc: document.documentElement.scrollWidth - innerWidth, main: m.scrollWidth - m.clientWidth }; });
  const rowOf = (page, key) => page.evaluate(k => { const r = document.querySelector(`.pgs-item[data-conn="${k}"]`); return r ? { pill: r.querySelector('.pill').textContent.trim(), text: r.innerText.replace(/\s+/g, ' '),
    first: (r.querySelector('.pgs-acts .btn') || {}).outerHTML || '' } : null; }, key);

  // ---------- A: Company (Your site) ----------
  {
    const s = { signedIn: true, conn: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: COMPANY });
    await page.waitForSelector('.pgs-site-card');
    const t = await page.locator('.pgs-site-card').innerText();
    ok('connections A: Company shows Your site as a form: Set, the domain, brand name chips, asks from, and Save',
      /Set/.test(t) && await page.locator('#site-domain').getAttribute('placeholder') === 'sample.test' && await page.locator('.pgs-chips .chip').count() === 1 && /Sample Co/.test(t)
        && await page.locator('#site-country').inputValue() === 'US' && await page.locator('[data-site-save]').innerText() === 'Save', t);
    let v = await axeOn(page, '.pg-settings');
    ok('connections A: axe on Company: 0 violations', v.length === 0, v.join('; '));
    await page.locator('#site-domain').fill('not a domain');
    await page.locator('[data-site-save]').click();
    await page.waitForFunction(() => /Enter the domain only/.test(document.querySelector('.pgs-site-card .pgs-msg').textContent));
    ok('connections A: a bad domain says so beside Save and focuses the field', await page.evaluate(() => document.activeElement && document.activeElement.id === 'site-domain'));
    await page.locator('#site-domain').fill('example-site.test');
    await page.locator('#site-brands').fill('SampleCo'); await page.keyboard.press('Enter');
    ok('connections A: Enter adds a brand name chip', await page.locator('.pgs-chips .chip').count() === 2);
    await page.locator('.pgs-chips .chip').first().locator('[data-brand-x]').click();
    ok('connections A: the x removes a chip', await page.locator('.pgs-chips .chip').count() === 1);
    await page.locator('#site-brands').fill('Sample Co'); await page.keyboard.press('Enter');
    await page.locator('#site-country').selectOption('CA');
    await page.locator('[data-site-save]').click();
    await page.waitForFunction(() => /Every connection now looks for/.test(document.querySelector('.pgs-site-card').textContent));
    const w = (s.siteWrites || []).slice(-1)[0] || {};
    ok('connections A: Save sends the domain, brand names and country only, and the form shows them',
      JSON.stringify(Object.keys(w).sort()) === '["brands","country","domain"]' && w.domain === 'example-site.test' && w.country === 'CA'
        && await page.locator('#site-country').inputValue() === 'CA', JSON.stringify(w));
    await ctx.close();

    const pv = { signedIn: true, env: 'preview', conn: { site: PREVIEW } };
    for (const [wd, scheme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [320, 'light']]) {
      const o = await open(wd, 900, pv, { url: COMPANY, scheme });
      await o.page.waitForSelector('.pgs-site-card');
      const pt = await o.page.locator('.pgs-site-card').innerText();
      if (wd === 1440 && scheme === 'light') {
        ok('connections A: on a preview, Your site needs attention and says why', /Needs attention/.test(pt) && /No AI answer cites it/.test(pt), pt);
        await o.page.screenshot({ path: path.join(OUT, 'conn-A-site-preview-1440.png') });
      }
      if (scheme === 'dark') { const dv = await axeOn(o.page, '.pg-settings'); ok('connections A: axe on Company with a preview site, dark: 0 violations', dv.length === 0, dv.join('; ')); }
      if (wd < 1440) { const f = await fits(o.page); ok(`connections A: at ${wd}px Company does not scroll sideways`, f.doc <= 0 && f.main <= 0, JSON.stringify(f)); }
      await o.ctx.close();
    }
    // ?setup=site on Connections (an old link) goes to Company with the domain focused.
    const fw = await open(1440, 900, { signedIn: true, conn: {} }, { url: CONN + '?setup=site' });
    await fw.page.waitForFunction(() => /#\/settings\/company/.test(location.hash) && document.activeElement && document.activeElement.id === 'site-domain');
    ok('connections A: the old Your site link on Connections forwards to Company and the setup key leaves the address', !/setup=/.test(fw.page.url()), fw.page.url());
    await fw.ctx.close();
  }

  // ---------- B: platform rows ----------
  {
    const s = { signedIn: true, conn: { monid: MONID.capped, cron: { ok: false, set: false, lastRunAt: null }, modules: modules(G_OK) } };
    const { ctx, page } = await open(1440, 1400, s, { url: CONN });
    await page.waitForSelector('.pgs-item[data-conn="cron"]');
    const keys = await page.evaluate(() => [...document.querySelectorAll('.pgs-item[data-conn]')].map(x => x.dataset.conn));
    ok('connections B: your site and search first, then platforms in dependency order, then agent access, then the dashboard rows, with no Keyword data, Site crawl or Notion row', keys.join() === 'site,google-line,monid,embeddings,cron,mcp,tracking,database,email,timezone,internal', keys.join());
    const groups = await page.evaluate(() => [...document.querySelectorAll('.pgs-group')].map(x => x.textContent));
    ok('connections B: four sections, Your site and search, Platforms, Agent access and Dashboard, as headings', groups.join() === 'Your site and search,Platforms,Agent access,Dashboard', groups.join());
    const words = await page.evaluate(() => [...new Set([...document.querySelectorAll('.pgs-item[data-conn] .pgs-side .pill')].map(x => x.textContent.trim()))]);
    ok('connections B: no row says Check this or Not connected', !words.some(w => /Check this|Not connected/.test(w)), words.join());
    const monid = await rowOf(page, 'monid');
    ok('connections B: Monid at the cap needs attention, says the fix before the meter, and the meter is full',
      monid.pill === 'Needs attention' && /\$5\.02 of the \$5\.00 monthly cap/.test(monid.text) && /The cap is reached/.test(monid.text) && /ANALYTICS_MONID_MONTHLY_CAP/.test(monid.text)
        && await page.locator('[data-conn="monid"] .pgs-bar.full i').count() === 1
        && await page.evaluate(() => { const r = document.querySelector('[data-conn="monid"]'); return r.innerHTML.indexOf('The cap is reached') < r.innerHTML.indexOf('pgs-bar'); }), monid.text);
    const fc = await rowOf(page, 'embeddings');
    ok('connections B: an off module is Off (neutral), says what it unlocks and the one step', fc.pill === 'Off' && /What Embeddings turns on\./.test(fc.text) && /Add OPENAI_API_KEY or GEMINI_API_KEY in your hosting settings, then redeploy\./.test(fc.text)
      && await page.locator('[data-conn="embeddings"] .pill.neutral').count() === 1, fc.text);
    ok('connections B: the server still sends Keyword data, Site crawl and Notion, and none has a row', await page.locator('[data-conn="dataforseo"], [data-conn="firecrawl"], [data-conn="notion"]').count() === 0);
    const cron = await rowOf(page, 'cron');
    ok('connections B: without CRON_SECRET, scheduled jobs need attention and name the step', cron.pill === 'Needs attention' && /Nothing runs on its own/.test(cron.text) && /Add CRON_SECRET/.test(cron.text), cron.text);
    await page.screenshot({ path: path.join(OUT, 'conn-B-attention-1440.png'), fullPage: true });
    const v = await axeOn(page, '.pg-settings');
    ok('connections B: axe on Connections with rows that need attention: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();

    const lo = await open(1440, 1000, { signedIn: true, conn: { monid: MONID.low } }, { url: CONN });
    await lo.page.waitForSelector('[data-conn="monid"]');
    const scl = await lo.page.evaluate(() => document.querySelector('[data-conn="google-line"]').innerText.replace(/\s+/g, ' '));
    ok('connections B: Search Console is one line on Connections, naming the property as a plain domain, with a link to its page', /Connected/.test(scl) && /sample\.test/.test(scl) && !/sc-domain/.test(scl) && await lo.page.locator('[data-conn="google-line"] a[href="#/settings/search-console"]').count() === 1, scl);
    const l = await rowOf(lo.page, 'monid');
    ok('connections B: a low Monid wallet offers Add funds first, opening a new tab', /data-monid-funds/.test(l.first) && /target="_blank"/.test(l.first), l.first);
    const cr = await rowOf(lo.page, 'cron');
    ok('connections B: with CRON_SECRET set, scheduled jobs are On with the last run', cr.pill === 'On' && /Last ran 5 hours ago/.test(cr.text) && /Uses CRON_SECRET/.test(cr.text), cr.text);
    await lo.page.goto(SC); await lo.page.waitForSelector('[data-conn="google"]');
    const on = await rowOf(lo.page, 'google');
    ok('connections B: a connected Search Console says what it reads, who connected it and the last sync, with Sync now and Disconnect', on.pill === 'Connected' && /Reads sc-domain:sample\.test/.test(on.text) && /Last synced 3 hours ago/.test(on.text)
      && await lo.page.locator('[data-conn="google"] [data-gsc-sync]').count() === 1 && await lo.page.locator('[data-conn="google"] [data-gsc-off].quiet').count() === 1, on.text);
    await lo.ctx.close();

    // Keyword data and site crawls have no row: a failure of theirs through Monid shows on the Monid row.
    const failMods = modules(G_OK).map(m => m.key === 'monid' ? { ...m, ok: false, detail: 'Set. Keyword data: Monid refused the request (422).' } : m);
    const pf = await open(1440, 1000, { signedIn: true, conn: { monid: MONID.on, modules: failMods } }, { url: CONN });
    await pf.page.waitForSelector('[data-conn="monid"]');
    const pm = await rowOf(pf.page, 'monid');
    ok('connections B: a keyword data failure through Monid shows on the Monid row and needs attention', pm.pill === 'Needs attention' && /Keyword data: Monid refused the request \(422\)\./.test(pm.text) && !/^Set\./.test(pm.text), pm.text);
    await pf.ctx.close();

    const off = await open(1440, 1000, { signedIn: true, conn: { monid: MONID.off } }, { url: CONN });
    await off.page.waitForSelector('[data-conn="monid"]');
    const mo = await rowOf(off.page, 'monid');
    ok('connections B: Monid off says what it unlocks and the one step, with no meter', mo.pill === 'Off' && /Checks target prompts/.test(mo.text) && /Add MONID_API_KEY/.test(mo.text) && await off.page.locator('[data-conn="monid"] .pgs-bar').count() === 0, mo.text);
    await off.ctx.close();
  }

  // ---------- C: Search Console errors, fix first ----------
  {
    const firstIs = async (state, sel) => {
      const o = await open(1440, 1000, { signedIn: true, conn: { modules: modules(state) } }, { url: SC });
      await o.page.waitForSelector('[data-conn="google"] .pgs-acts .btn');
      const r = await rowOf(o.page, 'google');
      const first = await o.page.evaluate(s => document.querySelector('[data-conn="google"] .pgs-acts .btn').matches(s) && document.querySelector('[data-conn="google"] .pgs-acts .btn').classList.contains('primary'), sel);
      return { o, r, first };
    };
    let x = await firstIs(GOOGLE.apiOff, '[data-gsc-fix]');
    ok('connections C: the API turned off: the first, primary action is Turn on the Search Console API, linking to Google Cloud', x.first && x.r.pill === 'Needs attention'
      && (await x.o.page.locator('[data-conn="google"] [data-gsc-fix]').getAttribute('href')) === ACTIVATE && !/Uses GOOGLE_OAUTH/.test(x.r.text), x.r.text);
    await x.o.page.screenshot({ path: path.join(OUT, 'conn-C-api-off-1440.png') });
    await x.o.ctx.close();
    x = await firstIs(GOOGLE.pick, '[data-gsc-use]');
    ok('connections C: no property matches Your site: the first action is Use the property, which also sets Your site, and Sync now is not offered',
      x.first && /also sets Your site to sample\.test/.test(x.r.text) && await x.o.page.locator('[data-conn="google"] [data-gsc-sync]').count() === 0, x.r.text);
    await x.o.page.screenshot({ path: path.join(OUT, 'conn-C-pick-1440.png') });
    await x.o.ctx.close();
    x = await firstIs(GOOGLE.revoked, '[data-gsc-reconnect]');
    ok('connections C: a revoked grant: the first action is Connect again, back to Settings', x.first && (await x.o.page.locator('[data-conn="google"] [data-gsc-reconnect]').getAttribute('href')).endsWith('/google/connect?to=settings'), x.r.text);
    await x.o.ctx.close();
    x = await firstIs(GOOGLE.outage, '[data-gsc-sync]');
    ok('connections C: a Google outage: the first action is Sync now, to try again', x.first, x.r.text);
    await x.o.ctx.close();
    const old = await open(1440, 1000, { signedIn: true, conn: { modules: modules(GOOGLE.old) } }, { url: SC });
    await old.page.waitForSelector('[data-conn="google"]');
    const g = await rowOf(old.page, 'google');
    ok('connections C: a server with no connected field: a Connected row offers Sync now, never Connect Search Console', g.pill === 'Connected'
      && await old.page.locator('[data-conn="google"] [data-gsc-connect]').count() === 0 && await old.page.locator('[data-conn="google"] [data-gsc-sync]').count() === 1, g.text);
    await old.ctx.close();
  }

  // ---------- D: locked cards link to their one step ----------
  {
    const off = Object.fromEntries(promptShapes()).off;
    const s = { signedIn: true, monidOff: true, conn: { locked: true, monid: MONID.off, prompts: off } };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai/prompts' });
    const found = [];
    const want = [['#/ai/prompts', 'Target prompts', 'monid'], ['#/ai/audit', 'AI audit', 'monid'], ['#/content/health', 'Site health', 'monid'], ['#/content/keywords', 'Keywords', 'monid'],
      ['#/content/competitors', 'Competitors', 'monid'], ['#/content/search', 'Search Console', 'google']];
    for (const [hash, title, key] of want) {
      await page.evaluate(h => { location.hash = h; }, hash);
      await page.waitForFunction(t => document.querySelector('#title').textContent === t && !!document.querySelector('#content .locked a[data-setup]'), title);
      const href = await page.locator('#content .locked a[data-setup]').first().getAttribute('href');
      found.push([hash, href === `#/settings/connections?setup=${key}`, href]);
    }
    ok('connections D: every locked card links to its one step on Settings, Connections', found.every(f => f[1]), JSON.stringify(found));
    await page.evaluate(h => { location.hash = h; }, '#/ai/prompts');
    await page.waitForSelector('.pg-pr .locked a[data-setup]');
    await page.screenshot({ path: path.join(OUT, 'conn-D-locked-1440.png') });
    await page.locator('.pg-pr .locked a[data-setup]').click();
    await page.waitForFunction(() => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.conn === 'monid');
    ok('connections D: Set up Monid goes to its row, focused and highlighted, and the setup key leaves the address',
      await page.locator('[data-conn="monid"].pgs-target').count() === 1 && !/setup=/.test(page.url()), page.url());
    await page.screenshot({ path: path.join(OUT, 'conn-D-setup-target-1440.png') });
    await ctx.close();
    const cs = await open(1440, 900, { signedIn: true, cs: 'fresh' }, { url: BASE + '#/content' });
    await cs.page.waitForSelector('.pg-cs-area.pg-cs-off');
    const go = await cs.page.evaluate(() => [...document.querySelectorAll('.pg-cs-area.pg-cs-off')].map(a => a.dataset.go));
    ok('connections D: the Content summary areas that are off lead to their step on Settings', go.length > 0 && go.every(g => /^settings\/connections\?setup=(google|monid)$/.test(g)), JSON.stringify(go));
    await cs.ctx.close();
  }

  // ---------- E: stress-test fixes ----------
  {
    // Highlights beside the menu at tablet widths: the text keeps its width and the actions drop below it.
    const bad = [];
    for (const w of [720, 768, 800, 850, 1024]) {
      const o = await open(w, 900, { signedIn: true, plumbing: true, conn: {} }, { url: BASE + '#/content/competitors' });
      await o.page.waitForSelector('.hl .hl-act');
      const m = await o.page.evaluate(() => { const t = document.querySelector('.hl > div'), main = document.querySelector('#main'); return { text: Math.round(t.getBoundingClientRect().width), main: main.scrollWidth - main.clientWidth }; });
      if (m.text < 200 || m.main > 0) bad.push({ w, ...m });
      if (w === 768) await o.page.screenshot({ path: path.join(OUT, 'conn-E-competitors-768.png') });
      await o.ctx.close();
    }
    ok('connections E: Highlights at 720 to 1024px keep the text at least 200px wide, with no sideways scroll', bad.length === 0, JSON.stringify(bad));
    // The AI audit form uses the field styles.
    const au = await open(1440, 900, { signedIn: true, conn: {} }, { url: BASE + '#/ai/audit?view=history' });
    await au.page.waitForSelector('#au-domain');
    const st = await au.page.evaluate(() => { const i = getComputedStyle(document.querySelector('#au-domain')), ch = document.querySelector('.pg-au-form .chip'); return { radius: i.borderRadius, height: i.height, chip: ch ? getComputedStyle(ch).borderRadius : '' }; });
    ok('connections E: the AI audit form has the shared field and chip styles', st.radius === '10px' && st.height === '38px' && /999px/.test(st.chip), JSON.stringify(st));
    await au.page.screenshot({ path: path.join(OUT, 'conn-E-audit-form-1440.png') });
    await au.ctx.close();
    // Escape on Add a prompt with typed text asks first; Discard closes it and sends nothing.
    const s = { signedIn: true, conn: { prompts: liveAnswer() } };
    const pr = await open(1440, 900, s, { url: BASE + '#/ai/prompts' });
    await pr.page.waitForSelector('[data-pop="add"]'); await pr.page.locator('[data-pop="add"]').click(); await pr.page.locator('.pop [data-pr-add]').click();
    const add = pr.page.getByRole('dialog', { name: 'Add a prompt' }); await add.waitFor(); await pr.page.waitForTimeout(450);
    await pr.page.locator('#pr-text').fill('A question I typed');
    await pr.page.keyboard.press('Escape');
    const ask = pr.page.getByRole('dialog', { name: 'Discard your changes?' }); await ask.waitFor(); await pr.page.waitForTimeout(450);
    ok('connections E: Escape on Add a prompt with typed text asks before discarding it', await add.count() === 1);
    await ask.getByRole('button', { name: 'Discard' }).click();
    await pr.page.waitForFunction(() => !document.querySelector('.fx-host:not(.fx-closing)'));
    ok('connections E: Discard closes both, sends nothing, and focus returns to Add a prompt', !(s.promptPosts || []).length && await pr.page.evaluate(() => document.activeElement && document.activeElement.hasAttribute('data-pop')));
    await pr.page.waitForFunction(() => !document.querySelector('.fx-host'));
    await pr.page.locator('[data-pop="add"]').click(); await pr.page.locator('.pop [data-pr-add]').click(); await add.waitFor(); await pr.page.waitForTimeout(450);
    await pr.page.keyboard.press('Escape'); await pr.page.waitForTimeout(400);
    ok('connections E: Escape on an untouched Add a prompt closes it at once', await add.count() === 0 && await ask.count() === 0);
    await pr.ctx.close();
  }
  // ---------- F: Agent access shows the endpoint (agent keys themselves: checks/agent-keys.mjs) ----------
  {
    const init = () => { window.__copied = ''; try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__copied = t; } }, configurable: true }); } catch (err) { /* left as is */ } };
    const on = modules(G_OK).map(m => m.key === 'mcp' ? { ...m, ok: true, configured: true, set: true, detail: 'Set. No agent has called yet.' } : m);
    for (const [state, mods, keys] of [['off', modules(G_OK), 'none'], ['on', on, 'master']]) {
      const { ctx, page } = await open(1440, 1000, { signedIn: true, conn: { modules: mods }, keys: { state: keys } }, { url: CONN, init });
      await page.waitForSelector('[data-conn="mcp"] [data-mcp-url]');
      if (state === 'on') {
        await page.locator('[data-conn="mcp"]').scrollIntoViewIfNeeded();
        await page.locator('[data-conn="mcp"]').screenshot({ path: path.join(OUT, 'conn-F-mcp-row-1440.png') });
      }
      const want = await page.evaluate(() => location.origin + '/admin/api/mcp');
      const shown = await page.locator('[data-mcp-url]').inputValue();
      ok(`connections F (${state}): the Agent access URL is this site's origin plus /admin/api/mcp`, shown === want, shown);
      await page.getByRole('button', { name: 'Copy URL' }).click();
      ok(`connections F (${state}): Copy URL puts exactly that URL on the clipboard and says Copied`, await page.evaluate(() => window.__copied) === want
        && /Copied/.test(await page.getByRole('button', { name: /Copied/ }).innerText()), await page.evaluate(() => window.__copied));
      const row = await rowOf(page, 'mcp');
      ok(`connections F (${state}): the row keeps its status, the placeholder connect command and the hosting line are gone, and Create agent key is there`,
        /Agent access/.test(row.text) && (state === 'on' ? row.pill === 'Connected' || row.pill === 'On' : row.pill === 'Off')
          && await page.getByRole('button', { name: 'Copy connect command' }).count() === 0 && !/Give it to an agent separately|Add ANALYTICS_MCP_KEY in your hosting settings/.test(row.text)
          && await page.locator('[data-conn="mcp"] [data-key-create]').count() === 1, row.text);
      await ctx.close();
    }
    const o = await open(390, 900, { signedIn: true, conn: { modules: on }, keys: { state: 'list' } }, { url: CONN });
    await o.page.waitForSelector('[data-mcp-url]');
    const f = await fits(o.page);
    ok('connections F: at 390px the Agent access row does not scroll sideways', f.doc <= 0 && f.main <= 0, JSON.stringify(f));
    await o.ctx.close();
  }
}
