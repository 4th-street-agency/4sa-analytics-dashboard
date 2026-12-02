import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksOf, compareBlocks, MAX_BLOCKS, TEXT_MAX } from '../server/review-blocks.ts';
import type { Block } from '../server/review-blocks.ts';

function must(html: string): Block[] {
  const b = blocksOf(html);
  assert.ok(b, 'blocksOf answered null');
  return b;
}
const p = (text: string): Block => ({ what: 'paragraph', text });
const h = (text: string, level = 2): Block => ({ what: 'heading', text, level });
const btn = (text: string): Block => ({ what: 'button', text });
const link = (text: string): Block => ({ what: 'link', text });
const li = (text: string): Block => ({ what: 'list item', text });

test('reads headings, paragraphs, list items, quotes, captions, cells, buttons, links and images in page order', () => {
  const html = `<!doctype html><html><body>
    <h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>
    <p>Para</p>
    <blockquote>Quote</blockquote>
    <figure><img src="/a.png" alt="Fig"><figcaption>Caption</figcaption></figure>
    <table><tr><th>Head cell</th><td>Body cell</td></tr></table>
    <dl><dt>Term</dt><dd>Definition</dd></dl>
    <ul><li>Item</li></ul>
    <button>Press</button>
    <a role="button" href="/go">Go now</a>
    <a href="/x">Plain link</a>
    <img src="/pic.jpg" alt="Team at work">
  </body></html>`;
  assert.deepEqual(must(html), [
    { what: 'heading', text: 'One', level: 1 },
    { what: 'heading', text: 'Two', level: 2 },
    { what: 'heading', text: 'Three', level: 3 },
    { what: 'heading', text: 'Four', level: 4 },
    { what: 'heading', text: 'Five', level: 5 },
    { what: 'heading', text: 'Six', level: 6 },
    p('Para'),
    p('Quote'),
    { what: 'image', text: 'Fig' },
    p('Caption'),
    p('Head cell'),
    p('Body cell'),
    p('Term'),
    p('Definition'),
    li('Item'),
    btn('Press'),
    btn('Go now'),
    link('Plain link'),
    { what: 'image', text: 'Team at work' }
  ]);
});

test('skips script, style, noscript, template and svg, comments and the head', () => {
  const html = `<html><head><title>Hidden title</title><style>p{}</style></head><body>
    <!-- hidden comment --><script>var s = "<p>in script</p>";</script>
    <style>.x::after{content:"<p>in style</p>"}</style>
    <noscript><p>in noscript</p></noscript>
    <template><p>in template</p></template>
    <svg><text>in svg</text><svg><text>inner svg</text></svg></svg>
    <?php echo 1 ?><!DOCTYPE junk>
    <p>Visible</p></body></html>`;
  assert.deepEqual(must(html), [p('Visible')]);
});

test('text is textContent with whitespace collapsed', () => {
  assert.deepEqual(must('<p>Fast&nbsp;and <em>fair</em><br>quotes &amp; &#8220;more&#8221;</p>'), [p('Fast and fairquotes & “more”')]);
  assert.deepEqual(must('<p>  a \n\t b  &#x41;&hellip; &unknown; </p>'), [p('a b A… &unknown;')]);
  assert.deepEqual(must('<p>&amp;lt; stays one decode</p>'), [p('&lt; stays one decode')]);
});

test('a link or button inside a text block is part of that block', () => {
  assert.deepEqual(must('<p>Read <a href=/x>more</a></p>'), [p('Read more')]);
  assert.deepEqual(must('<li>Do <button>this</button> now</li>'), [li('Do this now')]);
});

test('a link that wraps text blocks is not a block itself', () => {
  assert.deepEqual(must('<a href=/c><h3>Title</h3><p>Body</p></a>'), [h('Title', 3), p('Body')]);
});

test('nested text blocks give the inner one', () => {
  assert.deepEqual(must('<li><p>x</p></li>'), [p('x')]);
  assert.deepEqual(must('<li>Outer <blockquote>inner</blockquote></li>'), [li('Outer'), p('inner')]);
});

test('an image is its alt, else its file name', () => {
  assert.deepEqual(must('<img alt="Team at work" src="/x.jpg">'), [{ what: 'image', text: 'Team at work' }]);
  assert.deepEqual(must('<img src="/img/team-2026.jpg?w=800#top">'), [{ what: 'image', text: 'team-2026.jpg' }]);
  assert.deepEqual(must('<img alt="  " src="/img/b.png">'), [{ what: 'image', text: 'b.png' }]);
  assert.deepEqual(must('<img>'), []);
  assert.deepEqual(must('<a href=/x><img src="/i/a.png" alt="Logo"></a>'), [{ what: 'image', text: 'Logo' }]);
  assert.deepEqual(must('<p>Before <img src="/i/b.png" alt="Inline"> after</p>'), [p('Before after'), { what: 'image', text: 'Inline' }]);
});

test('empty blocks are dropped', () => {
  assert.deepEqual(must('<p> </p><h2></h2><p>&nbsp;</p><li><br></li><a href=/x></a><button> </button><p>Kept</p>'), [p('Kept')]);
});

