// Provider calls routed through Monid. MONID_API_KEY is the default route for DataForSEO, Firecrawl, embeddings, the
// tone of answers and the PageSpeed fallback; a provider's own key, when it is set, is an optional override and wins
// (keys.ts route()). Monid takes one task per run, with the provider's own field names, and bills the site's wallet.
//   paidRun(env, options)          holds the most the run can cost against the shared Monid cap (spend.ts reserve, one
//                                  statement), runs one Monid run (monid.ts run()), and settles the hold to what it cost
//   look(env, runId, timeoutMs)    one look at a run started earlier with wait: false (a crawl), without recording
//   recordMonid(env, micro, q?)    adds to this month's Monid spend
//   capReached(env)                the plain words for a call the cap refused; they contain "monthly limit", which the
//                                  keyword and competitor pages already read as capped
//   obj, textOf                    small readers for the tolerant output adapters in each provider file
// The cost recorded is Monid's billing.reportedCost when it sends one, else the listed price: in full for an answer, a
// run left going or lost; nothing for a run Monid never started or refused, or a provider error with no reported cost.
// A run not waited for (wait: false, a crawl) is recorded once, when it starts, at its hold: what it will read is not
// known yet, and a later look() at it records nothing, so it is never counted twice and never left at zero.
// Before the rollup migration there is no a_spend table: then the call runs and nothing is recorded, as target prompts do.
import { run, runStatus, type RunRequest, type RunResult } from './monid.ts';
import { capMicro } from './prompts.ts';
import { record, reserve, settle, type Hold } from './spend.ts';
import { db, type Env, type Query } from './shared.ts';

export const monidKey = (env: Env): string => String(env.MONID_API_KEY ?? '').trim();
const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
const usd = (micro: number) => `$${(micro / 1e6).toFixed(2)}`;

export const capReached = (env: Env): string =>
  `The monthly limit of ${usd(capMicro(env))} on Monid spending is reached. Calls start again on the 1st, or raise ANALYTICS_MONID_MONTHLY_CAP.`;

export interface PaidOptions extends RunRequest {
  /** Names the provider in an error, such as "DataForSEO answered with an error (500)." */
  label: string;
  /** The most this run can cost, in micro dollars, checked against the cap before it starts. */
  holdMicro: number;
  /** The listed price, used when Monid reports no cost: a number, or worked out from the run's output. */
  priceMicro: number | ((output: unknown) => number);
  timeoutMs: number;
  /** false: start the run and return at once with its id (kind 'pending' while it runs). The hold is recorded as its
   *  cost now, once; the caller reads the run through look(), which records nothing. */
  wait?: boolean;
  /** The database to keep the ledger in. Defaults to db(env). */
  q?: Query;
}
export type Paid =
  | { ok: true; output: unknown; costMicro: number; runId: string | null }
  | { ok: false; kind: Exclude<RunResult, { ok: true }>['kind'] | 'capped' | 'unset' | 'ledger'; error: string; costMicro: number; runId: string | null; http?: number };

function ledger(env: Env, q?: Query): Query | null {
  try { return q ?? db(env); } catch { return null; }
}

/** Adds one run's cost to this month's Monid spend. A ledger that cannot be written never hides the call's own answer. */
export async function recordMonid(env: Env, micro: number, q?: Query): Promise<void> {
  const l = ledger(env, q);
  if (!l) return;
  try { await record(l, env, 'monid', 1, micro); } catch (err) { if (!missingTable(err)) console.error('analytics: could not record the Monid spend'); }
}

const priceOf = (o: PaidOptions, output: unknown) => Math.max(0, Math.round(typeof o.priceMicro === 'function' ? o.priceMicro(output) : o.priceMicro));

