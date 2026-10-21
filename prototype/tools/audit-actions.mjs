// Clicks every dashboard action in a headless browser and checks what it should change.
// Usage: node audit-actions.mjs   (opens ../index.html)
import { createRequire } from 'node:module';
import path from 'node:path'; import { fileURLToPath } from 'node:url';
const require = createRequire('/Users/isaacwinters/Projects/ovw-web-analytics/package.json');
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const url = 'file://' + path.join(here, '..', 'index.html');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(url);
const results = [];
const go = async r => { await page.evaluate(h => { location.hash = h; }, '#/' + r); await page.waitForTimeout(150); };
const sheetOpen = () => page.locator('.fx-open .fx').count();
const check = async (name, fn) => {
  try { const ok = await fn(); results.push([ok ? 'PASS' : 'FAIL', name]); }
  catch (e) { results.push(['FAIL', `${name}: ${e.message.split('\n')[0]}`]); }
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.waitForTimeout(300);
};

await check('New funnel: validation, save, appears and is selected', async () => {
  await go('traffic/funnels'); await page.click('[data-fx="new"]'); await page.waitForTimeout(400);
  await page.click('.fx [data-save]'); const err = await page.textContent('.fx .err');
  await page.fill('#fx-name', 'Rentals to quote'); await page.locator('#fx-name').blur();
  await page.click('.fx [data-add]'); await page.waitForTimeout(100);
  await page.click('.fx [data-track="device"]'); await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  const picked = await page.textContent('.fpick.on b');
  return /name/i.test(err) && picked === 'Rentals to quote' && (await sheetOpen()) === 0;
});
await check('Edit funnel: rename and pin, Target card follows', async () => {
  await go('traffic/funnels'); await page.click('[data-fx="edit"]'); await page.waitForTimeout(400);
  await page.fill('#fx-name', 'Rentals to quote v2'); await page.locator('#fx-name').blur(); await page.waitForTimeout(100);
  await page.click('.fx [data-pin]'); await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  const pins = await page.locator('.fpick .pill.acc').count();
  await go('summary'); const tg = await page.locator('.tg-funnel').count();
  return pins === 1 && tg === 1;
});
await check('Delete funnel with confirm', async () => {
  await go('traffic/funnels'); const before = await page.locator('.fpick').count();
  await page.click('[data-fx="edit"]'); await page.waitForTimeout(400); await page.click('.fx [data-delete]'); await page.waitForTimeout(400);
  await page.locator('.fx-open .fx').last().locator('[data-save]').click(); await page.waitForTimeout(600);
  return (await page.locator('.fpick').count()) === before - 1 && (await page.locator('.fpick .pill.acc').count()) === 1;
});
await check('Add person: bad email rejected, freemail domain rejected, valid saved', async () => {
  await go('settings/people'); const before = await page.locator('.pgs-item').count();
  await page.click('[data-add-person]'); await page.waitForTimeout(400);
  await page.fill('#ap-who', 'not-an-email'); await page.click('.fx [data-save]'); const e1 = await page.textContent('.fx .err');
  await page.click('.fx [data-seg="apkind"] button[data-val="domain"]'); await page.waitForTimeout(100);
  await page.fill('#ap-who', 'gmail.com'); await page.click('.fx [data-save]'); const e2 = await page.textContent('.fx .err');
  await page.click('.fx [data-seg="apkind"] button[data-val="one"]'); await page.waitForTimeout(100);
  await page.fill('#ap-who', 'sam@ohiovideowalls.com'); await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  return /full email/i.test(e1) && /company domain/i.test(e2) && (await page.locator('.pgs-item').count()) === before + 1;
});
await check('New test: needs name and description, plan updates, lands in Waiting', async () => {
  await go('improve/tests'); await page.click('[data-new-test]'); await page.waitForTimeout(400);
  const d1 = await page.textContent('.nt-plan div:nth-child(2) b');
  await page.click('.fx [data-seg="ntlift"] button[data-val="10"]'); await page.waitForTimeout(150);
  const d2 = await page.textContent('.nt-plan div:nth-child(2) b');
  await page.click('.fx [data-save]'); const e1 = await page.textContent('.fx .err');
  await page.fill('#nt-name', 'Quote button color'); await page.fill('#nt-desc', 'The quote button is the brand red'); await page.locator('#nt-desc').blur();
  await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  const n = s => /year/.test(s) ? 9999 : /months/.test(s) ? parseInt(s) * 30 : +s;
  return +d2.replace(/,/g, '') > +d1.replace(/,/g, '') && /name/i.test(e1) && (await page.locator('text=Waiting to start').count()) === 1;
});
await check('Stop test with confirm moves it to Finished', async () => {
  await go('improve/tests'); const fin = await page.locator('.pgi-test').count();
  await page.locator('[data-stop]').first().click(); await page.waitForTimeout(400); await page.locator('.fx-open [data-save]').last().click(); await page.waitForTimeout(500);
  return (await page.locator('text=No winner called').count()) >= 1 && (await page.locator('.pgi-test').count()) === fin;
});
await check('Custom range: over 365 days rejected, valid range applies', async () => {
  await go('summary'); await page.click('#period button[data-p="c"]'); await page.waitForTimeout(400);
  await page.fill('#cr-a', '2025-01-01'); await page.click('.fx [data-save]'); const e = await page.textContent('.fx .err');
  await page.fill('#cr-a', '2026-09-06'); await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  const fresh = await page.textContent('.fresh');
  return /365/.test(e) && /45 days/.test(fresh);
});
await check('Settings hides the date control', async () => {
  await go('settings'); return !(await page.isVisible('#period'));
});
await check('Connect Google: consent step, wrong property rejected, right one connects', async () => {
  await go('settings/connections'); await page.click('[data-conn="Google Search Console"]'); await page.waitForTimeout(400);
  await page.click('.fx [data-save]'); await page.waitForTimeout(150);
  await page.check('input[value="sc-domain:samedaygaragedoorservices.com"]'); await page.click('.fx [data-save]'); const e = await page.textContent('.fx .err');
  await page.check('input[value="sc-domain:ohiovideowalls.com"]'); await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  return /not ohiovideowalls/.test(e) && (await page.locator('text=Reads sc-domain:ohiovideowalls.com').count()) === 1;
});
await check('DataForSEO key unlocks Keyword research', async () => {
  await go('settings/connections'); await page.click('[data-conn="DataForSEO"]'); await page.waitForTimeout(400);
  await page.fill('#dfs-login', 'sample'); await page.fill('#dfs-pass', 'sample'); await page.click('.fx [data-save]'); await page.waitForTimeout(400);
  await go('search/research'); return (await page.locator('.locked').count()) === 0;
});
await check('Create token shows it once, then Revoke removes it', async () => {
  await go('settings/agents'); const before = await page.locator('[data-revoke]').count();
  await page.click('[data-token]'); await page.waitForTimeout(400); await page.fill('#tk-name', 'Weekly digest bot');
  await page.click('.fx [data-save]'); await page.waitForTimeout(200); const shown = await page.locator('.fx .pgs-code').count();
  await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  const mid = await page.locator('[data-revoke]').count();
  await page.locator('[data-revoke="Weekly digest bot"]').click(); await page.waitForTimeout(400); await page.locator('.fx-open [data-save]').last().click(); await page.waitForTimeout(500);
  return shown === 1 && mid === before + 1 && (await page.locator('[data-revoke]').count()) === before;
});
await check('Ideas: Mark done collapses and Undo restores', async () => {
  await go('improve/ideas'); const n = await page.locator('.pgi-idea').count();
  await page.locator('.pgi-idea [data-role="team"]').first().click(); await page.waitForTimeout(700);
  const undo = page.locator('text=Undo').first(); const had = await undo.count(); if (had) await undo.click(); await page.waitForTimeout(700);
  return had === 1 && (await page.locator('.pgi-idea').count()) === n;
});
await check('Site: add feedback with a pin (pin mode, validation, pin lands where clicked, item listed)', async () => {
  await go('site/page?path=/displays'); const pins0 = await page.locator('.sd-pin:not(.temp)').count();
  await page.click('[data-add-fb]'); await page.waitForTimeout(150); const bar = await page.isVisible('.sd-pinbar');
  const box = await page.locator('.sd-stage .sp-prev').boundingBox();
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.5); await page.waitForTimeout(500);
  const temp = await page.locator('.sd-pin.temp').count(), pinned = await page.textContent('.fx-open .sx-pinned');
  await page.click('.fx-open [data-save]'); const e1 = await page.textContent('.fx-open .err');
  await page.click('.fx-open [data-seg="afkind"] button[data-val="poll"]'); await page.waitForTimeout(100);
  await page.fill('#af-text', 'Which photo should lead the second card?'); await page.fill('#af-o0', 'Lobby wall'); await page.click('.fx-open [data-save]'); const e2 = await page.textContent('.fx-open .err');
  await page.click('.fx-open [data-seg="afkind"] button[data-val="question"]'); await page.waitForTimeout(100);
  await page.fill('#af-text', 'Can the second card show the price line too?'); await page.click('.fx-open [data-save]'); await page.waitForTimeout(600);
  const pins1 = await page.locator('.sd-pin:not(.temp)').count();
  const pos = await page.evaluate(() => { const p = [...document.querySelectorAll('.sd-pin')].find(x => /question from Isaac on Second display card/.test(x.getAttribute('aria-label'))); return p ? [parseFloat(p.style.left), parseFloat(p.style.top)] : null; });
  const listed = await page.locator('.sf-item', { hasText: 'Can the second card show the price line too?' }).count();
  return bar && temp === 1 && /Second display card/.test(pinned) && /Write/.test(e1) && /2 to 4/.test(e2) && pins1 === pins0 + 1 && pos && Math.abs(pos[0] - 75) < 1 && Math.abs(pos[1] - 50) < 1 && listed === 1 && (await page.locator('.sd-pin.temp').count()) === 0;
});
await check('Site: Resolve needs a confirm that states the live and verified rule', async () => {
  await go('site/feedback');
  const badge = async () => +(await page.textContent('[data-badge="site/feedback"]'));
  const b0 = await badge(), open0 = await page.locator('[data-pane="fbtab:open"] .sf-item').count();
  await page.locator('[data-pane="fbtab:open"] [data-resolve]').first().click(); await page.waitForTimeout(400);
  const txt = await page.textContent('.fx-open .fx-body');
  await page.locator('.fx-open [data-save]').last().click(); await page.waitForTimeout(600);
  const open1 = await page.locator('[data-pane="fbtab:open"] .sf-item').count(), b1 = await badge();
  const doneTab = await page.textContent('[data-seg="fbtab"] button[data-val="done"]');
  await page.click('[data-seg="fbtab"] button[data-val="done"]'); await page.waitForTimeout(150);
  await page.locator('[data-pane="fbtab:done"] [data-reopen]').first().click(); await page.waitForTimeout(500);
  const b2 = await badge();
  return /resolved only once its change is live and verified/.test(txt) && open1 === open0 - 1 && b1 === b0 - 1 && /Done \(5\)/.test(doneTab) && b2 === b0;
});
await check('Site: select comments, create a next step that cites them, then Copy for agent', async () => {
  await go('site/feedback'); await page.click('[data-seg="fbtab"] button[data-val="open"]'); await page.waitForTimeout(150);
  const ids = await page.$$eval('[data-pane="fbtab:open"] [data-sel]', a => a.slice(0, 2).map(x => x.dataset.sel));
  for (const id of ids) await page.check(`[data-pane="fbtab:open"] [data-sel="${id}"]`);
  const sel = await page.textContent('[data-pane="fbtab:open"] [data-selcount]');
  await page.click('[data-pane="fbtab:open"] [data-new-step]'); await page.waitForTimeout(400);
  await page.click('.fx-open [data-save]'); const e1 = await page.textContent('.fx-open .err');
  await page.fill('#ns-title', 'Tighten the display page copy'); await page.click('.fx-open [data-save]'); await page.waitForTimeout(600);
  const tab = await page.getAttribute('[data-seg="fbtab"] button.on', 'data-val');
  const cites = await page.locator('.sf-step', { hasText: 'Tighten the display page copy' }).locator('.sf-cites li').count();
  const prompt = await page.getAttribute('[data-copy-agent]', 'data-copy');
  await page.click('[data-copy-agent]'); await page.waitForTimeout(200); const label = await page.textContent('[data-copy-agent]');
  const order = ['Phase 1: Triage', 'Phase 2: Implement', 'Phase 3: Verify'].map(s => prompt.indexOf(s));
  const okPrompt = order.every((x, i) => x >= 0 && (!i || x > order[i - 1])) && /one commit per step/.test(prompt) && /live and verified/.test(prompt) && ids.every(id => prompt.includes(`Comment ${id},`)) && prompt.includes('Tighten the display page copy') && !/[\u2013\u2014]/.test(prompt) && !/(^|\s)-+(\s|$)/m.test(prompt);
  return /2 selected/.test(sel) && /Name the step/.test(e1) && tab === 'next' && cites === 2 && okPrompt && /Copied|Copy blocked/.test(label) || (console.log('next step', JSON.stringify({ sel, e1, tab, cites, order, label })), false);
});
await check('Add person: apostrophes allowed (straight and curly, stored straight), double quotes and angle brackets rejected', async () => {
  await go('settings/people'); const before = await page.locator('.pgs-item').count();
  await page.click('[data-add-person]'); await page.waitForTimeout(400);
  await page.fill('#ap-who', 'sean."obrien"@company.com'); await page.click('.fx [data-save]'); const e1 = await page.textContent('.fx .err');
  await page.fill('#ap-who', 'sean<o>@company.com'); await page.click('.fx [data-save]'); const e2 = await page.textContent('.fx .err');
  await page.fill('#ap-who', "sean.o'brien@ohiovideowalls.com"); await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  const straight = await page.locator('.pgs-item', { hasText: "sean.o'brien@ohiovideowalls.com" }).count();
  await page.click('[data-add-person]'); await page.waitForTimeout(400);
  await page.fill('#ap-who', 'maria.d’angelo@ohiovideowalls.com'); await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  const curly = await page.locator('.pgs-item', { hasText: "maria.d'angelo@ohiovideowalls.com" }).count();
  return /double quotes/.test(e1) && /angle brackets/.test(e2) && straight === 1 && curly === 1 && (await page.locator('.pgs-item').count()) === before + 2;
});
await check('One access level: no Viewing as control, every action shows on every page', async () => {
  let hidden = [];
  for (const r of ['traffic/funnels', 'improve/tests', 'improve/ideas', 'settings/people', 'settings/agents', 'search/speed', 'site/feedback', 'site/feedback?tab=next', 'site/page?path=/displays']) {
    await go(r); const n = await page.evaluate(() => [...document.querySelectorAll('#content [data-role="team"]')].filter(el => getComputedStyle(el).display === 'none').length); if (n) hidden.push(r);
  }
  return (await page.locator('#role').count()) === 0 && (hidden.length === 0 || (console.log('hidden', hidden), false));
});

for (const [s, n] of results) console.log(s.padEnd(5), n);
console.log(errors.length ? 'PAGE ERRORS:\n' + [...new Set(errors)].join('\n') : 'no page errors');
await browser.close();
process.exit(results.some(r => r[0] === 'FAIL') || errors.length ? 1 : 0);
