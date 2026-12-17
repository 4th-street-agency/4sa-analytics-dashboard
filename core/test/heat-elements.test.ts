// heat-elements.ts: click paths grouped into one row per control, named as the page names it, and marked interactive or
// not. What matters most here: no wrong name is marked exact, no two elements are joined on a guess, no click is lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { treeOf } from '../server/html-tree.ts';
import { cleanSelector, grouped, groupRows, INTERACTIVE_ROLES, plainPath } from '../server/heat-elements.ts';

type Row = [string, number, boolean?];
const g = (rows: Row[], html: string | null) => groupRows(rows.map(([s, n, field = false]) => ({ s, n, field })), rows.reduce((a, r) => a + r[1], 0), html ? treeOf(html) : null);
const B = 'header:nth-of-type(1) > button:nth-of-type(1)';
const D = 'div:nth-of-type(1) > ';

test('a button and its spans are one row, with and without the page', () => {
  const rows: Row[] = [[B, 23], [B + ' > span:nth-of-type(1)', 6], [B + ' > span:nth-of-type(2)', 3]];
  for (const html of [null, '<body><header><button aria-label="Open menu"><span></span><span></span></button></header></body>'])
    assert.deepEqual(g(rows, html).map(r => [r.s, r.count, r.share]), [[B, 32, 1]]);
});

test('a button 8 levels down merges with the page and stays apart without it', () => {
  const html = '<body>' + '<div>'.repeat(7) + '<button>Menu<span>x</span></button>' + '</div>'.repeat(7) + '</body>';
  const b = 'button:nth-of-type(1)';
  const rows: Row[] = [[D.repeat(5) + b, 5], [D.repeat(4) + b + ' > span:nth-of-type(1)', 2]];
  assert.deepEqual(g(rows, html).map(r => r.count), [7]);
  assert.deepEqual(g(rows, null).map(r => r.count), [5, 2]);
});

test('generated widget ids are one row; real data ids are not', () => {
  const w = (id: string) => `div[data-loader-instance-id="${id}"]`;
  assert.deepEqual(g([[w('a1'), 8], [w('b2'), 6], [w('c3'), 4]], null).map(r => [r.s, r.count]), [['div[data-loader-instance-id]', 18]]);
  assert.equal(g([['div[data-id="1"]', 2], ['div[data-id="2"]', 2]], null).length, 2);
  assert.equal(cleanSelector('#a > div[data-loader-instance-id="x"] > p[data-id="1"]'), '#a > div[data-loader-instance-id] > p[data-id="1"]');
});

test('names carry their place', () => {
  const html = '<body><header><nav><a href="/">Home</a><a href="/w"> Our\n work </a></nav></header><footer><a href="/w">Our work</a></footer></body>';
  const r = g([['header:nth-of-type(1) > nav:nth-of-type(1) > a:nth-of-type(2)', 2], ['footer:nth-of-type(1) > a:nth-of-type(1)', 1]], html);
  assert.deepEqual(r.map(x => [x.label, x.labelExact, x.interactive]), [['Our work (top menu)', true, 'yes'], ['Our work (footer)', true, 'yes']]);
});

test('the other places: a second menu, the header, a section by its heading, or none', () => {
  const html = `<body><nav><a>One</a></nav><header><a>Two</a></header><main><nav><a>Three</a></nav>
    <section><h2>Plans</h2><a>Four</a><h3><a>Plans</a></h3></section><a>Five</a></main></body>`;
  const at = (s: string) => g([[s, 1]], html)[0]!.label;
  assert.equal(at('nav:nth-of-type(1) > a:nth-of-type(1)'), 'One (top menu)');
  assert.equal(at('header:nth-of-type(1) > a:nth-of-type(1)'), 'Two (header)');
  assert.equal(at('main:nth-of-type(1) > nav:nth-of-type(1) > a:nth-of-type(1)'), 'Three (menu)');
  assert.equal(at('main:nth-of-type(1) > section:nth-of-type(1) > a:nth-of-type(1)'), 'Four (Plans)');
  assert.equal(at('main:nth-of-type(1) > section:nth-of-type(1) > h3:nth-of-type(1) > a:nth-of-type(1)'), 'Plans', 'a heading equal to the name adds nothing');
  assert.equal(at('main:nth-of-type(1) > a:nth-of-type(1)'), 'Five');
});

