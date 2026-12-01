import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES, pagesOf } from '../server/review-pages.ts';
import type { FileStatus } from '../server/review-pages.ts';

const f = (name: string, status: FileStatus = 'modified') => ({ name, status });

test('RULES ships empty', () => assert.deepEqual(RULES, []));

test('src/pages maps the way Astro routes it', () => {
  assert.deepEqual(pagesOf([f('src/pages/index.astro', 'added')], []).pages, [{ path: '/', kind: 'new' }]);
  assert.deepEqual(pagesOf([f('src/pages/blog/post.md')], []).pages, [{ path: '/blog/post', kind: 'changed' }]);
  assert.deepEqual(pagesOf([f('src/pages/about/index.astro')], []).pages, [{ path: '/about', kind: 'changed' }]);
  const r = pagesOf([f('src/pages/about.astro')], []);
  assert.equal(r.siteWide, false);
  assert.equal(r.inSrc, true);
});

test('dynamic routes, endpoints and shared code are site-wide', () => {
  for (const name of ['src/pages/blog/[slug].astro', 'src/pages/api/x.ts', 'src/components/Nav.astro', 'src/pages/_helper.astro']) {
    const r = pagesOf([f(name)], []);
    assert.deepEqual(r.pages, [], name);
    assert.equal(r.siteWide, true, name);
  }
});

test('content rules map files to pages; unmapped content is site-wide', () => {
  const rules = [{ files: 'src/content/blog/*.md', path: '/blog/:name' }];
  assert.deepEqual(pagesOf([f('src/content/blog/hello.md')], rules).pages, [{ path: '/blog/hello', kind: 'changed' }]);
  const r = pagesOf([f('src/content/x/y.md')], rules);
  assert.deepEqual(r.pages, []);
  assert.equal(r.siteWide, true);
});

test('files outside src are not pages', () => {
  const r = pagesOf([f('README.md')], []);
  assert.deepEqual(r, { pages: [], siteWide: false, inSrc: false, workflows: false });
  assert.equal(pagesOf([f('.github/workflows/a.yml', 'added')], []).workflows, true);
});

test('a removed page file gives no page and is site-wide', () => {
  const r = pagesOf([f('src/pages/old.astro', 'removed')], []);
  assert.deepEqual(r.pages, []);
  assert.equal(r.siteWide, true);
});

test('a page and shared code together keep both', () => {
  const r = pagesOf([f('src/pages/a.astro', 'added'), f('src/components/Nav.astro')], []);
  assert.deepEqual(r.pages, [{ path: '/a', kind: 'new' }]);
  assert.equal(r.siteWide, true);
});
