// Workstream 5: the Target prompts extras. A Competitors column, the Engines disagree card, the Prompt ideas card with
// Add, and the tone (and competitors) in the prompt sheet. The base mock in check.mjs answers /admin/api/prompts from
// tests/prompts-fixture.mjs (which carries the competitors and tone fields); this file answers /admin/api/ai/answers
// when the state has aiExtras: true ('fail' answers 503 like the stub, 'quiet' has nothing to show).
import path from 'node:path';
import { detailOf, liveAnswer, promptShapes } from '../tests/prompts-fixture.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const IDEAS = ['How much does a corporate video cost?', 'What is the best video format for a product launch?', 'Who offers the best event video production in a mid-sized city with a tight budget?'];
const DIVERGENCE = [{ promptId: 'pk5e6f7g8h', text: 'Which agency should a small business hire for a launch video with a tight budget and a short timeline',
  cited: ['perplexity', 'ai-mode'], notCited: ['chatgpt', 'copilot'] }];

export function mock(ep, req, url, s, answer) {
  if (!s.aiExtras) return undefined;
  if (ep === 'ai/answers' && req.method() === 'GET') {
    const view = url.searchParams.get('view');
    (s.extraGets = s.extraGets || []).push(view);
    if (s.aiExtras === 'fail') return answer(503, { ok: false, message: 'Not built yet.' });
    if (view === 'divergence') return answer(200, { ok: true, view, divergence: s.aiExtras === 'quiet' ? [] : DIVERGENCE });
    if (view === 'ideas') {
      // What is already tracked is not an idea, as on the server.
      const tracked = new Set(((s.pr || s.prompts || liveAnswer()).prompts).map(p => p.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()));
      return answer(200, { ok: true, view, ideas: s.aiExtras === 'quiet' ? [] : IDEAS.filter(t => !tracked.has(t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())) });
    }
  }
  // A site with no OpenAI or Gemini key: the sheet's answers carry no tone.
  if (ep === 'prompts' && req.method() === 'GET' && s.noTone && url.searchParams.get('id')) {
    const d = detailOf(url.searchParams.get('id'));
    return answer(200, { ...d, runs: d.runs.map(r => ({ ...r, tone: null })) });
  }
  return undefined;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const PR = BASE + '#/ai/prompts';
  const axeAll = async (page, sel = null) => { await page.waitForTimeout(450); await page.addScriptTag({ content: AXE });
    return page.evaluate(async ([s, tags]) => (await axe.run(s ? document.querySelector(s) : document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), [sel, AXE_TAGS]); };
  const ready = page => page.waitForSelector('[data-pr-extras] .card >> nth=1');

  // The page at 1440: the column, both cards, then Add from an idea.
  {
    const s = { signedIn: true, aiExtras: true };
    const { ctx, page } = await open(1440, 900, s, { url: PR });
    await page.waitForSelector('.pg-pr .tiles'); await ready(page);
    const m = await page.evaluate(() => {
      const tbl = document.querySelector('.pg-pr .tbl');
      const head = [...tbl.querySelectorAll('thead th')].map(x => x.textContent.trim());
      const col = head.indexOf('Competitors');
      const rows = [...tbl.querySelectorAll('tbody tr')].map(tr => tr.children[col] && tr.children[col].innerText.replace(/\s+/g, ' ').trim());
      const card = t => [...document.querySelectorAll('[data-pr-extras] .card')].find(x => { const l = x.querySelector('.lab > span'); return l && l.textContent.trim() === t; });
      const dis = card('Engines disagree'), ideas = card('Prompt ideas');
      return { head, rows, dis: dis && dis.innerText.replace(/\s+/g, ' '), ideas: ideas && [...ideas.querySelectorAll('.pg-pr-rows .pg-pr-main')].map(x => x.textContent.trim()), adds: ideas ? ideas.querySelectorAll('[data-pr-idea]').length : 0,
        tiles: [...document.querySelectorAll('.pg-pr .tiles .lab > span:first-child')].length };
    });
    ok('ai-extras: the prompts table has a Competitors column that says named and cited, None seen, and wraps a long domain',
      m.head.includes('Competitors') && /rival\.example named, cited/.test(m.rows[0]) && /a-very-long-competitor-domain-name-for-wrapping\.example cited/.test(m.rows[0]) && /rival\.example named/.test(m.rows[1]) && m.rows[2] === 'None seen', JSON.stringify(m.rows));
    ok('ai-extras: Engines disagree names the engines that cite and the ones that do not',
      !!m.dis && /Cited by Perplexity, Google AI Mode\. Not cited by ChatGPT, Copilot\./.test(m.dis), String(m.dis));
    ok('ai-extras: Prompt ideas lists the questions, each with an Add button, and the tiles are unchanged', m.ideas && m.ideas.length === 3 && m.adds === 3 && m.tiles === 4, JSON.stringify(m));
    ok('ai-extras: the extras read ai/answers only, and not the period data', s.extraGets.slice().sort().join() === 'divergence,ideas' && !s.hits.some(h => / data\?/.test(h)), s.hits.join(' | '));
    await page.screenshot({ path: path.join(OUT, 'ai-extras-prompts-1440.png'), fullPage: true });
    let v = await axeAll(page);
    ok('ai-extras: axe on Target prompts with the new cards, light: 0 violations', v.length === 0, v.join('; '));

    // Add from an idea, by keyboard.
    const first = IDEAS[0];
    await page.locator('[data-pr-idea="0"]').focus(); await page.keyboard.press('Enter');
    await page.waitForSelector('[data-pr-open^="pnew"]');
    await page.waitForFunction(() => !document.querySelector('[data-pr-idea="2"]'));
    const w = s.promptWrites && s.promptWrites[0];
    const after = await page.evaluate(() => ({ focus: document.activeElement.dataset.prOpen || '', ideas: [...document.querySelectorAll('[data-pr-idea]')].length,
      listed: [...document.querySelectorAll('.pg-pr-open')].some(b => b.textContent === 'How much does a corporate video cost?') }));
    ok('ai-extras: Add sends POST with the idea\'s text and the default engines, lists the prompt, moves focus to it and drops the idea',
      w && w.method === 'POST' && w.body.text === first && JSON.stringify(w.body.engines) === JSON.stringify(['chatgpt', 'perplexity', 'ai-mode']) && /^pnew/.test(after.focus) && after.ideas === 2 && after.listed, JSON.stringify({ w, after }));
    await ctx.close();
  }

  // The prompt sheet: tone and competitors, and Not checked without a key.
  {
    const s = { signedIn: true, aiExtras: true };
    const { ctx, page } = await open(1440, 900, s, { url: PR });
    await page.waitForSelector('.pg-pr .tiles'); await ready(page);
    await page.locator('[data-pr-open="pk1a2b3c4d"]').click();
    const dlg = page.getByRole('dialog', { name: 'Target prompt' }); await dlg.waitFor(); await dlg.locator('.pg-pr-eng').first().waitFor(); await page.waitForTimeout(450);
    const t = await dlg.evaluate(el => ({ tones: [...el.querySelectorAll('[data-pr-tone]')].map(x => x.textContent.replace(/\s+/g, ' ').trim()), rivals: [...el.querySelectorAll('[data-pr-rivals]')].map(x => x.textContent.trim()) }));
    ok('ai-extras: the prompt sheet shows each answer\'s tone and the competitors it names or cites',
      t.tones.join('|') === 'Tone: Positive|Tone: Neutral' && t.rivals.join('|') === 'Competitors in this answer: rival.example (named, cited).|Competitors in this answer: rival.example (cited).', JSON.stringify(t));
    await page.screenshot({ path: path.join(OUT, 'ai-extras-sheet-1440.png') });
    const v = await axeAll(page, '.fx');
    ok('ai-extras: axe on the prompt sheet with tone: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
    const nt = { signedIn: true, aiExtras: true, noTone: true };
    const n = await open(1440, 900, nt, { url: PR });
    await n.page.waitForSelector('.pg-pr .tiles');
    await n.page.locator('[data-pr-open="pk1a2b3c4d"]').click();
    const d2 = n.page.getByRole('dialog', { name: 'Target prompt' }); await d2.waitFor(); await d2.locator('.pg-pr-eng').first().waitFor();
    const tones = await d2.evaluate(el => [...el.querySelectorAll('[data-pr-tone]')].map(x => x.textContent.replace(/\s+/g, ' ').trim()));
    ok('ai-extras: without a key the sheet says Not checked, never a made up tone', tones.length === 2 && tones.every(x => x === 'Tone: Not checked'), JSON.stringify(tones));
    await n.ctx.close();
  }

  // Dark.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, aiExtras: true }, { url: PR, scheme: 'dark' });
    await page.waitForSelector('.pg-pr .tiles'); await ready(page);
    const v = await axeAll(page);
    ok('ai-extras: axe on Target prompts with the new cards, dark: 0 violations', v.length === 0, v.join('; '));
    await page.locator('[data-pr-open="pk1a2b3c4d"]').first().click();
    const dlg = page.getByRole('dialog', { name: 'Target prompt' }); await dlg.waitFor(); await dlg.locator('.pg-pr-eng').first().waitFor();
    const v2 = await axeAll(page, '.fx');
    ok('ai-extras: axe on the prompt sheet with tone, dark: 0 violations', v2.length === 0, v2.join('; '));
    await ctx.close();
  }

  // Nothing to show, a failed view, no tracked competitors.
  {
    const q = await open(1440, 900, { signedIn: true, aiExtras: 'quiet' }, { url: PR });
    await q.page.waitForSelector('.pg-pr .tiles'); await q.page.waitForSelector('[data-pr-extras] .card');
    const t = await q.page.locator('[data-pr-extras]').innerText();
    ok('ai-extras: with no disagreement the card says so, and with no ideas there is no ideas card', /No prompt has engines that disagree/.test(t) && !/Prompt ideas/.test(t), t.replace(/\s+/g, ' '));
    await q.ctx.close();
    const f = await open(1440, 900, { signedIn: true, aiExtras: 'fail' }, { url: PR });
    await f.page.waitForSelector('.pg-pr .tiles'); await f.page.waitForTimeout(600);
    ok('ai-extras: when ai/answers fails the extras are left out and the table still shows',
      await f.page.locator('[data-pr-extras] .card').count() === 0 && await f.page.locator('[data-pr-open]').count() === 3);
    await f.ctx.close();
    const shapes = Object.fromEntries(promptShapes());
    const o = await open(1440, 900, { signedIn: true, prompts: shapes.off, monidOff: true, aiExtras: true }, { url: PR });
    await o.page.waitForSelector('.pg-pr .locked'); await o.page.waitForSelector('[data-pr-idea]');
    const none = await o.page.evaluate(() => { const tbl = document.querySelector('.pg-pr .tbl'), head = [...tbl.querySelectorAll('thead th')].map(x => x.textContent.trim()), col = head.indexOf('Competitors');
      return [...tbl.querySelectorAll('tbody tr')].map(tr => tr.children[col].innerText.trim()); });
    ok('ai-extras: with no competitors tracked the column says None added, and ideas still offer Add without a Monid key', none.length === 2 && none.every(x => x === 'None added') && await o.page.locator('[data-pr-idea]').count() === 3, JSON.stringify(none));
    await o.ctx.close();
  }

  // Phones.
  for (const w of [390, 320]) {
    const p = await open(w, 800, { signedIn: true, aiExtras: true }, { url: PR });
    await p.page.waitForSelector('.pg-pr .tiles'); await ready(p.page);
    const m = await p.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth,
      minH: Math.min(...[...document.querySelectorAll('.pg-pr .btn, .pg-pr-open')].filter(b => b.getClientRects().length).map(b => b.getBoundingClientRect().height)) }));
    ok(`ai-extras: at ${w}px, Target prompts with the new cards does not scroll sideways and its controls are at least 24px tall`, m.doc <= m.vw && m.minH >= 24, JSON.stringify(m));
    if (w === 390) await p.page.screenshot({ path: path.join(OUT, 'ai-extras-prompts-390.png'), fullPage: true });
    await p.page.locator('[data-pr-open="pk1a2b3c4d"]').first().click();
    const sh = p.page.getByRole('dialog', { name: 'Target prompt' }); await sh.waitFor(); await sh.locator('.pg-pr-eng').first().waitFor(); await p.page.waitForTimeout(450);
    const f = await p.page.evaluate(() => { const b = document.querySelector('.fx-body'); return { sideways: b.scrollWidth > b.clientWidth + 1, doc: document.documentElement.scrollWidth, vw: innerWidth }; });
    ok(`ai-extras: at ${w}px, the prompt sheet with tone fits the width`, !f.sideways && f.doc <= f.vw, JSON.stringify(f));
    await p.ctx.close();
  }
}
