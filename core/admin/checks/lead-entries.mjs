// Form entries on Leads (page-leads.js, page-settings.js): the Name column and the entry sheet on All leads, the Form
// entries card on Forms, and the warning when old entries are not being deleted. The mock answers GET and DELETE
// /admin/api/lead-entries from fixtures/lead-entries.mjs only when the state carries le, to the contract in
// docs/superpowers/plans/2026-12-16-form-entries.md. A site that stores no entries must look and behave as before.
import path from 'node:path';
import { DETAIL_KEYS, HOSTILE, LEAD_KEYS, ROW_KEYS, detailAnswer, entries, listAnswer, plainEntries, withEntries } from '../fixtures/lead-entries.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const OLD_COLS = 'When|Type|Page|Source|Campaign or keyword|Remove';
const OLD_NOTE = 'Only Google Ads passes the search keyword into the link (utm_term), so only paid leads show one. Google does not pass the keyword for organic searches. The dashboard stores the lead event (when, which page, where the visitor came from), not what the visitor typed. Names, emails and messages stay in your inbox.';
const KEPT = 'Names and messages are kept for up to 90 days, then deleted. Email addresses and phone numbers stay in your inbox.';

const SHOTS = [['1440-light', 1440, 1000, 'light'], ['1440-dark', 1440, 1000, 'dark'], ['390', 390, 844, 'light']];

export async function mock(ep, req, url, s, answer) {
  if (!s.le || ep !== 'lead-entries') return undefined;
  const L = s.le, id = url.searchParams.get('id'), status = url.searchParams.get('status'), e = L.all.find(x => x.id === id);
  if (req.method() === 'DELETE') {
    if (L.slowDelete) await new Promise(r => setTimeout(r, 700));
    if (L.failDelete) return answer(500, { ok: false });
    if (!e) return answer(404, { ok: false, message: 'That entry is gone.' });
    L.all = L.all.filter(x => x !== e);
    return answer(200, { ok: true });
  }
  if (id) return L.failRead ? answer(500, { ok: false }) : e ? answer(200, detailAnswer(e)) : answer(404, { ok: false, message: 'That entry is gone.' });
  if (L.delay) await new Promise(r => setTimeout(r, L.delay[status || 'all'] || 0));
  if (L.failList) return answer(500, { ok: false });
  return answer(200, listAnswer(L.all, status, !!L.cut));
}

// A state whose period data carries the entries that still exist, and the leads removed on the page.
function site(o = {}) {
  const s = { signedIn: true, le: { all: (o.plain ? plainEntries : entries)(o.filler || 0), ...o.le } };
  s.mutate = d => {
    withEntries(d, s.le.all, o.cleanup || null);
    if (o.removed) {
      const out = d.leads.log.filter(l => l.entry).slice(0, 2);
      d.leads.log = d.leads.log.filter(l => !out.includes(l)); d.leads.total -= out.length;
      d.leads.removed = out.map(l => ({ id: l.id, when: l.when, type: l.type, page: l.page, removedBy: 'owner@sample.test', removedWhen: 'Dec 15, 9:00 AM', note: '', entry: l.entry }));
    }
    if (o.noForms) Object.assign(d.leads, { forms: 0, formList: [] });
    if (o.after) o.after(d);
  };
  return s;
}

