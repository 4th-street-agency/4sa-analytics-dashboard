// GET /admin/api/status (signed in only): connections and the last event time. Optional &env=preview.
//   { env, tracking: { ok, lastEventAt, lastTestEventAt }, database: { ok, detail }, email: { ok, detail? }, timezone: { ok, zone, detail } }
// This is the shape core/admin/files/admin-data.js reads. Nothing here calls an outside service,
// and no setting value is ever returned.
import { timezoneStatus } from './data.ts';
import { db, guard, isProduction, json, sessionEmail, signedOut, text, type Env } from './shared.ts';

export async function status(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    const envParam = new URL(request.url).searchParams.get('env') || 'production';
    if (!['production', 'preview', 'development'].includes(envParam)) return json({ error: 'env must be production or preview.' }, 400);
    const q = db(env);
    const [rows, size] = await Promise.all([
      q(`SELECT max(ts) FILTER (WHERE NOT is_test) AS last, max(ts) FILTER (WHERE is_test) AS last_test FROM a_events WHERE env = $1::text`, [envParam]),
      q(`SELECT pg_database_size(current_database())::float8 AS bytes`, []).catch(() => [])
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
      timezone: timezoneStatus(env)
    });
  });
}

export default status;
