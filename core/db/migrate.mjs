#!/usr/bin/env node
// Applies core/db/schema.sql to DATABASE_URL, then seeds the default funnel when there are no funnels yet.
// Idempotent: run it as often as you like. Usage: DATABASE_URL=... node core/db/migrate.mjs
// The value of DATABASE_URL is never printed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SCHEMA = fileURLToPath(new URL('./schema.sql', import.meta.url));

// The pinned default funnel for Bloom Creativ. Bloom has no /contact page; its contact form lives on
// /get-started (with /api/lead behind it and /thank-you after it), so the middle step is /get-started.
// The 3% target is a placeholder until the client agrees a real one.
export const DEFAULT_FUNNEL = {
  id: 'default',
  name: 'Visit to form',
  target: 3,
  pinned: true,
  steps: [
    { kind: 'page', value: '*', match: 'is' },
    { kind: 'page', value: '/get-started', match: 'is' },
    { kind: 'event', value: 'lead_form_submitted' }
  ]
};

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
  const result = await migrate((text, params) => sql.query(text, params));
  console.log(`Schema applied (${result.statements} statements). Default funnel ${result.seededFunnels ? 'added' : 'already present, left as is'}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(err => {
    console.error(`Migration failed: ${err && err.message ? err.message : 'unknown error'}`);
    process.exit(1);
  });
}
