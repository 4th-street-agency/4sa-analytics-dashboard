# A/B split at the edge

`ab-middleware.ts` is a Vercel Routing Middleware. It splits visitors to a page between versions before the page is
served, so there is no flicker: the original page is served as is, and another version is served from its own path by a
rewrite while the address bar keeps the original address. A cookie keeps each visitor on the same version.

It has no package dependency and no `node:` import, and its `config` sets `runtime: 'edge'`, so it runs on the Edge runtime of any framework Vercel deploys. Without that line Vercel may build it as a Node function, billed as active CPU on every call. Keep `runtime: 'edge'` if you merge its `config` into your own.

## Install, only while a test runs

Every request the middleware matches pays for one middleware call: about 35 ms more time to first byte, measured on a
live Preview with no test running, on the Edge runtime as on Node. So it is never installed site wide.

1. In the deploy that publishes the variant pages, copy `core/edge/ab-middleware.ts` (in a site, `analytics/edge/`) to
   `middleware.ts` at the root of the site (next to `package.json`). On a site with a `src/` folder that already uses
   `src/middleware.ts`, see "A site that already has a middleware" below.
2. Set `config.matcher` to the test's original page, exactly as the site serves it: `['/pricing']`, or
   `['/pricing', '/pricing/']` on a site with trailing slashes. List every page that has a running test. The copied
   placeholder, `'/replace-with-the-test-page'`, matches no page, so a copy that was not edited costs nothing and splits
   nothing. Keep `runtime: 'edge'`.
3. Deploy, then start the test in the dashboard (Optimize, A/B tests) or with the `start_ab_test` agent tool. The
   middleware reads the running tests from the dashboard's public `/admin/api/ab/active` on the same site, cached for 30
   seconds in memory and 60 seconds at the edge. After 30 seconds the cached tests keep being used while a fresh read
   runs in the background, for up to 5 more minutes, so only the first request a new instance handles waits for the read
   (at most 75 ms). To check the edge cache on a deploy, look for `x-vercel-cache: HIT` with a rising `age` on repeat
   reads of `/admin/api/ab/active`. Vercel strips `s-maxage` from the response, so a browser sees only
   `cache-control: public`.
4. When the test ends, remove `middleware.ts` (or the page from its matcher) in the deploy that makes the winner the
   original page.

When the dashboard is not on the same domain as the site, change the default export to point at it (add
`consentCookie` beside `configUrl` on a site with consent mode):

```ts
export default createMiddleware({ configUrl: 'https://dashboard.sample.test/admin/api/ab/active' });
```

## What it does

- Only GET and HEAD requests to a page that is a running test's original path. Never `/admin`, `/api`, paths that start
  with `/_` (framework files), or a path with a dot in its last part (a file). With the matcher set to the test pages
  only, the middleware is not even called for anything else.
- A visitor whose cookie `_4sa_ab_<test id>` names a current version keeps it, and the cookie is left as it is.
  Anyone else gets a version at random by the test's shares and the cookie
  `_4sa_ab_<test id>=<key>; Path=/; Max-Age=7776000; SameSite=Lax; Secure` (90 days). A cookie naming a version that no
  longer exists is replaced the same way.
- Bots and a request with `_4sa_nt` in its query (the dashboard's heatmap frame) get the original page and no cookie.
- On a site whose tracker runs with `data-consent="required"` (INSTALL step 6), split only visitors who agreed:
  `export default createMiddleware({ consentCookie: '_4sa_consent' });`. A visitor without that cookie set to `1` gets
  the original page and no cookie, and an assignment cookie from before is removed. The first pageview a visitor sends
  after agreeing on the test page itself is marked as served before consent, so the dashboard's split check leaves it
  out instead of warning.
- When the dashboard cannot be read (an error, a status other than 200, an answer that is not the expected JSON, or no
  answer within 75 ms) every visitor gets the original page and no cookie. A failed read is tried again after 5 seconds.
- The tracker reads the cookies and sends the assignment with every pageview and lead, so the dashboard can count
  leads per visitor for each version.

## A site that already has a middleware

Vercel runs one root middleware. Keep the site's file (`middleware.ts` or `middleware.js`), put this file next to it as
`ab-middleware.ts`, and call the split first. A `middleware.js` can import the `.ts` file, since Vercel bundles the
middleware with its imports; check that the Preview build passes before the test starts.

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

If your existing middleware already has a `config.matcher`, keep yours: those requests already pay for a middleware call,
so the split adds only its own work. Make sure it still excludes `/admin` and `/api`, keep `runtime: 'edge'` if it is
yours to set, and take the split out again when the test ends.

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
