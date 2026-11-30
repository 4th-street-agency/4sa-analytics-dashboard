import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import gate, { config, createReviewGate, readPass, signPass } from '../edge/review-gate.ts';
import { SECRET } from './helpers.ts';

const SITE = 'https://review.sample.test';
const EMAIL = 'person@sample.test';
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const HOUR = 3600000;
const NOINDEX = 'noindex, nofollow';

function req(path: string, opts: { method?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie !== undefined) headers.cookie = opts.cookie;
  return new Request(SITE + path, { method: opts.method ?? 'GET', headers });
}
const on = (extra: Parameters<typeof createReviewGate>[0] = {}) =>
  createReviewGate({ secret: () => SECRET, enabled: () => true, now: () => NOW, ...extra });
const passed = (r: Response) => r.headers.get('x-middleware-next') === '1';
const signIn = (path: string) => `/admin/?next=${encodeURIComponent(path)}`;
/** Changes one character of the part at index i of a v1 pass to another base64url character. */
function flip(pass: string, i: number, at = 0): string {
  const parts = pass.split('.');
  const s = parts[i]!;
  const c = s[at]!;
  parts[i] = s.slice(0, at) + (c === 'A' ? 'B' : c === '1' ? '2' : c === '9' ? '8' : 'A') + s.slice(at + 1);
  return parts.join('.');
}

test('a pass reads back and a changed one does not', async () => {
  const pass = await signPass(SECRET, EMAIL, NOW + HOUR);
  assert.match(pass, /^v1\.[A-Za-z0-9_-]+\.\d+\.[A-Za-z0-9_-]{43}$/);
  assert.equal(await readPass(SECRET, pass, NOW), EMAIL);
  assert.equal(await readPass(SECRET, flip(pass, 1), NOW), null, 'email part changed');
  assert.equal(await readPass(SECRET, flip(pass, 1, 3), NOW), null, 'email part changed further in');
  assert.equal(await readPass(SECRET, flip(pass, 2, pass.split('.')[2]!.length - 1), NOW), null, 'expiry part changed');
  assert.equal(await readPass(SECRET, flip(pass, 3), NOW), null, 'signature changed');
  assert.equal(await readPass(SECRET, flip(pass, 3, 42), NOW), null, 'last signature character changed');
  assert.equal(await readPass(SECRET, pass, NOW + HOUR), null, 'read at its expiry');
  assert.equal(await readPass(SECRET, pass, NOW + HOUR - 1), EMAIL, 'read just before its expiry');
  assert.equal(await readPass(randomBytes(32).toString('base64'), pass, NOW), null, 'another secret');
  const other = await signPass(SECRET, 'other@sample.test', NOW + 2 * HOUR);
  const [, otherEmail] = other.split('.');
  const [v, , exp, sig] = pass.split('.');
  assert.equal(await readPass(SECRET, [v, otherEmail, exp, sig].join('.'), NOW), null, 'email swapped from another pass');
  const past = await signPass(SECRET, EMAIL, NOW - 1);
  assert.equal(await readPass(SECRET, past, NOW), null, 'expiry in the past');
});

test('readPass refuses bad shapes without throwing', async () => {
  const pass = await signPass(SECRET, EMAIL, NOW + HOUR);
  const [, e, x, s] = pass.split('.');
  const bad = [
    '', 'v1', 'v1...', pass + '.', '.' + pass, 'v2.' + [e, x, s].join('.'), ['v1', e, x].join('.'),
    ['v1', e, x, s, 'extra'].join('.'), ['v1', '', x, s].join('.'), ['v1', e, '', s].join('.'), ['v1', e, x, ''].join('.'),
    ['v1', e, '-1', s].join('.'), ['v1', e, '1e13', s].join('.'), ['v1', e, ' ' + x, s].join('.'), ['v1', e, x + '0', s].join('.'),
    ['v1', e, '0'.repeat(20), s].join('.'), ['v1', e + '=', x, s].join('.'), ['v1', e + '!', x, s].join('.'),
    ['v1', e, x, s + 'A'].join('.'), ['v1', e, x, s!.slice(0, 42)].join('.'), ['v1', e, x, s!.slice(0, 42) + '+'].join('.'),
    'v1.' + 'A'.repeat(5000) + '.' + x + '.' + s, '"' + pass + '"', encodeURIComponent(pass) + '%00'
  ];
  for (const b of bad) assert.equal(await readPass(SECRET, b, NOW), null, JSON.stringify(b.slice(0, 60)));
  assert.equal(await readPass('', pass, NOW), null, 'an empty secret reads nothing');
});

