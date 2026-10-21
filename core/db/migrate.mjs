#!/usr/bin/env node
// Applies core/db/schema.sql to DATABASE_URL, then seeds the default funnel when there are no funnels yet.
// Idempotent: run it as often as you like. Usage: DATABASE_URL=... node core/db/migrate.mjs
// The value of DATABASE_URL is never printed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SCHEMA = fileURLToPath(new URL('./schema.sql', import.meta.url));

// The generic pinned default funnel: any page, then /contact, then a form lead. A site changes it after install,
// or sets ANALYTICS_DEFAULT_FUNNEL before the first migration (see defaultFunnel below).
// The 3% target is a placeholder until each site agrees a real one.
export const DEFAULT_FUNNEL = {
  id: 'default',
  name: 'Visit to form',
  target: 3,
  pinned: true,
  steps: [
    { kind: 'page', value: '*', match: 'is' },
    { kind: 'page', value: '/contact', match: 'is' },
    { kind: 'event', value: 'lead_form_submitted' }
  ]
};

const EVENTS = ['lead_form_submitted', 'lead_phone_clicked', 'lead_email_clicked', 'any_lead'];

// Optional ANALYTICS_DEFAULT_FUNNEL: JSON with any of name, target (above 0, at most 100) and steps (2 to 6), for example
// {"name":"Visit to quote","steps":[{"kind":"page","value":"*"},{"kind":"page","value":"/quote"},{"kind":"event","value":"lead_form_submitted"}]}
// A step is { kind: "page", value: "*" or a path starting with "/", match: "is" or "starts" } or { kind: "event", value: one of EVENTS }.
export function defaultFunnel(raw) {
  if (!raw) return DEFAULT_FUNNEL;
  let o;
  try { o = JSON.parse(raw); } catch { throw new Error('ANALYTICS_DEFAULT_FUNNEL is not valid JSON.'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('ANALYTICS_DEFAULT_FUNNEL must be a JSON object.');
  const f = { ...DEFAULT_FUNNEL };
  if (o.name !== undefined) {
    if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > 80) throw new Error('ANALYTICS_DEFAULT_FUNNEL name must be text up to 80 characters.');
    f.name = o.name.trim();
  }
  if (o.target !== undefined) {
    if (typeof o.target !== 'number' || !(o.target > 0 && o.target <= 100)) throw new Error('ANALYTICS_DEFAULT_FUNNEL target must be a number above 0 and at most 100.');
    f.target = o.target;
  }
  if (o.steps !== undefined) {
    if (!Array.isArray(o.steps) || o.steps.length < 2 || o.steps.length > 6) throw new Error('ANALYTICS_DEFAULT_FUNNEL needs 2 to 6 steps.');
    f.steps = o.steps.map((s, i) => {
      const n = i + 1;
      if (s && s.kind === 'page' && (s.value === '*' || (typeof s.value === 'string' && s.value.startsWith('/') && s.value.length <= 300))) {
        if (s.value === '*' && i > 0) throw new Error(`ANALYTICS_DEFAULT_FUNNEL step ${n}: "*" (any page) can only be the first step.`);
        return { kind: 'page', value: s.value, match: s.match === 'starts' ? 'starts' : 'is' };
      }
      if (s && s.kind === 'event' && EVENTS.includes(s.value)) return { kind: 'event', value: s.value };
      throw new Error(`ANALYTICS_DEFAULT_FUNNEL step ${n} is not a page or a known lead event.`);
    });
  }
  return f;
}

// Splits the schema into statements: comment lines dropped, split on a semicolon that ends a line.
export function statements(text = readFileSync(SCHEMA, 'utf8')) {
  return text
    .split('\n')
    .filter(line => !/^\s*--/.test(line))
    .join('\n')
    .split(/;\s*$/m)
    .map(s => s.trim())
    .filter(Boolean);
}

// query(text, params) runs one parameterized statement and returns its rows.
export async function migrate(query, { funnel = DEFAULT_FUNNEL } = {}) {
  const list = statements();
  for (const s of list) await query(s, []);
  let seeded = 0;
  if (funnel) {
    const rows = await query(
      `INSERT INTO a_funnels (id, name, steps, target, pinned)
       SELECT $1::text, $2::text, $3::jsonb, $4::numeric, $5::bool
       WHERE NOT EXISTS (SELECT 1 FROM a_funnels)
       RETURNING id`,
      [funnel.id, funnel.name, JSON.stringify(funnel.steps), funnel.target, funnel.pinned]
    );
    seeded = rows.length;
  }
  return { statements: list.length, seededFunnels: seeded };
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Set it to the Neon connection string and run again.');
    process.exit(1);
  }
  const { neon } = await import('@neondatabase/serverless');
  const sql = neon(url);
  const funnel = defaultFunnel(process.env.ANALYTICS_DEFAULT_FUNNEL);
  const result = await migrate((text, params) => sql.query(text, params), { funnel });
  console.log(`Schema applied (${result.statements} statements). Default funnel ${result.seededFunnels ? 'added' : 'already present, left as is'}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(err => {
    console.error(`Migration failed: ${err && err.message ? err.message : 'unknown error'}`);
    process.exit(1);
  });
}
