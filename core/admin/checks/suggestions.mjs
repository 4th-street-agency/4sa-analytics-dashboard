// Workstream 2: Suggestions and Calendar. The board by keyboard (open a card, Start, Schedule a date, Published), the
// calendar's month navigation, the agenda at 390 and 320, Copy and Download brief, picking a Notion database and Push,
// axe in light and dark, and no sideways scroll. The mock answers content/suggestions and content/calendar only when
// the state has sg set (an object; it fills in its gaps from fixtures/suggestions.mjs).
import path from 'node:path';
import { sampleGaps, listAnswer, calendarAnswer, briefAnswer } from '../fixtures/suggestions.mjs';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const addDays = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const shift = (ym, by) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + by, 1)).toISOString().slice(0, 7);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const label = ym => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;

const DBS = [{ id: '01234567-89ab-cdef-0123-456789abcdef', title: 'Content calendar', url: null }, { id: 'ffffffff-0000-4000-8000-000000000001', title: 'Ideas', url: null }];
const NOT_SHARED = 'The Notion integration cannot see that database. In Notion, open the database, choose Connections, and add the integration whose token is NOTION_TOKEN.';

export function mock(ep, req, url, s, answer) {
  if (!s.sg || (ep !== 'content/suggestions' && ep !== 'content/calendar')) return undefined;
  const st = s.sg;
  st.gaps = st.gaps || sampleGaps(TODAY);
  st.writes = st.writes || [];
  if (st.status) return answer(st.status, { ok: false, message: st.message || 'Suggestions need the database migration. Run it (INSTALL.md step 3), then reload.' });
  const m = req.method(), sp = url.searchParams, id = Number(sp.get('id') || 0);
  let b = null; try { b = req.postDataJSON(); } catch (err) { /* no body */ }
  if (ep === 'content/calendar') return answer(200, calendarAnswer(st.gaps, TODAY, sp.get('month')));
  if (m !== 'GET') st.writes.push({ method: m, id, search: url.search, body: b });
  const find = () => st.gaps.find(g => g.id === id);
  if (st.extra) { const a = st.extra(m, sp, b, find, answer); if (a !== undefined) return a; }
  // Notion: st.notion is { configured, databaseId, database, error }; st.notionFail makes picking answer as an integration
  // that is not shared with the database.
  if (sp.get('notion') === '1') {
    const N = st.notion || { configured: false, databaseId: null, database: null, error: null };
    if (m === 'GET') return answer(200, { ok: true, configured: N.configured, databases: N.configured ? DBS : [], notion: N });
    if (st.notionFail) { N.error = NOT_SHARED; st.notion = N; return answer(502, { ok: false, message: NOT_SHARED }); }
    const d = DBS.find(x => x.id === b.database) || { id: b.database, title: 'Pasted database' };
    st.notion = { configured: true, databaseId: d.id, database: d.title, error: null };
    return answer(200, { ok: true, notion: st.notion });
  }
  if (m === 'POST' && id && sp.get('action') === 'push') {
    const g = find();
    g.notionPageId = 'aaaaaaaa-0000-4000-8000-000000000001'; g.notionUrl = 'https://www.notion.so/aaaaaaaa000040008000000000000001';
    return answer(200, { ok: true, pageId: g.notionPageId, url: g.notionUrl, gap: g });
  }
  if (m === 'GET' && id && sp.get('brief')) return find() ? answer(200, briefAnswer(find())) : answer(404, { ok: false, message: 'That suggestion no longer exists. Reload the page.' });
  if (m === 'GET' && id) return find() ? answer(200, { ok: true, gap: find() }) : answer(404, { ok: false, message: 'That suggestion no longer exists. Reload the page.' });
  if (m === 'GET') return answer(200, listAnswer(st.gaps, TODAY, st.notion));
  if (m === 'POST' && !id) {
    const g = { ...sampleGaps(TODAY)[7], id: 100 + st.gaps.length, kind: 'manual', status: 'suggested', title: b.title.trim(), summary: b.summary || '', path: b.path || null, priority: b.priority || 'p2', createdBy: 'owner@sample.test', createdAt: new Date().toISOString() };
    st.gaps.push(g);
    return answer(201, { ok: true, gap: g });
  }
  const g = find();
  if (!g) return answer(404, { ok: false, message: 'That suggestion no longer exists. Reload the page.' });
  if (m === 'DELETE') { g.status = 'dismissed'; return answer(200, { ok: true, gap: g }); }
  if (m === 'PUT') {
    if (b.status === 'published' && g.status !== 'published') { g.publishedAt = new Date().toISOString(); g.measureAfter = new Date(Date.now() + 21 * 864e5).toISOString(); }
    else if (b.status && b.status !== 'published' && g.status === 'published' && !g.measuredAt) { g.publishedAt = null; g.measureAfter = null; }
    if (b.status) g.status = b.status;
    if ('target_date' in b) g.targetDate = b.target_date || null;
    if (b.priority) g.priority = b.priority;
    return answer(200, { ok: true, gap: g });
  }
  return undefined;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
  const SG = BASE + '#/content/suggestions', CAL = BASE + '#/content/calendar';
  const active = page => page.evaluate(() => { const a = document.activeElement; return a ? { k: a.dataset.k || '', id: a.id, open: a.dataset.sgOpen || '', text: a.textContent.trim() } : {}; });
  const tabTo = async (page, k, back = false) => { for (let i = 0; i < 12; i++) { if ((await active(page)).k === k) return true; await page.keyboard.press(back ? 'Shift+Tab' : 'Tab'); } return (await active(page)).k === k; };

  // The board at 1440, by keyboard.
  {
    const s = { signedIn: true, sg: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: SG });
    await page.waitForSelector('.pg-sg-board .pg-sg-card');
    const cols = await page.evaluate(() => [...document.querySelectorAll('.pg-sg-board > .pg-sg-col')].map(c => [c.querySelector('h2').textContent.replace(/\s+/g, ' ').trim(), c.querySelectorAll('.pg-sg-card').length]));
    ok('suggestions: the board has Suggested, In progress and Published, with dismissed ones hidden', JSON.stringify(cols) === JSON.stringify([['Suggested 3', 3], ['In progress 2', 2], ['Published 2', 2]]) && await page.locator('#sg-dismissed').isHidden(), JSON.stringify(cols));
    const badge = await page.evaluate(() => (document.querySelector('[data-badge="content/suggestions"]') || {}).textContent || '');
    ok('suggestions: the menu badge is the open count', badge === '5', badge);
    await page.screenshot({ path: path.join(OUT, 'suggestions-board-1440.png'), fullPage: true });
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('suggestions: axe on the board, light: 0 violations', v.length === 0, v.join('; '));

    await page.focus('[data-sg-open="2"]');
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Suggestion' });
    await sheet.waitFor();
    await page.waitForFunction(() => (document.activeElement || {}).dataset?.k === 'move');
    ok('suggestions: Enter on a card opens it, with its evidence and Start focused', /Average position/.test(await sheet.innerText()) && (await active(page)).text === 'Start', JSON.stringify(await active(page)));
    v = await axeRun(page);
    ok('suggestions: axe on an open suggestion, light: 0 violations', v.length === 0, v.join('; '));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Started/.test((document.querySelector('.fx .pg-sg-status') || {}).textContent || ''));
    ok('suggestions: Start moves it to in progress and keeps focus on the next step', (await active(page)).text === 'Mark published', JSON.stringify(await active(page)));
    const target = addDays(TODAY, 9);
    ok('suggestions: Schedule is reachable by Tab', await tabTo(page, 'schedule'));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'sg-date');
    await page.locator('#sg-date').fill(target);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Scheduled for/.test((document.querySelector('.fx .pg-sg-status') || {}).textContent || ''));
    ok('suggestions: a date typed and Enter schedules it, and focus goes back to Schedule', (await active(page)).k === 'schedule', JSON.stringify(await active(page)));
    ok('suggestions: Mark published is reachable by Shift+Tab', await tabTo(page, 'move', true));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Marked published/.test((document.querySelector('.fx .pg-sg-status') || {}).textContent || ''));
    const writes = s.sg.writes.filter(w => w.id === 2).map(w => JSON.stringify(w.body));
    ok('suggestions: the writes were Start, the date and Published, as PUT ?id=2', JSON.stringify(writes) === JSON.stringify([JSON.stringify({ status: 'in_progress' }), JSON.stringify({ target_date: target }), JSON.stringify({ status: 'published' })]), writes.join(' | '));
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    const back = await active(page), inPublished = await page.locator('.pg-sg-col:has(#sg-col-published) [data-sg-open="2"]').count();
    ok('suggestions: Escape closes it, focus returns to the card, and the card is now under Published', back.open === '2' && inPublished === 1, JSON.stringify(back));

    // Add a suggestion, and the dismissed ones.
    await page.locator('[data-sg-add]').click();
    const add = page.getByRole('dialog', { name: 'Add a suggestion' });
    await add.waitFor();
    await page.locator('#sg-title').fill('A page about widget sizes for small rooms');
    await page.locator('#sg-path').fill('/guides/small-rooms');
    await add.getByRole('button', { name: 'High' }).click();
    await add.getByRole('button', { name: 'Add suggestion' }).click();
    await add.waitFor({ state: 'detached' });
    const made = s.sg.writes.find(w => w.method === 'POST');
    ok('suggestions: Add a suggestion posts it and the new card is focused', !!made && made.body.priority === 'p1' && made.body.path === '/guides/small-rooms' && /small rooms/.test((await active(page)).text), JSON.stringify(made && made.body));
    await page.locator('#sg-show-dismissed').click();
    ok('suggestions: Show dismissed lists the dismissed ones with Restore', await page.locator('#sg-dismissed').isVisible() && await page.locator('#sg-dismissed [data-sg-move="suggested"]').count() === 1);
    await ctx.close();

    const dk = await open(1440, 1000, { signedIn: true, sg: {} }, { scheme: 'dark', url: SG });
    await dk.page.waitForSelector('.pg-sg-board .pg-sg-card');
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('suggestions: axe on the board, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.page.locator('[data-sg-open="3"]').click();
    await dk.page.getByRole('dialog', { name: 'Suggestion' }).locator('.pg-sg-kv').waitFor();
    v = await axeRun(dk.page);
    ok('suggestions: axe on an open suggestion, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
  }

  // A brief from a card: Copy brief and Download brief-<slug>.md, and from inside a suggestion's sheet.
  {
    const s = { signedIn: true, sg: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: SG });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    await page.waitForSelector('.pg-sg-board .pg-sg-card');
    await page.locator('[data-sg-brief="1"]').click();
    const sheet = page.getByRole('dialog', { name: 'Brief' });
    await sheet.locator('.pg-sg-md').waitFor();
    const want = briefAnswer(sampleGaps(TODAY)[0]);
    const md = await sheet.locator('.pg-sg-md').innerText();
    ok('suggestions: Brief on a card opens the brief, with its seven sections in order', (md.match(/^## .+$/gm) || []).join('|') === (want.markdown.match(/^## .+$/gm) || []).join('|') && s.hits.includes('GET content/suggestions?id=1&brief=1'), (md.match(/^## .+$/gm) || []).join('|'));
    ok('suggestions: the brief opens with Copy brief focused', (await page.evaluate(() => (document.activeElement || {}).dataset?.k)) === 'copy');
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(OUT, 'brief-1440.png') });
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('suggestions: axe on the brief, light: 0 violations', v.length === 0, v.join('; '));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Copied/.test((document.querySelector('.fx .pg-sg-status') || {}).textContent || ''));
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    ok('suggestions: Copy brief puts the whole brief on the clipboard', clip === want.markdown, clip.slice(0, 80));
    const [dl] = await Promise.all([page.waitForEvent('download'), sheet.locator('[data-sg-download]').click()]);
    const file = await dl.path().then(p => import('node:fs').then(fs => fs.readFileSync(p, 'utf8')));
    ok('suggestions: Download saves brief-<slug>.md with the brief in it', dl.suggestedFilename() === want.filename && /^brief-[a-z0-9-]+\.md$/.test(dl.suggestedFilename()) && file === want.markdown, dl.suggestedFilename());
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    await page.locator('[data-sg-open="4"]').click();
    const detail = page.getByRole('dialog', { name: 'Suggestion' });
    await detail.locator('[data-sg-brief]').click();
    await page.getByRole('dialog', { name: 'Brief' }).locator('.pg-sg-md').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Brief' }).waitFor({ state: 'detached' });
    ok('suggestions: Brief inside a suggestion opens over it, and Escape closes only the brief', await detail.isVisible() && (await page.evaluate(() => (document.activeElement || {}).dataset?.k)) === 'brief');
    await ctx.close();
    const dk = await open(1440, 1000, { signedIn: true, sg: {} }, { scheme: 'dark', url: SG });
    await dk.page.waitForSelector('.pg-sg-board .pg-sg-card');
    await dk.page.locator('[data-sg-brief="3"]').click();
    await dk.page.getByRole('dialog', { name: 'Brief' }).locator('.pg-sg-md').waitFor();
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('suggestions: axe on the brief, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
    const ph = await open(320, 800, { signedIn: true, sg: {} }, { url: SG });
    await ph.page.waitForSelector('.pg-sg-board .pg-sg-card');
    await ph.page.locator('[data-sg-brief="1"]').click();
    await ph.page.getByRole('dialog', { name: 'Brief' }).locator('.pg-sg-md').waitFor();
    await ph.page.waitForTimeout(400);
    const f = await ph.page.evaluate(() => { const b = document.querySelector('.fx-body'); return { sideways: b.scrollWidth > b.clientWidth + 1, doc: document.documentElement.scrollWidth, vw: innerWidth }; });
    ok('suggestions: at 320px the brief fits the width', !f.sideways && f.doc <= f.vw, JSON.stringify(f));
    await ph.ctx.close();
  }

  // Notion: without the key the page says what to add; with it, pick the database, then Push from a suggestion.
  {
    const off = await open(1440, 900, { signedIn: true, sg: {} }, { url: SG });
    await off.page.waitForSelector('.pg-sg-board .pg-sg-card');
    ok('suggestions: without NOTION_TOKEN the page says to add it, and no Push is offered', /NOTION_TOKEN/.test(await off.page.locator('.pg-sg').innerText()) && await off.page.locator('#sg-notion-pick').count() === 0);
    await off.ctx.close();

    const s = { signedIn: true, sg: { notion: { configured: true, databaseId: null, database: null, error: null } } };
    const { ctx, page } = await open(1440, 1000, s, { url: SG });
    await page.waitForSelector('#sg-notion-pick');
    await page.focus('#sg-notion-pick');
    await page.keyboard.press('Enter');
    const pick = page.getByRole('dialog', { name: 'Notion database for briefs' });
    await pick.locator('input[name="sg-db"]').first().waitFor();
    await page.waitForTimeout(450);
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('suggestions: axe on the Notion database picker, light: 0 violations', v.length === 0, v.join('; '));
    ok('suggestions: the picker lists the databases the integration can see, the first one chosen and focused', (await pick.locator('label').allInnerTexts()).map(t => t.trim()).join('|') === 'Content calendar|Ideas|Or paste the link to the database'
      && await page.evaluate(() => document.activeElement && document.activeElement.name === 'sg-db' && document.activeElement.checked));
    await page.keyboard.press('ArrowDown');
    await pick.getByRole('button', { name: 'Use this database' }).click();
    await pick.waitFor({ state: 'detached' });
    await page.waitForFunction(() => /Briefs go to Ideas/.test((document.querySelector('.pg-sg') || {}).textContent || ''));
    const put = s.sg.writes.find(w => w.method === 'PUT' && w.search === '?notion=1');
    ok('suggestions: picking a database sends PUT ?notion=1 with its id, and the page names it', !!put && put.body.database === 'ffffffff-0000-4000-8000-000000000001' && (await page.evaluate(() => document.activeElement.id)) === 'sg-notion-pick', JSON.stringify(put && put.body));
    // An integration not shared with a pasted database: the plain error, in the sheet and then on the page.
    s.sg.notionFail = true;
    await page.locator('#sg-notion-pick').click();
    await pick.locator('#sg-db-link').waitFor();
    await page.locator('#sg-db-link').fill('https://www.notion.so/team/Other-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
    await pick.getByRole('button', { name: 'Use this database' }).click();
    await page.waitForFunction(() => /cannot see that database/.test((document.querySelector('.fx-foot .err') || {}).textContent || ''));
    ok('suggestions: a database the integration cannot see says so plainly, on the field', (await page.locator('#sg-db-link').getAttribute('aria-invalid')) === 'true');
    await page.keyboard.press('Escape');
    s.sg.notionFail = false; s.sg.notion.error = null;
    // Push from a suggestion.
    await page.locator('[data-sg-open="1"]').click();
    const sheet = page.getByRole('dialog', { name: 'Suggestion' });
    await sheet.locator('[data-sg-push]').waitFor();
    await sheet.locator('[data-sg-push]').click();
    await page.waitForFunction(() => /In Notion/.test((document.querySelector('.fx .pg-sg-status') || {}).textContent || ''));
    const pushed = s.sg.writes.find(w => w.method === 'POST' && w.search === '?id=1&action=push');
    const link = await sheet.locator('a[data-k="notion"]').getAttribute('href');
    ok('suggestions: Push to Notion sends POST ?id=1&action=push, and the sheet offers Open in Notion', !!pushed && /^https:\/\/www\.notion\.so\//.test(link || '') && (await page.evaluate(() => document.activeElement.dataset.k)) === 'notion', link);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    ok('suggestions: the card now shows In Notion', /In Notion/.test(await page.locator('.pg-sg-card[data-sg-card="1"]').innerText()));
    await page.screenshot({ path: path.join(OUT, 'suggestions-notion-1440.png') });
    await ctx.close();
    const dk = await open(1440, 1000, { signedIn: true, sg: { notion: { configured: true, databaseId: null, database: null, error: null } } }, { scheme: 'dark', url: SG });
    await dk.page.waitForSelector('#sg-notion-pick');
    await dk.page.locator('#sg-notion-pick').click();
    await dk.page.getByRole('dialog', { name: 'Notion database for briefs' }).locator('input[name="sg-db"]').first().waitFor();
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('suggestions: axe on the Notion database picker, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
  }

  // Phones: the board is a list grouped by status.
  for (const w of [390, 320]) {
    const p = await open(w, 800, { signedIn: true, sg: {} }, { url: SG });
    await p.page.waitForSelector('.pg-sg-board .pg-sg-card');
    const m = await p.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, cols: getComputedStyle(document.querySelector('.pg-sg-board')).gridTemplateColumns.split(' ').length,
      minH: Math.min(...[...document.querySelectorAll('.pg-sg .btn, .pg-sg-open')].filter(b => b.getClientRects().length).map(b => b.getBoundingClientRect().height)) }));
    ok(`suggestions: at ${w}px the board is one list grouped by status, does not scroll sideways, and its controls are at least 24px`, m.doc <= m.vw && m.cols === 1 && m.minH >= 24, JSON.stringify(m));
    if (w === 390) await p.page.screenshot({ path: path.join(OUT, 'suggestions-board-390.png'), fullPage: true });
    await p.page.locator('[data-sg-open="1"]').click();
    await p.page.getByRole('dialog', { name: 'Suggestion' }).locator('.pg-sg-kv').waitFor();
    await p.page.waitForTimeout(400);
    const f = await p.page.evaluate(() => { const b = document.querySelector('.fx-body'); return { sideways: b.scrollWidth > b.clientWidth + 1, doc: document.documentElement.scrollWidth, vw: innerWidth }; });
    ok(`suggestions: at ${w}px an open suggestion fits the width`, !f.sideways && f.doc <= f.vw, JSON.stringify(f));
    await p.ctx.close();
  }

  // The calendar: the month, previous and next by keyboard, Schedule from the list of unscheduled ones.
  {
    const s = { signedIn: true, sg: {} };
    const { ctx, page } = await open(1440, 1100, s, { url: CAL });
    await page.waitForSelector('.pg-cal-grid');
    const now = TODAY.slice(0, 7), cap = () => page.locator('.pg-cal-grid caption').innerText();
    const items = await page.evaluate(() => [...document.querySelectorAll('.pg-cal-grid .pg-cal-item')].map(b => b.dataset.sgOpen).sort());
    ok('suggestions: the calendar shows this month with its scheduled and published pieces', (await cap()) === label(now) && items.length >= 1, `${await cap()} ${items}`);
    await page.screenshot({ path: path.join(OUT, 'calendar-1440.png'), fullPage: true });
    await page.focus('#sg-cal-next');
    await page.keyboard.press('Enter');
    await page.waitForFunction(l => (document.querySelector('.pg-cal-grid caption') || {}).textContent === l, label(shift(now, 1)));
    ok('suggestions: Next shows the next month, reads it, and keeps focus on Next', (await active(page)).id === 'sg-cal-next' && s.hits.some(h => h === `GET content/calendar?month=${shift(now, 1)}`), JSON.stringify(await active(page)));
    await page.focus('#sg-cal-prev');
    await page.keyboard.press('Enter');
    await page.waitForFunction(l => (document.querySelector('.pg-cal-grid caption') || {}).textContent === l, label(now));
    await page.keyboard.press('Enter');
    await page.waitForFunction(l => (document.querySelector('.pg-cal-grid caption') || {}).textContent === l, label(shift(now, -1)));
    ok('suggestions: Previous twice goes back a month from this one, with This month offered', (await active(page)).id === 'sg-cal-prev' && await page.locator('#sg-cal-now').count() === 1);
    await page.locator('#sg-cal-now').click();
    await page.waitForFunction(l => (document.querySelector('.pg-cal-grid caption') || {}).textContent === l, label(now));
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('suggestions: axe on the calendar, light: 0 violations', v.length === 0, v.join('; '));
    const sid = await page.locator('.pg-sg-card [data-sg-schedule]').first().getAttribute('data-sg-schedule');
    await page.locator('.pg-sg-card [data-sg-schedule]').first().click();
    await page.getByRole('dialog', { name: 'Suggestion' }).waitFor();
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'sg-date');
    await page.locator('#sg-date').fill(TODAY);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Scheduled for/.test((document.querySelector('.fx .pg-sg-status') || {}).textContent || ''));
    await page.keyboard.press('Escape');
    await page.waitForSelector(`.pg-cal-grid td[aria-current="date"] .pg-cal-item[data-sg-open="${sid}"]`);
    const scheduled = s.sg.writes.find(w => w.id === Number(sid) && w.body && w.body.target_date === TODAY);
    ok('suggestions: Schedule from the calendar\'s unscheduled list sets the date and puts it on today', !!scheduled && await page.locator(`.pg-sg-card [data-sg-schedule="${sid}"]`).count() === 0, JSON.stringify(scheduled));
    await ctx.close();
    const dk = await open(1440, 1100, { signedIn: true, sg: {} }, { scheme: 'dark', url: CAL });
    await dk.page.waitForSelector('.pg-cal-grid');
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('suggestions: axe on the calendar, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
  }

  // The agenda on phones.
  for (const w of [390, 320]) {
    const p = await open(w, 800, { signedIn: true, sg: {} }, { url: CAL });
    await p.page.waitForSelector('.pg-cal-agenda');
    const m = await p.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, grid: getComputedStyle(document.querySelector('.pg-cal-grid')).display,
      agenda: getComputedStyle(document.querySelector('.pg-cal-agenda')).display, days: document.querySelectorAll('.pg-cal-agenda h2').length }));
    ok(`suggestions: at ${w}px the calendar is an agenda list and does not scroll sideways`, m.doc <= m.vw && m.grid === 'none' && m.agenda === 'flex' && m.days >= 1, JSON.stringify(m));
    if (w === 390) await p.page.screenshot({ path: path.join(OUT, 'calendar-390.png'), fullPage: true });
    await p.ctx.close();
  }

  // Before the migration, both pages say so in the server's words.
  {
    const s = { signedIn: true, sg: { status: 503 } };
    const { ctx, page } = await open(1440, 900, s, { url: SG });
    await page.waitForSelector('.pg-stub[data-stub="content/suggestions"]');
    ok('suggestions: before the migration the board says to run it', /database migration/.test(await page.locator('#content').innerText()));
    await page.evaluate(() => { location.hash = '#/content/calendar'; });
    await page.waitForSelector('.pg-stub[data-stub="content/calendar"]');
    ok('suggestions: before the migration the calendar says to run it', /database migration/.test(await page.locator('#content').innerText()));
    await ctx.close();
  }
}
