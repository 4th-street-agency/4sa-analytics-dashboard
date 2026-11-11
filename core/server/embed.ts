// Embeddings for the site content index. OpenAI first when OPENAI_API_KEY is set, else Gemini when GEMINI_API_KEY is
// set, else Octen through Monid when MONID_API_KEY is set (the default route; the two direct keys are optional
// overrides); all at 1536 dimensions. With none of them there is nothing to call and embed() answers null. Every vector
// is stored with the model that made it: vectors from different models are not in the same space, so a search only
// ever compares one model (content-index.ts), and switching provider means re-embedding.
//   embed(env, texts, { kind })   { model, vectors } in the order of texts, each unit length, or null without a key.
//                                 kind is 'document' (a page, the default) or 'query' (a search); only Octen uses it.
//                                 Throws a plain error (never the key) when the provider refuses or answers something
//                                 unusable. Through Monid each batch checks the shared Monid cap and records its cost.
//   modelFor(env)                 the model embed() would use, or null
// The calls go through env.fetch so tests can mock them.
import type { Env } from './shared.ts';
import { monidKey, obj, paidRun } from './via-monid.ts';

export const DIMENSIONS = 1536;
export const OPENAI_MODEL = 'text-embedding-3-small';
export const GEMINI_MODEL = 'gemini-embedding-001';
export const OCTEN_MODEL = 'octen-embedding-4b';
/** Monid's listed Octen 4b price: $0.04 per million input tokens, so 0.04 micro dollars a token. */
const OCTEN_MICRO_PER_TOKEN = 0.04;
const BATCH = 64;
const RETRY_MS = [2_000, 8_000];
const TIMEOUT_MS = 60_000;

const keyOf = (env: Env, name: 'OPENAI_API_KEY' | 'GEMINI_API_KEY') => String(env[name] ?? '').trim();

export function modelFor(env: Env): string | null {
  return keyOf(env, 'OPENAI_API_KEY') ? OPENAI_MODEL : keyOf(env, 'GEMINI_API_KEY') ? GEMINI_MODEL : monidKey(env) ? OCTEN_MODEL : null;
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

const nums = (v: unknown): number[] => (Array.isArray(v) && v.every(x => typeof x === 'number') ? v as number[] : []);
const vectorOf = (v: unknown): number[] => { const o = obj(v); return o ? nums(o.embedding ?? o.values ?? o.vector) : nums(v); };

/**
 * The vectors in Monid's output for one Octen batch, in input order. UNVERIFIED until a real paid run: Monid publishes
 * no output schema. Octen's raw answer is read when the output looks like it ({ data: [{ index, embedding }] }, sorted
 * by index), and also { embeddings: [...] }, a bare list of vectors, or a list of { embedding } objects.
 */
export function monidVectors(output: unknown): number[][] {
  let o: unknown = output;
  const d = obj(o)?.data;
  if (obj(d) && (Array.isArray(obj(d)!.data) || Array.isArray(obj(d)!.embeddings))) o = d;
  const list = Array.isArray(o) ? o : obj(o) ? (Array.isArray(obj(o)!.data) ? obj(o)!.data : obj(o)!.embeddings) : null;
  if (!Array.isArray(list)) return [];
  const indexed = list.every(x => obj(x) && typeof obj(x)!.index === 'number');
  const ordered = indexed ? list.slice().sort((a, b) => Number(obj(a)!.index) - Number(obj(b)!.index)) : list;
  return ordered.map(vectorOf);
}

async function octen(env: Env, texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
  // About four characters a token: the listed price for the batch, used for the cap and when Monid reports no cost.
  const micro = Math.max(1, Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4 * OCTEN_MICRO_PER_TOKEN));
  const r = await paidRun(env, { provider: 'octen', endpoint: '/embedding', label: 'Octen', holdMicro: micro, priceMicro: micro, timeoutMs: TIMEOUT_MS,
    input: { input: texts, model: OCTEN_MODEL, dimension: DIMENSIONS, input_type: kind } });
  if (!r.ok) throw new EmbedError(`Monid embeddings: ${r.error}`);
  return monidVectors(r.output);
}

const NAME: Record<string, string> = { [OPENAI_MODEL]: 'OpenAI', [GEMINI_MODEL]: 'Gemini', [OCTEN_MODEL]: 'Monid' };

export async function embed(env: Env, texts: string[], { kind = 'document' }: { kind?: 'document' | 'query' } = {}): Promise<{ model: string; vectors: number[][] } | null> {
  const model = modelFor(env);
  if (!model) return null;
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    const got = model === OPENAI_MODEL ? await openai(env, batch) : model === GEMINI_MODEL ? await gemini(env, batch) : await octen(env, batch, kind);
    if (got.length !== batch.length) throw new EmbedError(`${NAME[model]} embeddings answered ${got.length} vectors for ${batch.length} texts.`);
    for (const v of got) {
      if (v.length !== DIMENSIONS) throw new EmbedError(`${model} returned ${v.length} dimensions, not ${DIMENSIONS}.`);
      vectors.push(unit(v));
    }
  }
  return { model, vectors };
}
