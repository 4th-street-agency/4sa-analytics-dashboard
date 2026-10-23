// Saved funnels: create, edit and delete (signed in, and canEditFunnels in permissions.ts).
//   POST   /admin/api/funnels          { name, target, steps }  creates a funnel. 201 { ok: true, funnel }
//   PUT    /admin/api/funnels?id=ID    { name, target, steps }  replaces that funnel's name, target and steps. 200 { ok: true, funnel }
//   DELETE /admin/api/funnels?id=ID                             deletes it. 200 { ok: true }
// A refused request answers { ok: false, message, field? }, where field names the input at fault
// (name, target, steps, or steps.N.value / steps.N.tgt with N counted from 0).
// The funnels themselves come back with /admin/api/data (traffic.funnels), so there is no GET here.
//
// A body is JSON, at most 8 KB: { name: 1 to 80 characters, target: above 0 and at most 100 (percent, one decimal),
// steps: 2 to 6 of { kind: "page", value: "*" (first step only) or a path such as "/contact", match: "is" or "starts" }
// or { kind: "event", value: one of FUNNEL_EVENTS }, each step after the first with an optional tgt (whole percent 1 to 100) }.
// Every statement is one parameterized query.
import { randomBytes } from 'node:crypto';
import { FUNNEL_EVENTS, type FunnelStep } from './data.ts';
import { canEditFunnels } from './permissions.ts';
import { db, guard, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';

export const MAX_FUNNELS = 12;
export const NAME_MAX = 80;
export const PATH_MAX = 300;
const BODY_MAX = 8192;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface FunnelInput { name: string; target: number; steps: FunnelStep[] }
type Checked = { ok: true; value: FunnelInput } | { ok: false; message: string; field: string };

const refuse = (message: string, field: string): Checked => ({ ok: false, message, field });

/** Checks a create or edit body and returns the cleaned funnel, or the first problem in plain words. */
export function checkFunnel(raw: unknown): Checked {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refuse('Send the funnel as a JSON object.', 'name');
  const o = raw as Record<string, unknown>;

  if (typeof o.name !== 'string' || !o.name.trim()) return refuse('Give the funnel a name.', 'name');
  const name = o.name.trim().replace(/\s+/g, ' ');
  if (name.length > NAME_MAX) return refuse(`Keep the name to ${NAME_MAX} characters or fewer.`, 'name');
  if (CONTROL.test(name)) return refuse('The name has a character that cannot be shown.', 'name');

  if (typeof o.target !== 'number' || !Number.isFinite(o.target)) return refuse('Set an overall target, as a percent.', 'target');
  const target = Math.round(o.target * 10) / 10;
  if (!(target > 0 && target <= 100)) return refuse('The overall target must be above 0% and at most 100%.', 'target');

  if (!Array.isArray(o.steps)) return refuse('A funnel needs 2 to 6 steps.', 'steps');
  if (o.steps.length < 2 || o.steps.length > 6) return refuse(`A funnel needs 2 to 6 steps. This one has ${o.steps.length}.`, 'steps');
  const steps: FunnelStep[] = [];
  for (let i = 0; i < o.steps.length; i++) {
    const s = o.steps[i] as Record<string, unknown> | null, n = i + 1, at = `steps.${i}`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return refuse(`Step ${n} is not a page or a lead event.`, `${at}.value`);
    let step: FunnelStep;
    if (s.kind === 'page') {
      const value = typeof s.value === 'string' ? s.value.trim() : '';
      if (value === '*') {
        if (i > 0) return refuse(`Step ${n}: "Any page" can only be the first step.`, `${at}.value`);
        step = { kind: 'page', value: '*', match: 'is' };
      } else {
        if (!value) return refuse(`Step ${n}: enter a page path, for example /contact.`, `${at}.value`);
        if (!value.startsWith('/')) return refuse(`Step ${n}: a page path starts with /, for example /contact.`, `${at}.value`);
        if (value.length > PATH_MAX) return refuse(`Step ${n}: keep the path to ${PATH_MAX} characters or fewer.`, `${at}.value`);
        if (/[\s?#]/.test(value) || CONTROL.test(value)) return refuse(`Step ${n}: use the path only, with no spaces, ? or #.`, `${at}.value`);
        if (s.match !== undefined && s.match !== 'is' && s.match !== 'starts') return refuse(`Step ${n}: match must be "is" or "starts".`, `${at}.match`);
        step = { kind: 'page', value, match: s.match === 'starts' ? 'starts' : 'is' };
      }
    } else if (s.kind === 'event') {
      if (typeof s.value !== 'string' || !FUNNEL_EVENTS.includes(s.value)) return refuse(`Step ${n}: pick one of the lead events.`, `${at}.value`);
      step = { kind: 'event', value: s.value };
    } else {
      return refuse(`Step ${n} is not a page or a lead event.`, `${at}.kind`);
    }
    if (i > 0 && s.tgt !== undefined && s.tgt !== null) {
      if (typeof s.tgt !== 'number' || !Number.isInteger(s.tgt) || s.tgt < 1 || s.tgt > 100) {
        return refuse(`Step ${n}: the step target is a whole percent from 1 to 100, or blank for the suggested one.`, `${at}.tgt`);
      }
      step.tgt = s.tgt;
    }
    const prev = steps[i - 1];
    if (prev && prev.kind === step.kind && prev.value === step.value && (prev.match || 'is') === (step.match || 'is')) {
      return refuse(`Step ${n} is the same as step ${i}. Change it or remove it.`, `${at}.value`);
    }
    steps.push(step);
  }
  return { ok: true, value: { name, target, steps } };
}

/** The saved funnel as the API returns it. */
function shape(r: Row) {
  return { id: String(r.id), name: String(r.name), target: Number(r.target), pinned: !!r.pinned, stepDefs: (typeof r.steps === 'string' ? JSON.parse(r.steps) : r.steps) as FunnelStep[] };
}

async function readBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (!type.startsWith('application/json')) return { ok: false, res: json({ ok: false, message: 'Send the funnel as application/json.' }, 415) };
  const raw = await request.text();
  if (raw.length > BODY_MAX) return { ok: false, res: json({ ok: false, message: 'That funnel is too large to save.' }, 413) };
  try { return { ok: true, body: JSON.parse(raw) }; } catch { return { ok: false, res: json({ ok: false, message: 'The funnel is not valid JSON.', field: 'name' }, 400) }; }
}

// Ids sort by creation time ("f" + time in base 36 + random), so funnels list oldest first without a new column.
const newId = (now: Date) => `f${now.getTime().toString(36)}${randomBytes(4).toString('hex')}`;

const nameTaken = () => json({ ok: false, message: 'A funnel with that name already exists. Pick another name.', field: 'name' }, 409);
const notFound = () => json({ ok: false, message: 'That funnel no longer exists. Reload the page.' }, 404);

async function create(q: Query, f: FunnelInput, now: Date): Promise<Response> {
  const rows = await q(
    `INSERT INTO a_funnels (id, name, steps, target, pinned)
     SELECT $1::text, $2::text, $3::jsonb, $4::numeric, NOT EXISTS (SELECT 1 FROM a_funnels WHERE pinned)
     WHERE NOT EXISTS (SELECT 1 FROM a_funnels WHERE lower(name) = lower($2::text))
       AND (SELECT count(*) FROM a_funnels) < $5::int
     RETURNING id, name, steps, target, pinned`,
    [newId(now), f.name, JSON.stringify(f.steps), f.target, MAX_FUNNELS]
  );
  if (rows[0]) return json({ ok: true, funnel: shape(rows[0]) }, 201);
  const count = Number((await q(`SELECT count(*)::int AS n FROM a_funnels`, []))[0]?.n ?? 0);
  if (count >= MAX_FUNNELS) return json({ ok: false, message: `This site already has ${MAX_FUNNELS} funnels, the most it can keep. Delete one first.` }, 409);
  return nameTaken();
}

async function update(q: Query, id: string, f: FunnelInput): Promise<Response> {
  const rows = await q(
    `UPDATE a_funnels SET name = $2::text, steps = $3::jsonb, target = $4::numeric
     WHERE id = $1::text AND NOT EXISTS (SELECT 1 FROM a_funnels o WHERE o.id <> $1::text AND lower(o.name) = lower($2::text))
     RETURNING id, name, steps, target, pinned`,
    [id, f.name, JSON.stringify(f.steps), f.target]
  );
  if (rows[0]) return json({ ok: true, funnel: shape(rows[0]) });
  const exists = (await q(`SELECT 1 FROM a_funnels WHERE id = $1::text`, [id])).length > 0;
  return exists ? nameTaken() : notFound();
}

async function remove(q: Query, id: string): Promise<Response> {
  const rows = await q(`DELETE FROM a_funnels WHERE id = $1::text RETURNING pinned`, [id]);
  if (!rows[0]) return notFound();
  // When the pinned funnel goes, the oldest one left takes its place on the Target cards.
  if (rows[0].pinned) {
    await q(`UPDATE a_funnels SET pinned = true WHERE id = (SELECT id FROM a_funnels ORDER BY id LIMIT 1) AND NOT EXISTS (SELECT 1 FROM a_funnels WHERE pinned)`, []);
  }
  return json({ ok: true });
}

export async function funnels(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    const method = request.method;
    if (method !== 'POST' && method !== 'PUT' && method !== 'DELETE') return text('Use POST, PUT or DELETE.', 405, { allow: 'POST, PUT, DELETE' });
    if (!sameOrigin(request)) return json({ ok: false, message: 'Change funnels from the dashboard page.' }, 403);
    const email = await sessionEmail(request, env);
    if (!email) return signedOut();
    if (!canEditFunnels(email)) return json({ ok: false, message: 'Only the 4th Street team can change funnels.' }, 403);
    const q = db(env);

    let id = '';
    if (method !== 'POST') {
      id = new URL(request.url).searchParams.get('id') || '';
      if (!ID.test(id)) return json({ ok: false, message: 'Say which funnel, as ?id=.' }, 400);
      if (method === 'DELETE') return remove(q, id);
    }
    const read = await readBody(request);
    if (!read.ok) return read.res;
    const checked = checkFunnel(read.body);
    if (!checked.ok) return json({ ok: false, message: checked.message, field: checked.field }, 400);
    return method === 'POST' ? create(q, checked.value, nowOf(env)) : update(q, id, checked.value);
  });
}

export default funnels;
