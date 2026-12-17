// AI answers (answer placement): the markdown renderer (files/answer-md.js) and the formatted answer in the prompt sheet.
// The renderer cases compare the exact HTML, then hostile answers are put on the page with every request and dialog
// watched. s.ans = { detail, list } answers GET /admin/api/prompts for this file. Screenshots: answers-*.png.
import path from 'node:path';
import { detailOf, answerMarkdown } from '../tests/prompts-fixture.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const SOURCES = [{ domain: 'guide.test', url: 'https://www.guide.test/ten', title: 'Ten studios compared [2026 Guide] | Guide' }, { domain: 'sample.test', url: 'https://sample.test/work', title: 'Our work' }];
const REL = 'target="_blank" rel="noopener noreferrer nofollow"';
const table = (head, rows) => `<div class="tblwrap"><table class="amd-t"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;

// [what, markdown, the HTML it becomes]
const CASES = [
  ['headings start at the level given and never skip one', '## One\n\n#### Two ##\n\n### Three\n\n# Four', '<h4>One</h4><h5>Two</h5><h5>Three</h5><h4>Four</h4>'],
  ['paragraphs keep their line breaks', 'One\ntwo\n\nThree', '<p>One<br>two</p><p>Three</p>'],
  ['bold and italic, both ways of writing them', '**a** __b__ *c* _d_ ***e*** snake_case_name 5 * 4 * 3', '<p><strong>a</strong> <strong>b</strong> <em>c</em> <em>d</em> <em><strong>e</strong></em> snake_case_name 5 * 4 * 3</p>'],
  ['marks that cross or never close stay as typed', '**a *b** c* **d', '<p><strong>a *b</strong> c* **d</p>'],
  ['a backslash keeps a mark as text', '\\*a\\* \\[b\\](https://sample.test) 1\\. x', '<p>*a* [b](https://sample.test) 1. x</p>'],
  ['inline code keeps its marks', 'Run `a **b** <i>` or ``c ` d``', '<p>Run <code>a **b** &lt;i&gt;</code> or <code>c ` d</code></p>'],
  ['an unordered list with a second level', '- a\n  - b\n  - c\n- d', '<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>'],
  ['a third level joins the second', '* a\n    * b\n        * c\n* d', '<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>'],
  ['a numbered list that starts at 3, and bullets in it', '3. a\n   - b\n4. c', '<ol start="3"><li>a<ul><li>b</li></ul></li><li>c</li></ol>'],
  ['details between numbered businesses keep each number', '1. Sample Co\n\nA calm studio.\n\n- Phone\n\n2. Gamma Studio', '<ol><li>Sample Co</li></ol><p>A calm studio.</p><ul><li>Phone</li></ul><ol start="2"><li>Gamma Studio</li></ol>'],
  ['uneven indents stay one list', '  * **Parts:**\n\n * One: **$1**\n\n * Two\n\n  * **Labor**', '<ul><li><strong>Parts:</strong></li><li>One: <strong>$1</strong></li><li>Two</li><li><strong>Labor</strong></li></ul>'],
  ['an item keeps its second paragraph and its code', '1. a\n\n   more\n\n   ```\n   x\n     y\n   ```\n2. b', '<ol><li>a<p>more</p><pre tabindex="0"><code>x\n  y</code></pre></li><li>b</li></ol>'],
  ['a table', '| Name | Price |\n| :--- | ---: |\n| **a** | $1 \\| $2 |', table('<th scope="col">Name</th><th scope="col">Price</th>', '<tr><td><strong>a</strong></td><td>$1 | $2</td></tr>')],
  ['a table with uneven rows, and the text after it', '| A | B |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |\n\nAfter', table('<th scope="col">A</th><th scope="col">B</th>', '<tr><td>1</td></tr><tr><td>1</td><td>2</td><td>3</td></tr>') + '<p>After</p>'],
  ['a title with a | in a table cell stays one cell', '| A |\n|---|\n| x [Guide | Home](https://guide.test/a) |', table('<th scope="col">A</th>', `<tr><td>x <a href="https://guide.test/a" ${REL}>Guide | Home</a></td></tr>`)],
  ['a code block shows its text as it is', '```html\n<b>**x**</b>\n```\nAfter', '<pre tabindex="0"><code>&lt;b&gt;**x**&lt;/b&gt;</code></pre><p>After</p>'],
  ['an unclosed fence still shows the rest', 'Before\n\n```\na\n\n# b', '<p>Before</p><pre tabindex="0"><code>a\n\n# b</code></pre>'],
  ['a quote and a rule', '> **Tip:** a\n> b\n\n* * *\n\nc', '<blockquote><p><strong>Tip:</strong> a<br>b</p></blockquote><hr><p>c</p>'],
  ['a link shows its own text', '[Book a visit](https://sample.test/book?a=1&b=2 "Their words")', `<p><a href="https://sample.test/book?a=1&amp;b=2" ${REL}>Book a visit</a></p>`],
  ['link text with brackets and an address with parentheses', '[See [this] page](https://sample.test/a_(b)_c)', `<p><a href="https://sample.test/a_(b)_c" ${REL}>See [this] page</a></p>`],
  ['a source\'s title shows as a chip with the domain', 'Good. [Ten studios compared [2026 Guide] | Guide](https://www.guide.test/ten#:~:text=A%20(b).)[Our work](https://sample.test/work)',
    `<p>Good. <a class="amd-cite" href="https://www.guide.test/ten#:~:text=A%20(b)." ${REL} title="Ten studios compared [2026 Guide] | Guide">guide.test<span class="sr-only">: Ten studios compared [2026 Guide] | Guide</span></a><a class="amd-cite" href="https://sample.test/work" ${REL} title="Our work">sample.test<span class="sr-only">: Our work</span></a></p>`],
  ['a chip names the site the link leads to, not the one it claims', '[Our work](https://sample.test@other.test/work)', `<p><a class="amd-cite" href="https://sample.test@other.test/work" ${REL} title="Our work">other.test<span class="sr-only">: Our work</span></a></p>`],
  ['a tel: link shows as text', '**[555-0100](tel:5550100)**', '<p><strong>555-0100</strong></p>'],
  ['script, data and scheme-less links show as text', '[a](javascript:alert(1)) [b](data:text/html,x) [c](//other.test) [d](/admin) [e](JAVASCRIPT:x) [f](java\tscript:x) [g](<javascript:x>)', '<p>a b c d e [f](java\tscript:x) g</p>'],
  ['an image shows as its alt text, also inside a link', '![A studio](https://other.test/p.png) and [![Logo](https://other.test/l.png)](https://sample.test)', `<p>A studio and <a href="https://sample.test" ${REL}>Logo</a></p>`],
  ['HTML shows as text', '<img src=x onerror=alert(1)> <script>alert(1)</script>\n\n<b>x</b>', '<p>&lt;img src=x onerror=alert(1)&gt; &lt;script&gt;alert(1)&lt;/script&gt;</p><p>&lt;b&gt;x&lt;/b&gt;</p>'],
  ['quotes cannot leave an address', '[a](https://sample.test/"onmouseover="alert(1)) [b](https://sample.test/\'x)', `<p><a href="https://sample.test/&quot;onmouseover=&quot;alert(1)" ${REL}>a</a> <a href="https://sample.test/&#39;x" ${REL}>b</a></p>`],
  ['nothing to show', ' \n ', '']
];
const EVIL = '<img src=https://evil.test/i.png onerror=alert(1)><svg onload=alert(1)>"\'><script>alert(1)</script>';
const HOSTILE = [EVIL, `# ${EVIL}`, `- ${EVIL}\n  - ${EVIL}`, `| ${EVIL} |\n|---|\n| ${EVIL} |`, `> ${EVIL}`, '```' + EVIL + '\n' + EVIL + '\n```', `\`${EVIL}\``, `[${EVIL}](https://sample.test/${EVIL.replace(/\s/g, '')})`,
  `[x](https://sample.test "${EVIL}")`, `![${EVIL}](https://evil.test/a.png)`, '![x](https://evil.test/b.png "t")', '[x](javascript:alert(1))', '[x](vbscript:alert(1))', '[x](data:text/html,<script>alert(1)</script>)', '[![x](https://evil.test/c.png)](javascript:alert(1))',
  '<iframe src="https://evil.test/f"></iframe>', '<style>@import "https://evil.test/s.css"</style>', '<a href="javascript:alert(1)">x</a>', '[x](&#106;avascript:alert(1))', '[x](https://sample.test/&quot;onclick=alert(1))'].join('\n\n');