export async function paidRun(env: Env, o: PaidOptions): Promise<Paid> {
  const key = monidKey(env);
  if (!key) return { ok: false, kind: 'unset', error: 'MONID_API_KEY is not set.', costMicro: 0, runId: null };
  const q = ledger(env, o.q);
  if (!q) return { ok: false, kind: 'ledger', error: 'DATABASE_URL is not set, so the Monid spending cap cannot be checked.', costMicro: 0, runId: null };
  // The most this run can cost is held against the cap before it starts, in one statement (spend.ts reserve), so parallel
  // runs can never pass the cap together. The hold is settled to what the run really cost once it is known.
  let hold: Hold | null = null;
  try {
    hold = await reserve(q, env, 'monid', 1, Math.max(0, Math.round(o.holdMicro)));
    if (!hold) return { ok: false, kind: 'capped', error: capReached(env), costMicro: 0, runId: null };
  } catch (err) {
    if (!missingTable(err)) return { ok: false, kind: 'ledger', error: 'The Monid spending cap could not be read.', costMicro: 0, runId: null };
  }
  const settleTo = async (micro: number, units = 1) => {
    if (!hold) return;
    try { await settle(q, hold, units, micro); } catch (err) { if (!missingTable(err)) console.error('analytics: could not record the Monid spend'); }
  };
  // run() answers every failure as a kind; should it throw, the hold stays as the cost, since the run may have started.
  const r = await run(env, key, { provider: o.provider, endpoint: o.endpoint, input: o.input }, Date.now() + Math.max(1000, o.timeoutMs), { label: o.label, wait: o.wait !== false });
  // Never started, or the key or wallet was refused: nothing was charged, so the whole hold is given back.
  if (!r.ok && (r.kind === 'unreached' || r.kind === 'key' || r.kind === 'wallet')) {
    await settleTo(0, 0);
    return { ok: false, kind: r.kind, error: r.error, costMicro: 0, runId: r.runId };
  }
  // Not waited for (a crawl): the hold is recorded as its cost now, once, and look() records nothing later.
  if (o.wait === false) {
    const held = hold ? hold.micro : 0;
    if (r.ok || r.kind === 'pending') return r.ok ? { ok: true, output: r.output, costMicro: held, runId: r.runId } : { ok: false, kind: r.kind, error: r.error, costMicro: held, runId: r.runId, http: r.http };
    const costMicro = r.reportedMicro ?? 0;
    await settleTo(costMicro);
    return { ok: false, kind: r.kind, error: r.error, costMicro, runId: r.runId, http: r.http };
  }
  if (r.ok) {
    const costMicro = r.reportedMicro ?? priceOf(o, r.output);
    if (hold) await settleTo(costMicro); else await recordMonid(env, costMicro, q);
    return { ok: true, output: r.output, costMicro, runId: r.runId };
  }
  const costMicro = r.kind === 'pending' || r.kind === 'lost' ? priceOf(o, null) : r.reportedMicro ?? 0;
  if (hold) await settleTo(costMicro); else await recordMonid(env, costMicro, q);
  return { ok: false, kind: r.kind, error: r.error, costMicro, runId: r.runId, http: r.http };
}

/** One look at a run started with wait: false. Records nothing: the caller records once the run has its result. */
export async function look(env: Env, runId: string, timeoutMs: number, label: string): Promise<RunResult> {
  const key = monidKey(env);
  if (!key) return { ok: false, kind: 'key', error: 'MONID_API_KEY is not set.', reportedMicro: null, runId };
  return runStatus(env, key, runId, timeoutMs, label);
}

// ---------- Readers for the output adapters ----------

export const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

const TEXT_KEYS = ['text', 'reply', 'answer', 'response', 'content', 'output_text', 'markdown', 'message'];
const NEST_KEYS = ['result', 'data', 'output', 'candidates', 'choices', 'parts'];

/** The reply text in a model's answer, whatever it is wrapped in: a string, or the usual names for it, a few levels deep. */
export function textOf(v: unknown, depth = 0): string {
  if (typeof v === 'string') return v;
  if (depth > 8 || !v || typeof v !== 'object') return '';
  if (Array.isArray(v)) return v.map(x => textOf(x, depth + 1)).find(Boolean) || '';
  const o = v as Record<string, unknown>;
  for (const k of TEXT_KEYS) { const t = o[k]; if (typeof t === 'string' && t.trim()) return t; }
  for (const k of [...TEXT_KEYS, ...NEST_KEYS]) { const t = o[k]; if (t && typeof t === 'object') { const s = textOf(t, depth + 1); if (s) return s; } }
  return '';
}
