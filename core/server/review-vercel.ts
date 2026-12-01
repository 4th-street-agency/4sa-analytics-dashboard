// Writes the review-site gate into a site's vercel.json. Pure, no I/O.
import { KEY_COOKIE } from './review-key.ts';

export const GATE_SOURCE = '/:path((?!admin(?:/|$)|api/admin(?:/|$)|a\\.js$|favicon\\.ico$).*)';
const ROUTE_SRC = '/(?!admin(?:/|$)|api/admin(?:/|$)|a\\.js$|favicon\\.ico$)(.*)';
const NOINDEX = 'noindex, nofollow';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function gateVercelJson(
  text: string | null,
  keys: [string, string],
): { ok: true; text: string } | { ok: false; reason: string } {
  let doc: Obj = {};
  if (text !== null && text.trim() !== '') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, reason: 'vercel.json does not parse as JSON.' };
    }
    if (!isObj(parsed)) return { ok: false, reason: 'vercel.json does not parse into an object.' };
    doc = parsed;
  }
  const missing = keys.map((k) => ({ type: 'cookie', key: KEY_COOKIE, value: { eq: k } }));
  const out: Obj = { ...doc };

  if (Array.isArray(doc.routes)) {
    out.routes = [
      { src: '/(.*)', headers: { 'x-robots-tag': NOINDEX }, continue: true },
      { src: ROUTE_SRC, missing, status: 307, headers: { Location: '/admin/?next=/$1' } },
      ...doc.routes,
    ];
  } else {
    if (doc.redirects !== undefined && !Array.isArray(doc.redirects)) return { ok: false, reason: 'vercel.json redirects is not a list.' };
    if (doc.headers !== undefined && !Array.isArray(doc.headers)) return { ok: false, reason: 'vercel.json headers is not a list.' };
    const redirects = (doc.redirects as unknown[] | undefined) ?? [];
    const headers = (doc.headers as unknown[] | undefined) ?? [];
    out.redirects = [{ source: GATE_SOURCE, missing, destination: '/admin/?next=/:path', permanent: false }, ...redirects];
    out.headers = [...headers, { source: '/(.*)', headers: [{ key: 'x-robots-tag', value: NOINDEX }] }];
  }
  return { ok: true, text: JSON.stringify(out, null, 2) + '\n' };
}