test('a name is the aria-label, else the text, else the image\'s alt, else the title', () => {
  const html = `<body><a aria-label="Call us">555</a><a><h3>Roof</h3><p>Repair</p></a><a><img src="x" alt="Our shop"></a><a title="Top"><svg><title>Arrow</title></svg></a><a></a>
    <div><h2>Card</h2><p>Long text</p></div><div>Loose text</div></body>`;
  const at = (s: string) => { const r = g([[s, 1]], html)[0]!; return [r.label, r.labelExact]; };
  assert.deepEqual([1, 2, 3, 4].map(n => at(`a:nth-of-type(${n})`)), [['Call us', true], ['Roof Repair', true], ['Our shop', true], ['Top', true]]);
  assert.deepEqual(at('a:nth-of-type(5)'), ['Link 5', false], 'no name on the page: the path in words, not exact');
  assert.deepEqual(at('div:nth-of-type(1)'), ['Card', true], 'a box is named by its heading, not all its text');
  assert.deepEqual(at('div:nth-of-type(2)'), ['Box 2', false]);
});

test('an id alone is unknown without the page, and known with it', () => {
  assert.equal(g([['#hero-cta', 1]], null)[0]!.interactive, 'unknown');
  assert.equal(g([['#hero-cta', 1]], '<body><a id="hero-cta">Go</a></body>')[0]!.interactive, 'yes');
  assert.equal(g([['main:nth-of-type(1) > p:nth-of-type(1)', 1]], null)[0]!.interactive, 'no');
});

test('with no single match, only a plain content tag on a whole path is not interactive; the rest is unknown', () => {
  const said = (tag: string, html: string | null = null) => g([[`main:nth-of-type(1) > ${tag}:nth-of-type(1)`, 1]], html)[0]!.interactive;
  for (const tag of ['p', 'h1', 'h6', 'li', 'img', 'picture', 'blockquote', 'figcaption', 'td', 'th', 'dt', 'dd']) assert.equal(said(tag), 'no', tag);
  for (const tag of ['div', 'span', 'svg', 'section', 'my-card', 'strong']) assert.equal(said(tag), 'unknown', `${tag}: it may be a button the path cannot show`);
  assert.equal(said('div', '<body><p>The page was read, and has no such box</p></body>'), 'unknown');
  assert.equal(said('div', '<body><main><div>Plain</div></main></body>'), 'no', 'one match on the page still decides');
  assert.equal(g([[D.repeat(5) + 'p:nth-of-type(1)', 1]], null)[0]!.interactive, 'unknown', 'a cut path may have lost its link');
  assert.equal(g([['a:nth-of-type(1) > p:nth-of-type(1)', 1]], null)[0]!.interactive, 'yes');
});

test('neighbouring elements are spaced as words, and split letters and half words are not', () => {
  const name = (inner: string) => g([['a:nth-of-type(1)', 1]], `<body><a>${inner}</a></body>`)[0]!.label;
  assert.equal(name('<span>Schedule</span><span>Schedule online</span>'), 'Schedule Schedule online');
  assert.equal(name('<span>Schedule</span><!-- x --><span>now</span>'), 'Schedule now', 'a comment is not text');
  assert.equal(name('<span>H</span><span>i</span>'), 'Hi');
  assert.equal(name('<span>H</span><span>ello</span>'), 'Hello', 'both must be longer than one character');
  assert.equal(name('<span> H </span><span>ello</span>'), 'H ello', 'spaces written on the page stay');
  assert.equal(name('Sche<b>dule</b>'), 'Schedule');
  assert.equal(name('<b>Sche</b>dule'), 'Schedule');
  assert.equal(name('<span>\u{1F600}</span><span>\u{1F680}</span>'), '\u{1F600}\u{1F680}', 'an emoji is one character');
  assert.equal(name('<span><i>Get</i><i>a quote</i></span><span>now</span>'), 'Get a quote now', 'at every level');
});

test('role button and link are controls when the page shows them', () => {
  const html = '<body><div role="button"><span>Open</span></div><div><span>Plain</span></div></body>';
  const r = g([['div:nth-of-type(1)', 2], ['div:nth-of-type(1) > span:nth-of-type(1)', 1], ['div:nth-of-type(2) > span:nth-of-type(1)', 1]], html);
  assert.deepEqual(r.map(x => [x.s, x.count, x.label, x.interactive]), [['div:nth-of-type(1)', 3, 'Open', 'yes'], ['div:nth-of-type(2) > span:nth-of-type(1)', 1, 'Plain', 'no']]);
});

const card = (inner: string) => `<section>${'<div>'.repeat(5)}<button>${inner}</button>${'</div>'.repeat(5)}</section>`;
const CUT = D.repeat(4) + 'button:nth-of-type(1) > ';

