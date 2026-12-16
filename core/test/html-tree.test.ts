// html-tree.ts: a page's HTML as a small tree, shaped as a browser shapes it, and the tracker's paths matched against it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findAll, MAX_NODES, parsePath, pathOfNode, treeOf } from '../server/html-tree.ts';

const find = (html: string, s: string, anchored = true) => findAll(treeOf(html)!, parsePath(s)!, anchored);

test('paths of every tracker form find their element', () => {
  const body = treeOf('<body><nav><a href="/">Home</a><a href="/work">Work</a></nav><div data-plan="pro"><button>Choose</button></div><a id="cta">Go</a></body>')!;
  const one = (s: string) => findAll(body, parsePath(s)!, false).map(n => n.tag);
  assert.deepEqual(one('nav:nth-of-type(1) > a:nth-of-type(2)'), ['a']);
  assert.deepEqual(one('div[data-plan="pro"] > button:nth-of-type(1)'), ['button']);
  assert.deepEqual(one('#cta'), ['a']);
  assert.deepEqual(one('nav > a'), ['a', 'a']);
  assert.equal(parsePath('a:hover'), null);
});

test('parsePath reads the tracker\'s forms and a bare tag, and nothing else', () => {
  assert.deepEqual(parsePath('#hero > my-card[data-id="a_1"] > p:nth-of-type(3) > a'), [
    { tag: null, id: 'hero', attr: null, nth: null }, { tag: 'my-card', id: null, attr: { name: 'data-id', value: 'a_1' }, nth: null },
    { tag: 'p', id: null, attr: null, nth: 3 }, { tag: 'a', id: null, attr: null, nth: null }
  ]);
  assert.deepEqual(parsePath('div[data-x]'), [{ tag: 'div', id: null, attr: { name: 'data-x', value: null }, nth: null }]);
  for (const bad of ['', 'nav a', 'nav > ', 'a.cls', 'a[href="x"]', 'nav > #cta', 'a:nth-of-type(0)', 'div[data-x="a b"]', '*', '[data-x="1"]']) assert.equal(parsePath(bad), null, bad);
});

test('anchored means the first part is a child of body', () => {
  const html = '<body><main><section><a>Deep</a></section></main><section><a>Top</a></section></body>';
  assert.equal(find(html, 'section:nth-of-type(1) > a:nth-of-type(1)', false).length, 2);
  assert.deepEqual(find(html, 'section:nth-of-type(1) > a:nth-of-type(1)').map(n => n.kids), [['Top']]);
});

test('unclosed li and p, void tags, comments and scripts do not shift the count', () => {
  const body = treeOf('<body><!-- x --><ul><li>One<li>Two</ul><script>var a = "<p>";</script><p>A<p>B<br></body>')!;
  assert.equal(findAll(body, parsePath('ul:nth-of-type(1) > li:nth-of-type(2)')!, true).length, 1);
  assert.equal(findAll(body, parsePath('p:nth-of-type(2)')!, true).length, 1);
});

test('svg children are kept; template and noscript children are not', () => {
  const body = treeOf('<body><button><svg><path d="M0"/></svg></button><template><a>x</a></template><noscript><a>y</a></noscript></body>')!;
  assert.equal(findAll(body, parsePath('button:nth-of-type(1) > svg:nth-of-type(1) > path:nth-of-type(1)')!, true).length, 1);
  assert.equal(findAll(body, parsePath('a')!, false).length, 0);
});

