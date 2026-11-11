// The admin page plumbing and the Content summary, run in a VM with the real admin files (no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
// @ts-ignore: plain JS module without types
import { fresh, full } from '../admin/fixtures/content-summary.mjs';

const ADMIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'admin');

function load(files: string[]) {
  const ctx: any = vm.createContext({ console, URL, URLSearchParams, setTimeout, clearTimeout, Intl, Date, Math, JSON });
  ctx.globalThis = ctx;
  for (const f of ['config.js', 'files/admin-data.js', 'files/proto-components.js', ...files]) vm.runInContext(fs.readFileSync(path.join(ADMIN, f), 'utf8'), ctx, { filename: f });
  return ctx;
}

test('Proto.addPages carries badges over, and every file\'s badges for a group are merged', () => {
  const ctx = load([]);
  const P = ctx.Proto;
  const mod = P.addPages('demo', { pages: { a: () => '<p>a</p>' }, badges: () => ({ a: 3 }) });
  assert.equal(typeof mod.badges, 'function', 'the module has the badges it was given');
  assert.deepEqual({ ...mod.badges({}) }, { a: 3 });
  P.addPages('demo', { pages: { b: () => '<p>b</p>' }, badges: (cx: any) => ({ b: cx.n }) });
  P.addPages('demo', { pages: { c: () => '<p>c</p>' } });
  assert.deepEqual({ ...P.pages.demo.badges({ n: 7 }) }, { a: 3, b: 7 }, 'a second file adds its own, a file with none changes nothing');
  P.addPages('demo', { badges: () => { throw new Error('boom'); } });
  const quiet = console.error; console.error = () => {};
  try { assert.deepEqual({ ...P.pages.demo.badges({ n: 1 }) }, { a: 3, b: 1 }, 'one that throws is left out'); } finally { console.error = quiet; }
});

test('the Suggestions badge comes from addPages, with no workaround on the module', () => {
  const ctx = load(['files/page-content.js', 'files/page-content-suggestions.js']);
  const src = fs.readFileSync(path.join(ADMIN, 'files', 'page-content-suggestions.js'), 'utf8');
  assert.doesNotMatch(src, /content\.badges\s*=/);
  assert.equal(typeof ctx.Proto.pages.content.badges, 'function');
  assert.deepEqual({ ...ctx.Proto.pages.content.badges({}) }, {}, 'no board read yet: no badge');
});

test('the Content summary: a new site shows a locked card naming each missing setting and no broken value; a full site shows every card', () => {
  const ctx = load(['files/page-content.js']);
  const P = ctx.Proto, build = (x: unknown, err = 0) => { P.loadError = () => err; return P.pages.content.summary({ c: P.c, x, d: {}, p: 28, group: 'content', page: null, query: {} }); };
  const bad = (html: string) => ['undefined', 'NaN', 'null', '[object Object]', '\u2014', '\u2013'].filter(s => html.includes(s));
  const n = build(fresh());
  assert.deepEqual(bad(n), []);
  assert.match(n, /No score yet/);
  for (const setting of ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'DATAFORSEO_LOGIN', 'FIRECRAWL_API_KEY', 'MONID_API_KEY', 'NOTION_TOKEN']) assert.ok(n.includes(`<code>${setting}</code>`), setting);
  assert.equal((n.match(/pg-cs-area pg-cs-off/g) || []).length, 4, 'Search Console, Keywords, Competitors and Site health are locked; Suggestions and Calendar work without a key');
  // An area that is off leads to its one step on Settings, Connections; the others to their own page.
  for (const go of ['settings/connections?setup=google', 'settings/connections?setup=monid', 'content/suggestions', 'content/calendar']) assert.ok(n.includes(`data-go="${go}"`), go);
  assert.equal((n.match(/data-go="settings\/connections\?setup=monid"/g) || []).length, 3, 'Keywords, Competitors and Site health turn on with Monid');
  const f = build(full());
  assert.deepEqual(bad(f), []);
  assert.equal((f.match(/pg-cs-area pg-cs-off/g) || []).length, 0);
  assert.match(f, /Visibility score by week/);
  assert.match(f, /data-chart=/, 'the score history chart');
  assert.match(f, /What makes the score[\s\S]*Search[\s\S]*AI answers[\s\S]*Engagement/);
  assert.match(f, /A page on widget repair costs[\s\S]*A page comparing repair and replacement/, 'the top suggestions, in order');
  assert.match(f, /Improved[\s\S]*Clicks up 24%/);
  assert.match(f, /Measuring/, 'a published page waiting for its measurement');
  assert.match(f, /1,284/);
  assert.match(build(null, 503), /database update/);
  assert.match(build(null), /data-retry/);
});