test('a cut path that matches two cards is approximate and stays apart', () => {
  const s = CUT + 'span:nth-of-type(1)';
  const two = `<body>${card('Buy<span></span><span></span>')}${card('Buy<span></span><span></span>')}</body>`;
  const r = g([[s, 2]], two);
  assert.equal(r[0]!.labelExact, false);
  // Either span may be in either card, so their clicks are not added up, with the page or without it.
  for (const html of [two, null]) assert.deepEqual(g([[s, 2], [CUT + 'span:nth-of-type(2)', 1]], html).map(x => [x.count, x.labelExact]), [[2, false], [1, false]]);
});

test('two buttons whose own paths read the same are never one row', () => {
  const r = g([[CUT + 'b:nth-of-type(1)', 2], [CUT + 'i:nth-of-type(1)', 1]], `<body>${card('Buy <b>Basic</b>')}${card('Buy <i>Pro</i>')}</body>`);
  assert.deepEqual(r.map(x => [x.label, x.count, x.labelExact]), [['Buy Basic', 2, true], ['Buy Pro', 1, true]]);
  assert.equal(r[0]!.s, r[1]!.s);
});

test('a repeated data attribute does not join two cards without the page', () => {
  const s = 'div[data-kind="card"] > button:nth-of-type(1) > ';
  assert.equal(g([[s + 'span:nth-of-type(1)', 1], [s + 'span:nth-of-type(2)', 1]], null).length, 2);
});

test('a child a script added still counts for its button, and alone does not make the name exact', () => {
  const html = '<body><header><button>Menu</button></header></body>', icon = B + ' > svg:nth-of-type(1) > path:nth-of-type(1)';
  assert.deepEqual(g([[B, 2], [icon, 3]], html).map(r => [r.s, r.count, r.label, r.labelExact]), [[B, 5, 'Menu (header)', true]]);
  assert.deepEqual(g([[icon, 3]], html).map(r => [r.s, r.count, r.label, r.labelExact, r.interactive]), [[B, 3, 'Button 1, in header 1', false, 'yes']]);
});

test('fields never join their label, and never show a value', () => {
  const html = '<body><form><label>Email<input value="typed@sample.test"></label></form></body>';
  const l = 'form:nth-of-type(1) > label:nth-of-type(1)';
  const r = g([[l, 2], [l + ' > input:nth-of-type(1)', 3, true]], html);
  assert.equal(r.length, 2);
  assert.ok(!JSON.stringify(r).includes('typed@'));
  assert.deepEqual(r.map(x => [x.label, x.labelExact, x.interactive]), [['Email', true, 'yes'], ['Email', true, 'yes']]);
});

test('a field is named by its label, then its placeholder, never by what it holds', () => {
  const html = `<body><label for="msg">Message</label><textarea id="msg">typed one</textarea><input placeholder="Your name" value="typed two"><div contenteditable>typed three</div>
    <label>Size<select><option>typed four</option></select></label><input type="submit" value="typed five"></body>`;
  const r = g([['#msg', 5, true], ['input:nth-of-type(1)', 4, true], ['div:nth-of-type(1)', 3, true], ['label:nth-of-type(2) > select:nth-of-type(1)', 2, true], ['input:nth-of-type(2)', 1, true]], html);
  assert.deepEqual(r.map(x => [x.label, x.labelExact]), [['Message', true], ['Your name', true], ['Box 1', false], ['Size', true], ['Field 2', false]]);
  assert.ok(!JSON.stringify(r).includes('typed'));
});

test('a field click whose path now leads to a link does not take the link\'s name, nor the other way round', () => {
  assert.deepEqual(g([['#x', 1, true]], '<body><a id="x">Buy</a></body>').map(r => [r.label, r.labelExact]), [['#x', false]]);
  assert.deepEqual(g([['#x', 1]], '<body><input id="x" placeholder="Name"></body>').map(r => [r.label, r.labelExact]), [['#x', false]]);
});

test('where a browser rearranges the markup, a match is not exact', () => {
  const html = '<body><main><a href="/x">Card<div><a href="/y">Inner</a></div></a></main></body>';
  assert.equal(g([['main:nth-of-type(1) > a:nth-of-type(1)', 1]], html)[0]!.labelExact, false);
});

test('totals never change, long names are cut, markup stays text', () => {
  const r = g([['p:nth-of-type(1)', 4], ['p:nth-of-type(2)', 1]], `<body><p>${'word '.repeat(40)}</p><p>&lt;img src=x onerror=1&gt;</p></body>`);
  assert.equal(r.reduce((a, x) => a + x.count, 0), 5);
  assert.ok(r[0]!.label.length <= 80);
  assert.ok(r[0]!.label.endsWith('...'));
  assert.equal(r[1]!.label, '<img src=x onerror=1>');
});