// 40,000 characters each, shaped to make a careless pattern or a nested search back up.
const fill = (s, n = 40000) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
const SLOW = { 'open brackets': fill('['), 'empty links': fill('[]('), 'links never closed': fill('[a](b'), 'nested links': fill('[', 8000) + 'x' + fill('](https://a.test)', 32000), 'brackets in an address': '[a](' + fill('('), 'stars': fill('*a '), 'star runs': fill('**a* '), 'one star run': fill('*'),
  'underscores': fill('_a_b'), 'backticks': fill('`a``b'), 'growing backticks': Array.from({ length: 280 }, (_, i) => '`'.repeat(i + 1)).join(' '), 'quotes in quotes': fill('>'), 'markers in markers': fill('- ', 39999) + 'x', 'deep indents': Array.from({ length: 280 }, (_, i) => ' '.repeat(i) + '- a').join('\n'),
  'spaces': '#' + fill(' ') + 'x', 'spaces and hashes': '# a' + fill(' #'), 'a wide and tall table': fill('|a', 20000) + '\n' + fill('|-', 20000) + '|\n' + fill('|\n', 20000), 'table headers': fill('a|b\n-|-\n'), 'unclosed fences': fill('```\n~~~\n'), 'fences in items': fill('- a\n  ```\n'), 'entities': fill('"'), 'titles never closed': fill('[a](b "') };

