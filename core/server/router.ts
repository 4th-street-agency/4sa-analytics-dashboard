// One API route for everything the rollup adds. A site mounts handle() once, as a catch-all under /admin/api/
// (INSTALL.md step 4), and every path in ROUTES works without another route file. A specific route file the site
// already has (data, status, prompts and so on) wins over the catch-all, so nothing that works today changes.
//   ROUTES   keyed by the path after /admin/api/, for example 'content/search' or 'google/callback'
//   handle   finds the handler for the request's path; 404 { ok: false, message: 'No such route.' } when there is none
//
// How a workstream fills in its routes: import its handler in its own block below and replace its notBuilt entries.
// Importing a module also registers its jobs (jobs.ts), so a module with a job and no route is imported here too.
// Nothing else in this file changes.
import { cron } from './jobs.ts';
import { prompts } from './prompts.ts';
import { json, type Env } from './shared.ts';

// Workstream 1 (Search Console) imports.
import { callback as googleCallback, connect as googleConnect } from './google.ts';
import { search as contentSearch } from './gsc.ts';

// Workstream 2 (Suggestions) imports.
import './detect.ts';
import { calendar, suggestions } from './gaps.ts';
import './measure.ts';
import './notion.ts';

// Workstream 3 (Keywords and competitors) imports.
import { competitors } from './competitors.ts';
import { keywords } from './keywords.ts';

// Workstream 4 (Health and audit) imports.
import { audit } from './audit.ts';
import { health } from './health.ts';

// Workstream 5 (AI extras, score, index) imports.
import { answers } from './answers.ts';
import { summary } from './score.ts';
import './content-index.ts';

// Workstream 6 (Agent access) imports.
import { mcp } from './mcp.ts';

export type Handler = (request: Request, env: Env) => Promise<Response>;

/** The answer for a route whose workstream has not landed yet. */
const notBuilt: Handler = async () => json({ ok: false, message: 'Not built yet.' }, 503);

export const ROUTES: Record<string, Handler> = {
  cron,
  prompts,

  // Workstream 1
  'google/connect': googleConnect,
  'google/callback': googleCallback,
  'content/search': contentSearch,

  // Workstream 2
  'content/suggestions': suggestions,
  'content/calendar': calendar,

  // Workstream 3
  'content/keywords': keywords,
  'content/competitors': competitors,

  // Workstream 4
  'content/health': health,
  'ai/audit': audit,

  // Workstream 5 (content/summary also gains the Workstream 7 parts)
  'content/summary': summary,
  'ai/answers': answers,

  // Workstream 6
  mcp
};

// /api/admin/ is where a plain Vercel function lives when a rewrite sends /admin/api/* to it (INSTALL.md step 4).
const PREFIX = /^\/(?:admin\/api|api\/admin)\//;

export async function handle(request: Request, env: Env): Promise<Response> {
  let path = '';
  try { path = new URL(request.url).pathname; } catch { /* no route */ }
  const m = PREFIX.exec(path);
  const key = m ? path.slice(m[0].length).replace(/\/+$/, '') : '';
  const route = key && Object.prototype.hasOwnProperty.call(ROUTES, key) ? ROUTES[key] : undefined;
  if (!route) return json({ ok: false, message: 'No such route.' }, 404);
  return route(request, env);
}

export default handle;