test('a long name keeps its place, within 80 characters, and no character is split', () => {
  const r = g([['section:nth-of-type(1) > a:nth-of-type(1)', 1]], `<body><section><h2>${'Heading '.repeat(20)}</h2><a>${'\u{1F600}'.repeat(60)}</a></section></body>`)[0]!;
  assert.ok(r.label.length <= 80, String(r.label.length));
  assert.match(r.label, /^\u{1F600}+\.\.\. \(Heading .*\.\.\.\)$/u);
});

test('rows come most clicked first, then by path; a path that cannot be read is kept as it is', () => {
  const r = g([['p:nth-of-type(2)', 1], ['p:nth-of-type(1)', 1], ['o:p:nth-of-type(1)', 3]], null);
  assert.deepEqual(r.map(x => [x.s, x.count, x.share]), [['o:p:nth-of-type(1)', 3, 0.6], ['p:nth-of-type(1)', 1, 0.2], ['p:nth-of-type(2)', 1, 0.2]]);
  assert.equal(r[0]!.interactive, 'unknown');
  assert.deepEqual(groupRows([], 0, null), []);
});

test('plainPath says a path in words', () => {
  assert.equal(plainPath('main > section:nth-of-type(2) > a:nth-of-type(3)'), 'Link 3, in section 2');
  assert.equal(plainPath('#hero-cta'), '#hero-cta');
  assert.equal(plainPath('div[data-plan="pro"] > button:nth-of-type(1)'), 'Button 1, in [data-plan="pro"]');
  assert.equal(plainPath(''), 'Element');
});

test('a custom element is named by its whole tag, in words', () => {
  assert.equal(plainPath('chat-widget[data-loader-instance-id]'), 'Chat widget', 'an attribute with its value dropped tells nothing apart');
  assert.equal(plainPath('chat-widget[data-loader-instance-id] > div:nth-of-type(1) > button:nth-of-type(2)'), 'Button 2, in Chat widget');
  assert.equal(plainPath('main > my-price-card:nth-of-type(2)'), 'My price card 2, in main area');
  assert.equal(plainPath('my-card[data-plan="pro"]'), 'My card [data-plan="pro"]', 'a real value still tells two cards apart');
  assert.equal(plainPath('div[data-loader-instance-id]'), '[data-loader-instance-id]', 'a plain box has no better name');
  assert.equal(plainPath('button[data-loader-instance-id]'), 'Button [data-loader-instance-id]');
  const r = g([['chat-widget[data-loader-instance-id="a1"]', 2], ['chat-widget[data-loader-instance-id="b2"]', 1]], '<body><p>The page as served has no widget</p></body>');
  assert.deepEqual(r.map(x => [x.s, x.count, x.label, x.labelExact, x.interactive]), [['chat-widget[data-loader-instance-id]', 3, 'Chat widget', false, 'unknown']]);
});

test('a page a browser would repair names nothing, rather than name the wrong link', () => {
  const html = '<body><main><p><strong>Save now</p><a>Get a quote</a><strong><a>Call us</a></strong></main></body>';
  assert.deepEqual(g([['main:nth-of-type(1) > strong:nth-of-type(1) > a:nth-of-type(1)', 5]], html).map(r => [r.label, r.labelExact, r.count]), [['Link 1, in strong 1', false, 5]]);
});

test('a name with a character that could not be read is approximate', () => {
  const at = (inner: string) => { const r = g([['main:nth-of-type(1) > a:nth-of-type(1)', 1]], `<body><main>${inner}</main></body>`)[0]!; return [r.label, r.labelExact]; };
  const path = ['Link 1, in main area 1', false];
  assert.deepEqual(at('<a>&check; Done</a>'), path, 'an entity this server does not know');
  assert.deepEqual(at('<a>Caf�</a>'), path);
  assert.deepEqual(at('<a aria-label="&rightarrow;Go">Go</a>'), path, 'in an attribute too');
  assert.deepEqual(at('<a>Terms &amp; more &#8217;</a>'), ['Terms & more ’', true]);
  assert.deepEqual(at('<a>R&D</a>'), ['R&D', true], 'a bare & is only a character');
});

