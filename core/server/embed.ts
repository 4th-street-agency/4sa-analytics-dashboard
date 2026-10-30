// Embeddings for the site content index, on the client's own key. OpenAI first when OPENAI_API_KEY is set, else Gemini
// when GEMINI_API_KEY is set; both at 1536 dimensions. Without either key there is nothing to call and embed() answers
// null. Every vector is stored with the model that made it: vectors from different models are not in the same space, so
// a search only ever compares one model (content-index.ts), and switching provider means re-embedding.
//   embed(env, texts)   { model, vectors } in the order of texts, each unit length, or null without a key. Throws a plain
//                       error (never the key) when the provider refuses or answers something unusable.
//   modelFor(env)       the model embed() would use, or null
// The calls go through env.fetch so tests can mock them.
import type { Env } from './shared.ts';

export const DIMENSIONS = 1536;
export const OPENAI_MODEL = 'text-embedding-3-small';
export const GEMINI_MODEL = 'gemini-embedding-001';
const BATCH = 64;
const RETRY_MS = [2_000, 8_000];
const TIMEOUT_MS = 60_000;

const keyOf = (env: Env, name: 'OPENAI_API_KEY' | 'GEMINI_API_KEY') => String(env[name] ?? '').trim();

export function modelFor(env: Env): string | null {
  return keyOf(env, 'OPENAI_API_KEY') ? OPENAI_MODEL : keyOf(env, 'GEMINI_API_KEY') ? GEMINI_MODEL : null;
}

class EmbedError extends Error {}

const unit = (v: number[]): number[] => {
  const m = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
  return m > 0 ? v.map(x => x / m) : v;
};

/** The provider's own words for what went wrong, with the key taken out of them. */
async function reason(res: Response, key: string): Promise<string> {
  let msg = '';
  try {
    const b = await res.text();
    try { const j = JSON.parse(b) as { error?: { message?: string } | string }; msg = typeof j.error === 'string' ? j.error : String(j.error?.message ?? ''); } catch { msg = b; }
  } catch { /* no body */ }
  return msg.split(key).join('[key]').replace(/\s+/g, ' ').trim().slice(0, 200);
}

async function post(env: Env, name: string, url: string, headers: Record<string, string>, body: unknown, key: string): Promise<unknown> {
  const f = env.fetch || fetch, sleep = (env.sleep as ((ms: number) => Promise<void>) | undefined) || ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    let res: Response;
    try {
      res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ac.signal });
    } catch {
      throw new EmbedError(`${name} embeddings could not be reached.`);
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) {
      try { return await res.json(); } catch { throw new EmbedError(`${name} embeddings answered something that is not JSON.`); }
    }
    // A rate limit passes with a short wait; a spent quota does not, and fails after the retries.
    if (res.status === 429 && attempt < RETRY_MS.length) { await sleep(RETRY_MS[attempt]!); continue; }
    const why = await reason(res, key);
    throw new EmbedError(`${name} embeddings refused the request (${res.status})${why ? `: ${why}` : '.'}`);
  }
}

async function openai(env: Env, texts: string[]): Promise<number[][]> {
  const key = keyOf(env, 'OPENAI_API_KEY');
  const j = await post(env, 'OpenAI', 'https://api.openai.com/v1/embeddings', { authorization: `Bearer ${key}` },
    { model: OPENAI_MODEL, input: texts, dimensions: DIMENSIONS }, key) as { data?: Array<{ index?: number; embedding?: number[] }> };
  // The API does not promise the order of its answer.
  return (j.data || []).slice().sort((a, b) => Number(a.index) - Number(b.index)).map(d => d.embedding || []);
}

async function gemini(env: Env, texts: string[]): Promise<number[][]> {
  const key = keyOf(env, 'GEMINI_API_KEY');
  const j = await post(env, 'Gemini', `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:batchEmbedContents`, { 'x-goog-api-key': key },
    { requests: texts.map(text => ({ model: `models/${GEMINI_MODEL}`, content: { parts: [{ text }] }, outputDimensionality: DIMENSIONS })) }, key) as { embeddings?: Array<{ values?: number[] }> };
  // Gemini answers 3072 dimensions natively and is cut to 1536, which leaves it short of unit length: normalized below.
  return (j.embeddings || []).map(e => e.values || []);
}

export async function embed(env: Env, texts: string[]): Promise<{ model: string; vectors: number[][] } | null> {
  const model = modelFor(env);
  if (!model) return null;
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    const got = model === OPENAI_MODEL ? await openai(env, batch) : await gemini(env, batch);
    if (got.length !== batch.length) throw new EmbedError(`${model === OPENAI_MODEL ? 'OpenAI' : 'Gemini'} embeddings answered ${got.length} vectors for ${batch.length} texts.`);
    for (const v of got) {
      if (v.length !== DIMENSIONS) throw new EmbedError(`${model} returned ${v.length} dimensions, not ${DIMENSIONS}.`);
      vectors.push(unit(v));
    }
  }
  return { model, vectors };
}