export function mock(ep, req, url, s, answer) {
  if (!s.ans || ep !== 'prompts' || req.method() !== 'GET') return undefined;
  if (url.searchParams.get('id')) return s.ans.detail ? answer(200, s.ans.detail(url.searchParams.get('id'))) : undefined;
  return s.ans.list ? answer(200, s.ans.list) : undefined;
}

// A prompt whose newest ChatGPT answer has its markdown, and the same answer from a server that sends none.
const withMd = (md, sources) => id => { const d = detailOf(id); return { ...d, runs: d.runs.map((r, i) => ({ ...r, answerMd: i ? null : md, ...(i || !sources ? {} : { sources }) })) }; };
async function sheet(page, id = 'pk1a2b3c4d') {
  await page.locator(`[data-pr-open="${id}"]`).first().click();
  const dlg = page.getByRole('dialog', { name: 'Target prompt' });
  await dlg.waitFor(); await dlg.locator('.pg-pr-eng').first().waitFor(); await page.waitForTimeout(450);
  return dlg;
}
const axeOn = async (page, AXE, sel) => {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async ([s, tags]) => (await axe.run(document.querySelector(s), { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), [sel, AXE_TAGS]);
};
const fits = page => page.evaluate(() => { const b = document.querySelector('.fx-body'); return { sheet: b.scrollWidth - b.clientWidth, doc: document.documentElement.scrollWidth - innerWidth }; });
// Everything the page asks for that is not the dashboard itself, and every dialog.
function watch(page, BASE) {
  const seen = [], origin = new URL(BASE).origin;
  page.on('request', r => { if (!r.url().startsWith(origin) && !r.url().startsWith('data:')) seen.push(r.url()); });
  page.on('dialog', d => { seen.push(`dialog ${d.message()}`); d.dismiss(); });
  return seen;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const PR = BASE + '#/ai/prompts';

  // ---------- The renderer ----------
  {
    const { ctx, page } = await open(1280, 900, { signedIn: true }, { url: PR });
    await page.waitForSelector('.pg-pr .tiles');
    const there = await page.evaluate(() => typeof Proto.answerMd === 'function');
    ok('answers: Proto.answerMd is loaded', there);
    if (there) {
      const got = await page.evaluate(([cases, sources]) => cases.map(([, md]) => Proto.answerMd(md, { level: 4, sources })), [CASES, SOURCES]);
      CASES.forEach(([name, , want], i) => ok(`answers: ${name}`, got[i] === want, `\n      got  ${got[i]}\n      want ${want}`));
      const seen = watch(page, BASE);
      const h = await page.evaluate(async ([md, evil]) => {
        const box = document.createElement('div');
        box.innerHTML = Proto.answerMd(md, { level: 4, sources: [{ url: 'https://evil.test', title: evil, domain: evil }, { url: null, title: null }, null] }) + Proto.answerMd(`[${evil}](https://sample.test)`, { sources: [{ title: evil }] });
        document.querySelector('#content').append(box);
        await new Promise(r => setTimeout(r, 400));
        const els = [...box.querySelectorAll('*')];
        const out = { tags: [...new Set(els.map(e => e.localName))].sort(), on: els.flatMap(e => [...e.attributes].map(a => a.name)).filter(n => /^on|^src|^style$/.test(n)),
          hrefs: els.filter(e => e.hasAttribute('href')).map(e => e.protocol), rel: [...box.querySelectorAll('a')].every(a => a.target === '_blank' && a.rel === 'noopener noreferrer nofollow'), chip: (box.querySelector('.amd-cite') || { title: '' }).title };
        box.remove(); return out;
      }, [HOSTILE, EVIL]);
      ok('answers: a hostile answer adds only the tags the renderer writes, no handler and no address that is not http',
        h.tags.every(t => 'a blockquote br code div h4 li p pre span table tbody td th thead tr ul'.split(' ').includes(t)) && !h.on.length && h.hrefs.length > 2 && h.hrefs.every(p => /^https?:$/.test(p)) && h.rel && h.chip === EVIL, JSON.stringify(h));
      ok('answers: a hostile answer runs nothing and asks for nothing', !seen.length, seen.join(', '));
      const ms = await page.evaluate(([slow, md]) => {
        const t = {}, time = x => { const a = performance.now(); Proto.answerMd(x, { level: 4, sources: [{ title: 'a' }] }); return Math.round(performance.now() - a); };
        for (const k of Object.keys(slow)) t[k] = time(slow[k]);
        t['a real answer'] = time(md.repeat(Math.ceil(40000 / md.length)).slice(0, 40000));
        return t;
      }, [SLOW, answerMarkdown()]);
      const worst = Math.max(...Object.values(ms));
      console.log(`note answers: 40,000 characters, slowest ${worst} ms: ${JSON.stringify(ms)}`);
      ok('answers: 40,000 characters of anything take under 200 ms', worst < 200, JSON.stringify(ms));
    }
    await ctx.close();
  }

  // ---------- In the prompt sheet ----------
  for (const [w, h, scheme] of [[1280, 900, 'light'], [1280, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
    const at = `${w}px, ${scheme}`;
    const { ctx, page } = await open(w, h, { signedIn: true, ans: { detail: withMd(answerMarkdown()) } }, { url: PR, scheme });
    await page.waitForSelector('.pg-pr .tiles');
    const seen = watch(page, BASE), dlg = await sheet(page);
    const a = await dlg.evaluate(el => {
      const b = el.querySelector('[data-pr-md]'); if (!b) return null;
      const t = b.parentElement.querySelector('[data-pr-ans]');
      return { h: b.clientHeight, full: b.scrollHeight, label: t.textContent, exp: t.getAttribute('aria-expanded'), ctl: t.getAttribute('aria-controls') === b.id, shown: t.getClientRects().length > 0, old: b.parentElement.querySelectorAll('[data-pr-short]').length,
        heads: [...el.querySelectorAll('h2, h3, h4, h5, h6')].map(x => +x.localName[1]) };
    });
    ok(`answers: the sheet shows the start of the formatted answer at a fixed height, with Show the full answer (${at})`, !!a && a.h <= 260 && a.full > a.h + 60 && a.label === 'Show the full answer' && a.exp === 'false' && a.ctl && a.shown && a.old === 0, JSON.stringify(a));
    if (!a) { await ctx.close(); continue; }
    ok(`answers: heading levels in the sheet never skip one (${at})`, a.heads[0] === 2 && a.heads.includes(4) && a.heads.every((n, i) => !i || n <= a.heads[i - 1] + 1), a.heads.join());
    let f = await fits(page);
    ok(`answers: the sheet does not scroll sideways (${at})`, f.sheet <= 0 && f.doc <= 0, JSON.stringify(f));
    await dlg.getByRole('button', { name: 'Show the full answer' }).click();
    const o = await dlg.evaluate(el => { const b = el.querySelector('[data-pr-md]'), t = b.parentElement.querySelector('[data-pr-ans]'), w = b.querySelector('.tblwrap');
      return { cut: b.scrollHeight - b.clientHeight, label: t.textContent, exp: t.getAttribute('aria-expanded'), focus: document.activeElement === t, wide: w.scrollWidth > w.clientWidth, key: w.tabIndex, chips: b.querySelectorAll('.amd-cite').length,
        small: Math.min(...[...b.querySelectorAll('.amd-cite')].map(x => parseFloat(getComputedStyle(x, '::after').height))) }; });
    ok(`answers: Show the full answer opens all of it, says Show less and keeps focus (${at})`, o.cut <= 1 && o.label === 'Show less' && o.exp === 'true' && o.focus && o.chips >= 2 && o.small >= 24, JSON.stringify(o));
    if (w === 390) ok(`answers: a wide table scrolls in its own box and by keyboard (${at})`, o.wide && o.key === 0, JSON.stringify(o));
    f = await fits(page);
    ok(`answers: open, the sheet still does not scroll sideways (${at})`, f.sheet <= 0 && f.doc <= 0, JSON.stringify(f));
    const v = await axeOn(page, AXE, '.fx');
    ok(`answers: axe on the sheet with the formatted answer open: 0 violations (${at})`, !v.length, v.join('; '));
    await page.screenshot({ path: path.join(OUT, `answers-format-${w}-${scheme}.png`) });
    if (w === 1280 && scheme === 'light') {
      await dlg.getByRole('button', { name: 'Show less' }).click();
      await dlg.locator('[data-pr-md] p').first().click();
      const c = () => dlg.evaluate(el => ({ open: !el.querySelector('[data-pr-md]').hasAttribute('data-cut'), focus: document.activeElement.hasAttribute('data-pr-ans') }));
      const byClick = await c();
      await page.keyboard.press('Enter'); const folded = await c();
      // Tab from inside the part that shows to a link below it: the answer opens, so focus is never out of sight.
      await dlg.evaluate(el => { const l = [...el.querySelectorAll('[data-pr-md] a')].pop(); l.focus(); });
      const byFocus = await dlg.evaluate(el => ({ open: !el.querySelector('[data-pr-md]').hasAttribute('data-cut'), link: document.activeElement.localName === 'a', exp: el.querySelector('[data-pr-ans]').getAttribute('aria-expanded') }));
      ok('answers: a click on the shortened answer opens it, the button folds it, and focus on a hidden link opens it too', byClick.open && byClick.focus && !folded.open && byFocus.open && byFocus.link && byFocus.exp === 'true', JSON.stringify({ byClick, folded, byFocus }));
    }
    ok(`answers: the sheet asks for nothing outside the dashboard (${at})`, !seen.length, seen.join(', '));
    await ctx.close();
  }
  {
    const title = `A ${EVIL} title`, { ctx, page } = await open(1280, 900, { signedIn: true, ans: { detail: withMd(`${HOSTILE}\n\n[${title}](https://guide.test/a)`, [{ domain: EVIL, url: 'https://guide.test/a', title }]) } }, { url: PR });
    await page.waitForSelector('.pg-pr .tiles');
    const seen = watch(page, BASE), dlg = await sheet(page);
    const n = await dlg.evaluate(el => el.querySelectorAll('.pg-pr-eng :is(img, script, iframe, style, [onerror], [onload], [onclick], [onmouseover])').length);
    await page.waitForTimeout(300);
    ok('answers: in the sheet, a hostile answer with a hostile source runs nothing and asks for nothing', n === 0 && !seen.length, JSON.stringify({ n, seen }));
    await ctx.close();
    const short = await open(1280, 900, { signedIn: true, ans: { detail: withMd('**Sample Co** is a good pick.') } }, { url: PR });
    await short.page.waitForSelector('.pg-pr .tiles');
    const sd = await sheet(short.page);
    ok('answers: a short answer shows whole, with no button', await sd.evaluate(el => { const b = el.querySelector('[data-pr-md]'); return !!b && !b.hasAttribute('data-cut') && !b.parentElement.querySelector('[data-pr-ans]').getClientRects().length; }));
    await short.ctx.close();
    const old = await open(1280, 900, { signedIn: true, ans: { detail: withMd(null) } }, { url: PR });
    await old.page.waitForSelector('.pg-pr .tiles');
    const od = await sheet(old.page);
    ok('answers: an answer with no formatting kept shows as before', await od.evaluate(el => !el.querySelector('[data-pr-md]') && el.querySelectorAll('[data-pr-short]').length === 2 && !!el.querySelector('[data-pr-full]')));
    await old.ctx.close();
  }
}