test('interactive covers everything a click can do something on, and changes no row or name', () => {
  const at = (inner: string, s = 'div:nth-of-type(1) > i:nth-of-type(1)') => g([[s, 1]], `<body>${inner}</body>`)[0]!;
  for (const role of INTERACTIVE_ROLES) assert.equal(at(`<div role="${role}"><i>x</i></div>`).interactive, 'yes', role);
  for (const attr of ['onclick="go()"', 'tabindex="0"', 'tabindex=2', 'role="TAB other"', 'contenteditable']) assert.equal(at(`<div ${attr}><i>x</i></div>`).interactive, 'yes', attr);
  for (const attr of ['tabindex="-1"', 'tabindex="x"', 'role="img"', 'role="none button"', 'contenteditable="false"', '']) assert.equal(at(`<div ${attr}><i>x</i></div>`).interactive, 'no', attr);
  const own = (html: string, tag: string) => at(html, `${tag}:nth-of-type(1)`).interactive;
  assert.deepEqual([own('<area href="/x">', 'area'), own('<area>', 'area'), own('<audio controls></audio>', 'audio'), own('<video controls></video>', 'video'), own('<video></video>', 'video')], ['yes', 'no', 'yes', 'yes', 'no']);
  assert.equal(g([['p:nth-of-type(1)', 1]], '<body onclick="x()" tabindex="0"><p>x</p></body>')[0]!.interactive, 'no', 'body itself does not count');
  const rows = g([['div:nth-of-type(1)', 2], ['div:nth-of-type(1) > i:nth-of-type(1)', 1]], '<body><div role="tab"><i>x</i></div></body>');
  assert.deepEqual(rows.map(r => [r.count, r.interactive]), [[2, 'yes'], [1, 'yes']], 'a tab is not a control, so its clicks stay apart');
});

// Measured in processor time, so other test files running at the same moment do not count.
test('a large page and many rows are named, or given up on, in under a second', () => {
  const timed = (name: string, rows: Row[], html: string) => {
    const start = process.cpuUsage(), r = g(rows, html), spent = process.cpuUsage(start), took = (spent.user + spent.system) / 1000;
    assert.ok(took < 1000, `${name}: ${Math.round(took)} ms`);
    assert.equal(r.reduce((a, x) => a + x.count, 0), rows.reduce((a, x) => a + x[1], 0), `${name}: no click is lost`);
    return r;
  };
  const pathAt = (i: number) => `#s${i}`;
  const many = (path: (i: number) => string): Row[] => Array.from({ length: 2000 }, (_, i) => [path(i), 1]);
  timed('nested text', [['span:nth-of-type(1)', 1]], '<body>' + '<span>'.repeat(500) + 'word '.repeat(400_000) + '</span>'.repeat(500) + '</body>');
  timed('nested names over small texts', Array.from({ length: 400 }, (_, i) => [pathAt(i), 1] as Row), `<body>${Array.from({ length: 400 }, (_, i) => `<span id="s${i}">`).join('')}${'x'.repeat(990)}${'<i></i> '.repeat(19_000)}${'</span>'.repeat(400)}</body>`);
  // Short enough that reading never stops early, so every name walks every element inside it.
  const walk = treeOf(`<body>${Array.from({ length: 490 }, (_, i) => `<span id="s${i}">`).join('')}${'<i></i>x '.repeat(400)}${'<i></i> '.repeat(9_000)}${'</span>'.repeat(490)}</body>`);
  assert.equal(grouped(Array.from({ length: 490 }, (_, i) => ({ s: pathAt(i), n: 1, field: false })), 490, walk).used, false, 'naming counts as work too');
  timed('a path that matches everything', many(i => `i > i > i > i:nth-of-type(${i % 2 + 1})`), '<body>' + '<i><i><i><i></i></i></i></i>'.repeat(4900) + '</body>');
  const r = timed('one path on 19,000 elements', many(() => 'b'), '<body>' + '<b></b>'.repeat(19_000) + '</body>');
  assert.ok(r.every(x => !x.labelExact));
  const page = treeOf('<body>' + '<b></b>'.repeat(19_000) + '<a id="go">Go</a></body>'), rows = (n: number) => [{ s: '#go', n: 1, field: false }, ...Array.from({ length: n }, () => ({ s: 'b', n: 1, field: false }))];
  const some = grouped(rows(10), 11, page), tooMany = grouped(rows(2000), 2001, page);
  assert.deepEqual([some.used, [...some.rows.values()].some(x => x.label === 'Go' && x.labelExact)], [true, true]);
  assert.deepEqual([tooMany.used, [...tooMany.rows.values()].some(x => x.labelExact)], [false, false], 'past its share of work the page is not used at all');
});
