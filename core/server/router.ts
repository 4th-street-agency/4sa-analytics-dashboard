// One API route for everything the rollup adds. A site mounts handle() once, as a catch-all under /admin/api/
// (INSTALL.md step 4), and every path in ROUTES works without another route file. A specific route file the site
// already has (data, status, prompts and so on) wins over the catch-all, so nothing that works today changes.
//   ROUTES   keyed by the path after /admin/api/, for example 'content/search' or 'google/callback'
//   handle   finds the handler for the request's path; 404 { ok: false, message: 'No such route.' } when there is none.
//            An answer of 500 or more is also written to the server log with its message (the provider's own words
//            for what went wrong), so the hosting logs show why a call failed. The value of every setting whose name
//            says it is secret is taken out of the line first.
//
// How a workstream fills in its routes: import its handler in its own block below and replace its notBuilt entries.
// Importing a module also registers its jobs (jobs.ts), so a module with a job and no route is imported here too.
// Nothing else in this file changes.
import { cron } from './jobs.ts';
import { prompts } from './prompts.ts';
import { envScope, json, redactSecrets, type Env } from './shared.ts';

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
import { agentKeys } from './agent-keys.ts';

// Page map imports.
import { pageMapRoute } from './page-map.ts';

// Settings, People imports.
import { peopleRoute } from './people.ts';

// Review imports.
import { reviewRoute, reviewSite } from './review.ts';
import { handoff } from './auth.ts';
// The repository webhook; importing it also registers the daily review-build job.
import { githubHook } from './github-hook.ts';

// Form entries imports.
import { leadEntries } from './lead-entries.ts';
import './entry-retention.ts';

// Optimize imports (heatmaps; the heat-retention job registers on import).
import { heatmaps } from './heat.ts';
import { ab, abActive } from './ab.ts';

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
  mcp,
  'agent-keys': agentKeys,

  // Page map
  'page-map': pageMapRoute,

  // Settings, People: POST adds one address, DELETE ?email= removes one added here (people.ts).
  people: peopleRoute,

  // Review
  review: reviewRoute,
  // Public, review deploy only: the commit it was built from, so the rebuild script can tell its deploy is up.
  'review/site': reviewSite,
  // Review deploy only (404 elsewhere): a one-time link from the live dashboard that signs in and opens a page.
  handoff,
  // Public, POST only: GitHub's webhook. No session and no same-origin check; only the X-Hub-Signature-256 of the raw
  // body under GITHUB_WEBHOOK_SECRET lets a delivery in (github-hook.ts).
  github: githubHook,

  // Form entries: the list, one by ?id=, and DELETE ?id= (lead-entries.ts).
  'lead-entries': leadEntries,

  // Optimize
  heatmaps,
  ab,
  // Public and cached: the running tests' paths and splits for core/edge/ab-middleware.ts. No names or results.
  'ab/active': abActive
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
  const res = await envScope.run(env, () => route(request, env));
  if (res.status >= 500) await logFailure(request, key, res, env);
  return res;
}

/** Takes every secret out of a line (shared.ts redactSecrets). */
export const redact = (text: string, env: Env): string => redactSecrets(text, env);

async function logFailure(request: Request, key: string, res: Response, env: Env): Promise<void> {
  let message = '';
  try {
    const b = await res.clone().json() as { message?: unknown; error?: unknown };
    // A JSON-RPC error is an object: its message is what says what went wrong.
    const e = b.error && typeof b.error === 'object' ? (b.error as { message?: unknown }).message : b.error;
    message = String(b.message ?? e ?? '');
  } catch { /* not JSON */ }
  const line = `analytics: ${request.method} ${key} answered ${res.status}${message ? `: ${message}` : ''}`;
  // Redacted before it is cut, so a secret that crosses the cut is never left half in the line.
  console.error(redact(line.replace(/\s+/g, ' '), env).slice(0, 1000));
}

export default handle;
