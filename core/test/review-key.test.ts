import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_COOKIE, keyClear, keyCookie, reviewKey } from '../server/review-key.ts';
import { SECRET } from './helpers.ts';
import type { Env } from '../server/shared.ts';

const review = { ANALYTICS_SECRET: SECRET, ANALYTICS_REVIEW_SITE: '1' } as Env;
const prod = { ANALYTICS_SECRET: SECRET } as Env;

test('reviewKey is stable and differs by generation', () => {
  assert.equal(reviewKey(review, 3), reviewKey(review, 3));
  assert.notEqual(reviewKey(review, 3), reviewKey(review, 4));
  assert.match(reviewKey(review, 3), /^[A-Za-z0-9_-]{43}$/);
});

test('keyCookie is empty off the review deploy', () => {
  assert.deepEqual(keyCookie(prod, 1), []);
  assert.deepEqual(keyClear(prod), []);
});

test('the cookie string is exact', () => {
  assert.equal(KEY_COOKIE, 'a_review_key');
  assert.deepEqual(keyCookie(review, 2), [`a_review_key=${reviewKey(review, 2)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200`]);
  assert.match(keyClear(review)[0] ?? '', /^a_review_key=; .*Max-Age=0$/);
});
