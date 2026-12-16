// GET /admin/api/status (signed in only): connections and the last event time. Optional &env=preview.
//   { env, tracking: { ok, lastEventAt, lastTestEventAt }, database: { ok, detail }, email: { ok, detail? }, timezone: { ok, zone, detail },
//     internal: { ok, rules, invalid, visitors28, detail }, monid: { ok, configured, balance, spentMonth, cap, detail },
//     modules: [{ key, name, ok, configured, set, settings, uses, detail }],
//     site: { ok, domain, domainFrom, brands, country } | null, cron: { ok, set, lastRunAt, entries } }
// This is the shape core/admin/files/admin-data.js reads. modules is one row per optional module (keys.ts); monid stays
// on its own for the Target prompts page. monid.spentMonth is the shared Monid ledger (spend.ts), the spend the cap is
// counted against, so every Monid feature is in it; before the rollup migration it is the prompt checks alone.
// site is Your site, the domain, brand names and country every other connection looks for (prompts.ts readSettings):
// ok is false while it is still the address the dashboard was opened on, or a preview (siteNotSet). null before the
// 0.8.0 migration. cron says whether CRON_SECRET is set and when the scheduled jobs last ran (a_jobs, null before the
// migration). Both were added in 0.9.0; older pages ignore them. cron.entries is not null when old form entries are not being
// deleted: { lastOk }, the same value as leads.entryCleanup in /admin/api/data (lead-entries.ts). The one outside call is Monid's wallet balance, made
// only when MONID_API_KEY is set and given 3 seconds. No setting value is ever returned.
import { timezoneStatus } from './data.ts';
import { internalStatus } from './internal.ts';
import { moduleStatus } from './keys.ts';
import { entryCleanup, notMigrated } from './lead-entries.ts';
import { balance } from './monid.ts';
import { capMicro, configured, monidSpent, readSettings, siteNotSet } from './prompts.ts';
import { db, guard, isProduction, json, nowOf, sessionEmail, signedOut, text, type Env } from './shared.ts';

export async function status(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    const envParam = new URL(request.url).searchParams.get('env') || 'production';
    if (!['production', 'preview', 'development'].includes(envParam)) return json({ error: 'env must be production or preview.' }, 400);
    const q = db(env);
    const since = new Date(nowOf(env).getTime() - 28 * 86_400_000).toISOString();
    const [rows, size, internal, monid, modules, site, cron] = await Promise.all([
      q(`SELECT max(ts) FILTER (WHERE NOT is_test) AS last, max(ts) FILTER (WHERE is_test) AS last_test FROM a_events WHERE env = $1::text`, [envParam]),
      q(`SELECT pg_database_size(current_database())::float8 AS bytes`, []).catch(() => []),
      q(`SELECT count(DISTINCT visitor)::int AS n FROM a_events WHERE env = $1::text AND NOT is_test AND is_internal AND ts >= $2::timestamptz`, [envParam, since]),
      monidStatus(env, q),
      moduleStatus(env, q),
      siteStatus(q, env, request),
      cronStatus(q, env, envParam)
    ]);
    const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
    const lastEventAt = iso(rows[0]?.last), lastTestEventAt = iso(rows[0]?.last_test);
    const mail = !!(env.RESEND_API_KEY && env.ADMIN_EMAIL_FROM);
    const bytes = Number(size[0]?.bytes || 0);
    return json({
      env: envParam,
      lastEventAt,
      tracking: { ok: !!lastEventAt, lastEventAt, lastTestEventAt },
      // Reaching this line means the database answered.
      database: { ok: true, ...(bytes ? { detail: `Events and sign-ins are stored here. ${Math.max(1, Math.round(bytes / 1048576))} MB used.` } : {}) },
      email: mail ? { ok: true } : {
        ok: false,
        detail: isProduction(env)
          ? 'Not set up. Sign-in is off on the live site until RESEND_API_KEY and ADMIN_EMAIL_FROM are set.'
          : 'Not set up. Sign-in links are only written to the server log until it is.'
      },
      timezone: timezoneStatus(env),
      internal: internalStatus(env, Number(internal[0]?.n || 0)),
      monid,
      modules,
      site,
      cron
    });
  });
}

const usd = (n: number) => `$${n.toFixed(2)}`;
/** The Monid row: optional, so "not set up" is ok: false with configured: false, and the page shows it as Off. */
async function monidStatus(env: Env, q: ReturnType<typeof db>) {
  const cap = capMicro(env) / 1e6;
  if (!configured(env)) return { ok: false, configured: false, balance: null, spentMonth: 0, cap, detail: 'Off. Add MONID_API_KEY, the site\'s own Monid key, to check target prompts in AI answers.' };
  // Before the 0.8.0 migration there is no a_prompt_runs table; the row still answers.
  // The shared Monid ledger, the same total the cap is checked against (every Monid feature counts).
  const [bal, spent] = await Promise.all([balance(env), monidSpent(q, env).then(n => n / 1e6).catch(() => 0)]);
  const capped = spent >= cap;
  const detail = `${usd(spent)} of the ${usd(cap)} monthly cap spent this month.${capped ? ' Checks are paused until the 1st.' : ''}` +
    (bal === null ? ' The wallet balance could not be read.' : ` Wallet balance ${usd(bal)}.${bal < 1 ? ' Add funds at app.monid.ai.' : ''}`);
  return { ok: !capped && bal !== null && bal > 0, configured: true, balance: bal, spentMonth: spent, cap, detail };
}

// Postgres "undefined table": the code runs before the migration that adds the table.
const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

/** Your site: what Search Console, crawls, audits and AI answer checks look for. null before the 0.8.0 migration. */
async function siteStatus(q: ReturnType<typeof db>, env: Env, request: Request) {
  try {
    const s = await readSettings(q, env, request);
    return { ok: siteNotSet(s, 'checked') === null, domain: s.domain, domainFrom: s.domainFrom, brands: s.brands, country: s.country };
  } catch (err) { if (missingTable(err)) return null; throw err; }
}

/** The scheduled jobs (GET /admin/api/cron): whether CRON_SECRET is set, and the last time any job ran. */
async function cronStatus(q: ReturnType<typeof db>, env: Env, of: string) {
  const set = !!String(env.CRON_SECRET || '').trim();
  const last = await q(`SELECT max(last_run_at) AS last FROM a_jobs`, []).then(r => r[0]?.last ?? null, err => { if (missingTable(err)) return null; throw err; });
  const entries = await entryCleanup(q, of, nowOf(env)).catch(err => { if (notMigrated(err)) return null; throw err; });
  return { ok: set, set, entries, lastRunAt: last ? new Date(last as string).toISOString() : null };
}

export default status;
