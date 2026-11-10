// Spend: what each paid provider has cost this month, kept in a_spend per provider and month, so every feature that
// calls one provider shares one cap. Target prompts and the AI audit call Monid, and so does everything via-monid.ts routes
// through it (DataForSEO, Firecrawl, embeddings, tone and the PageSpeed fallback, when their own keys are not set).
//   monthOf(env)                               YYYY-MM in the site's time zone, so the cap resets on the 1st there
//   spent(q, env, provider)                    { units, micro } so far this month
//   record(q, env, provider, units, micro)     adds to this month's row (one statement, an upsert)
//   canSpend(q, env, provider, units, micro)   true when this much more stays within the provider's cap
// Caps: dataforseo counts calls against ANALYTICS_DATAFORSEO_MONTHLY_CALLS (default 200); monid counts micro dollars
// against ANALYTICS_MONID_MONTHLY_CAP (default $5, read by capMicro in prompts.ts). Any other provider has no cap here.
// Check canSpend before the call and record after it, with what the call really cost.
import { localDate, timezone } from './data.ts';
import { capMicro } from './prompts.ts';
import { nowOf, type Env, type Query } from './shared.ts';

export type Provider = 'dataforseo' | 'monid' | (string & {});

export const monthOf = (env: Env): string => localDate(nowOf(env), timezone(env)).slice(0, 7);

/** The monthly DataForSEO call budget. Anything that is not a whole number from 1 to 100,000 means the default, 200. */
export function dataforseoCap(env: Env): number {
  const n = Number(String(env.ANALYTICS_DATAFORSEO_MONTHLY_CALLS ?? '').trim());
  return Number.isInteger(n) && n > 0 && n <= 100_000 ? n : 200;
}

export async function spent(q: Query, env: Env, provider: Provider): Promise<{ units: number; micro: number }> {
  const r = (await q(`SELECT units, micro FROM a_spend WHERE provider = $1::text AND month = $2::text`, [provider, monthOf(env)]))[0];
  return { units: Number(r?.units ?? 0), micro: Number(r?.micro ?? 0) };
}

export async function record(q: Query, env: Env, provider: Provider, units: number, micro: number): Promise<void> {
  await q(
    `INSERT INTO a_spend (provider, month, units, micro) VALUES ($1::text, $2::text, $3::int, $4::bigint)
     ON CONFLICT (provider, month) DO UPDATE SET units = a_spend.units + EXCLUDED.units, micro = a_spend.micro + EXCLUDED.micro`,
    [provider, monthOf(env), Math.max(0, Math.round(units)), Math.max(0, Math.round(micro))]
  );
}

export async function canSpend(q: Query, env: Env, provider: Provider, units: number, micro: number): Promise<boolean> {
  if (provider !== 'dataforseo' && provider !== 'monid') return true;
  const s = await spent(q, env, provider);
  return provider === 'dataforseo' ? s.units + units <= dataforseoCap(env) : s.micro + micro <= capMicro(env);
}
