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
  assert.match(n, /No visibility score yet/);
  for (const setting of ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'DATAFORSEO_LOGIN', 'FIRECRAWL_API_KEY', 'MONID_API_KEY', 'NOTION_TOKEN']) assert.ok(n.includes(`<code>${setting}</code>`), setting);
  assert.equal((n.match(/pg-cs-area pg-cs-off/g) || []).length, 4, 'Search Console, Keywords, Competitors and Site health are locked; Suggestions and Calendar work without a key');
  // An area that is off leads to its one step on Settings, Connections; the others to their own page.
  for (const go of ['settings/connections?setup=google', 'settings/connections?setup=monid', 'content/suggestions', 'content/calendar']) assert.ok(n.includes(`data-go="${go}"`), go);
  assert.equal((n.match(/data-go="settings\/connections\?setup=monid"/g) || []).length, 3, 'Keywords, Competitors and Site health turn on with Monid');
  const f = build(full());
  assert.deepEqual(bad(f), []);
  assert.equal((f.match(/pg-cs-area pg-cs-off/g) || []).length, 0);
  assert.match(f, /Visibility score <strong>\d+<\/strong>/);
  assert.match(f, /data-chart=/, 'the score history chart');
  assert.match(f, /What makes the score[\s\S]*Search[\s\S]*AI answers[\s\S]*Engagement/);
  assert.match(f, /A page on widget repair costs[\s\S]*A page comparing repair and replacement/, 'the top suggestions, in order');
  assert.match(f, /Improved[\s\S]*Clicks up 24%/);
  assert.match(f, /Measuring/, 'a published page waiting for its measurement');
  assert.match(f, /1,284/);
  assert.match(build(null, 503), /database update/);
  assert.match(build(null), /data-retry/);
});
