// PageSpeed Insights (Lighthouse lab data), for site health and the AI audit. Works without a key at low volume, and
// stays free first: PAGESPEED_API_KEY raises Google's quota. When Google limits the call (429, with or without the key)
// and MONID_API_KEY is set, the same page is measured once through Monid instead (DataForSEO's Lighthouse, listed at
// $0.005 a call), under the shared Monid cap and recorded as Monid spend. Lab data rather than field data, because field
// data exists only for pages with enough real traffic, and lab data exists for any URL.
//   run(env, url, strategy, { timeoutMs })   { ok: true, vitals } or { ok: false, error }, never a zero for a failure
// The calls go through env.fetch, so tests answer for Google and Monid. The key is a query parameter and is never
// logged or returned.
import type { Env } from './shared.ts';
import { monidKey, obj, paidRun } from './via-monid.ts';

export const PAGESPEED = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
/** The API often takes 20 to 30 seconds, and sometimes much longer. */
export const PAGESPEED_TIMEOUT_MS = 90_000;
/** Monid's listed price for one DataForSEO Lighthouse run, in micro dollars. */
export const MONID_LIGHTHOUSE_MICRO = 5_000;

export type Strategy = 'mobile' | 'desktop';
export interface Vitals {
  url: string;
  strategy: Strategy;
  /** Lighthouse's 0 to 1 score, stored 0 to 100. */
  performance: number | null;
  lcpMs: number | null;
  cls: number | null;
  /** Total blocking time: a lab run cannot measure INP, which needs real interaction, and TBT is its lab stand in. */
  tbtMs: number | null;
  ttfbMs: number | null;
}

interface Audit { numericValue?: number }
interface Lighthouse { categories?: { performance?: { score?: number } }; audits?: Record<string, Audit> }
const num = (audits: Record<string, Audit>, id: string): number | null => {
  const v = audits[id]?.numericValue;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const ms = (v: number | null) => (v === null ? null : Math.round(v));

/** The vitals in one Lighthouse report, or null when it has neither a score nor audits. */
function vitalsOf(url: string, strategy: Strategy, lh: Lighthouse): Vitals | null {
  const audits = lh.audits || {}, score = lh.categories?.performance?.score;
  if (typeof score !== 'number' && !Object.keys(audits).length) return null;
  return {
    url, strategy,
    performance: typeof score === 'number' ? Math.round(score * 100) : null,
    lcpMs: ms(num(audits, 'largest-contentful-paint')),
    cls: num(audits, 'cumulative-layout-shift'),
    tbtMs: ms(num(audits, 'total-blocking-time')),
    ttfbMs: ms(num(audits, 'server-response-time'))
  };
}

/**
 * The Lighthouse report in Monid's output for DataForSEO's /onpage/lighthouse. UNVERIFIED until a real paid run: Monid
 * publishes no output schema. The report is taken wherever it sits: the output itself when it has categories or audits
 * (as PSI's lighthouseResult does), else inside lighthouseResult, DataForSEO's tasks[0].result[0], a result array, data,
 * or a bare list, a few levels deep.
 */
export function monidLighthouse(output: unknown): Lighthouse | null {
  let o: unknown = output;
  for (let i = 0; i < 6 && o; i++) {
    if (Array.isArray(o)) { o = o[0]; continue; }
    const x = obj(o);
    if (!x) return null;
    if (obj(x.categories) || obj(x.audits)) return x as Lighthouse;
    o = obj(x.lighthouseResult) ? x.lighthouseResult : Array.isArray(x.tasks) ? x.tasks[0] : Array.isArray(x.result) ? x.result : x.data ?? x.result;
  }
  return null;
}

/** One Lighthouse run through Monid, for a page Google is limiting. */
async function viaMonid(env: Env, url: string, strategy: Strategy, timeoutMs: number, limited: string): Promise<{ ok: true; vitals: Vitals } | { ok: false; error: string }> {
  const r = await paidRun(env, { provider: 'dataforseo', endpoint: '/onpage/lighthouse', label: 'Lighthouse', holdMicro: MONID_LIGHTHOUSE_MICRO, priceMicro: MONID_LIGHTHOUSE_MICRO,
    input: { url, for_mobile: strategy === 'mobile', categories: ['performance'] }, timeoutMs });
  if (!r.ok) return { ok: false, error: `${limited} Monid could not measure it either: ${r.error.replace(/\.$/, '')}.` };
  const lh = monidLighthouse(r.output), vitals = lh ? vitalsOf(url, strategy, lh) : null;
  return vitals ? { ok: true, vitals } : { ok: false, error: `${limited} Monid sent no Lighthouse result.` };
}

export async function run(env: Env, url: string, strategy: Strategy, { timeoutMs = PAGESPEED_TIMEOUT_MS }: { timeoutMs?: number } = {}): Promise<{ ok: true; vitals: Vitals } | { ok: false; error: string }> {
  const params = new URLSearchParams({ url, strategy, category: 'performance' });
  const key = String(env.PAGESPEED_API_KEY || '').trim();
  if (key) params.set('key', key);
  const f = env.fetch || fetch;
  const until = Date.now() + Math.max(1000, timeoutMs);
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), Math.max(1000, timeoutMs));
  let limited = '';
  try {
    const r = await f(`${PAGESPEED}?${params}`, { signal: ac.signal, headers: { accept: 'application/json' } });
    let b: Record<string, unknown> | null = null;
    try { b = await r.json() as Record<string, unknown>; } catch { /* no JSON */ }
    if (!r.ok) {
      const msg = String(((b?.error as Record<string, unknown> | undefined)?.message) || '');
      if (r.status === 429) {
        limited = key ? 'PageSpeed is limiting this key (429). Try again later.' : 'PageSpeed is limiting requests without a key (429). Add PAGESPEED_API_KEY to raise the quota.';
        if (!monidKey(env)) return { ok: false, error: limited };
      } else if ((r.status === 400 || r.status === 403) && /api key/i.test(msg)) return { ok: false, error: 'PageSpeed refused the key. Check PAGESPEED_API_KEY.' };
      else return { ok: false, error: `PageSpeed answered ${r.status}${msg ? ': ' + msg.replace(/\s+/g, ' ').slice(0, 120) : ''}.` };
    } else {
      const vitals = vitalsOf(url, strategy, (b?.lighthouseResult || {}) as Lighthouse);
      return vitals ? { ok: true, vitals } : { ok: false, error: 'PageSpeed sent no result.' };
    }
  } catch {
    return { ok: false, error: 'PageSpeed did not answer in time.' };
  } finally { clearTimeout(t); }
  // Google is limiting the call and Monid is set: measure it there, in the time that is left.
  return viaMonid(env, url, strategy, Math.max(1000, until - Date.now()), limited);
}