test('unclosed p and li close at the next p or li', () => {
  assert.deepEqual(must('<p>One<p>Two<p>Three'), [p('One'), p('Two'), p('Three')]);
  assert.deepEqual(must('<ul><li>A<li>B<ul><li>B1<li>B2</ul><li>C</ul>'), [li('A'), li('B'), li('B1'), li('B2'), li('C')]);
  assert.deepEqual(must('<table><tr><td>a<td>b<tr><td>c</table>'), [p('a'), p('b'), p('c')]);
});

test('attributes in single, double or no quotes', () => {
  const html = `<a href=/one role=button>Bare</a><a href='/two' role='button'>Single</a><a href="/three" role="BUTTON">Double</a><img alt='It"s' src=/i.png><img alt="a > b" src=/j.png>`;
  assert.deepEqual(must(html), [btn('Bare'), btn('Single'), btn('Double'), { what: 'image', text: 'It"s' }, { what: 'image', text: 'a > b' }]);
});

test('self closing tags and stray markup do not open elements', () => {
  assert.deepEqual(must('<p>a < b and c</p><div/><p>Next</p><span>loose text</span></b>'), [p('a < b and c'), p('Next')]);
});

test('past MAX_BLOCKS the answer is null', () => {
  const rows = (n: number) => `<ul>${'<li>item</li>'.repeat(n)}</ul>`;
  assert.equal(must(rows(MAX_BLOCKS)).length, MAX_BLOCKS);
  assert.equal(blocksOf(rows(MAX_BLOCKS + 1)), null);
});

test('equal pages give no bullets', () => {
  const a = [h('A'), p('B'), btn('C')];
  assert.deepEqual(compareBlocks(a, [h('A'), p('B'), btn('C')]), []);
  assert.deepEqual(compareBlocks([], []), []);
});

test('a changed heading is one changed bullet with was', () => {
  assert.deepEqual(compareBlocks([h('Old'), p('Same')], [h('New'), p('Same')]), [{ change: 'changed', what: 'heading', text: 'New', was: 'Old', nth: 0 }]);
});

test('an added paragraph', () => {
  assert.deepEqual(compareBlocks([h('A')], [h('A'), p('Fresh')]), [{ change: 'added', what: 'paragraph', text: 'Fresh', nth: 0 }]);
});

test('a removed button', () => {
  assert.deepEqual(compareBlocks([h('A'), btn('Buy')], [h('A')]), [{ change: 'removed', what: 'button', text: 'Buy' }]);
});

test('two removed then two added of the same kinds pair in order', () => {
  const live = [h('Top'), p('a1'), p('a2'), btn('End')];
  const review = [h('Top'), p('b1'), p('b2'), btn('End')];
  assert.deepEqual(compareBlocks(live, review), [
    { change: 'changed', what: 'paragraph', text: 'b1', was: 'a1', nth: 0 },
    { change: 'changed', what: 'paragraph', text: 'b2', was: 'a2', nth: 0 }
  ]);
});

test('a removed heading and an added paragraph stay removed and added', () => {
  assert.deepEqual(compareBlocks([p('keep'), h('Gone'), btn('End')], [p('keep'), p('New'), btn('End')]), [
    { change: 'removed', what: 'heading', text: 'Gone' },
    { change: 'added', what: 'paragraph', text: 'New', nth: 0 }
  ]);
});

test('repeated identical links match in order', () => {
  const l = (): Block => link('Learn more');
  assert.deepEqual(compareBlocks([l(), p('x'), l(), p('y'), l()], [l(), p('x'), p('y'), l()]), [{ change: 'removed', what: 'link', text: 'Learn more' }]);
});

test('a 3000 item list with one changed item answers one changed bullet', () => {
  const live = Array.from({ length: 3000 }, (_, i) => li(`item ${i}`));
  const review = live.map((b, i) => (i === 1500 ? li('item changed') : b));
  const t0 = Date.now();
  assert.deepEqual(compareBlocks(live, review), [{ change: 'changed', what: 'list item', text: 'item changed', was: 'item 1500', nth: 0 }]);
  assert.ok(Date.now() - t0 < 2000);
});

test('a trimmed middle past MAX_CELLS answers null', () => {
  const live = Array.from({ length: 2100 }, (_, i) => p(`live ${i}`));
  const review = Array.from({ length: 2100 }, (_, i) => p(`review ${i}`));
  assert.equal(compareBlocks(live, review), null);
});

test('bullets are in review page order, removed ones where they were', () => {
  const live = [h('H'), p('gone1'), p('same1'), p('gone2'), p('same2'), btn('Old'), li('tail')];
  const review = [h('H'), p('same1'), p('same2'), btn('New'), p('added'), li('tail')];
  assert.deepEqual(compareBlocks(live, review), [
    { change: 'removed', what: 'paragraph', text: 'gone1' },
    { change: 'removed', what: 'paragraph', text: 'gone2' },
    { change: 'changed', what: 'button', text: 'New', was: 'Old', nth: 0 },
    { change: 'added', what: 'paragraph', text: 'added', nth: 0 }
  ]);
});

