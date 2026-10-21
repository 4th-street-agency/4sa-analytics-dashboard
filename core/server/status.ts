// GET /admin/api/status (signed in only): connections and the last event time. Optional &env=preview.
// connections rows follow the prototype's settings.connections form: [name, state, detail, env name].
// Nothing here calls an outside service, and no setting value is ever returned, only its name.
import { db, guard, isProduction, json, nowOf, sessionEmail, signedOut, text, type Env } from './shared.ts';

export function ago(then: Date, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
  return `${Math.round(h / 24)} days ago`;
}

export async function status(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    const envParam = new URL(request.url).searchParams.get('env') || 'production';
    if (!['production', 'preview', 'development'].includes(envParam)) return json({ error: 'env must be production or preview.' }, 400);
    const q = db(env), now = nowOf(env);
    const [rows, size] = await Promise.all([
      q(`SELECT max(ts) FILTER (WHERE NOT is_test) AS last, max(ts) FILTER (WHERE is_test) AS last_test FROM a_events WHERE env = $1::text`, [envParam]),
      q(`SELECT pg_database_size(current_database())::float8 AS bytes`, []).catch(() => [])
    ]);
    const last = rows[0]?.last ? new Date(rows[0].last as string) : null;
    const lastTest = rows[0]?.last_test ? new Date(rows[0].last_test as string) : null;
    const mail = !!(env.RESEND_API_KEY && env.ADMIN_EMAIL_FROM);
    const bytes = Number(size[0]?.bytes || 0);
    const connections = [
      ['Tracking', last ? 'Connected' : 'Waiting', last ? `Last event ${ago(last, now)}` : lastTest ? `Only test events so far. Last test ${ago(lastTest, now)}` : 'No events recorded yet', 'ANALYTICS_SECRET'],
      ['Database (Neon)', 'Connected', bytes ? `${Math.max(1, Math.round(bytes / 1048576))} MB used` : 'Reachable', 'DATABASE_URL'],
      ['Resend (email)', mail ? 'Connected' : 'Off',
        mail ? 'Sign-in links are sent by email' : isProduction(env) ? 'Sign-in is off until RESEND_API_KEY and ADMIN_EMAIL_FROM are set' : 'Sign-in links are written to the server log here',
        'RESEND_API_KEY']
    ];
    return json({
      env: envParam,
      lastEventAt: last ? last.toISOString() : null,
      lastTestEventAt: lastTest ? lastTest.toISOString() : null,
      connections
    });
  });
}

export default status;
