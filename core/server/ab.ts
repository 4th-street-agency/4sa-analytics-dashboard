// A/B tests: two routes through the catch-all (router.ts registers ab and ab/active from this file's exports).
//   GET    /admin/api/ab                  signed in. 200 { ok, tests: [Test & { leader }], maxRunning }
//   GET    /admin/api/ab?id=ID            signed in. 200 { ok, test, results } (see results below). Optional &env=preview.
//   POST   /admin/api/ab                  { name, controlPath, variants }  creates a draft. 201 { ok, test }
//   PUT    /admin/api/ab?id=ID            the same body; a draft only (409 otherwise). 200 { ok, test }
//   POST   /admin/api/ab?id=ID&action=start|stop|winner
//          start: a draft or a stopped test; sets started_at, clears stopped_at (a restart opens a new run window).
//          stop: a running test; sets stopped_at. winner: body { key }, a running or stopped test; status won.
//          409 for a second running test on one page or more than MAX_RUNNING running. 200 { ok, test }
//   DELETE /admin/api/ab?id=ID            a draft only. 200 { ok: true }
//   GET    /admin/api/ab/active           public, no session: the running tests for the edge middleware, cached
//          (cache-control public, s-maxage=60, stale-while-revalidate=300). { tests: [{ id, path, variants: [{ key, path, weight }] }] }.
//          No names, labels or results. Before the migration, or with no database set, it answers { tests: [] }, so the
//          site serves its pages as is.
// Writes are signed in, same origin and canEditAbTests. A refused request answers { ok: false, message, field? }.
// Every other route answers 503 before the migration.
//
// Results: visitors per variant are the distinct visitors with a pageview (production unless ?env=, not test, not
// internal) whose a_events.ab names this test and that variant, from started_at to stopped_at (or now). Leads are those
// visitors with a counted lead (leadKinds, removed leads and empty mailto shares left out) carrying the same assignment.
// The stats are in ab-stats.ts. Every statement is one parameterized query.
import { randomBytes } from 'node:crypto';
import { simulate, verdict, type Lift, type Verdict } from './ab-stats.ts';
import { leadKinds, localDate, timezone, addDays } from './data.ts';
import { canEditAbTests } from './permissions.ts';
import { ConfigError, db, guard, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';

export const MAX_RUNNING = 5;
export const NAME_MAX = 80;
export const LABEL_MAX = 40;
export const PATH_MAX = 300;
const BODY_MAX = 8192;
const ID = /^[a-z0-9]{6,16}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const KEYS = ['a', 'b', 'c'];
const DAY_MS = 86_400_000;
const MIGRATE = 'A/B tests need the database migration. Run it (INSTALL.md step 3), then reload.';
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && ['42P01', '42703'].includes(String((err as { code?: string }).code));
const UNIQUE = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '23505';
export const ACTIVE_CACHE = 'public, s-maxage=60, stale-while-revalidate=300';

export interface Variant { key: string; label: string; path: string; weight: number }
export interface TestInput { name: string; controlPath: string; variants: Variant[] }
type Checked = { ok: true; value: TestInput } | { ok: false; message: string; field: string };
const refuse = (message: string, field: string): Checked => ({ ok: false, message, field });

/** A page path as the tracker records it, or a plain reason it cannot be tested. */
function checkPath(raw: unknown, what: string): { ok: true; path: string } | { ok: false; message: string } {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return { ok: false, message: `Enter ${what}, for example /pricing.` };
  if (!s.startsWith('/') || s.startsWith('//')) return { ok: false, message: `${cap(what)} starts with a single /, for example /pricing.` };
  if (s.length > PATH_MAX) return { ok: false, message: `Keep ${what} to ${PATH_MAX} characters or fewer.` };
  if (/[\s?#]/.test(s) || CONTROL.test(s)) return { ok: false, message: `Use the path only for ${what}, with no spaces, ? or #.` };
  const path = s.length > 1 ? s.replace(/\/+$/, '') || '/' : s;
  if (/^\/(admin|api)(\/|$)/i.test(path)) return { ok: false, message: `${cap(what)} cannot be a dashboard or API address.` };
  if (path.startsWith('/_')) return { ok: false, message: `${cap(what)} cannot start with /_, those are the site's own files.` };
  if (path.slice(path.lastIndexOf('/') + 1).includes('.')) return { ok: false, message: `${cap(what)} must be a page, not a file.` };
  return { ok: true, path };
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Checks a create or edit body and returns the cleaned test, or the first problem in plain words. */
export function checkTest(raw: unknown): Checked {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refuse('Send the test as a JSON object.', 'name');
  const o = raw as Record<string, unknown>;
  if (typeof o.name !== 'string' || !o.name.trim()) return refuse('Give the test a name.', 'name');
  const name = o.name.trim().replace(/\s+/g, ' ');
  if (name.length > NAME_MAX) return refuse(`Keep the name to ${NAME_MAX} characters or fewer.`, 'name');
  if (CONTROL.test(name)) return refuse('The name has a character that cannot be shown.', 'name');

  const cp = checkPath(o.controlPath, 'the page to test');
  if (!cp.ok) return refuse(cp.message, 'controlPath');
  const controlPath = cp.path;

  if (!Array.isArray(o.variants) || o.variants.length < 2 || o.variants.length > 3) {
    return refuse('A test has 2 or 3 versions: the original page and one or two others.', 'variants');
  }
  const list = o.variants as unknown[];
  const variants: Variant[] = [];
  const seen = new Set<string>([controlPath]);
  for (let i = 0; i < list.length; i++) {
    const v = list[i], at = `variants.${i}`, letter = KEYS[i]!.toUpperCase();
    if (!v || typeof v !== 'object' || Array.isArray(v)) return refuse(`Version ${letter} is not readable.`, at);
    const x = v as Record<string, unknown>;
    let label = i === 0 ? 'Original' : `Variant ${letter}`;
    if (x.label !== undefined && x.label !== null && x.label !== '') {
      if (typeof x.label !== 'string') return refuse(`Version ${letter}: the label must be text.`, `${at}.label`);
      const l = x.label.trim().replace(/\s+/g, ' ');
      if (l.length > LABEL_MAX) return refuse(`Version ${letter}: keep the label to ${LABEL_MAX} characters or fewer.`, `${at}.label`);
      if (CONTROL.test(l)) return refuse(`Version ${letter}: the label has a character that cannot be shown.`, `${at}.label`);
      if (l) label = l;
    }
    let path = controlPath;
    if (i === 0) {
      if (x.path !== undefined && x.path !== null && x.path !== '') {
        const p = checkPath(x.path, 'the original page');
        if (!p.ok || p.path !== controlPath) return refuse('The first version is the original page, so its path is the page being tested.', `${at}.path`);
      }
    } else {
      const p = checkPath(x.path, `the page for version ${letter}`);
      if (!p.ok) return refuse(p.message, `${at}.path`);
      if (seen.has(p.path)) return refuse(`Version ${letter} needs its own page, different from the others.`, `${at}.path`);
      path = p.path;
    }
    seen.add(path);
    variants.push({ key: KEYS[i]!, label, path, weight: 0 });
  }

  const given = list.map(v => (v as Record<string, unknown>).weight);
  if (given.every(w => w === undefined || w === null)) {
    const base = Math.floor(100 / variants.length);
    variants.forEach((v, i) => { v.weight = base + (i < 100 - base * variants.length ? 1 : 0); });
  } else {
    for (let i = 0; i < given.length; i++) {
      const w = given[i], letter = KEYS[i]!.toUpperCase();
      if (w === undefined || w === null) return refuse('Give every version a share of visitors, or leave them all blank for an even split.', `variants.${i}.weight`);
      if (typeof w !== 'number' || !Number.isInteger(w) || w < 1 || w > 99) return refuse(`Version ${letter}: the share is a whole percent from 1 to 99.`, `variants.${i}.weight`);
      variants[i]!.weight = w;
    }
    const sum = variants.reduce((s, v) => s + v.weight, 0);
    if (sum !== 100) return refuse(`The shares must add up to 100%. They add up to ${sum}%.`, 'variants');
  }
  return { ok: true, value: { name, controlPath, variants } };
}

// ---------- Rows ----------

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string).toISOString());
const parseJson = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;

export interface Test {
  id: string; name: string; controlPath: string; variants: Variant[]; status: 'draft' | 'running' | 'stopped' | 'won'; goal: 'leads';
  startedAt: string | null; stoppedAt: string | null; winner: string | null; createdBy: string; createdAt: string; updatedAt: string;
}
function shape(r: Row): Test {
  return {
    id: String(r.id), name: String(r.name), controlPath: String(r.control_path), variants: parseJson<Variant[]>(r.variants),
    status: String(r.status) as Test['status'], goal: 'leads', startedAt: iso(r.started_at), stoppedAt: iso(r.stopped_at),
    winner: r.winner === null || r.winner === undefined ? null : String(r.winner), createdBy: String(r.created_by),
    createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!
  };
}
const COLS = 'id, name, control_path, variants, status, goal, started_at, stopped_at, winner, created_by, created_at, updated_at';

// ---------- Results ----------

export interface Results {
  variants: Array<{ key: string; label: string; path: string; visitors: number; leads: number; rate: number; pBest: number; lift: Lift | null }>;
  days: number;
  verdict: Verdict;
  daily: Array<Record<string, unknown>>;
  /** While a test runs: visitors to the original page since the start with and without a version. A site whose
   * middleware.ts does not match the page leaves them all without one; split.ok is false once that is clear. */
  split?: { assigned: number; unassigned: number; ok: boolean };
}

/** Unsplit visitors before the test page warns: at least this many, and at least half of the page's visitors. */
export const UNSPLIT_MIN = 5;

// $1 env, $2 test id, $3 run start, $4 run end, $5 the original path. Distinct visitors with a counted pageview of the
// original page (with or without a trailing slash), split by whether that pageview carried this test's assignment.
// A pageview the tracker marks { consent: 'late' } was served before the visitor consented, so the edge rightly left it
// unsplit: it is not counted either way.
const SPLIT_SQL = `
SELECT (ab ->> $2::text IS NOT NULL) AS assigned, count(DISTINCT visitor)::int AS n
FROM a_events
WHERE env = $1::text AND NOT is_test AND NOT is_internal AND type = 'pageview'
  AND ts >= $3::timestamptz AND ts <= $4::timestamptz
  AND (path = $5::text OR path = $5::text || '/')
  AND (ab ->> 'consent') IS NULL
GROUP BY 1`;

export function splitOk(assigned: number, unassigned: number): boolean {
  return !(unassigned >= UNSPLIT_MIN && unassigned * 2 >= assigned + unassigned);
}

// $1 env, $2 test id, $3 run start, $4 run end, $5 counted lead kinds, $6 time zone. One row per (count, variant, day):
// m 'v' is a visitor's first counted pageview, m 'l' the first counted lead of a counted visitor.
const RESULTS_SQL = `
WITH base AS (
  SELECT id, ts, visitor, type, lead_kind, lead_target, ab ->> $2::text AS k
  FROM a_events
  WHERE env = $1::text AND NOT is_test AND NOT is_internal
    AND ts >= $3::timestamptz AND ts <= $4::timestamptz
    AND ab ->> $2::text IS NOT NULL
),
pv AS (SELECT k, visitor, min(ts) AS first FROM base WHERE type = 'pageview' GROUP BY k, visitor),
ld AS (
  SELECT b.k, b.visitor, min(b.ts) AS first
  FROM base b JOIN pv ON pv.k = b.k AND pv.visitor = b.visitor
  WHERE b.type = 'lead' AND b.lead_kind = ANY($5::text[])
    AND NOT (b.lead_kind = 'email' AND btrim(split_part(coalesce(b.lead_target, ''), '?', 1)) = '')
    AND b.id NOT IN (SELECT event_id FROM a_lead_removals)
  GROUP BY b.k, b.visitor
)
SELECT 'v' AS m, k, to_char(first AT TIME ZONE $6::text, 'YYYY-MM-DD') AS day, count(*)::int AS n FROM pv GROUP BY 1, 2, 3
UNION ALL
SELECT 'l' AS m, k, to_char(first AT TIME ZONE $6::text, 'YYYY-MM-DD') AS day, count(*)::int AS n FROM ld GROUP BY 1, 2, 3`;

async function results(q: Query, t: Test, envName: string, env: Env): Promise<Results> {
  const keys = t.variants.map(v => v.key);
  const totals = new Map(keys.map(k => [k, { visitors: 0, leads: 0 }]));
  let days = 0;
  let split: Results['split'];
  const daily: Array<Record<string, unknown>> = [];
  if (t.startedAt) {
    const tz = timezone(env), now = nowOf(env);
    const start = new Date(t.startedAt), end = t.stoppedAt ? new Date(t.stoppedAt) : now;
    days = Math.max(0, Math.floor((end.getTime() - start.getTime()) / DAY_MS));
    const rows = await q(RESULTS_SQL, [envName, t.id, start.toISOString(), end.toISOString(), leadKinds(env), tz]);
    const perDay = new Map<string, Map<string, { visitors: number; leads: number }>>();
    for (const r of rows) {
      const k = String(r.k);
      if (!totals.has(k)) continue; // a key that is not a variant of this test
      const day = String(r.day), n = Number(r.n) || 0;
      if (!perDay.has(day)) perDay.set(day, new Map());
      const m = perDay.get(day)!;
      if (!m.has(k)) m.set(k, { visitors: 0, leads: 0 });
      if (r.m === 'v') m.get(k)!.visitors += n; else m.get(k)!.leads += n;
    }
    // A daily cumulative series from the start day to the last day, in the site's time zone.
    const first = localDate(start, tz), last = localDate(end, tz);
    const run = new Map(keys.map(k => [k, { visitors: 0, leads: 0 }]));
    for (let d = first, i = 0; d <= last && i < 800; d = addDays(d, 1), i++) {
      const row: Record<string, unknown> = { day: d };
      for (const k of keys) {
        const add = perDay.get(d)?.get(k), c = run.get(k)!;
        if (add) { c.visitors += add.visitors; c.leads += add.leads; }
        row[k] = { visitors: c.visitors, leads: c.leads };
      }
      daily.push(row);
    }
    // Totals over every day, including any recorded outside the listed days.
    for (const m of perDay.values()) for (const [k, v] of m) { const c = totals.get(k)!; c.visitors += v.visitors; c.leads += v.leads; }
    if (t.status === 'running') {
      let assigned = 0, unassigned = 0;
      for (const r of await q(SPLIT_SQL, [envName, t.id, start.toISOString(), end.toISOString(), t.controlPath])) {
        if (r.assigned === true || r.assigned === 't') assigned += Number(r.n) || 0; else unassigned += Number(r.n) || 0;
      }
      split = { assigned, unassigned, ok: splitOk(assigned, unassigned) };
    }
  }
  const arms = keys.map(k => totals.get(k)!);
  const sim = simulate(arms, 0);
  const labels = t.variants.map(v => v.label);
  return {
    variants: t.variants.map((v, i) => {
      const a = arms[i]!;
      return { key: v.key, label: v.label, path: v.path, visitors: a.visitors, leads: a.leads, rate: a.visitors ? Math.round(a.leads / a.visitors * 10000) / 10000 : 0, pBest: sim.pBest[i]!, lift: sim.lift[i] ?? null };
    }),
    days,
    verdict: verdict({ arms, days, labels, keys, pBest: sim.pBest }),
    daily,
    ...(split ? { split } : {})
  };
}

function leaderOf(t: Test, r: Results): { key: string; label: string; pBest: number } | null {
  if (!t.startedAt || !r.variants.some(v => v.visitors > 0)) return null;
  let best = r.variants[0]!;
  for (const v of r.variants) if (v.pBest > best.pBest) best = v;
  return { key: best.key, label: best.label, pBest: best.pBest };
}

// ---------- Requests ----------

async function readBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (!type.startsWith('application/json')) return { ok: false, res: json({ ok: false, message: 'Send the test as application/json.' }, 415) };
  const raw = await request.text();
  if (raw.length > BODY_MAX) return { ok: false, res: json({ ok: false, message: 'That test is too large to save.' }, 413) };
  try { return { ok: true, body: JSON.parse(raw) }; } catch { return { ok: false, res: json({ ok: false, message: 'The test is not valid JSON.', field: 'name' }, 400) }; }
}

/** 10 lowercase base 36 characters. */
export function newId(): string {
  const bytes = randomBytes(10);
  let out = '';
  for (const b of bytes) out += (b % 36).toString(36);
  return out;
}

const notFound = () => json({ ok: false, message: 'That test no longer exists. Reload the page.' }, 404);
const conflict = (message: string) => json({ ok: false, message }, 409);
const one = async (q: Query, id: string) => (await q(`SELECT ${COLS} FROM a_ab_tests WHERE id = $1::text`, [id]))[0];

export async function startTest(q: Query, id: string, now: Date): Promise<Response> {
  let rows: Row[];
  try {
    rows = await q(
      `UPDATE a_ab_tests t SET status = 'running', started_at = $2::timestamptz, stopped_at = NULL, winner = NULL, updated_at = $2::timestamptz
       WHERE t.id = $1::text AND t.status IN ('draft', 'stopped')
         AND (SELECT count(*) FROM a_ab_tests r WHERE r.status = 'running') < $3::int
         AND NOT EXISTS (SELECT 1 FROM a_ab_tests o WHERE o.status = 'running' AND o.control_path = t.control_path AND o.id <> t.id)
       RETURNING ${COLS}`,
      [id, now.toISOString(), MAX_RUNNING]
    );
  } catch (err) {
    if (!UNIQUE(err)) throw err;
    rows = [];
  }
  if (rows[0]) return json({ ok: true, test: shape(rows[0]) });
  const r = await one(q, id);
  if (!r) return notFound();
  const t = shape(r);
  if (t.status === 'running') return conflict('This test is already running.');
  if (t.status === 'won') return conflict('This test has a winner. Make a new test to try another idea.');
  const clash = await q(`SELECT 1 FROM a_ab_tests WHERE status = 'running' AND control_path = $1::text AND id <> $2::text`, [t.controlPath, id]);
  if (clash.length) return conflict(`Another test is already running on ${t.controlPath}. Stop it first, then start this one.`);
  return conflict(`${MAX_RUNNING} tests are running, the most at once. Stop one first.`);
}

export async function stopTest(q: Query, id: string, now: Date): Promise<Response> {
  const rows = await q(
    `UPDATE a_ab_tests SET status = 'stopped', stopped_at = $2::timestamptz, updated_at = $2::timestamptz
     WHERE id = $1::text AND status = 'running' RETURNING ${COLS}`, [id, now.toISOString()]);
  if (rows[0]) return json({ ok: true, test: shape(rows[0]) });
  return (await one(q, id)) ? conflict('Only a running test can be stopped.') : notFound();
}

export async function declareWinner(q: Query, id: string, key: unknown, now: Date): Promise<Response> {
  const r = await one(q, id);
  if (!r) return notFound();
  const t = shape(r);
  if (t.status !== 'running' && t.status !== 'stopped') return conflict('A winner can be declared only for a running or stopped test.');
  if (typeof key !== 'string' || !t.variants.some(v => v.key === key)) return json({ ok: false, message: 'Pick the version that won.', field: 'key' }, 400);
  const rows = await q(
    `UPDATE a_ab_tests SET status = 'won', winner = $2::text, stopped_at = coalesce(stopped_at, $3::timestamptz), updated_at = $3::timestamptz
     WHERE id = $1::text AND status IN ('running', 'stopped') RETURNING ${COLS}`, [id, key, now.toISOString()]);
  return rows[0] ? json({ ok: true, test: shape(rows[0]) }) : conflict('This test changed. Reload the page.');
}

/** Every test, newest first, with the leading version of each started one. */
export async function listTests(q: Query, env: Env, envName = 'production') {
  const rows = await q(`SELECT ${COLS} FROM a_ab_tests ORDER BY created_at DESC, id`, []);
  const tests = [];
  for (const r of rows) {
    const t = shape(r);
    tests.push({ ...t, leader: t.startedAt ? leaderOf(t, await results(q, t, envName, env)) : null });
  }
  return { ok: true as const, tests, maxRunning: MAX_RUNNING };
}

/** One test with its results, or null when there is no such test. */
export async function getTest(q: Query, env: Env, id: string, envName = 'production'): Promise<{ test: Test; results: Results } | null> {
  const r = await one(q, id);
  if (!r) return null;
  const test = shape(r);
  return { test, results: await results(q, test, envName, env) };
}

export async function createTest(q: Query, v: TestInput, by: string, now: Date): Promise<Test> {
  const rows = await q(
    `INSERT INTO a_ab_tests (id, name, control_path, variants, status, goal, created_by, created_at, updated_at)
     VALUES ($1::text, $2::text, $3::text, $4::jsonb, 'draft', 'leads', $5::text, $6::timestamptz, $6::timestamptz) RETURNING ${COLS}`,
    [newId(), v.name, v.controlPath, JSON.stringify(v.variants), by, now.toISOString()]
  );
  return shape(rows[0]!);
}

export async function updateDraft(q: Query, id: string, v: TestInput, now: Date): Promise<Response> {
  const rows = await q(
    `UPDATE a_ab_tests SET name = $2::text, control_path = $3::text, variants = $4::jsonb, updated_at = $5::timestamptz
     WHERE id = $1::text AND status = 'draft' RETURNING ${COLS}`,
    [id, v.name, v.controlPath, JSON.stringify(v.variants), now.toISOString()]
  );
  if (rows[0]) return json({ ok: true, test: shape(rows[0]) });
  return (await one(q, id)) ? conflict('Only a draft can be edited. Make a new test to try a change.') : notFound();
}

export async function deleteDraft(q: Query, id: string): Promise<Response> {
  const rows = await q(`DELETE FROM a_ab_tests WHERE id = $1::text AND status = 'draft' RETURNING id`, [id]);
  if (rows[0]) return json({ ok: true });
  return (await one(q, id)) ? conflict('Only a draft can be deleted. Stop the test instead.') : notFound();
}

/** What the site needs while a test runs: middleware.ts matching only the original page, and noindex variant pages. */
export function siteSetup(t: Pick<Test, 'controlPath' | 'variants'>) {
  const p = t.controlPath, matcher = p === '/' ? ['/'] : [p, p + '/'];
  return {
    middleware: { file: 'middleware.ts at the site root', copyOf: 'analytics/edge/ab-middleware.ts', config: { runtime: 'edge', matcher },
      note: 'List only the paths the site serves for this page. Add it in the deploy that publishes the variant pages, and remove it (or this page from its matcher) in the deploy that ends the test.' },
    variantPages: t.variants.slice(1).map(v => ({ path: v.path, needs: ['returns 200', 'noindex (meta robots or X-Robots-Tag)', `rel=canonical to ${p}`, 'not in the sitemap or menus'] }))
  };
}

async function read(request: Request, env: Env, q: Query): Promise<Response> {
  const url = new URL(request.url);
  const envName = url.searchParams.get('env') || 'production';
  if (!['production', 'preview', 'development'].includes(envName)) return json({ ok: false, message: 'env must be production or preview.' }, 400);
  const id = url.searchParams.get('id');
  if (id !== null) {
    if (!ID.test(id)) return json({ ok: false, message: 'Say which test, as ?id=.' }, 400);
    const got = await getTest(q, env, id, envName);
    return got ? json({ ok: true, ...got }) : notFound();
  }
  return json(await listTests(q, env, envName));
}

async function route(request: Request, env: Env): Promise<Response> {
  const method = request.method;
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return text('Use GET, POST, PUT or DELETE.', 405, { allow: 'GET, POST, PUT, DELETE' });
  if (method !== 'GET' && !sameOrigin(request)) return json({ ok: false, message: 'Change A/B tests from the dashboard page.' }, 403);
  const email = await sessionEmail(request, env);
  if (!email) return signedOut();
  const q = db(env);
  if (method === 'GET') return read(request, env, q);
  if (!canEditAbTests(email)) return json({ ok: false, message: 'You cannot change A/B tests.' }, 403);

  const url = new URL(request.url), now = nowOf(env);
  const id = url.searchParams.get('id');
  if (method === 'POST' && id === null) {
    const body = await readBody(request);
    if (!body.ok) return body.res;
    const checked = checkTest(body.body);
    if (!checked.ok) return json({ ok: false, message: checked.message, field: checked.field }, 400);
    return json({ ok: true, test: await createTest(q, checked.value, email, now) }, 201);
  }
  if (!id || !ID.test(id)) return json({ ok: false, message: 'Say which test, as ?id=.' }, 400);

  if (method === 'DELETE') return deleteDraft(q, id);
  if (method === 'PUT') {
    const body = await readBody(request);
    if (!body.ok) return body.res;
    const checked = checkTest(body.body);
    if (!checked.ok) return json({ ok: false, message: checked.message, field: checked.field }, 400);
    return updateDraft(q, id, checked.value, now);
  }
  const action = url.searchParams.get('action');
  if (action === 'start') return startTest(q, id, now);
  if (action === 'stop') return stopTest(q, id, now);
  if (action === 'winner') {
    const read = await readBody(request);
    if (!read.ok) return read.res;
    return declareWinner(q, id, (read.body as { key?: unknown } | null)?.key, now);
  }
  return json({ ok: false, message: 'That is not an A/B test action. Use start, stop or winner.' }, 400);
}

export async function ab(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try {
      return await route(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return json({ ok: false, message: MIGRATE }, 503);
      throw err;
    }
  });
}

/** Public: the running tests for the edge middleware. Never names, labels or results. */
export async function abActive(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return text('Use GET.', 405, { allow: 'GET, HEAD' });
    const headers = { 'cache-control': ACTIVE_CACHE };
    let rows: Row[];
    try {
      rows = await db(env)(`SELECT id, control_path, variants FROM a_ab_tests WHERE status = 'running' ORDER BY id`, []);
    } catch (err) {
      // Before the migration, or with no database set up yet: no tests, so the site serves its pages as is.
      if (NOT_MIGRATED(err) || err instanceof ConfigError) return json({ tests: [] }, 200, headers);
      throw err;
    }
    const tests = rows.map(r => ({
      id: String(r.id),
      path: String(r.control_path),
      variants: parseJson<Variant[]>(r.variants).map(v => ({ key: v.key, path: v.path, weight: v.weight }))
    }));
    return json({ tests }, 200, headers);
  });
}

export default ab;
