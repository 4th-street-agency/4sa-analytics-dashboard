import assert from 'node:assert/strict';
import { prompts } from '../server/prompts.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

// Shared by the round 2 tests: a fake Monid that answers by endpoint (a reply, or a function of the request body) and counts every call.
export type Reply = { status?: number; body: Record<string, unknown> };
export type Script = Record<string, Reply | ((body: Record<string, any>) => Reply)>;
let runN = 0;
export const done = (output: unknown, cost = 5600): Reply => ({ body: { runId: 'r' + (++runN), status: 'COMPLETED', output, providerResponse: { httpStatus: 200 }, billing: { reportedCost: { value: cost, unit: 'MICRO_DOLLAR' } } } });
export const cloro = (text: string, urls: string[]) => ({ success: true, result: { text, sources: urls.map((url, i) => ({ position: i + 1, url, label: `Source ${i + 1}`, footnote: false })) } });
export const DEFAULT_SCRIPT: Script = {
  '/chatgpt/ask': done(cloro('Nothing here.', ['https://rival.test/a'])),
  '/gemini/ask': done(cloro('Nothing here.', ['https://rival.test/a']), 4800),
  '/google/ai-mode': done({ answer: 'Nothing here.', references: [{ link: 'https://rival.test/a', title: 'A' }] }, 150),
  '/google/gemini': done({ text: '{"tone":"neutral"}' }, 150)
};

export async function setup(script: Script = DEFAULT_SCRIPT, over: Partial<Env> = {}) {
  const { q } = await newDb(), calls: Array<Record<string, unknown>> = [], clock: Clock = { now: new Date(NOW) };
  const fetchFake = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith('/wallet/balance')) return new Response(JSON.stringify({ balance: { value: 9, currency: 'USD' } }));
    const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push(b);
    const hit = script[String(b.endpoint)], r = typeof hit === 'function' ? hit(b) : hit || { status: 404, body: {} };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
  const env = makeEnv(q, { MONID_API_KEY: 'monid_test_key', CRON_SECRET: 'cron-secret-value', fetch: fetchFake, sleep: async () => {}, ...over }, clock);
  const cookie = await signIn(env);
  const call = async (method: string, query = '', body?: unknown, h: Record<string, string> = {}) => {
    const headers: Record<string, string> = { origin: SITE, cookie, ...h };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await prompts(new Request(`${SITE}/admin/api/prompts${query}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  return { q, env, calls, clock, call, cookie };
}

export const addPrompt = (q: Query, id: string, text: string, o: { topic?: string | null; engines?: string[]; active?: boolean } = {}) =>
  q(`INSERT INTO a_prompts (id, text, topic, engines, active, created_by, created_at) VALUES ($1::text, $2::text, $3::text, $4::text[], $5::bool, 'person@sample.test', $6::timestamptz)`,
    [id, text, o.topic ?? null, o.engines ?? ['chatgpt', 'gemini', 'ai-mode'], o.active ?? true, '2026-10-01T00:00:00Z']);
export const addRun = (q: Query, promptId: string, engine: string, at: string, o: { ok?: boolean; cited?: boolean; named?: boolean; error?: string; sources?: unknown[]; position?: number | null } = {}) => {
  const ok = o.ok ?? true;
  return q(`INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, error, cited, named, position, sources, brands, excerpt, cost_micro, attempts)
    VALUES ($1::text, $2::text, $3::timestamptz, $4::bool, $5::text, $6::bool, $7::bool, $8::int, $9::jsonb, '[]'::jsonb, 'An answer.', 5600, 1)`,
  [promptId, engine, at, ok, ok ? null : (o.error ?? 'No answer.'), ok ? (o.cited ?? false) : null, ok ? (o.named ?? false) : null, o.position ?? null, JSON.stringify(o.sources ?? [])]);
};