test('text and was are cut to TEXT_MAX', () => {
  const long = 'x'.repeat(TEXT_MAX + 500);
  const changed = compareBlocks([p('y'.repeat(TEXT_MAX + 50))], [p(long)]);
  assert.equal(changed?.length, 1);
  assert.equal(changed?.[0]?.text.length, TEXT_MAX);
  assert.equal(changed?.[0]?.was?.length, TEXT_MAX);
  const added = compareBlocks([], [p(long)]);
  assert.equal(added?.[0]?.text.length, TEXT_MAX);
});

test('a head with no end tag stops at the body', () => {
  assert.deepEqual(must('<head><title>t</title><body><p>Hi</p>'), [p('Hi')]);
  assert.deepEqual(must('<html><head><title>t</title></head><body><p>Hi</p>'), [p('Hi')]);
});

test('a slash ending an unquoted attribute value does not self close the tag', () => {
  assert.deepEqual(must('<a href=/about/>Team</a>'), [link('Team')]);
  assert.deepEqual(must('<a href="/about/" >Team</a><a href="/x"/>Gone</a>'), [link('Team')]);
  assert.deepEqual(must('<p/><p>Next</p>'), [p('Next')]);
});

test('named entities: Latin-1 from nbsp to yuml, and the common marks', () => {
  assert.deepEqual(must('<p>Caf&eacute; &middot; next &rarr; &euro;5 at 20&deg;</p>'), [p('Café · next → €5 at 20°')]);
  assert.deepEqual(must('<p>&iexcl;&frac12;&sup2;&yuml;&Yacute;&times;&divide;</p>'), [p('¡½²ÿÝ×÷')]);
  assert.deepEqual(must('<p>&bull;&larr;&uarr;&darr;&pound;&yen;&cent;&plusmn;&sect;&para;&laquo;&raquo;</p>'), [p('•←↑↓£¥¢±§¶«»')]);
  assert.deepEqual(must('<p>&sbquo;&bdquo;&dagger;&Dagger;&prime;&Prime;&minus;</p>'), [p('‚„†‡′″−')]);
  assert.deepEqual(must('<p>a&thinsp;b&ensp;c&emsp;d e&zwj;f&zwnj;g&shy;h</p>'), [p('a b c d e‍f‌g­h')]);
  assert.deepEqual(must('<p>Don&rsquo;t, it&#8217;s</p>'), [p('Don’t, it’s')]);
});

test('an image with a data: or blob: source and no alt has no file name, and is dropped', () => {
  assert.deepEqual(must('<img src="data:image/png;base64,iVBORw0KGgo=">'), []);
  assert.deepEqual(must('<img src="blob:https://sample.test/1b2c-3d">'), []);
  assert.deepEqual(must('<img src=" DATA:image/gif;base64,R0lG">'), []);
  assert.deepEqual(must('<img src="data:image/png;base64,iVBO" alt="Chart">'), [{ what: 'image', text: 'Chart' }]);
  assert.deepEqual(must('<img src="/img/data-room.png">'), [{ what: 'image', text: 'data-room.png' }]);
});

test('nth is the occurrence of an added or changed block among the review blocks of the same kind and text', () => {
  const l = (): Block => link('Learn more');
  assert.deepEqual(compareBlocks([l(), l(), l()], [l(), l(), l(), l()]), [{ change: 'added', what: 'link', text: 'Learn more', nth: 3 }]);
  assert.deepEqual(compareBlocks([p('a'), l(), p('b')], [l(), p('a'), l(), p('b')]), [{ change: 'added', what: 'link', text: 'Learn more', nth: 0 }]);
  // A paragraph with the same text is another kind, so it does not count.
  assert.deepEqual(compareBlocks([p('Learn more'), h('Old')], [p('Learn more'), l(), h('New'), l()]), [
    { change: 'added', what: 'link', text: 'Learn more', nth: 0 },
    { change: 'changed', what: 'heading', text: 'New', was: 'Old', nth: 0 },
    { change: 'added', what: 'link', text: 'Learn more', nth: 1 }
  ]);
  assert.deepEqual(compareBlocks([h('Old'), p('Old')], [h('Same'), h('Same')]), [
    { change: 'removed', what: 'paragraph', text: 'Old' },
    { change: 'changed', what: 'heading', text: 'Same', was: 'Old', nth: 0 },
    { change: 'added', what: 'heading', text: 'Same', nth: 1 }
  ]);
});

test('nth counts the full text, before the cut to TEXT_MAX', () => {
  const base = 'z'.repeat(TEXT_MAX);
  const one = p(base + ' one'), two = p(base + ' two');
  const bullets = compareBlocks([one], [one, two, two]);
  assert.deepEqual(bullets?.map(b => [b.change, b.text.length, b.nth]), [['added', TEXT_MAX, 0], ['added', TEXT_MAX, 1]]);
});
