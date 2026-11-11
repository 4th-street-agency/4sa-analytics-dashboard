// Spend: what each paid provider has cost this month, kept in a_spend per provider and month, so every feature that
// calls one provider shares one cap. Target prompts and the AI audit call Monid, and so does everything via-monid.ts routes
// through it (DataForSEO, Firecrawl, embeddings, tone and the PageSpeed fallback, when their own keys are not set).
//   monthOf(env)                               YYYY-MM in the site's time zone, so the cap resets on the 1st there
//   spent(q, env, provider)                    { units, micro } so far this month
//   record(q, env, provider, units, micro)     adds to this month's row (one statement, an upsert)
//   canSpend(q, env, provider, units, micro)   true when this much more stays within the provider's cap (a read only:
//                                              use it to refuse early, never as the guard on a paid call)
//   reserve(q, env, provider, units, micro)    holds this much against the cap in one statement, so parallel calls can
//                                              never pass it together. A Hold, or null when the cap would be passed
//   settle(q, hold, units, micro)              turns a hold into what the call really cost: adds the difference, or
//                                              gives back the part not spent (all of it for a call that never ran)
// Caps: dataforseo counts calls against ANALYTICS_DATAFORSEO_MONTHLY_CALLS (default 200); monid counts micro dollars
// against ANALYTICS_MONID_MONTHLY_CAP (default $5, read by capMicro in prompts.ts). Any other provider has no cap here.
// Reserve the most a call can cost before it starts, then settle with what it really cost.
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

/** What was held: settle() adjusts the same provider and month, even when the month turns while the call runs. */
export interface Hold { provider: Provider; month: string; units: number; micro: number }

const NO_CAP = 9_000_000_000_000_000;
const capsOf = (env: Env, provider: Provider): { units: number; micro: number } =>
  provider === 'dataforseo' ? { units: dataforseoCap(env), micro: NO_CAP } : provider === 'monid' ? { units: 2_000_000_000, micro: capMicro(env) } : { units: 2_000_000_000, micro: NO_CAP };

export async function reserve(q: Query, env: Env, provider: Provider, units: number, micro: number): Promise<Hold | null> {
  const hold: Hold = { provider, month: monthOf(env), units: Math.max(0, Math.round(units)), micro: Math.max(0, Math.round(micro)) };
  const cap = capsOf(env, provider);
  // One statement: the row is locked while the sum is checked, so two callers cannot both see room for one call.
  const rows = await q(
    `INSERT INTO a_spend (provider, month, units, micro)
     SELECT $1::text, $2::text, $3::int, $4::bigint WHERE $3::int <= $5::int AND $4::bigint <= $6::bigint
     ON CONFLICT (provider, month) DO UPDATE SET units = a_spend.units + EXCLUDED.units, micro = a_spend.micro + EXCLUDED.micro
     WHERE a_spend.units + EXCLUDED.units <= $5::int AND a_spend.micro + EXCLUDED.micro <= $6::bigint
     RETURNING micro`,
    [hold.provider, hold.month, hold.units, hold.micro, cap.units, cap.micro]
  );
  return rows.length ? hold : null;
}

export async function settle(q: Query, hold: Hold, units: number, micro: number): Promise<void> {
  const du = Math.max(0, Math.round(units)) - hold.units, dm = Math.max(0, Math.round(micro)) - hold.micro;
  if (!du && !dm) return;
  await q(
    `INSERT INTO a_spend (provider, month, units, micro) VALUES ($1::text, $2::text, GREATEST(0, $3::int), GREATEST(0, $4::bigint))
     ON CONFLICT (provider, month) DO UPDATE SET units = GREATEST(0, a_spend.units + $3::int), micro = GREATEST(0, a_spend.micro + $4::bigint)`,
    [hold.provider, hold.month, du, dm]
  );
}

export async function canSpend(q: Query, env: Env, provider: Provider, units: number, micro: number): Promise<boolean> {
  if (provider !== 'dataforseo' && provider !== 'monid') return true;
  const s = await spent(q, env, provider);
  return provider === 'dataforseo' ? s.units + units <= dataforseoCap(env) : s.micro + micro <= capMicro(env);
}
