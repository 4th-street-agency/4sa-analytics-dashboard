// A/B test statistics: pure functions, no I/O. The goal is the site's counted leads per visitor.
// Each variant's lead rate gets a Beta(1 + leads, 1 + visitors - leads) posterior (a flat Beta(1,1) prior). A seeded
// Monte Carlo run draws every variant's rate many times:
//   pBest   the share of draws in which a variant had the highest rate (the chance it is the best one)
//   lift    per variant, (pV - pA) / pA against the control, with its mean and the 5th and 95th percentiles (a 90% interval)
//   verdict "winner" when one variant is at least 95% likely best, every variant has 100 visitors and the test ran 7 days;
//           otherwise "keep-running" with what is missing, in plain words. Never a p-value.
// The same seed gives the same answer, so a page reload never flips a result.

export interface Arm { visitors: number; leads: number }
export interface SimOptions { draws?: number; seed?: number }
export interface Lift { mean: number; low: number; high: number }

export const WIN_AT = 0.95;
export const MIN_VISITORS = 100;
export const MIN_DAYS = 7;
const DRAWS = 20000;
const SEED = 1;

/** mulberry32: a small, fast, seeded generator of numbers in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A standard normal draw (Box-Muller). */
function normal(rng: () => number): number {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** A Gamma(shape, 1) draw by Marsaglia and Tsang; a shape below 1 is boosted by one and scaled back. */
export function gammaSample(shape: number, rng: () => number): number {
  if (shape < 1) {
    let u = 0;
    while (u === 0) u = rng();
    return gammaSample(shape + 1, rng) * Math.pow(u, 1 / shape);
  }
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do { x = normal(rng); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (u > 0 && Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

/** A Beta(a, b) draw from two gamma draws. */
export function betaSample(a: number, b: number, rng: () => number): number {
  const x = gammaSample(a, rng), y = gammaSample(b, rng);
  return x / (x + y);
}

const clean = (arms: Arm[]): Arm[] => arms.map(a => {
  const visitors = Math.max(0, Math.floor(Number(a.visitors) || 0));
  return { visitors, leads: Math.min(visitors, Math.max(0, Math.floor(Number(a.leads) || 0))) };
});

/** One seeded run: the chance each arm is best, and each arm's lift against the control (null for the control). */
export function simulate(arms: Arm[], control = 0, opts: SimOptions = {}): { pBest: number[]; lift: Array<Lift | null> } {
  const draws = Math.max(1, Math.floor(opts.draws ?? DRAWS)), rng = mulberry32(opts.seed ?? SEED);
  const list = clean(arms), n = list.length;
  const wins = new Array<number>(n).fill(0);
  const ratios: number[][] = list.map(() => []);
  const p = new Array<number>(n).fill(0);
  for (let d = 0; d < draws; d++) {
    let best = 0;
    for (let i = 0; i < n; i++) {
      const a = list[i]!;
      p[i] = betaSample(1 + a.leads, 1 + a.visitors - a.leads, rng);
      if (p[i]! > p[best]!) best = i;
    }
    wins[best]!++;
    const pa = p[control];
    if (pa !== undefined && pa > 0) for (let i = 0; i < n; i++) if (i !== control) ratios[i]!.push((p[i]! - pa) / pa);
  }
  const pick = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]!;
  const lift = ratios.map((r, i): Lift | null => {
    if (i === control || !r.length) return null;
    const sorted = [...r].sort((x, y) => x - y);
    return { mean: r.reduce((s, x) => s + x, 0) / r.length, low: pick(sorted, 0.05), high: pick(sorted, 0.95) };
  });
  return { pBest: wins.map(w => w / draws), lift };
}

/** The chance each arm has the highest lead rate. Sums to 1. */
export function pBest(arms: Arm[], opts: SimOptions = {}): number[] {
  return simulate(arms, 0, opts).pBest;
}

/** Each arm's lift against the control arm: { mean, low, high } (5th and 95th percentiles), null for the control. */
export function lift(arms: Arm[], control = 0, opts: SimOptions = {}): Array<Lift | null> {
  return simulate(arms, control, opts).lift;
}

export interface Verdict { state: 'keep-running' | 'winner'; winner?: string; missing: string[] }

/**
 * Winner or keep running. labels name the arms in the missing list ("Variant B needs 37 more visitors"); keys name the
 * winner (its index as text when not given). pBest is computed when not given.
 */
export function verdict(input: { arms: Arm[]; days: number; labels: string[]; keys?: string[]; pBest?: number[] }): Verdict {
  const arms = clean(input.arms);
  const probs = input.pBest ?? pBest(arms);
  const missing: string[] = [];
  arms.forEach((a, i) => {
    const short = MIN_VISITORS - a.visitors;
    if (short > 0) missing.push(`${input.labels[i] ?? `Variant ${i + 1}`} needs ${short} more visitor${short === 1 ? '' : 's'}`);
  });
  const days = Math.max(0, Math.floor(Number(input.days) || 0));
  if (days < MIN_DAYS) { const d = MIN_DAYS - days; missing.push(`${d} more day${d === 1 ? '' : 's'}`); }
  let lead = -1;
  probs.forEach((x, i) => { if (x >= WIN_AT && (lead < 0 || x > probs[lead]!)) lead = i; });
  if (lead < 0) missing.push(`No variant is ${Math.round(WIN_AT * 100)}% likely to be best yet`);
  if (missing.length) return { state: 'keep-running', missing };
  return { state: 'winner', winner: input.keys?.[lead] ?? String(lead), missing };
}