test('halfFunnel reads left to right, with each rate against its target', () => {
  const c = load([]).Proto.c;
  const html = c.halfFunnel([['Visited', 32], ['Viewed a page', 8, 87], ['Sent the form', 0, 3]]);
  assert.match(html, /role="img"/);
  assert.ok(html.includes('aria-label="Visited 32, then Viewed a page 8 (25% continued, target 87%), then Sent the form 0 (0% continued, target 3%)"'), html.slice(0, 300));
  assert.equal((html.match(/hf-pill under/g) || []).length, 2, 'both rates are under their targets');
  const t = c.target({ rate: 0, target: 3, name: 'Visit to form', steps: [['Visited', 32], ['Viewed a page', 8, 87], ['Sent the form', 0, 3]] });
  assert.match(t, /class="hf"/);
  assert.match(t, /Under 3% target/);
  assert.doesNotMatch(t, /tg-bar|tg-funnel/, 'the bar and the ladder are gone');
});

test('scoreRing thresholds: green from 40, amber 20 to 39, red under 20, None for null', () => {
  const c = load([]).Proto.c;
  assert.doesNotMatch(c.scoreRing(40), /warn|bad/);
  assert.match(c.scoreRing(39), /ring sm warn/);
  assert.match(c.scoreRing(19), /ring sm bad/);
  assert.match(c.scoreRing(40), /title="Score 40 of 100"/);
  assert.match(c.scoreRing(null), /None/);
  assert.match(c.dot('absent'), /class="sd absent"[\s\S]*Not found/);
  assert.match(c.resultPill('cited', 2), /Cited, #2/);
  assert.match(c.resultPill('none'), /No answer/);
});

test('propLabel drops the property format', () => {
  const c = load([]).Proto.c;
  assert.equal(c.propLabel('sc-domain:example.com'), 'example.com');
  assert.equal(c.propLabel('https://www.example.com/'), 'www.example.com (URL prefix)');
});

test('groupTable marks bands, labels and sort', () => {
  const c = load([]).Proto.c;
  const cols = [{ key: 'q', label: 'Query' }, { key: 'clicks', label: 'Clicks', num: true, sortKey: 'clicks' }, { key: 'pos', label: 'Position', num: true, sortKey: 'position' }, { key: 'run', label: 'Run', srOnly: true }];
  const row = (id: string) => ({ id, cells: { q: `<b>${id}</b>`, clicks: '1', pos: '2.0', run: '' } });
  const html = c.groupTable({ cls: 'demo', cols, groups: [{ id: 'g1', ring: 40, title: 'One', sub: '2 queries', cells: { clicks: '2' }, rows: [row('a'), row('b')] }, { id: 'g2', ring: null, title: 'Two', sub: '2 queries', rows: [row('c'), row('d')] }], sort: { key: 'clicks', dir: -1 } });
  assert.equal((html.match(/<tbody/g) || []).length, 2);
  assert.equal((html.match(/<tr class="grp"/g) || []).length, 2);
  const cells: string[] = html.match(/<td[^>]*>/g) || [];
  assert.ok(cells.length >= 16 && cells.every((td: string) => /data-label="/.test(td)), 'every body cell carries its column label');
  assert.match(html, /<th[^>]*aria-sort="descending"[^>]*><button type="button"[^>]*data-sort="clicks"/);
  assert.match(html, /<th[^>]*aria-sort="none"[^>]*><button type="button"[^>]*data-sort="position"/);
  assert.match(html, /^<div class="tblwrap stick">/);
  assert.match(html, /<span class="sr-only">Run<\/span>/);
});

test('copyBtn escapes the text into data-copy', () => {
  const c = load([]).Proto.c;
  const html = c.copyBtn('Fix "this" <page> & that');
  assert.ok(html.includes('data-copy="Fix &quot;this&quot; &lt;page&gt; &amp; that"'), html);
  assert.match(html, /Copy prompt for Claude/);
});
