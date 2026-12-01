import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GATE_SOURCE, gateVercelJson } from '../server/review-vercel.ts';

const KEYS: [string, string] = ['k-now', 'k-next'];
const parse = (r: ReturnType<typeof gateVercelJson>) => {
  assert.equal(r.ok, true);
  if (!r.ok) throw new Error('unreachable');
  assert.ok(r.text.endsWith('\n'));
  return JSON.parse(r.text) as Record<string, any>;
};

test('no file gives a new file with only the gate', () => {
  const doc = parse(gateVercelJson(null, KEYS));
  assert.deepEqual(Object.keys(doc).sort(), ['headers', 'redirects']);
  assert.equal(doc.redirects.length, 1);
  assert.equal(doc.redirects[0].source, GATE_SOURCE);
  assert.equal(doc.redirects[0].destination, '/admin/?next=/:path');
  assert.equal(doc.redirects[0].permanent, false);
  assert.deepEqual(doc.redirects[0].missing, [
    { type: 'cookie', key: 'a_review_key', value: { eq: 'k-now' } },
    { type: 'cookie', key: 'a_review_key', value: { eq: 'k-next' } },
  ]);
  assert.deepEqual(doc.headers, [{ source: '/(.*)', headers: [{ key: 'x-robots-tag', value: 'noindex, nofollow' }] }]);
});

test('existing redirects keep their order after the gate; header rule is last', () => {
  const input = {
    cleanUrls: true,
    redirects: [{ source: '/a', destination: '/b' }, { source: '/c', destination: '/d', permanent: true }],
    headers: [{ source: '/x', headers: [{ key: 'k', value: 'v' }] }],
  };
  const doc = parse(gateVercelJson(JSON.stringify(input), KEYS));
  assert.equal(doc.redirects.length, 3);
  assert.equal(doc.redirects[0].source, GATE_SOURCE);
  assert.deepEqual(doc.redirects.slice(1), input.redirects);
  assert.deepEqual(doc.headers[0], input.headers[0]);
  assert.equal(doc.headers[doc.headers.length - 1].source, '/(.*)');
  assert.equal(doc.cleanUrls, true);
});

test('every other key is kept unchanged', () => {
  const input = { framework: 'astro', buildCommand: 'npm run build', functions: { 'api/*.ts': { maxDuration: 30 } }, redirects: [] };
  const doc = parse(gateVercelJson(JSON.stringify(input), KEYS));
  const { redirects, headers, ...rest } = doc;
  const { redirects: _r, ...want } = input;
  assert.deepEqual(rest, want);
  assert.equal(redirects.length, 1);
  assert.equal(headers.length, 1);
});

test('a file with routes gets the gate and a continue header route first, and no redirects key', () => {
  const input = { routes: [{ src: '/old', dest: '/new' }], version: 2 };
  const doc = parse(gateVercelJson(JSON.stringify(input), KEYS));
  assert.equal('redirects' in doc, false);
  assert.equal('headers' in doc, false);
  assert.equal(doc.version, 2);
  assert.equal(doc.routes.length, 3);
  assert.equal(doc.routes[0].continue, true);
  assert.equal(doc.routes[0].headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(doc.routes[1].status, 307);
  assert.equal(doc.routes[1].headers.Location, '/admin/?next=/$1');
  assert.equal(doc.routes[1].missing.length, 2);
  assert.deepEqual(doc.routes[1].missing[1], { type: 'cookie', key: 'a_review_key', value: { eq: 'k-next' } });
  assert.deepEqual(doc.routes[2], input.routes[0]);
});

test('invalid JSON and non-objects are refused with a reason', () => {
  const bad = gateVercelJson('{ "redirects": [', KEYS);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.reason, /vercel\.json does not parse/);
  assert.equal(gateVercelJson('[1]', KEYS).ok, false);
  assert.equal(gateVercelJson('"x"', KEYS).ok, false);
  assert.equal(gateVercelJson('{"redirects": 5}', KEYS).ok, false);
});

test('an empty file is treated as no file', () => {
  assert.equal(gateVercelJson('  \n', KEYS).ok, true);
});
