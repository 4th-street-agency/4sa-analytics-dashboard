// PageSpeed Insights (Lighthouse lab data), for site health and the AI audit. Works without a key at low volume;
// PAGESPEED_API_KEY raises the quota. Lab data rather than field data, because field data exists only for pages with
// enough real traffic, and lab data exists for any URL.
//   run(env, url, strategy, { timeoutMs })   { ok: true, vitals } or { ok: false, error }, never a zero for a failure
// The call goes through env.fetch, so tests answer for Google. The key is a query parameter and is never logged or
// returned.
import type { Env } from './shared.ts';

export const PAGESPEED = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
/** The API often takes 20 to 30 seconds, and sometimes much longer. */
export const PAGESPEED_TIMEOUT_MS = 90_000;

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
const num = (audits: Record<string, Audit>, id: string): number | null => {
  const v = audits[id]?.numericValue;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const ms = (v: number | null) => (v === null ? null : Math.round(v));

export async function run(env: Env, url: string, strategy: Strategy, { timeoutMs = PAGESPEED_TIMEOUT_MS }: { timeoutMs?: number } = {}): Promise<{ ok: true; vitals: Vitals } | { ok: false; error: string }> {
  const params = new URLSearchParams({ url, strategy, category: 'performance' });
  const key = String(env.PAGESPEED_API_KEY || '').trim();
  if (key) params.set('key', key);
  const f = env.fetch || fetch;
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), Math.max(1000, timeoutMs));
  try {
    const r = await f(`${PAGESPEED}?${params}`, { signal: ac.signal, headers: { accept: 'application/json' } });
    let b: Record<string, unknown> | null = null;
    try { b = await r.json() as Record<string, unknown>; } catch { /* no JSON */ }
    if (!r.ok) {
      const msg = String(((b?.error as Record<string, unknown> | undefined)?.message) || '');
      if (r.status === 429) return { ok: false, error: key ? 'PageSpeed is limiting this key (429). Try again later.' : 'PageSpeed is limiting requests without a key (429). Add PAGESPEED_API_KEY to raise the quota.' };
      if ((r.status === 400 || r.status === 403) && /api key/i.test(msg)) return { ok: false, error: 'PageSpeed refused the key. Check PAGESPEED_API_KEY.' };
      return { ok: false, error: `PageSpeed answered ${r.status}${msg ? ': ' + msg.replace(/\s+/g, ' ').slice(0, 120) : ''}.` };
    }
    const lh = (b?.lighthouseResult || {}) as { categories?: { performance?: { score?: number } }; audits?: Record<string, Audit> };
    const audits = lh.audits || {}, score = lh.categories?.performance?.score;
    if (typeof score !== 'number' && !Object.keys(audits).length) return { ok: false, error: 'PageSpeed sent no result.' };
    return { ok: true, vitals: {
      url, strategy,
      performance: typeof score === 'number' ? Math.round(score * 100) : null,
      lcpMs: ms(num(audits, 'largest-contentful-paint')),
      cls: num(audits, 'cumulative-layout-shift'),
      tbtMs: ms(num(audits, 'total-blocking-time')),
      ttfbMs: ms(num(audits, 'server-response-time'))
    } };
  } catch {
    return { ok: false, error: 'PageSpeed did not answer in time.' };
  } finally { clearTimeout(t); }
}
