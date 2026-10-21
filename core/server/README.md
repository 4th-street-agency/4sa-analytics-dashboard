# core/server

Framework-free handlers for the analytics MVP. Each one is `(request: Request, env: Env) => Promise<Response>`, so any Astro or Vercel route can mount it. The rules they follow are in `docs/mvp-contract.md`.

| File | Route | Method | Signed in |
|---|---|---|---|
| `collect.ts` | `/api/a/collect` | POST | no |
| `auth.ts` `login` | `/admin/api/login` | POST | no |
| `auth.ts` `verify` | `/admin/api/verify?token=` | GET | no |
| `auth.ts` `logout` | `/admin/api/logout` | POST | no |
| `auth.ts` `me` | `/admin/api/me` | GET | answers 401 when signed out |
| `data.ts` | `/admin/api/data?p=28` or `?from=YYYY-MM-DD&to=YYYY-MM-DD`, optional `&env=preview` | GET | yes |
| `status.ts` | `/admin/api/status`, optional `?env=preview` | GET | yes |

`index.ts` re-exports every handler.

## Env

Read by name, values never logged: `DATABASE_URL`, `ANALYTICS_SECRET`, `ANALYTICS_ALLOWLIST`, `RESEND_API_KEY`, `ADMIN_EMAIL_FROM`, `ANALYTICS_TIMEZONE` (default `America/Chicago`), `VERCEL_ENV`. `migrate.mjs` also reads the optional `ANALYTICS_DEFAULT_FUNNEL` (JSON, see the comment in that file).

The `env` object can also carry `site: { name, domain }` for `settings.site`. Without it the domain comes from the request host. The other lower-case keys on `Env` (`db`, `fetch`, `now`, `log`, `loginMinMs`) exist for tests; a site leaves them out.

## Database

`node core/db/migrate.mjs` (after `cd core && npm install`) applies `core/db/schema.sql` to `DATABASE_URL` and seeds the pinned default funnel when there are no funnels: "Visit to form" (any page, then /contact, then a form lead, target 3%), or the funnel in `ANALYTICS_DEFAULT_FUNNEL`. It is safe to run again. In an installed site the file is `analytics/db/migrate.mjs` and the driver comes from the site's own `node_modules`.

The client is `@neondatabase/serverless` over HTTP (`neon(url).query(text, params)`): one stateless HTTPS request per query, so a Vercel function never holds or exhausts a Postgres connection, and no pooled URL is needed. Every statement is parameterized. The handlers use single statements only (no transactions), and the steps that must be atomic are one statement each: the rate limit upsert and the single-use token update.

## Mounting in Astro

`INSTALL.md` copies `core/` into the site as `analytics/`, so the handlers live at `analytics/server/`. The site installs the driver (`npm install @neondatabase/serverless`) and adds one file per route, as in the table in `INSTALL.md` step 4. Each route must be on demand, so each file has `export const prerender = false`.

The export names are `collect`, `login`, `verify`, `logout`, `me`, `data` and `status`. Pass `process.env` as `env`; `site: { name, domain }` is optional (without it `settings.site` uses the request host).

`src/pages/api/a/collect.ts`

```ts
import type { APIRoute } from 'astro';
import { collect } from '../../../../analytics/server/collect.ts';
export const prerender = false;
export const POST: APIRoute = ({ request }) => collect(request, process.env);
```

`src/pages/admin/api/login.ts` (logout is the same with `logout`)

```ts
import type { APIRoute } from 'astro';
import { login } from '../../../../analytics/server/auth.ts';
export const prerender = false;
export const POST: APIRoute = ({ request }) => login(request, process.env);
```

`src/pages/admin/api/data.ts` (verify and me come from `auth.ts`, status from `status.ts`, all `GET`)

```ts
import type { APIRoute } from 'astro';
import { data } from '../../../../analytics/server/data.ts';
export const prerender = false;
export const GET: APIRoute = ({ request }) => data(request, process.env);
```

| Route | Method | Import |
|---|---|---|
| `/api/a/collect` | `POST` | `collect` from `analytics/server/collect.ts` |
| `/admin/api/login` | `POST` | `login` from `analytics/server/auth.ts` |
| `/admin/api/verify` | `GET` | `verify` from `analytics/server/auth.ts` |
| `/admin/api/logout` | `POST` | `logout` from `analytics/server/auth.ts` |
| `/admin/api/me` | `GET` | `me` from `analytics/server/auth.ts` |
| `/admin/api/data` | `GET` | `data` from `analytics/server/data.ts` |
| `/admin/api/status` | `GET` | `status` from `analytics/server/status.ts` |

Notes for the mount:
- Read `process.env` at request time on Vercel (Node runtime), not `import.meta.env`, so secrets are not inlined at build time.
- The session cookie is `a_session`, `Path=/admin`, `HttpOnly`, `Secure`, `SameSite=Lax`, 12 hours. `verify` redirects to `/admin/` (or `/admin/?signin=expired`), so `/admin/` must serve the dashboard.
- If the site sets `trailingSlash: 'always'`, the API routes need the slash too; the dashboard calls them without one.
- Collect and the POST admin routes refuse requests whose `Origin` names another site. They compare it with the request URL host, `Host` and `x-forwarded-host`.

## Response shapes (what core/admin reads)

- `me`: `200 { signedIn: true, email, people: [{ email, lastSignIn }] }` or `401 { signedIn: false }`. `people` lists each allowlist entry (an `@domain` entry included as is) plus anyone who signed in through a domain rule. `lastSignIn` is printable, for example `Oct 21, 3:14 PM`, or empty.
- `login`: `200 { ok: true, message }` for every well-formed address, allowed or not. `400` for a malformed address, `429` for the rate limit (5 per 15 minutes per IP and per address), `503` in production when email is not set up.
- `verify`: `303` to `/admin/` with the cookie, or `303` to `/admin/?signin=expired`.
- `status`: `{ env, lastEventAt, tracking: { ok, lastEventAt, lastTestEventAt }, database: { ok, detail? }, email: { ok, detail? } }`.
- `data`: the `Proto.data(p)` shape for `leads`, `traffic`, `ai` (no crawlers or page reads) and `settings.site`, plus `meta: { live, env, from, to, prevFrom, prevTo, lastEventAt, unit, buckets }`. Fields the MVP cannot compute are left out: `leads.formList` (no form starts are tracked), `leads.target`, the `search` and `improve` groups.

## How the figures are counted

- Window: whole calendar days in `ANALYTICS_TIMEZONE`, through yesterday for `p`. The previous window is the same length just before it.
- Only `env = production` (or the `env` asked for) and `is_test = false`.
- Each visitor counts once, under the source of their first event in the window, and their leads in the window go to that same source. So sources, channels and mediums each add up to visitors and to leads.
- Visitor bars put each visitor on the day of their first event in the window, so the bars add up to the visitor total (the prototype's rule).
- Leads come only from `lead` events. A lead's page is the page it happened on; its landing page is the first page of its own visit.
- A session is engaged when it has 2 or more page views, 10 seconds or more of engaged time, or a lead. `engaged_ms` is summed per session and per page (the tracker sends deltas).
- Funnels count visitors who reach each step in order inside the window. "Visited the site" is every visitor, so the first step equals the visitor total.
- Deltas use the prototype's `[dir, text]` pairs, with `'small'` added when either period is under 20.

## Tests

`cd core && npm install && npm test` runs the integration tests on PGlite (Postgres in process, no database needed). `npm run typecheck` runs `tsc`. The handlers run on Node's built-in type stripping (Node 22.18 or later), so there is no build step.