test('signPass keeps a non-ASCII email and refuses what it cannot sign', async () => {
  const pass = await signPass(SECRET, 'zoë@sample.test', NOW + HOUR);
  assert.equal(await readPass(SECRET, pass, NOW), 'zoë@sample.test');
  await assert.rejects(signPass('', EMAIL, NOW + HOUR), 'no secret');
  await assert.rejects(signPass(SECRET, '', NOW + HOUR), 'no email');
  await assert.rejects(signPass(SECRET, EMAIL, -1), 'negative expiry');
  await assert.rejects(signPass(SECRET, EMAIL, 1.5), 'fractional expiry');
  await assert.rejects(signPass(SECRET, EMAIL, Number.NaN), 'NaN expiry');
});

test('the gate sends a signed-out visitor to sign in and remembers the page', async () => {
  const r = await on()(req('/guides/new?x=1'));
  assert.equal(r.status, 307);
  assert.equal(r.headers.get('location'), '/admin/?next=%2Fguides%2Fnew%3Fx%3D1');
  assert.equal(r.headers.get('x-robots-tag'), NOINDEX);
  assert.equal(r.headers.get('x-middleware-next'), null);
  const home = await on()(req('/'));
  assert.equal(home.headers.get('location'), signIn('/'));
  const head = await on()(req('/guides/new', { method: 'HEAD' }));
  assert.equal(head.status, 307, 'HEAD is gated like GET');
  assert.equal(head.headers.get('location'), signIn('/guides/new'));
});

test('the gate lets the sign-in pages and tracker through', async () => {
  const g = on();
  for (const p of ['/admin', '/admin/', '/admin/files/review.js', '/admin/api/me', '/api/admin/me', '/a.js', '/favicon.ico',
    '/admin/?next=%2Fguides%2Fnew', '/a.js?v=2', '/admin/api/review?page=%2Fguides%2Fnew']) {
    const r = await g(req(p));
    assert.ok(passed(r), p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get('x-robots-tag'), NOINDEX, p);
  }
  const post = await g(req('/admin/api/login', { method: 'POST' }));
  assert.ok(passed(post), 'sign-in posts pass');
  for (const p of ['/administrator', '/admin-old', '/a.json', '/a.js/', '/a.jsx', '/favicon.ico.html', '/api/admin', '/api/a/collect',
    '/api/administrator/x', '/xadmin/', '/guides/admin/']) {
    const r = await g(req(p));
    assert.equal(r.status, 307, p);
    assert.equal(r.headers.get('location'), signIn(p), p);
  }
});

test('the gate does not wave through case variants, encoded paths, dot segments or double slashes', async () => {
  const g = on();
  const gated = [
    '/Admin', '/ADMIN/x', '/Admin/files/review.js', '/A.js', '/FAVICON.ICO', '/Api/admin/me',
    '/%61dmin', '/%61dmin/', '/admin%2f..%2fguides', '/admin/..%2fguides', '/admin/%2e%2e%2fguides', '/admin%2Fguides',
    '/admin/..%5cguides', '/admin/files/%2e%2e%2f%2e%2e%2fguides', '/a%2ejs', '/admin/%252e%252e/guides',
    '//admin/x', '/admin//x', '//a.js', '/api/admin//me', '/admin/./../guides', '/admin/../guides', '/admin/%2e%2e/guides',
    '/admin\\..\\guides', '/admin;/../guides'
  ];
  for (const p of gated) {
    const r = await g(req(p));
    assert.equal(r.status, 307, p);
    assert.ok(!passed(r), p);
    assert.equal(r.headers.get('x-robots-tag'), NOINDEX, p);
    const loc = r.headers.get('location')!;
    assert.ok(loc.startsWith('/admin/?next='), `${p} -> ${loc}`);
    const next = decodeURIComponent(loc.slice('/admin/?next='.length));
    assert.ok(next.startsWith('/') && !next.startsWith('//') && !next.includes('\\'), `${p} next ${next}`);
  }
});

