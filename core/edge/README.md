# A/B split at the edge

`ab-middleware.ts` is a Vercel Routing Middleware. It splits visitors to a page between versions before the page is
served, so there is no flicker: the original page is served as is, and another version is served from its own path by a
rewrite while the address bar keeps the original address. A cookie keeps each visitor on the same version.

It has no package dependency and no `node:` import, and its `config` sets `runtime: 'edge'`, so it runs on the Edge runtime of any framework Vercel deploys. Without that line Vercel may build it as a Node function, which is slower to answer and billed as active CPU on every page view. Keep `runtime: 'edge'` if you merge its `config` into your own.

## Install

1. Copy `core/edge/ab-middleware.ts` to `middleware.ts` at the root of the site (next to `package.json`). On a site with
   a `src/` folder that already uses `src/middleware.ts`, see "A site that already has a middleware" below.
2. Deploy. Nothing else is set up: the middleware reads the running tests from the dashboard's public
   `/admin/api/ab/active` on the same site, cached for 30 seconds in memory and 60 seconds at the edge. After 30 seconds the
   cached tests keep being used while a fresh read runs in the background, for up to 5 more minutes, so only the first
   request a new instance handles waits for the read (at most 75 ms).
   To check the edge cache on a deploy, look for `x-vercel-cache: HIT` with a rising `age` on repeat reads of
   `/admin/api/ab/active`. Vercel strips `s-maxage` from the response, so a browser sees only `cache-control: public`.
3. Start a test in the dashboard (Optimize, A/B tests). Within about a minute the page splits.

When the dashboard is not on the same domain as the site, change the default export to point at it:

```ts
export default createMiddleware({ configUrl: 'https://dashboard.sample.test/admin/api/ab/active' });
```

## What it does

- Only GET and HEAD requests to a page that is a running test's original path. Never `/admin`, `/api`, paths that start
  with `/_` (framework files), or a path with a dot in its last part (a file). The `config.matcher` skips those too, so
  the middleware is not even called for them.
- A visitor whose cookie `_4sa_ab_<test id>` names a current version keeps it, and the cookie is left as it is.
  Anyone else gets a version at random by the test's shares and the cookie
  `_4sa_ab_<test id>=<key>; Path=/; Max-Age=7776000; SameSite=Lax; Secure` (90 days). A cookie naming a version that no
  longer exists is replaced the same way.
- Bots and a request with `_4sa_nt` in its query (the dashboard's heatmap frame) get the original page and no cookie.
- When the dashboard cannot be read (an error, a status other than 200, an answer that is not the expected JSON, or no
  answer within 75 ms) every visitor gets the original page and no cookie. A failed read is tried again after 5 seconds.
- The tracker reads the cookies and sends the assignment with every pageview and lead, so the dashboard can count
  leads per visitor for each version.

## A site that already has a middleware

Keep one `middleware.ts`. Put this file next to it as `ab-middleware.ts`, and call the split first:

```ts
import abSplit from './ab-middleware';
export { config } from './ab-middleware'; // or merge its matcher into your own

export default async function middleware(request: Request, context?: { waitUntil?: (p: Promise<unknown>) => void }) {
  const split = await abSplit(request, context); // context lets the config refresh finish in the background
  if (split.headers.get('x-middleware-rewrite')) return split; // a variant: serve it as is
  const mine = await yourExistingMiddleware(request);           // your current logic
  const cookie = split.headers.get('set-cookie');
  if (cookie && mine) mine.headers.append('set-cookie', cookie); // keep the visitor's version
  return mine ?? split;
}
```

If your existing middleware already has a `config.matcher`, keep yours and make sure it still excludes `/admin`, `/api`
and files, as this one does.

On Next.js, the same file works as `middleware.ts` (or `proxy.ts` on Next.js 16 with the export renamed to `proxy`); the
`x-middleware-next` and `x-middleware-rewrite` headers it returns are the ones `NextResponse.next()` and
`NextResponse.rewrite()` produce.

## Variant pages

Each version is a real page of the site at its own path, for example `/pricing-b` for a test on `/pricing`.

- Give it `<meta name="robots" content="noindex">`, so search engines do not list it as a second page.
- Give it `<link rel="canonical" href="https://sample.test/pricing">`, the original page, for the same reason.
- Leave it out of the sitemap and of the site's navigation.
- Keep the tracker on it, as on every page. Its pageviews are recorded under the original path, because the address
  bar shows the original address, and the assignment in the cookie tells the dashboard which version was seen.
- A visitor who opens `/pricing-b` directly is counted in the test only if they already carry its cookie.
