// Firecrawl writes the document of each frame into rawHtml at the frame's place, and merges the frame's meta tags into
// metadata. The shape below is a real scrape of a page with a Turnstile widget, cut down, with made-up values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradePage } from '../server/audit-checks.ts';
import { pageOf } from '../server/firecrawl.ts';
import { findIssues, imagesWithoutAlt, noindexOf } from '../server/health.ts';

const URL_ = 'https://sample.test/contact';
const frame = (doc: string, tag = 'iframe') => `<div src="https://frames.test/widget" sandbox="allow-scripts" title="Widget" style="border-style: none;" data-original-tag="${tag}">${doc}</div>`;
const WIDGET = '<!DOCTYPE html><html lang="en-us" dir="ltr"><head><meta name="robots" content="noindex, nofollow"><title>Checking</title>'
  + '<script>var end = "</html>"; var open = "<html>";</script><!-- </html> --></head><body><img src="spin.png"><p>Verifying</p></body></html>';
const page = (body: string, robots = '<meta name="robots" content="max-image-preview:large">') =>
  `<!DOCTYPE html><html lang="en"><head><title>Contact</title>${robots}</head><body><h1>Contact</h1>${body}<p id="after">After</p></body></html>`;
const scraped = (rawHtml: string, robots: unknown) => pageOf({ rawHtml, metadata: { sourceURL: URL_, statusCode: 200, title: 'Contact', description: 'd', robots } })!;
const flagged = (p: ReturnType<typeof scraped>) => findIssues([p], new Map([['sample.test/contact', 50]])).filter(i => i.kind === 'noindex-with-traffic').length;
const robotsCheck = (p: ReturnType<typeof scraped>) => gradePage(p, { ok: true, status: 200, html: p.html } as never).checks.find(c => c.id === 'robots-meta')!;

test("a frame's noindex is not the page's: not flagged by Site health, and not scored down by the audit", () => {
  const p = scraped(page(frame(WIDGET)), ['max-image-preview:large', 'noindex, nofollow']);
  assert.equal(noindexOf(p.html, p.meta.robots), null);
  assert.equal(flagged(p), 0);
  assert.equal(robotsCheck(p).score, 100);
  assert.equal(p.meta.robots, 'max-image-preview:large');
});

test("the frame's document leaves the page's HTML, and everything around it stays", () => {
  const p = scraped(page(frame(WIDGET) + '<img src="own.png" alt="Own">'), 'max-image-preview:large');
  assert.ok(!p.html.includes('Verifying'));
  assert.match(p.html, /<p id="after">After<\/p><\/body><\/html>$/);
  assert.deepEqual(imagesWithoutAlt(p.html), { images: 1, missingAlt: 0 }, "a frame's images are not the page's");
  const two = scraped(page(frame(WIDGET) + '<p>Between</p>' + frame(WIDGET.replace('<p>Verifying</p>', frame(WIDGET)))), '');
  assert.ok(two.html.includes('Between') && !two.html.includes('Verifying') && two.html.includes('id="after"'), 'two frames, one of them holding a frame');
  assert.equal(noindexOf(two.html, two.meta.robots), null);
});

test("the page's own noindex is still found, with or without a frame, and from any of its robots tags", () => {
  const own = '<meta name="robots" content="noindex, nofollow">';
  for (const p of [
    scraped(page('', own), 'noindex, nofollow'),
    scraped(page(frame(WIDGET), own), ['noindex, nofollow', 'noindex, nofollow']),
    scraped(page(frame(WIDGET), '<meta name="robots" content="max-image-preview:large"><meta content=NOINDEX name=robots>'), ['max-image-preview:large', 'NOINDEX', 'noindex, nofollow']),
    scraped(page('', '<meta name="robots" content="max-image-preview:large">'), ['max-image-preview:large', 'noindex, nofollow'])
  ]) {
    assert.equal(flagged(p), 1, p.html);
    assert.equal(robotsCheck(p).score, 0);
  }
  const bot = scraped(page(frame(WIDGET), '<meta name="googlebot" content="noindex">'), ['noindex, nofollow']);
  assert.equal(flagged(bot), 1, 'googlebot');
  const meta = pageOf({ html: '<html><body>x</body></html>', metadata: { sourceURL: URL_, statusCode: 200, robots: 'noindex' } })!;
  assert.equal(meta.meta.robots, 'noindex', 'cleaned HTML holds no head, so the crawler is the only word on it');
});

test('a page without a frame, or with a frame that never closes, is kept as it came', () => {
  const plain = page('<script>document.write("<html><body></html>")</script><pre>data-original-tag</pre>');
  assert.equal(scraped(plain, '').html, plain);
  const open = page(frame('<!DOCTYPE html><html><body><p>Open'));
  assert.ok(scraped(open.replace(/<\/html>$/, ''), '').html.includes('id="after"'));
});

test("a page longer than the limit only because of a frame keeps its own end", () => {
  const p = scraped(page(frame(WIDGET.replace('Verifying', 'x'.repeat(700_000)))), '');
  assert.match(p.html, /id="after"/);
});
