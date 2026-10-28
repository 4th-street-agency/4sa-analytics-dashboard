// Removing a lead that is not real (a test, spam, a share click) and restoring it (signed in, canRemoveLeads in permissions.ts).
//   PUT /admin/api/leads?id=ID   { removed: true, note? }   leaves that lead out of every lead figure. 200 { ok: true, removed: true }
//   PUT /admin/api/leads?id=ID   { removed: false }         counts it again. 200 { ok: true, removed: false }
// ID is the lead's id from /admin/api/data (leads.log[].id or leads.removed[].id). Nothing is deleted: the event stays
// in a_events and a row in a_lead_removals records who removed it and when. A refused request answers { ok: false, message }.
import { canRemoveLeads } from './permissions.ts';
import { db, guard, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env } from './shared.ts';

const ID = /^[1-9]\d{0,17}$/;
const BODY_MAX = 2048;
export const NOTE_MAX = 200;
const CONTROL = /[\u0000-\u001f\u007f]/;

export async function leads(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'PUT') return text('Use PUT.', 405, { allow: 'PUT' });
    if (!sameOrigin(request)) return json({ ok: false, message: 'Change leads from the dashboard page.' }, 403);
    const email = await sessionEmail(request, env);
    if (!email) return signedOut();
    if (!canRemoveLeads(email)) return json({ ok: false, message: 'You cannot change leads.' }, 403);

    const id = new URL(request.url).searchParams.get('id') || '';
    if (!ID.test(id)) return json({ ok: false, message: 'Say which lead, as ?id=.' }, 400);
    if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return json({ ok: false, message: 'Send application/json.' }, 415);
    const raw = await request.text();
    if (raw.length > BODY_MAX) return json({ ok: false, message: 'That request is too large.' }, 413);
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { return json({ ok: false, message: 'The request is not valid JSON.' }, 400); }
    if (!body || typeof body !== 'object' || typeof body.removed !== 'boolean') return json({ ok: false, message: 'Send { removed: true } or { removed: false }.' }, 400);
    let note: string | null = null;
    if (body.note !== undefined && body.note !== null) {
      if (typeof body.note !== 'string') return json({ ok: false, message: 'The note must be text.' }, 400);
      note = body.note.trim().replace(/\s+/g, ' ') || null;
      if (note && (note.length > NOTE_MAX || CONTROL.test(note))) return json({ ok: false, message: `Keep the note to ${NOTE_MAX} characters of plain text.` }, 400);
    }

    const q = db(env);
    const found = await q(`SELECT 1 FROM a_events WHERE id = $1::bigint AND type = 'lead'`, [id]);
    if (!found.length) return json({ ok: false, message: 'That lead no longer exists. Reload the page.' }, 404);
    if (body.removed) {
      // Removing twice keeps the first record of who removed it.
      await q(`INSERT INTO a_lead_removals (event_id, removed_by, removed_at, note) VALUES ($1::bigint, $2::text, $3::timestamptz, $4::text)
               ON CONFLICT (event_id) DO NOTHING`, [id, email, nowOf(env).toISOString(), note]);
    } else {
      await q(`DELETE FROM a_lead_removals WHERE event_id = $1::bigint`, [id]);
    }
    return json({ ok: true, removed: body.removed });
  });
}

export default leads;