export async function run({ open, ok, BASE, OUT, AXE, errors }) {
  const url = (page, q = 'p=28') => `${BASE}#/leads${page ? '/' + page : ''}?${q}`;
  const shot = (page, name, o = {}) => page.screenshot({ path: path.join(OUT, name + '.png'), ...o });
  const axe = async page => {
    await page.waitForTimeout(450); await page.addScriptTag({ content: AXE });
    return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS);
  };
  const LOG = '.pg-leads-log [data-pane]:not([hidden])';
  const cols = (page, sel) => page.evaluate(q => [...document.querySelectorAll(q + ' thead th')].map(x => x.textContent.trim()).join('|'), sel);
  const wide = page => page.evaluate(() => { const m = document.querySelector('#main'), b = document.querySelector('.fx-host:not(.fx-closing) .fx-body'); return { doc: document.documentElement.scrollWidth, vw: innerWidth, main: m.scrollWidth, box: m.clientWidth, sheet: b ? b.scrollWidth - b.clientWidth : 0 }; });
  const fits = m => m.doc <= m.vw && m.main <= m.box && m.sheet <= 0;
  const sheetGone = page => page.waitForFunction(() => !document.querySelector('.fx-host'));
  const openEntry = async (page, id) => {
    await page.locator(`${LOG} [data-entry="${id}"]`).click();
    const dlg = page.getByRole('dialog', { name: 'Form entry' });
    await dlg.locator('[data-entry-body]').waitFor(); await page.waitForTimeout(400);
    return dlg;
  };
  const safe = page => page.evaluate(() => !window.__xss && !document.querySelector('#app img[src="x"], .fx-host img, #content script, .fx-host script'));

  // The mock is the contract and nothing more.
  {
    const all = entries(), same = (o, k) => Object.keys(o).join() === k.join();
    ok('lead entries: the mock carries exactly the fields in the contract', listAnswer(all).entries.every(e => same(e, ROW_KEYS)) && all.every(e => { const d = detailAnswer(e).entry; return same(d, DETAIL_KEYS) && (!d.lead || same(d.lead, LEAD_KEYS)) && d.matched === !!d.lead; }));
  }

  // A site that does not store entries: as before, with leads.entries false and with the field missing.
  for (const [what, mutate] of [['false', d => { d.leads.entries = false; d.leads.entryCleanup = null; }], ['missing', null]]) {
    const s = { signedIn: true, mutate };
    const { ctx, page } = await open(1440, 900, s, { url: url('all') });
    await page.waitForSelector('.pg-leads-log tbody tr');
    const c0 = await cols(page, LOG), note = await page.locator('.pg-leads > .note').last().innerText(), ctl = await page.locator('[data-entry]').count();
    ok(`lead entries: with leads.entries ${what}, the log has today's columns and note, and no name control`, c0 === OLD_COLS && note === OLD_NOTE && !ctl, JSON.stringify({ c0, note, ctl }));
    await page.evaluate(() => { location.hash = '#/leads/forms?p=28'; });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Forms'); await page.waitForSelector('.pg-leads .tiles'); await page.waitForTimeout(300);
    ok(`lead entries: with leads.entries ${what}, Forms has no Form entries card and the dashboard asks for no entries`, await page.locator('.pg-leads-entries').count() === 0 && !/Form entries/.test(await page.locator('#content').innerText()) && !s.hits.some(h => /lead-entries/.test(h)), s.hits.join(' | '));
    await ctx.close();
  }
  {
    const s = { signedIn: true, mutate: d => { d.leads.log.forEach((l, i) => { l.id = String(i + 1); }); d.leads.entries = false; } };
    const { ctx, page } = await open(1440, 900, s, { url: url('all') });
    await page.locator(`${LOG} [data-lead-remove]`).first().click();
    const dlg = page.getByRole('dialog', { name: 'Remove this lead?' }); await dlg.waitFor();
    ok('lead entries: with no entries stored, the removal note says nothing about names', !/names/i.test(await dlg.innerText()), await dlg.innerText());
    await ctx.close();
  }

  // All leads with entries, at 1440 in light.
  {
    const s = site();
    const { ctx, page } = await open(1440, 1000, s, { url: url('all') });
    await page.waitForSelector(`${LOG} [data-entry="e1"]`);
    const m = await page.evaluate(sel => {
      const rows = [...document.querySelectorAll(sel + ' tbody tr')].map(r => ({ type: r.cells[1].textContent.trim(), html: r.cells[2].innerHTML, btn: (r.cells[2].querySelector('button') || { textContent: '' }).textContent, label: (r.cells[2].querySelector('button') || { getAttribute: () => '' }).getAttribute('aria-label'), sub: (r.cells[2].querySelector('.muted') || { textContent: '' }).textContent }));
      return { rows, named: rows.filter(r => r.btn) };
    }, LOG);
    const c1 = await cols(page, LOG);
    ok('lead entries: the log has a Name column after Type', c1 === OLD_COLS.replace('Type|', 'Type|Name|'), c1);
    ok('lead entries: the name is a button with the company beneath it, and the cell is empty on every other lead', m.named.length === 3 && m.named[0].btn === 'Dana Reed' && m.named[0].sub === 'Sample Co' && m.rows.filter(r => !r.btn).every(r => r.html === '') && m.rows.some(r => r.type === 'Call' && r.html === ''), JSON.stringify(m.named));
    ok('lead entries: the button is announced with the name first and what it opens', /^Dana Reed, /.test(m.named[0].label) && /form entry/.test(m.named[0].label), m.named[0].label);
    ok('lead entries: a matched entry with no name says No name given', m.named[2].btn === 'No name given' && m.named[2].sub === '', JSON.stringify(m.named[2]));
    ok('lead entries: a name and a company holding markup show as text in the log, in the aria-label too', m.named[1].btn === HOSTILE && m.named[1].sub === HOSTILE && m.named[1].label.startsWith(HOSTILE) && await safe(page), JSON.stringify(m.named[1]));
    const note = await page.locator('.pg-leads > .note').last().innerText();
    ok('lead entries: the note under the log says how long names are kept, and no longer says they stay in the inbox', note.includes(KEPT) && !/not what the visitor typed|Names, emails and messages/.test(note), note);
    ok('lead entries: All leads reads no entry until one is opened', !s.hits.some(h => /lead-entries/.test(h)), s.hits.join(' | '));

    const total0 = await page.locator('.pg-leads .card.hl strong').first().innerText();
    let dlg = await openEntry(page, 'e1');
    const t = await dlg.innerText(), msg = await dlg.locator('[data-entry-message]').evaluate(e => ({ text: e.innerText, ws: getComputedStyle(e).whiteSpace }));
    ok('lead entries: the sheet has the name, company, message, answers, page, source and time', ['Dana Reed', 'Sample Co', 'We need a two day shoot', 'Budget', '$10,000 to $25,000', 'How did you hear about us?', 'A friend', '/contact', 'Google Ads', 'Dec 14'].every(x => t.includes(x)), t);
    ok('lead entries: the message keeps its line breaks', msg.text === entries()[0].message && msg.ws === 'pre-wrap', JSON.stringify(msg));
    const va = await axe(page); ok('lead entries: axe on the open sheet, light: 0 violations', !va.length, va.join('; '));
    await page.keyboard.press('Escape'); await sheetGone(page);
    ok('lead entries: closing the sheet returns focus to the name', await page.evaluate(() => document.activeElement.dataset.entry) === 'e1');

    dlg = await openEntry(page, 'e2');
    const h = await dlg.innerText();
    ok('lead entries: markup in the name, company, message, answer, form, rule, page and source shows as text in the sheet', h.split(HOSTILE).length - 1 >= 9 && await safe(page), String(h.split(HOSTILE).length - 1));
    const hw = await wide(page); ok('lead entries: long unbroken text does not widen the sheet', fits(hw), JSON.stringify(hw));
    await page.keyboard.press('Escape'); await sheetGone(page);

    // A failed read says so and can be retried.
    s.le.failRead = true;
    await page.locator(`${LOG} [data-entry="e1"]`).click();
    dlg = page.getByRole('dialog', { name: 'Form entry' });
    await dlg.getByRole('button', { name: 'Retry' }).waitFor();
    ok('lead entries: a failed read says so, and offers no Delete', /Could not load this entry/.test(await dlg.innerText()) && await dlg.getByRole('button', { name: 'Delete entry' }).count() === 0, await dlg.innerText());
    s.le.failRead = false;
    await dlg.getByRole('button', { name: 'Retry' }).click();
    await dlg.locator('[data-entry-body]').waitFor();
    ok('lead entries: Retry reads it again, and keeps focus in the sheet', /Dana Reed/.test(await dlg.innerText()) && await page.evaluate(() => !!document.activeElement.closest('.fx')));

    // Delete asks first; a failed delete says so and can be retried; then the name goes and the lead stays.
    const dels = () => s.hits.filter(x => /^DELETE lead-entries/.test(x));
    await dlg.getByRole('button', { name: 'Delete entry' }).click();
    const ask = page.getByRole('dialog', { name: 'Delete this entry?' }); await ask.waitFor(); await page.waitForTimeout(400);
    ok('lead entries: Delete entry asks first, and says the lead stays and the inbox is separate', dels().length === 0 && /lead stays/.test(await ask.innerText()) && /inbox/.test(await ask.innerText()), await ask.innerText());
    await page.keyboard.press('Escape'); await ask.waitFor({ state: 'detached' });
    ok('lead entries: Cancel deletes nothing and goes back to the entry', dels().length === 0 && await page.evaluate(() => document.activeElement.hasAttribute('data-entry-delete')));
    s.le.failDelete = true;
    await dlg.getByRole('button', { name: 'Delete entry' }).click(); await ask.waitFor();
    await ask.getByRole('button', { name: 'Delete entry' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.fx-foot .err')].some(x => x.textContent));
    ok('lead entries: a failed delete says so and stays open', /Could not delete it\. Try again\./.test(await ask.innerText()) && dels().length === 1, await ask.innerText());
    // The question closed while the delete was on its way: the failure is said on the entry.
    s.le.slowDelete = true;
    await ask.getByRole('button', { name: 'Delete entry' }).click(); await page.keyboard.press('Escape');
    await ask.waitFor({ state: 'detached' }); await page.waitForTimeout(900);
    ok('lead entries: a delete that fails after the question was closed says so on the entry', /Could not delete it\. Try again\./.test(await dlg.innerText()), await dlg.innerText().then(x => x.slice(-80)));
    s.le.slowDelete = false; s.hits.splice(s.hits.findIndex(x => /^DELETE/.test(x)), 1);
    await dlg.getByRole('button', { name: 'Delete entry' }).click(); await ask.waitFor();
    s.le.failDelete = false;
    await ask.getByRole('button', { name: 'Delete entry' }).click();
    await page.waitForFunction(() => document.querySelector('.pg-leads-log') && !document.querySelector('[data-entry="e1"]')); await sheetGone(page);
    const total1 = await page.locator('.pg-leads .card.hl strong').first().innerText(), focus = await page.evaluate(() => document.activeElement.dataset.leadRemove || document.activeElement.tagName);
    ok('lead entries: deleting sends DELETE with the id, removes the name, keeps the lead count, and focus stays on that lead\'s row', dels().join() === 'DELETE lead-entries?id=e1,DELETE lead-entries?id=e1' && total1 === total0 && /^\d+$/.test(focus) && !/Dana Reed/.test(await page.locator('#content').innerText()), JSON.stringify({ d: dels(), total0, total1, focus }));

    // Gone already (someone else deleted it, or it expired): said plainly, with nothing to retry.
    s.le.all = s.le.all.filter(e => e.id !== 'e3');
    await page.locator(`${LOG} [data-entry="e3"]`).click();
    dlg = page.getByRole('dialog', { name: 'Form entry' }); await dlg.locator('.errmsg').waitFor();
    ok('lead entries: an entry that is gone says so, with no Retry', /deleted or has expired/.test(await dlg.innerText()) && await dlg.getByRole('button', { name: 'Retry' }).count() === 0, await dlg.innerText());
    await page.keyboard.press('Escape'); await sheetGone(page);

    // The removal note asks for no names.
    await page.locator(`${LOG} [data-lead-remove]`).first().click();
    const rm = page.getByRole('dialog', { name: 'Remove this lead?' }); await rm.waitFor();
    const hint = await rm.evaluate(el => { const i = el.querySelector('#lead-note'), d = document.getElementById(i.getAttribute('aria-describedby') || 'none'); return d ? d.textContent : ''; });
    ok('lead entries: the removal note field says not to type names, as its description', /Do not type names/.test(hint), hint);
    await ctx.close();
  }

  // Removed leads keep the name, and it opens the entry.
  {
    const s = site({ removed: true });
    const { ctx, page } = await open(1440, 1000, s, { url: url('all') });
    await page.waitForSelector('.pg-leads-removed [data-entry="e1"]');
    const c2 = await cols(page, '.pg-leads-removed'), r = await page.locator('.pg-leads-removed tbody tr').first().innerText();
    ok('lead entries: Removed from leads has a Name column after Type, with the name and company', c2 === 'When|Type|Name|Page|Removed by|Note|Restore' && /Dana Reed/.test(r) && /Sample Co/.test(r) && await safe(page), `${c2} ${r}`);
    await page.locator('.pg-leads-removed [data-entry="e1"]').click();
    await page.locator('.fx [data-entry-body]').waitFor();
    ok('lead entries: the name on a removed lead opens its entry', /two day shoot/.test(await page.locator('.fx [data-entry-body]').innerText()));
    await ctx.close();
  }

  // Dark, and phones.
  {
    const { ctx, page } = await open(1440, 1000, site(), { url: url('all'), scheme: 'dark' });
    await page.waitForSelector(`${LOG} [data-entry="e1"]`);
    const v1 = await axe(page); ok('lead entries: axe on the log, dark: 0 violations', !v1.length, v1.join('; '));
    await openEntry(page, 'e1'); const v2 = await axe(page);
    ok('lead entries: axe on the open sheet, dark: 0 violations', !v2.length, v2.join('; '));
    await ctx.close();
    const li = await open(1440, 1000, site(), { url: url('all') }); await li.page.waitForSelector(`${LOG} [data-entry="e1"]`);
    const v3 = await axe(li.page); ok('lead entries: axe on the log, light: 0 violations', !v3.length, v3.join('; ')); await li.ctx.close();
  }
  // Screenshots, with ordinary words: the log and the open sheet.
  for (const [name, w, h, scheme] of SHOTS) {
    const { ctx, page } = await open(w, h, site({ plain: true }), { url: url('all'), scheme });
    await page.waitForSelector(`${LOG} [data-entry="e1"]`); await page.waitForTimeout(450);
    await shot(page, `entries-log-${name}`);
    await openEntry(page, 'e1'); await shot(page, `entries-sheet-${name}`);
    await ctx.close();
  }
  // In between, the long name must not squeeze the other columns or widen the page.
  for (const w of [700, 800, 900]) {
    const { ctx, page } = await open(w, 900, site(), { url: url('all') });
    await page.waitForSelector(`${LOG} [data-entry="e2"]`); await page.waitForTimeout(300);
    const a = await wide(page), pg = await page.evaluate(sel => Math.min(...[...document.querySelectorAll(sel + ' td.strong a')].filter(x => x.getClientRects().length).map(x => x.getBoundingClientRect().width)), LOG);
    const nm = await page.locator(`${LOG} [data-entry="e2"]`).evaluate(b => b.parentElement.getBoundingClientRect().width);
    ok(`lead entries: at ${w}px the log with a long name does not scroll the page sideways, and Name and Page stay readable`, a.doc <= a.vw && a.main <= a.box && pg >= 60 && nm >= 130, JSON.stringify({ a, pg, nm }));
    await ctx.close();
  }
  for (const w of [390, 320]) {
    const { ctx, page } = await open(w, 844, site(), { url: url('all') });
    await page.waitForSelector(`${LOG} [data-entry="e2"]`); await page.waitForTimeout(400);
    const a = await wide(page), minH = await page.evaluate(sel => Math.min(...[...document.querySelectorAll(sel + ' [data-entry]')].map(b => b.getBoundingClientRect().height)), LOG);
    ok(`lead entries: at ${w}px the log with a long name does not scroll sideways, and names are at least 24px tall`, fits(a) && minH >= 24, JSON.stringify({ a, minH }));
    for (const id of ['e1', 'e2']) {
      await openEntry(page, id); const b = await wide(page);
      ok(`lead entries: at ${w}px the sheet for ${id} does not scroll sideways`, fits(b), JSON.stringify(b));
      await page.keyboard.press('Escape'); await sheetGone(page);
    }
    await ctx.close();
  }

  // ---------- Forms: the Form entries card ----------
  const CARD = '.pg-leads-entries';
  const cardRows = page => page.evaluate(q => [...document.querySelectorAll(q + ' tbody tr')].map(r => ({ hidden: r.hidden, id: (r.querySelector('[data-entry]') || { dataset: {} }).dataset.entry, when: r.cells[0].textContent, name: r.cells[1].textContent, status: r.cells[2].querySelector('.pill').textContent, sub: [...r.cells[2].querySelectorAll('.muted')].map(x => x.textContent).join(' / '), page: r.cells[3].textContent })), CARD);
  const listed = page => page.locator(`${CARD} tbody tr, ${CARD} .empty, ${CARD} .errmsg`).first().waitFor();
  const filter = async (page, name, want) => {
    await page.locator(`${CARD} .lseg`).getByRole('button', { name, exact: true }).click();
    await page.waitForFunction(([q, n]) => { const c = document.querySelector(q); return c && !c.querySelector('[data-entries-load]') && c.querySelectorAll('tbody tr').length === n; }, [CARD, want]);
  };
  {
    const s = site();
    const { ctx, page } = await open(1440, 1000, s, { url: url('forms') });
    await page.waitForSelector(CARD); await listed(page);
    const r = await cardRows(page), by = id => r.find(x => x.id === id);
    ok('lead entries: Forms has a Form entries card with When, Name, Status and Page', await page.locator(CARD + ' .lab').innerText().then(t => /Form entries/.test(t)) && await cols(page, CARD) === 'When|Name|Status|Page', await cols(page, CARD));
    ok('lead entries: the card lists every entry, newest first', r.map(x => x.id).join() === entries().map(e => e.id).join(), JSON.stringify(r.map(x => x.id)));
    ok('lead entries: a matched entry is Accepted with nothing more to say, and one with no lead says No matching lead', by('e1').status === 'Accepted' && by('e1').sub === '' && by('e4').status === 'Accepted' && by('e4').sub === 'No matching lead', JSON.stringify([by('e1'), by('e4')]));
    ok('lead entries: a shared entry says Not matched: this ID was used twice', by('e5').sub === 'Not matched: this ID was used twice', by('e5').sub);
    ok('lead entries: a blocked entry says what blocked it, with the rule', by('e6').status === 'Blocked' && by('e6').sub === 'Spam filter: Too many links' && by('e8').status === 'Blocked' && by('e8').sub === 'Bot check: token expired', JSON.stringify([by('e6'), by('e8')]));
    ok('lead entries: one the bot check blocked says its name was not kept, and a test says Test', by('e8').name === 'Name not kept' && by('e8').page === '' && by('e9').status === 'Test' && by('e9').sub === '', JSON.stringify([by('e8'), by('e9')]));
    ok('lead entries: markup in a name, company, page and rule shows as text in the card', by('e2').name === HOSTILE + HOSTILE && by('e2').page === '/' + HOSTILE && by('e7').sub === 'Spam filter: ' + HOSTILE && await safe(page), JSON.stringify([by('e2'), by('e7')]));
    ok('lead entries: the card asks for the period on screen, once', s.hits.filter(h => /lead-entries/.test(h)).join() === 'GET lead-entries?p=28', s.hits.filter(h => /lead-entries/.test(h)).join());
    await filter(page, 'Accepted', 5);
    ok('lead entries: Accepted lists the accepted ones', (await cardRows(page)).every(x => x.status === 'Accepted') && s.hits.some(h => h === 'GET lead-entries?p=28&status=accepted'));
    await filter(page, 'Blocked', 3);
    ok('lead entries: Blocked lists both kinds of blocked entry', (await cardRows(page)).map(x => x.id).join() === 'e6,e7,e8' && s.hits.some(h => h === 'GET lead-entries?p=28&status=blocked'));
    await page.locator(`${CARD} [data-entry="e6"]`).click();
    let body = page.locator('.fx [data-entry-body]'); await body.waitFor();
    ok('lead entries: a blocked entry opens with its message, its status and its rule', /Buy links here/.test(await body.innerText()) && /Blocked/.test(await body.innerText()) && /Too many links/.test(await body.innerText()) && !/No matching lead/.test(await body.innerText()), await body.innerText());
    await page.waitForTimeout(400); await page.keyboard.press('Escape'); await sheetGone(page);
    await page.locator(`${CARD} [data-entry="e8"]`).click(); await body.waitFor();
    ok('lead entries: one the bot check blocked says nothing else was kept', /Only the rule is kept/.test(await body.innerText()) && !/No message|No name given/.test(await body.innerText()), await body.innerText());
    await page.waitForTimeout(400); await page.keyboard.press('Escape'); await sheetGone(page);

    // Delete from the card: the list is read again, on the same filter, and focus stays on the card.
    await page.locator(`${CARD} [data-entry="e6"]`).click(); await body.waitFor();
    await page.getByRole('dialog', { name: 'Form entry' }).getByRole('button', { name: 'Delete entry' }).click();
    const ask = page.getByRole('dialog', { name: 'Delete this entry?' }); await ask.waitFor();
    ok('lead entries: deleting an entry with no lead does not mention one', !/lead/i.test(await ask.innerText()), await ask.innerText());
    await page.waitForTimeout(400); await ask.getByRole('button', { name: 'Delete entry' }).click();
    await page.waitForFunction(q => document.querySelectorAll(q + ' tbody tr').length === 2, CARD); await sheetGone(page);
    ok('lead entries: after a delete the card keeps its filter, the entry is gone and focus is on the filter', await page.evaluate(q => document.querySelector(q + ' .lseg button.on').textContent + '|' + document.activeElement.textContent, CARD) === 'Blocked|Blocked' && !(await cardRows(page)).some(x => x.id === 'e6'));
    await filter(page, 'Test', 1);
    s.le.all = s.le.all.filter(e => e.status !== 'test');
    await page.evaluate(() => Proto.dropGets('lead-entries'));
    await page.locator(`${CARD} .lseg`).getByRole('button', { name: 'All', exact: true }).click();
    await page.waitForFunction(q => document.querySelectorAll(q + ' tbody tr').length === 7, CARD);
    await page.locator(`${CARD} .lseg`).getByRole('button', { name: 'Test', exact: true }).click();
    await page.locator(CARD + ' .empty').waitFor();
    ok('lead entries: a filter with nothing says so', await page.locator(CARD + ' .empty').innerText() === 'No test entries in this period.');
    const v = await axe(page); ok('lead entries: axe on Forms with the card, light: 0 violations', !v.length, v.join('; '));
    await ctx.close();
  }
  // The period has no form leads: the card still shows.
  {
    const { ctx, page } = await open(1440, 900, site({ noForms: true }), { url: url('forms') });
    await page.waitForSelector(CARD); await listed(page);
    ok('lead entries: the card shows when the period has no form leads', /No form submits recorded yet/.test(await page.locator('#content').innerText()) && (await cardRows(page)).length === 9);
    await ctx.close();
  }
  // Loading, a failed read, Retry, and a slow answer that a newer filter has overtaken. A custom range asks for its dates.
  {
    const s = site({ le: { failList: true, delay: { all: 400 } } });
    const { ctx, page } = await open(1440, 900, s, { url: url('forms', 'from=2026-12-01&to=2026-12-10') });
    await page.waitForSelector(CARD + ' [data-entries-load]');
    ok('lead entries: the card says Loading while it reads', /Loading/.test(await page.locator(CARD + ' [data-entries-load]').innerText()));
    await page.locator(CARD + ' [data-entries-retry]').waitFor();
    ok('lead entries: a failed list says so, and the rest of Forms still shows', /Could not load the form entries/.test(await page.locator(CARD).innerText()) && await page.locator('.pg-leads .tiles').count() === 1);
    ok('lead entries: a custom range asks for its own dates', s.hits.some(h => h === 'GET lead-entries?from=2026-12-01&to=2026-12-10'), s.hits.join(' | '));
    s.le.failList = false;
    await page.locator(CARD + ' [data-entries-retry]').click();
    await page.locator(CARD + ' tbody tr').first().waitFor();
    ok('lead entries: Retry loads the list, and focus stays on the card', (await cardRows(page)).length === 9 && await page.evaluate(q => !!document.activeElement.closest(q), CARD));
    await page.evaluate(() => Proto.dropGets('lead-entries'));
    await filter(page, 'Test', 1);
    await page.locator(`${CARD} .lseg`).getByRole('button', { name: 'All', exact: true }).click();
    await page.locator(`${CARD} .lseg`).getByRole('button', { name: 'Blocked', exact: true }).click();
    await page.waitForFunction(q => document.querySelectorAll(q + ' tbody tr').length === 3, CARD); await page.waitForTimeout(600);
    ok('lead entries: a slow answer never replaces the filter chosen after it', (await cardRows(page)).length === 3);
    await ctx.close();
  }
  // Paging as on the log, and more than the answer carries.
  {
    const s = site({ filler: 31, le: { cut: true } });
    const { ctx, page } = await open(1440, 900, s, { url: url('forms') });
    await page.waitForSelector(CARD + ' tbody tr');
    const shown = async () => (await cardRows(page)).filter(x => !x.hidden).length, count = () => page.locator(CARD + ' .pg-leads-count').innerText();
    ok('lead entries: 25 entries show first, with the count', await shown() === 25 && await count() === 'Showing 25 of 40 entries, newest first.', await count());
    ok('lead entries: when the answer is cut, the card says only the newest are listed', /Only the newest 40 are listed/.test(await page.locator(CARD).innerText()), await page.locator(CARD).innerText().then(t => t.slice(-200)));
    await page.locator(CARD).getByRole('button', { name: 'Show 15 more' }).click();
    ok('lead entries: Show more adds the rest and goes away', await shown() === 40 && await count() === 'Showing 40 of 40 entries, newest first.' && await page.locator(CARD + ' [data-leads-more]').count() === 0, await count());
    await page.locator(CARD).getByRole('button', { name: 'Name', exact: true }).click(); await page.waitForTimeout(50);
    ok('lead entries: sorting keeps every row showing and drops newest first', await shown() === 40 && await count() === 'Showing 40 of 40 entries.', await count());
    await ctx.close();
    const u = await open(1440, 900, site(), { url: url('forms') }); await u.page.waitForSelector(CARD + ' tbody tr');
    ok('lead entries: a whole answer says nothing about being cut', !/Only the newest/.test(await u.page.locator(CARD).innerText())); await u.ctx.close();
  }
  for (const [name, w, h, scheme] of SHOTS) {
    const { ctx, page } = await open(w, h, site({ plain: true }), { url: url('forms'), scheme });
    await page.waitForSelector(CARD + ' tbody tr'); await page.waitForTimeout(450);
    if (scheme === 'dark') { const v = await axe(page); ok('lead entries: axe on Forms with the card, dark: 0 violations', !v.length, v.join('; ')); }
    await page.evaluate(q => document.querySelector(q).scrollIntoView({ block: 'start' }), CARD); await page.waitForTimeout(100);
    await shot(page, `entries-card-${name}`);
    await ctx.close();
  }
  for (const w of [900, 390, 320]) {
    const { ctx, page } = await open(w, 844, site(), { url: url('forms') });
    await page.waitForSelector(CARD + ' tbody tr'); await page.waitForTimeout(300);
    const a = await wide(page); ok(`lead entries: at ${w}px the card does not scroll the page sideways`, fits(a), JSON.stringify(a));
    await ctx.close();
  }

  // ---------- The warning when old entries are not being deleted ----------
  const OLD = 'Old form entries are not being deleted.', CONN = BASE + '#/settings/connections';
  // 03:00 UTC on Dec 13 is still Dec 12 in the site's zone.
  const RAN = { lastOk: '2026-12-13T03:00:00Z' }, NEVER = { lastOk: null };
  const cron = entries => ({ ok: true, set: true, lastRunAt: new Date(Date.now() - 5 * 3600e3).toISOString(), ...(entries === undefined ? {} : { entries }) });
  for (const [what, cleanup, want] of [['a last run', RAN, `${OLD} Last clean run: Dec 12.`], ['no run yet', NEVER, `${OLD} Last clean run: never.`], ['null', null, '']]) {
    const s = { ...site({ cleanup }), cron: cron(cleanup) }; const { ctx, page } = await open(1440, 900, s, { url: url('') });
    const seen = [];
    for (const [id, title] of [['', 'Leads'], ['all', 'All leads'], ['forms', 'Forms'], ['calls', 'Calls'], ['emails', 'Emails']]) {
      await page.evaluate(h => { location.hash = h; }, `#/leads${id ? '/' + id : ''}?p=28`);
      await page.waitForFunction(t => document.querySelector('#title').textContent === t && document.querySelector('#content .pg-leads .card.hl'), title);
      seen.push(await page.evaluate(() => { const w = document.querySelectorAll('#content [data-entry-cleanup]'); return w.length > 1 ? 'twice' : w.length ? w[0].querySelector('span:last-child').textContent : ''; }));
    }
    ok(`lead entries: with ${what}, every Leads page ${want ? 'says: ' + want : 'adds no warning'}`, seen.length === 5 && seen.every(x => x === want), JSON.stringify(seen));
    await page.evaluate(h => { location.hash = h; }, '#/settings/connections');
    await page.locator('.pgs-item[data-conn="cron"]').waitFor();
    const row = await page.evaluate(() => { const r = document.querySelector('.pgs-item[data-conn="cron"]'); return { pill: r.querySelector('.pill').textContent.trim(), text: r.innerText.replace(/\s+/g, ' ') }; });
    ok(`lead entries: with ${what}, the Scheduled jobs row ${want ? 'needs attention and says so' : 'is On, as before'}`, want ? row.pill === 'Needs attention' && row.text.includes(want) && /Last ran 5 hours ago/.test(row.text) : row.pill === 'On' && !row.text.includes(OLD), JSON.stringify(row));
    await ctx.close();
  }
  {
    // No CRON_SECRET, and no form leads in the period: both still say it. An older server sends no entries field.
    const a = await open(1440, 900, { ...site({ cleanup: NEVER, noForms: true }), cron: { ok: false, set: false, lastRunAt: null, entries: NEVER } }, { url: url('forms') });
    await a.page.waitForSelector('.pg-leads [data-entry-cleanup]');
    ok('lead entries: Forms with no form leads still shows the warning', (await a.page.locator('.pg-leads [data-entry-cleanup]').innerText()).includes(OLD));
    await a.page.goto(CONN); await a.page.locator('.pgs-item[data-conn="cron"]').waitFor();
    const t = await a.page.locator('.pgs-item[data-conn="cron"]').innerText();
    ok('lead entries: without CRON_SECRET the row says it as well as the step', t.includes(`${OLD} Last clean run: never.`) && /Add\s+CRON_SECRET/.test(t), t);
    await a.ctx.close();
    const b = await open(1440, 900, { signedIn: true, cron: cron() }, { url: CONN }); await b.page.locator('.pgs-item[data-conn="cron"]').waitFor();
    ok('lead entries: an older server with no entries field leaves the row On', /On/.test(await b.page.locator('.pgs-item[data-conn="cron"] .pill').innerText()) && !(await b.page.locator('#content').innerText()).includes(OLD)); await b.ctx.close();
  }
  for (const [name, w, h, scheme] of SHOTS) {
    const s = { ...site({ plain: true, cleanup: RAN }), cron: cron(RAN) }; const { ctx, page } = await open(w, h, s, { url: url('all'), scheme });
    await page.waitForSelector('.pg-leads [data-entry-cleanup]');
    const v = await axe(page), a = await wide(page); ok(`lead entries: the warning on Leads, ${name}: axe 0 violations, no sideways scroll`, !v.length && fits(a), v.join('; ') + JSON.stringify(a));
    await shot(page, `entries-warning-leads-${name}`);
    await page.goto(CONN); await page.locator('.pgs-item[data-conn="cron"]').waitFor();
    const v2 = await axe(page), b = await wide(page); ok(`lead entries: the warning on Connections, ${name}: axe 0 violations, no sideways scroll`, !v2.length && fits(b), v2.join('; ') + JSON.stringify(b));
    await page.locator('.pgs-item[data-conn="cron"]').evaluate(e => e.scrollIntoView({ block: 'center' })); await page.waitForTimeout(100);
    await shot(page, `entries-warning-settings-${name}`);
    await ctx.close();
  }
}