test('the gate never remembers a next that resolves to //host', async () => {
  const g = on();
  const tricks = ['/.//evil.sample.test', '/a/..//evil.sample.test', '/%2e//evil.sample.test', '/%2e%2e//evil.sample.test', '/..//evil.sample.test',
    '/a/./..//evil.sample.test', '/./\\evil.sample.test', '/%2E//evil.sample.test?x=1', '/a/b/../..//evil.sample.test/x'];
  // A platform that hands the gate an address as sent, without resolving it first, is covered too: the gate parses it.
  const raw = (path: string) => ({ url: SITE + path, method: 'GET', headers: new Headers() }) as unknown as Request;
  for (const p of tricks) {
    for (const r of [await g(req(p)), await g(raw(p))]) {
      assert.equal(r.status, 307, p);
      const loc = r.headers.get('location')!;
      assert.equal(new URL(loc, SITE).host, 'review.sample.test', `${p} -> ${loc}`);
      const next = new URL(loc, SITE).searchParams.get('next')!;
      // The next, resolved as the sign-in card and the server resolve it, is a path on this site.
      const back = new URL(next, SITE);
      assert.equal(back.host, 'review.sample.test', `${p} next ${next}`);
      assert.ok(next.startsWith('/') && !next.startsWith('//') && !back.pathname.startsWith('//') && !next.includes('\\'), `${p} next ${next}`);
      assert.equal(back.pathname + back.search, next, `${p}: the next is already resolved`);
    }
  }
});

test('the gate lets a pass holder in', async () => {
  const pass = await signPass(SECRET, EMAIL, NOW + 12 * HOUR);
  const g = on();
  const r = await g(req('/guides/new', { cookie: `a_review_pass=${pass}` }));
  assert.ok(passed(r));
  assert.equal(r.headers.get('x-robots-tag'), NOINDEX);
  assert.equal(r.headers.get('location'), null);
  assert.ok(passed(await g(req('/guides/new', { method: 'HEAD', cookie: `a_review_pass=${pass}` }))), 'HEAD with a pass');
  assert.ok(passed(await g(req('/api/a/collect', { method: 'POST', cookie: `a_review_pass=${pass}` }))), 'a POST with a pass');
  const post = await g(req('/guides/new', { method: 'POST' }));
  assert.equal(post.status, 401);
  assert.equal(await post.text(), 'Sign in to review.');
  assert.equal(post.headers.get('x-robots-tag'), NOINDEX);
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    assert.equal((await g(req('/guides/new', { method }))).status, 401, method);
  }
  const expired = await signPass(SECRET, EMAIL, NOW);
  assert.equal((await g(req('/guides/new', { cookie: `a_review_pass=${expired}` }))).status, 307, 'expired pass');
  assert.equal((await g(req('/guides/new', { cookie: `a_review_pass=${flip(pass, 3)}` }))).status, 307, 'tampered pass');
});

test('the gate reads the pass from a cookie header with several cookies, and a bad duplicate does not hide a good one', async () => {
  const pass = await signPass(SECRET, EMAIL, NOW + HOUR);
  const g = on();
  const ok = [
    `a_session=abc; a_review=1; a_review_pass=${pass}; _4sa_ab_abc123def0=b`,
    `a_review_pass=${pass};a_review=1`,
    `  a_review_pass = ${pass}  `,
    `a_review_pass=junk; a_review_pass=${pass}`,
    `a_review_pass=${pass}; a_review_pass=junk`
  ];
  for (const cookie of ok) assert.ok(passed(await g(req('/guides/new', { cookie }))), cookie);
  const bad = [
    '', 'a_review_pass=', 'a_review_pass', `x_a_review_pass=${pass}`, `a_review_pass_old=${pass}`, `A_REVIEW_PASS=${pass}`,
    `a_review=1; a_review_pass=${flip(pass, 3)}`, `a_review_pass=${pass}x`, `a_review_pass="${pass}"`,
    `a_review_pass=${'v1.' + 'A'.repeat(20000)}`, `a_review_pass=${pass.replace(/\./g, '%2E')}`,
    'a_review_pass=' + 'junk;a_review_pass='.repeat(200) + 'junk'
  ];
  for (const cookie of bad) assert.equal((await g(req('/guides/new', { cookie }))).status, 307, cookie.slice(0, 60));
});

