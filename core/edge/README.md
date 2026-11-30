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

# Review site gate

`review-gate.ts` is a Vercel Routing Middleware that keeps a site's review deploy private and out of search engines. It
does something only on the deploy where `ANALYTICS_REVIEW_SITE=1` (the `review` branch). Anywhere else every request
passes untouched. Like the A/B split it has no package dependency and no `node:` import, and its `config` sets
`runtime: 'edge'`.

## What it does

On the review deploy:

- Every answer carries `x-robots-tag: noindex, nofollow`, and `/robots.txt` answers `User-agent: *` and `Disallow: /`
  from the gate itself, whatever robots file the site has.
- `/admin`, `/admin/...`, `/api/admin/...`, `/a.js` and `/favicon.ico` pass, so the sign-in card, the dashboard API and
  the tracker load for someone who is not signed in yet.
- Every other path passes only with a good review pass: the `a_review_pass` cookie the dashboard sets at sign-in and at
  handoff on the review deploy, signed with `ANALYTICS_SECRET` and good for 12 hours. The gate checks it with Web Crypto
  and no database call. The overlay's call to `/admin/api/me` renews it while the session is good and clears it when the
  session has ended.
- Without a pass, a GET or HEAD is sent to the sign-in card (`307` to `/admin/?next=<path and query>`), which brings the
  person back to the page after they sign in. Any other method answers `401 Sign in to review.`

It fails closed. A path with a percent escape, a backslash, an empty segment (`//`) or a dot segment never counts as one
of the open paths, and matching is case sensitive, so `/Admin`, `/%61dmin` and `/admin%2f..%2fguides` all need a pass.
A review deploy without `ANALYTICS_SECRET` lets only the open paths through and sends every page to sign in.

The matcher, `['/((?!_vercel/).*)']`, runs the gate on every path except Vercel's own `/_vercel/` routes, so prerendered
pages and static files are gated when they are requested, not only when the site is built. A middleware that only runs
at build time gates nothing.

## Install: copied into the review build, never added to main

The review rebuild script (`core/bin/review-rebuild.mjs`, in a site `analytics/bin/`) copies this file into the review
build as `middleware.ts` at the site's root, in the last commit it pushes to `review`. It is never committed to main, so
production never pays for a middleware call. The script stops instead of copying when the site already has a root
middleware (`middleware.ts`, `middleware.js` or `src/middleware.*`); such a site calls the gate itself, as below, and
runs the script with `--gate wired`.

The copy relies on `ANALYTICS_REVIEW_SITE=1` being set on the `review` branch. Without it the gate lets everything
through, so the first check after any review deploy is that a page opened in a signed-out browser goes to sign in.

## A site that already has a middleware

Keep the site's file, put this one next to it as `review-gate.ts`, and run the gate first:

```ts
import { createReviewGate } from './review-gate';
export { config } from './review-gate'; // or a matcher of your own that still reaches every page

const reviewGate = createReviewGate();

export default async function middleware(request: Request) {
  const gate = await reviewGate(request);
  if (gate.headers.get('x-middleware-next') !== '1') return gate; // sign in, 401 or robots.txt: answer as is
  const mine = await yourExistingMiddleware(request);             // your current logic
  const robots = gate.headers.get('x-robots-tag');
  if (robots && mine) mine.headers.set('x-robots-tag', robots);  // keep noindex on the review deploy
  return mine ?? gate;
}
```

On the review deploy the matcher must reach every page and file the site serves, or the pages it skips are not gated. A
wider matcher also runs the site's middleware on more production requests; off the review deploy the gate itself returns
at once without reading the request.

## Check on the first real review deploy

The tests run the gate on its own. What Vercel does with its answers is checked on the first real review deploy, with
curl from a signed-out shell:

- `curl -sI <review address>/some-page` answers `307` with `location: /admin/?next=%2Fsome-page` and the noindex header.
- `curl -s <review address>/robots.txt` is the two lines above.
- With a pass cookie copied from a signed-in browser, `curl -sI -H 'cookie: a_review_pass=<value>' <review address>/some-page`
  answers `200` and still carries `x-robots-tag: noindex, nofollow`. The gate puts that header on its
  `x-middleware-next` answer, which Vercel documents as adding it to the page's own response; this is the check that it
  does so for prerendered pages and static files on that site.
- The same requests to the live site carry no `x-robots-tag` and no redirect.
