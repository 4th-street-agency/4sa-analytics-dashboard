# Review gate in the routing file, not middleware (design)

Status: draft for Isaac's approval, 2026-12-01. Release target v0.18.0. It replaces the gate section of
`2026-11-30-review-queue-design.md` (sections "Gate" and setup step 5); everything else in that design stands.

## Why

The v0.17.0 review site is gated by middleware. Vercel allows one middleware file per site, and most client sites
already use it for their own work (an A/B split, case redirects). v0.17.0 then asks the site to call the gate from its own
middleware and widen it to every path, which changes the live site and ties two unrelated features together. Isaac: the
review pipeline and the site's middleware must be unrelated, every site must follow the same format, and the live site
must never pay for the review site.

## Goals

- One setup for every site, whether or not it has middleware. No `--gate` choice.
- The live site and main are never touched. All gate changes live in the review-only last commit, as today.
- The site's own middleware keeps running on the review site exactly as it does on any preview.
- Drafts stay out of search and out of reach of anyone not signed in, and the check fails closed.

## Non-goals and anti-goals

- No change to the queue, approvals, handoff flow, comments or the page map.
- Anti-goal: any edit to a site's `middleware` file, or a setting on the live site beyond what v0.17.0 already lists.
- Anti-goal: a review site that shows a page to a signed-out visitor and still reports itself deployed.

## Measured facts (2026-12-01)

| | Site A | Site B | Site C |
|---|---|---|---|
| Own root middleware | yes (A/B split, 3 paths) | yes (case redirects) | no |
| `vercel.json` | redirects, headers | redirects, headers, rewrites | redirects, headers, and `routes` |
| Framework | Astro, Vercel adapter, static | Astro | Astro |

All three already serve `vercel.json` redirects in production. Site C mixes `routes` with `redirects` and deploys.

## Approaches considered

1. **Middleware gate (v0.17.0).** Works only where the middleware slot is free; otherwise it edits the live middleware.
   Rejected by Isaac.
2. **Replace or share the slot in the review copy.** Leaves live alone, but drops or wraps the site's middleware. Rejected
   ("don't wrap or repurpose the middleware"), and it still depends on the slot.
3. **Vercel's own protection plus a share link.** No code in the site, but every dashboard needs a Vercel API token, and
   the link admits anyone who holds it.
4. **Routing-file gate (chosen).** Vercel applies `vercel.json` redirects before middleware and before files. A redirect
   that fires when a key cookie is missing gates every page, uses no middleware, and is one format for every site.

## Design

### The key

- `key(n) = base64url(HMAC-SHA256(ANALYTICS_SECRET, 'review-key.v1.' + n))`, where `n` is the key generation, an integer
  kept in `a_review_site.key_gen` (new column, default 0, additive migration). No key is stored anywhere.
- The review site accepts two keys: the current generation and the next one, always both, including generation 0 on the
  first build. The dashboard always hands out the current.
- Each rebuild moves the key on one step, so a copied cookie stops working after the next rebuild, and removing someone
  from the allowlist takes effect then too.

### Rotation, step by step

1. The rebuild asks the dashboard for its keys (`prepare_review_build`, below): `next = key(key_gen + 1)` and
   `current = key(key_gen)`. This reads only; asking twice gives the same answer, so a failed build is harmless.
2. The review commit's `vercel.json` accepts both keys.
3. After the deploy is confirmed and the gate probe passes, `report_review_build` with `deployed: true` and
   `keyGen: g` (the generation `prepare_review_build` returned as current) sets `key_gen = g + 1 WHERE key_gen = g`. A
   repeated or late report changes nothing, so the generation can never run ahead of the deploy. From then on the dashboard hands out the new key, which the live review deploy already accepts.
4. A reviewer holding the old key after a later rebuild is sent to the sign-in card; it sees the session is good, sets the
   new key and returns them to the page with no email (the v0.17.0 `next` flow). The card adds `_rk=1` to that return
   address. Vercel carries the query string through its redirect, so if the page bounces straight back to the card with
   `_rk=1`, the card does not try again: it shows "This review site needs a rebuild before this page can open." This
   covers a deploy the dashboard is ahead of, or a secret that differs between deploys, without a redirect loop.

### The cookie

- `a_review_key=<current key>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200` (12 hours).
- Set only on the review deploy (`ANALYTICS_REVIEW_SITE=1`), at exactly the places v0.17.0 sets `a_review_pass`: sign-in,
  handoff, `me`, and a 200 review GET. Cleared where the pass is cleared.
