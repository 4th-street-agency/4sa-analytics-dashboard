import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// @ts-ignore: plain JS module without types
import * as migrateMod from '../db/migrate.mjs';
import { collect } from '../server/collect.ts';
import { connectionString, guard, redact } from '../server/shared.ts';
import { beacon, id, makeEnv } from './helpers.ts';

// A made-up password: these tests prove it never reaches output.
const PW = 'Sup3rSecretPw9';
const URL_OK = `postgresql://owner:${PW}@db.example.invalid/neondb?sslmode=require`;
const MIGRATE = fileURLToPath(new URL('../db/migrate.mjs', import.meta.url));

const CASES: Array<[string, string | null]> = [
  [URL_OK, URL_OK],
  [`postgres://owner:${PW}@db.example.invalid/neondb`, `postgres://owner:${PW}@db.example.invalid/neondb`],
  [`=${URL_OK}`, URL_OK],
  [`DATABASE_URL=${URL_OK}`, URL_OK],
  [`"${URL_OK}"`, URL_OK],
  [`  '${URL_OK}'  `, URL_OK],
  ['[SENSITIVE]', null],
  ['', null],
  [`postgres//owner:${PW}@db.example.invalid/neondb`, null],
  [`https://owner:${PW}@db.example.invalid/neondb`, null]
];

test('connectionString strips stray prefixes and quotes, and accepts only postgres URLs (server and migrate agree)', () => {
  for (const [raw, want] of CASES) {
    assert.equal(connectionString(raw), want, `server: ${JSON.stringify(raw)}`);
    assert.equal(migrateMod.connectionString(raw), want, `migrate: ${JSON.stringify(raw)}`);
  }
});

test('redact removes connection strings, the raw value and the password, plain or URL-encoded', () => {
  const raw = `=postgresql://owner:p%40ss${PW}@db.example.invalid/neondb`;
  const msg = `bad value (connection string: ${raw}) and the password alone: p@ss${PW} and p%40ss${PW}`;
  for (const fn of [redact, migrateMod.redact]) {
    const out = fn(msg, raw);
    assert.ok(!out.includes(PW), out);
    assert.ok(!out.includes('owner:'), out);
  }
});

test('migrate.mjs never prints the value, whatever DATABASE_URL holds', () => {
  for (const value of [`=${URL_OK}`, `postgres//owner:${PW}@db.example.invalid/neondb`, '[SENSITIVE]']) {
    const r = spawnSync(process.execPath, [MIGRATE], { env: { PATH: process.env.PATH, DATABASE_URL: value }, encoding: 'utf8', timeout: 30_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 1, out);
    assert.ok(!out.includes(PW), `password printed for ${value[0]}...: ${out}`);
    assert.ok(!out.includes('db.example.invalid'), `connection string printed: ${out}`);
  }
  const sensitive = spawnSync(process.execPath, [MIGRATE], { env: { PATH: process.env.PATH, DATABASE_URL: '[SENSITIVE]' }, encoding: 'utf8' });
  assert.match(sensitive.stderr, /Sensitive/);
  assert.match(sensitive.stderr, /Owner/);
});

test('a handler with a malformed DATABASE_URL answers a plain 500 that names the setting, never its value', async () => {
  const env = makeEnv(async () => [], { db: undefined, DATABASE_URL: `postgres//owner:${PW}@db.example.invalid/neondb` });
  const res = await collect(beacon({ type: 'pageview', visitor: id(1, 'v'), session: id(1, 's'), path: '/', title: 'Home' }), env);
  const body = await res.text();
  assert.equal(res.status, 500);
  assert.match(body, /DATABASE_URL/);
  assert.ok(!body.includes(PW), body);
});

test('guard redacts a connection string from an unexpected error before logging it', async () => {
  const logged: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.join(' ')); };
  try {
    const res = await guard(async () => { throw new Error(`driver said (connection string: ${URL_OK})`); });
    assert.equal(res.status, 500);
    assert.ok(!(await res.text()).includes(PW));
  } finally {
    console.error = orig;
  }
  assert.equal(logged.length, 1);
  assert.ok(!logged[0]!.includes(PW), logged[0]);
});