// Each of these would otherwise count the second link's block as the first, and name a click on one link after the other.
test('a tag the browser closes early is closed here too, so a path never lands on the wrong element', () => {
  const text = (html: string, s: string) => find(html, s).map(n => n.kids.join(''));
  assert.deepEqual(text('<body><p>Intro<div><a>One</a></div></p><div><a>Two</a></div></body>', 'div:nth-of-type(1) > a:nth-of-type(1)'), ['One'], 'a block ends an open p');
  assert.deepEqual(text('<body><p>Intro<div></div></p><p>Last</p></body>', 'p:nth-of-type(3)'), ['Last'], 'a stray </p> makes an empty p');
  assert.deepEqual(text('<body><dl><dt>A<dd>B<dt>C<dd>D</dl></body>', 'dl:nth-of-type(1) > dd:nth-of-type(2)'), ['D'], 'dt and dd end each other');
  assert.deepEqual(text('<body><div/><a>In</a></div><a>Out</a></body>', 'a:nth-of-type(1)'), ['Out'], 'a slash does not close an HTML tag');
  assert.deepEqual(text('<body><div><span></div></span><a>Out</a></body>', 'a:nth-of-type(1)'), ['Out'], 'a stray end tag closes nothing');
  assert.deepEqual(text('<body><ul><li>One<ul><li>In</ul><li>Two</ul></body>', 'ul:nth-of-type(1) > li:nth-of-type(2)'), ['Two'], 'a list inside an item keeps its own items');
});

test('form field contents never enter the tree', () => {
  const body = treeOf('<body><textarea>typed <a>x</a></textarea><select><option>Picked</option></select></body>')!;
  assert.deepEqual(body.kids.map(k => (typeof k === 'string' ? k : [k.tag, k.kids])), [['textarea', []], ['select', []]]);
});

test('a table with no tbody in its HTML: a path through tbody finds nothing, even when another table has one', () => {
  const html = '<body><table><tr><td><a>One</a></td></tr></table><table><tbody><tr><td><a>Two</a></td></tr></tbody></table></body>';
  assert.equal(find(html, 'tbody:nth-of-type(1) > tr:nth-of-type(1) > td:nth-of-type(1) > a:nth-of-type(1)', false).length, 0);
});

// A browser repairs each of these by moving, copying or reopening elements. This does not imitate it, so nothing is named.
test('a page with markup a browser would repair is null', () => {
  for (const bad of [
    '<main><p><strong>Save now</p><a>Get a quote</a><strong><a>Call us</a></strong></main>', '<b><i>x</b></i>', '<b><div>x</b></div>', '<div><em>x</div>', '<ul><li><b>x<li>y</ul>',
    '<a href="/x"><div><a href="/y">Y</a></div></a>', '<table><tr><td>x</td></tr><a>Moved</a></table>', '<table>Moved<tr><td>x</td></tr></table>', '<div><td>x</td></div>',
    '<form><div></form></div>', '<form><form></form></form>', '<svg><div>x</div></svg>', '<svg><mi><div>x</div></mi></svg>', '<template><a><applet></template><p>x</p>', '<template><b></template><p>x</p>', '<template><plaintext></template><p>x</p>', '<template><svg><template><em></template><p>x</p>', '<svg><path></html></svg>', '<math><title><div>x</div></title></math>', '<math><annotation-xml><b>x</b></annotation-xml></math>', '<select><div>x</div></select>', '<a>x\0</a>'
  ]) assert.equal(treeOf(`<!doctype html><body>${bad}</body>`), null, bad);
});

test('the same elements closed in order are read', () => {
  for (const ok of ['<p><strong>Save <em>now</em></strong></p><a>Go</a>', '<a><div><b>x</b></div></a><a>y</a>', '<ul><li><b>x</b><li>y</ul>', '<form><p>x</form>', '<svg><title>x</title><path d="M0"/></svg>', '<svg><foreignObject><div>x</div></foreignObject></svg>', '<math><mtext><b>x</b></mtext></math>', '<template><b>x</b><template><i>y</i></template><svg><a></a></svg></template><p>x</p>',
    '<select><optgroup label="a"><option>x</select>', '<table><thead><tr><th>x<tbody><tr><td>y</table>']) assert.ok(treeOf(`<!doctype html><body>${ok}</body>`), ok);
});