test('the gate checks only a few duplicate pass cookies, so a flood cannot make it work hard', async () => {
  const pass = await signPass(SECRET, EMAIL, NOW + HOUR);
  const junk = Array.from({ length: 50 }, () => 'a_review_pass=junk').join('; ');
  assert.equal((await on()(req('/guides/new', { cookie: `${junk}; a_review_pass=${pass}` }))).status, 307);
});

test('robots.txt disallows everything', async () => {
  const g = on();
  for (const p of ['/robots.txt', '/robots.txt?x=1']) {
    const r = await g(req(p));
    assert.equal(r.status, 200, p);
    assert.equal(await r.text(), 'User-agent: *\nDisallow: /\n');
    assert.match(r.headers.get('content-type') ?? '', /^text\/plain/);
    assert.equal(r.headers.get('x-robots-tag'), NOINDEX);
    assert.equal(r.headers.get('x-middleware-next'), null, 'answered by the gate, never the site file');
  }
  const head = await g(req('/robots.txt', { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('a review deploy without ANALYTICS_SECRET fails closed: only the sign-in paths pass', async () => {
  const pass = await signPass(SECRET, EMAIL, NOW + HOUR);
  for (const secret of [undefined, '']) {
    const g = createReviewGate({ secret: () => secret, enabled: () => true, now: () => NOW });
    const page = await g(req('/guides/new', { cookie: `a_review_pass=${pass}` }));
    assert.equal(page.status, 307, String(secret));
    assert.equal(page.headers.get('x-robots-tag'), NOINDEX);
    assert.ok(passed(await g(req('/admin/'))), 'the sign-in card still loads');
    assert.equal(await (await g(req('/robots.txt'))).text(), 'User-agent: *\nDisallow: /\n');
  }
});

test('the gate does nothing off the review deploy', async () => {
  const g = createReviewGate({ secret: () => SECRET, enabled: () => false, now: () => NOW });
  for (const [p, method] of [['/guides/new', 'GET'], ['/robots.txt', 'GET'], ['/guides/new', 'POST']] as const) {
    const r = await g(req(p, { method }));
    assert.ok(passed(r), p);
    assert.equal(r.headers.get('x-robots-tag'), null, p);
  }
});

test('the defaults read ANALYTICS_REVIEW_SITE and ANALYTICS_SECRET from the environment', async () => {
  const before = { site: process.env.ANALYTICS_REVIEW_SITE, secret: process.env.ANALYTICS_SECRET };
  try {
    process.env.ANALYTICS_SECRET = SECRET;
    delete process.env.ANALYTICS_REVIEW_SITE;
    assert.ok(passed(await createReviewGate()(req('/guides/new'))), 'unset: off');
    process.env.ANALYTICS_REVIEW_SITE = 'true';
    assert.ok(passed(await createReviewGate()(req('/guides/new'))), 'only 1 turns it on');
    process.env.ANALYTICS_REVIEW_SITE = '1';
    assert.equal((await createReviewGate()(req('/guides/new'))).status, 307, '1: on');
    const pass = await signPass(SECRET, EMAIL, Date.now() + HOUR);
    assert.ok(passed(await createReviewGate()(req('/guides/new', { cookie: `a_review_pass=${pass}` }))), 'reads the secret and the clock');
    assert.equal((await gate(req('/guides/new'))).status, 307, 'the default export reads the environment per request');
    delete process.env.ANALYTICS_SECRET;
    assert.equal((await createReviewGate()(req('/guides/new', { cookie: `a_review_pass=${pass}` }))).status, 307, 'no secret: closed');
  } finally {
    for (const [k, v] of [['ANALYTICS_REVIEW_SITE', before.site], ['ANALYTICS_SECRET', before.secret]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('the gate file has no imports, runs on the edge and matches everything but /_vercel', () => {
  const text = readFileSync(new URL('../edge/review-gate.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /^\s*import[\s{*'"]/m, 'no import line');
  assert.doesNotMatch(text, /\bimport\s*\(/, 'no dynamic import');
  assert.doesNotMatch(text, /\brequire\s*\(/, 'no require');
  assert.doesNotMatch(text, /['"`]node:/, 'no node: module');
  assert.doesNotMatch(text, new RegExp('[\\u2013\\u2014]'), 'no en or em dash');
  assert.equal(config.runtime, 'edge');
  assert.deepEqual(config.matcher, ['/((?!_vercel/).*)']);
  assert.equal(typeof gate, 'function');
});
