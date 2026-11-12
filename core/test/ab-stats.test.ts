import { test } from 'node:test';
import assert from 'node:assert/strict';
import { betaSample, gammaSample, lift, mulberry32, pBest, verdict, MIN_DAYS, MIN_VISITORS, WIN_AT } from '../server/ab-stats.ts';

test('mulberry32 is seeded, in [0, 1), and repeats for the same seed', () => {
  const a = mulberry32(42), b = mulberry32(42), c = mulberry32(43);
  const xs = Array.from({ length: 1000 }, () => a());
  assert.deepEqual(xs.slice(0, 5), Array.from({ length: 5 }, () => b()));
  assert.notEqual(xs[0], c());
  assert.ok(xs.every(x => x >= 0 && x < 1));
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  assert.ok(Math.abs(mean - 0.5) < 0.03, String(mean));
});

test('gamma and beta samples have the right means', () => {
  const r = mulberry32(7), n = 20000;
  for (const k of [0.5, 1, 3, 40]) {
    let s = 0;
    for (let i = 0; i < n; i++) s += gammaSample(k, r);
    assert.ok(Math.abs(s / n - k) < k * 0.05 + 0.02, `gamma(${k}) mean ${s / n}`);
  }
  let s = 0;
  for (let i = 0; i < n; i++) s += betaSample(11, 91, r);
  assert.ok(Math.abs(s / n - 11 / 102) < 0.005, String(s / n));
});

test('equal arms come out near 0.5 each', () => {
  const p = pBest([{ visitors: 500, leads: 40 }, { visitors: 500, leads: 40 }]);
  assert.equal(p.length, 2);
  for (const x of p) assert.ok(Math.abs(x - 0.5) <= 0.02, String(x));
});

test('100/10 vs 100/30: B is almost surely best', () => {
  const p = pBest([{ visitors: 100, leads: 10 }, { visitors: 100, leads: 30 }]);
  assert.ok(p[1]! > 0.99, String(p[1]));
});

test('a fixed seed is deterministic, another seed differs a little', () => {
  const arms = [{ visitors: 120, leads: 9 }, { visitors: 130, leads: 12 }];
  assert.deepEqual(pBest(arms, { seed: 5 }), pBest(arms, { seed: 5 }));
  assert.deepEqual(lift(arms, 0, { seed: 5 }), lift(arms, 0, { seed: 5 }));
  assert.notDeepEqual(pBest(arms, { seed: 5 }), pBest(arms, { seed: 6 }));
});

test('three arms sum to 1', () => {
  const p = pBest([{ visitors: 300, leads: 20 }, { visitors: 310, leads: 25 }, { visitors: 290, leads: 18 }]);
  assert.equal(p.length, 3);
  assert.ok(Math.abs(p.reduce((s, x) => s + x, 0) - 1) < 1e-9);
});

test('no data at all splits evenly', () => {
  const p = pBest([{ visitors: 0, leads: 0 }, { visitors: 0, leads: 0 }]);
  for (const x of p) assert.ok(Math.abs(x - 0.5) <= 0.02, String(x));
});

test('lift: control is null, the interval holds the true ratio for big samples', () => {
  const l = lift([{ visitors: 40000, leads: 2000 }, { visitors: 40000, leads: 2400 }]);
  assert.equal(l[0], null);
  const b = l[1]!;
  assert.ok(b.low < 0.2 && 0.2 < b.high, JSON.stringify(b));
  assert.ok(Math.abs(b.mean - 0.2) < 0.02, JSON.stringify(b));
  assert.ok(b.low < b.mean && b.mean < b.high);
  // Against another control index.
  const l2 = lift([{ visitors: 40000, leads: 2000 }, { visitors: 40000, leads: 2400 }], 1);
  assert.equal(l2[1], null);
  assert.ok(l2[0]!.mean < 0);
});

const big = [{ visitors: 400, leads: 20 }, { visitors: 400, leads: 60 }];

test('verdict: winner when 95% likely best, every arm 100 visitors, 7 days', () => {
  const v = verdict({ arms: big, days: 7, labels: ['Original', 'Variant B'], keys: ['a', 'b'] });
  assert.deepEqual(v, { state: 'winner', winner: 'b', missing: [] });
  assert.equal(WIN_AT, 0.95); assert.equal(MIN_VISITORS, 100); assert.equal(MIN_DAYS, 7);
});

test('verdict: keep running, short of visitors, in plain words', () => {
  const v = verdict({ arms: [{ visitors: 63, leads: 2 }, { visitors: 99, leads: 30 }], days: 9, labels: ['Original', 'Variant B'] });
  assert.equal(v.state, 'keep-running');
  assert.equal(v.winner, undefined);
  assert.deepEqual(v.missing, ['Original needs 37 more visitors', 'Variant B needs 1 more visitor']);
});

test('verdict: keep running, short of days', () => {
  assert.deepEqual(verdict({ arms: big, days: 5, labels: ['A', 'B'] }).missing, ['2 more days']);
  assert.deepEqual(verdict({ arms: big, days: 6, labels: ['A', 'B'] }).missing, ['1 more day']);
  assert.equal(verdict({ arms: big, days: 6, labels: ['A', 'B'] }).state, 'keep-running');
});

test('verdict: keep running, no clear leader', () => {
  const v = verdict({ arms: [{ visitors: 500, leads: 40 }, { visitors: 500, leads: 41 }], days: 30, labels: ['A', 'B'] });
  assert.equal(v.state, 'keep-running');
  assert.deepEqual(v.missing, ['No variant is 95% likely to be best yet']);
});

test('verdict: every reason at once, and a given pBest is used as is', () => {
  const v = verdict({ arms: [{ visitors: 0, leads: 0 }, { visitors: 0, leads: 0 }], days: 0, labels: ['A', 'B'], pBest: [0.5, 0.5] });
  assert.deepEqual(v.missing, ['A needs 100 more visitors', 'B needs 100 more visitors', '7 more days', 'No variant is 95% likely to be best yet']);
  const forced = verdict({ arms: big, days: 10, labels: ['A', 'B'], keys: ['a', 'b'], pBest: [0.96, 0.04] });
  assert.equal(forced.winner, 'a');
});