test('the head, with or without its tags, stays out of the tree', () => {
  for (const html of ['<html><head><title>T</title><script>"</head><p>"</script></head><body class="x"><p>A</p></body></html>', '<title>T</title><p>A</p>']) {
    assert.deepEqual(treeOf(html)!.kids.filter(k => typeof k !== 'string').map(k => (k as { tag: string }).tag), ['p'], html);
  }
});

test('pathOfNode follows the tracker: id stops it, then data attribute, then nth, 6 levels', () => {
  const body = treeOf('<body>' + '<div>'.repeat(7) + '<button><span>Menu</span></button>' + '</div>'.repeat(7) + '</body>')!;
  const button = findAll(body, parsePath('button')!, false)[0]!;
  assert.equal(pathOfNode(button), 'div:nth-of-type(1) > '.repeat(5) + 'button:nth-of-type(1)');
  const other = treeOf('<body><main id="top"><section data-long="a b" data-kind="x" data-more="y"><p>1</p><p>2</p></section></main></body>')!;
  assert.equal(pathOfNode(findAll(other, parsePath('p:nth-of-type(2)')!, false)[0]!), '#top > section[data-kind="x"] > p:nth-of-type(2)');
  const long = treeOf('<body>' + `<div data-a="${'x'.repeat(30)}">`.repeat(5) + '<a>Go</a></body>')!;
  assert.ok(pathOfNode(findAll(long, parsePath('a')!, false)[0]!).length <= 200);
});

test('a page over the node limit is null', () => assert.equal(treeOf('<body>' + '<i></i>'.repeat(20_001)), null));
test('a page nested deeper than a browser allows is null', () => { assert.equal(MAX_NODES, 20_000); assert.equal(treeOf('<body>' + '<div>'.repeat(600)), null); });

test('attribute values and comments are read as a browser reads them', () => {
  const attrs = (tag: string) => (treeOf(`<body>${tag}x</a></body>`)!.kids[0] as { attrs: Record<string, string> }).attrs;
  assert.deepEqual({ ...attrs("<a title=Joe's href=/x>") }, { title: "Joe's", href: '/x' });
  assert.deepEqual({ ...attrs('<a title="a > b" TITLE=two data-x>') }, { title: 'a > b', 'data-x': '' }, 'the first of two wins');
  assert.deepEqual({ ...attrs('<a href=/x/>') }, { href: '/x/' });
  for (const c of ['<!-- a --!>', '<!-->', '<!--->', '<!-- a -- b -->', '<!x>', '<?x>', '</ x>']) {
    assert.deepEqual(find(`<body>${c}<a>One</a><!-- --><a>Two</a></body>`, 'a:nth-of-type(1)').map(n => n.kids), [['One']], c);
  }
});

// The time limit on a heatmap cannot stop a page being read, so no page may take long. Each is 2 MB, the most a fetch keeps,
// measured in processor time, so other test files running at the same moment do not count.
test('2 MB built to be slow is read or given up on in under a second', () => {
  const fill = (s: string) => s.repeat(Math.ceil(2_000_000 / s.length));
  for (const [name, html] of Object.entries({
    'open tags': fill('<a '), 'open quotes': fill('<a "'), 'script ends': '<script>' + fill('</script '), comments: fill('<!-'), 'late comments': fill('<!-- -->'), attributes: '<a ' + fill('a="1" '),
    spaces: '<a' + fill(' '), slashes: '<a ' + fill('/ '), entities: fill('&a'), titles: fill('<title>'), templates: fill('<template>'), 'end tags': '<i>'.repeat(500) + fill('</b>')
  })) {
    const start = process.cpuUsage();
    treeOf('<!doctype html><body>' + html);
    const spent = process.cpuUsage(start), took = (spent.user + spent.system) / 1000;
    assert.ok(took < 1000, `${name}: ${Math.round(took)} ms`);
  }
});