- It replaces `a_review_pass`. The signed pass existed only for the middleware gate, so it goes, with
  `core/edge/review-gate.ts`, its tests and README section.

### The review commit

The rebuild script's last commit (review branch only) merges three entries into the site's `vercel.json`, creating the
file if there is none:

- **Gate redirect**, placed first in `redirects`:
  - source `/:path((?!admin(?:/|$)|api/admin(?:/|$)|a\.js$|favicon\.ico$).*)`
  - `missing`: cookie `a_review_key` with value `{ "eq": next }`, and the same with `{ "eq": current }`. The rule fires
    only when both are missing, so either key passes. `eq` keeps the value from being read as a pattern.
  - destination `/admin/?next=/:path`, `permanent: false` (307)
- **Noindex header**, appended last in `headers`: source `/(.*)`, `x-robots-tag: noindex, nofollow`.
- **A site whose `vercel.json` uses `routes`** (Site C does, alongside `redirects`, and deploys) gets the gate as the first
  `routes` entry instead (`src`, `status: 307`, a `Location` header, the same `missing`), because Vercel documents no order
  between `routes` and `redirects`. The noindex header goes on a first `routes` entry with `continue: true`.
- Nothing else in the file changes. The site's own redirects, headers, routes and middleware stay as they are.

The script stops, pushing nothing, when the site configures Vercel with `vercel.ts`, `vercel.js` or another non-JSON file,
or when `vercel.json` does not parse.

### The probe (end of every run)

Against the review address, redirects not followed:

1. A page with no cookie answers 307, and its `Location` starts with `/admin/?next=/`.
2. The same page with a wrong key answers the same.
3. The same page with the `next` key (the one that becomes current when this run reports) does not answer a redirect to
   `/admin/`, and carries `x-robots-tag: noindex, nofollow`. Any other status passes, since a site's own middleware may
   redirect or a queued page may 404.

Any other result reports the build not deployed, with the reason, and the rows keep their state. Check 3 also proves the
cookie match and the header on a real deploy, which v0.17.0 left unverified.

### Agent tool

- `prepare_review_build` (full agent key only, since it hands out access): returns `{ next, current }`. 61 tools.
- `report_review_build` gains a `keyGen` field (the generation it built for); `deployed: true` moves `key_gen` on only
  from that generation.

### What each site does

Section 13 of INSTALL loses its gate step. Every site runs the same command:

```bash
node analytics/bin/review-rebuild.mjs --site https://<your domain> --review-url https://<review address>
```

`--gate` is removed; passing it stops with a message saying the gate is now automatic.

## Calls I made (Isaac can overrule)

- **Version v0.18.0**, not 0.17.1: a migration, a new tool and a changed gate.
- **robots.txt is gated like any page.** Crawlers get a redirect, every answer is noindex, and Vercel already sends
  noindex on non-production addresses. No special file.
- **`next` keeps the path.** Vercel passes the page's own query string through to the sign-in card next to `next`; the
  card reads only the first `next` and ignores the rest, as it does today.
- **The loop guard message** reads: This review site needs a rebuild before this page can open.
- **Two keys, not one**, so a rebuild never locks out a reviewer mid-review.

## Safe to delete the middleware gate

No site has wired `createReviewGate` into its own middleware: no site has a `review` branch, and the one site that was
going to wire it held at that step (checked 2026-12-01). Removing `core/edge/review-gate.ts` breaks nothing.

## Left to the builder

- Exact `vercel.json` merge code and its tests (JSON in, JSON out, no network).
- The cookie helper names, replacing `passCookies` and `passClear`.

## Not verified until a real review deploy

- That `missing` with a cookie `{ "eq": ... }` value works as documented on these sites. The probe's three checks prove it
  on the first run, and fail closed if it does not.

## Verification

- Unit tests: key derivation, rotation (prepare is read only, report moves the generation, failed build does not), cookie
  set and cleared at each place the pass was, `vercel.json` merge (absent file, existing redirects first, `routes`
  present, `vercel.ts` stops, bad JSON stops), the probe's three outcomes.
- Full gates as for v0.17.0: typecheck, core tests, root tests, tracker, smoke, check.mjs.
- First real run on one site, then the INSTALL curl checks before telling the client.
