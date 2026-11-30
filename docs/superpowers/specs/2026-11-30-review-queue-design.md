# Review queue on the page map: design

Status: draft for Isaac's approval, 2026-11-30.

## Why

New pages (an SEO page, a GEO article) and changes to existing pages need the client's eyes before they go live. Today
the comment overlay works only on live pages, and the page map lists only live pages, so a page in progress has no place
for the client to find it or comment on it. Isaac wants pages in progress to show up on the page map, easy to find, and
open in a real Vercel deployment where the client uses the same commenting tool.

Success: the client opens the dashboard, sees "3 pages waiting for your review", opens one, comments on it, and approves
it. Isaac ships the approved one without waiting on the others.

## Decided

- **The review address is Vercel's fixed branch address by default** (Isaac, 2026-11-30), for example
  `<project>-git-review-<team>.vercel.app`. It needs no DNS. A custom subdomain (`review.example.com`) is optional, added
  later for a nicer link or where Vercel's own protection covers the branch address.
- **One review address per client** (Isaac, 2026-11-30). Every page waiting for
  review is on it at its own path.
- **One branch per page.** The review address is a combined build: main plus every open page branch. A page ships by
  merging its own branch, so an approved page never waits on another.
- Previews are real Vercel deployments, not a mock or a frame.

## Goals

1. A review queue on the page map: every page waiting for review, with its state, open comment count and a link that
   opens it on the review address with the comment overlay on.
2. The client signs in once, on the dashboard they already use. The link to a review page carries them over without a
   second sign-in email.
3. Comments, statuses and sign-off left on the review address land in the site's own database, next to the live ones.
4. Pages that clash (two branches change the same file) are caught when the review build is made, named in the queue,
   and never shown to the client as a broken mix.
5. Agents can add a page to the queue, list it and take it off, so a page an agent builds lands in the queue as part of
   the same work.

## Non-goals

- Pages that are only planned (a gap card with no built page). The gaps board already holds those. The queue lists pages
  that exist on a branch.
- Comparing the review version with the live version side by side.
- Building the review site on GitHub. There is no GitHub compute; the rebuild runs on our machine.

## Anti-goals (a failure even if the rest works)

- An unreleased page indexed by a search engine, or readable by anyone who guesses the address.
- A form sent on the review site that reaches the client's real lead webhook or inbox.
- Visits on the review site counted as production traffic or leads.
- The client shown a page built from two branches that clash.

## What we measured (2026-11-30, read only, names and scopes, no values)

Three client sites.

| | Site A | Site B | Site C |
|---|---|---|---|
| Previews use the production database | Yes, one DATABASE_URL for Preview and Production | Yes, same | Yes, same |
| Sign-in email set for Preview | Yes | Yes | Yes |
| ANALYTICS_SECRET | Separate Preview and Production entries, values not compared | Same | Not checked |
| Preview protection | Vercel Authentication, except custom domains | None: a preview's /admin answers anyone | None: previews answer anyone |
| Lead destination on Preview | None exists | Webhook with its own Preview value, not known to be a test one; the lead route forwards on every environment | CRM key with its own Preview value, not compared |
| DNS for a review subdomain | Registrar DNS, needs Isaac | Client's own DNS zone, needs the client | Third-party DNS, login holder not known |

What this means for the design:

1. A custom review domain is **not** covered by Vercel's protection on any of the three sites (two have none, one
   excludes custom domains), so the review site needs its own gate (below). Leaning on Vercel protection would also lock
   clients out: Vercel Authentication needs a Vercel account.
2. Sessions already work across previews and production through the shared database, but only when the review deploy
   uses the production ANALYTICS_SECRET, because sessions and tokens are stored as keyed hashes.
3. On two sites, review-site form posts would go to whatever the Preview lead destination is, and nobody has confirmed
   either is a test one. Making sure of that is a site fix and a prerequisite here (and worth doing for ordinary
   previews too).
4. A custom subdomain needs a DNS record someone else controls, so the default is Vercel's fixed branch address
   (`<project>-git-review-<team>.vercel.app`), which needs none. It works for clients only when it is not behind
   Vercel Authentication, which needs a Vercel account. Two sites have no protection, so it works there today. On Site A,
   Vercel Authentication covers every vercel.app address, so that site needs either a subdomain or that protection
   turned off; that is Isaac's call when the site is set up. The review site's own gate protects the pages either way.

## Approaches considered

1. **Combined review address, one branch per page (picked).** One place for the client, one sign-in, and clashes are
   caught before the client sees them. Costs a rebuild script and a review branch per site.
2. **Each page's own Vercel preview.** Simplest for us, since every branch already gets a fixed address. The client signs in
   once per page address (the comment overlay only works on the address it signed in on), and clashes surface only when
   both pages reach main.
3. **One shared review branch, pages committed straight onto it.** One address and no rebuild script, but shipping one
   page means picking its files out by hand, and two pages that touch the nav tangle.

## The design

### 1. The review deploy

- Each site gets a `review` branch, deployed by Vercel as a preview. Its address is Vercel's fixed branch address, or a
  custom subdomain assigned to the branch when the site has one. Core does not care which: it reads the address from
  `ANALYTICS_REVIEW_URL` and recognises the review deploy by `ANALYTICS_REVIEW_SITE=1`, never by host name.
- Branch-scoped environment variables on `review` (the production values, so sessions, sign-in and sealed settings work):
  DATABASE_URL, ANALYTICS_SECRET, RESEND_API_KEY, ADMIN_EMAIL_FROM, ANALYTICS_ALLOWLIST. Lead webhook and form destination
  variables are left unset or set to a test endpoint on `review`, never the real one.
- `ANALYTICS_REVIEW_SITE=1` on `review` only. It is how core knows this deploy is the review site. VERCEL_ENV stays
  `preview`, so tracker events are stored as preview and never counted as production (the existing eventEnv behaviour).
- The live site's settings gain the review address (`ANALYTICS_REVIEW_URL` on Production), so the dashboard knows where to
  send people.

### 2. The gate (core: `core/server/review-gate.ts`)

On the review deploy only (`ANALYTICS_REVIEW_SITE=1`):

- Every response gets `X-Robots-Tag: noindex, nofollow`, and `/robots.txt` answers `Disallow: /`.
- A page request without a valid review pass is redirected to `/admin/?next=<path>`, the sign-in card. `/admin/*`, the
  tracker script and static assets the sign-in card needs pass through.
- The review pass is a new cookie `a_review_pass`: Path=/, HttpOnly, Secure, SameSite=Lax, holding the email and an
  expiry, signed with HMAC (ANALYTICS_SECRET). It is checked with Web Crypto, so it runs in edge or Node middleware with
  no database call. It is set at sign-in and at handoff on the review deploy only, and lasts 12 hours (my call). The
  overlay's existing call to `/admin/api/me`, which does check the database, renews it while the session is good and
  clears it when the session has ended, so signing out or leaving the allowlist ends review access within 12 hours at
  most, and at once in that browser.
- Core exports `reviewGate(request, env): Promise<Response | null>` (null means let it through). Each site calls it from
  its own middleware only when it already has one; otherwise the rebuild script copies the gate into the review build as
  `middleware.ts`, so it never reaches main and production never pays for a middleware call. It must run at request time for
  prerendered pages too (for an Astro site, the Vercel adapter's edge middleware, or Vercel Routing Middleware); a
  middleware that only runs at build time does not gate anything, and the verification below catches it.

### 3. Getting from the dashboard to a review page (handoff)

- In the dashboard on the live site, "Open to comment" on a queued page asks the server for a handoff link:
  `POST /admin/api/review?action=handoff { page }`. The answer is
  `<review address>/admin/api/handoff?token=<t>&next=<page>`.
- The token is random, single use, lives 2 minutes and is stored as a keyed hash in `a_tokens` under its own label
  (`handoff`), so a sign-in token can never be used as a handoff and the other way round.
- On the review deploy, `GET /admin/api/handoff` checks the token, starts a session for its email (the same session rows
  sign-in makes), sets the session cookie, `a_review=1` and `a_review_pass`, and redirects to `next` with `_4sa_review=1`
  so the overlay loads. `next` must be a path on this site; anything else goes to `/`.
- The handoff route answers 404 on any deploy that is not the review site. Minting answers 409 when no review address is
  set.
- The sign-in card honours `?next=` (a path only), so someone who lands on the review site directly signs in there by
  email and comes back to the page.

### 4. The queue (core)

A new table `a_review_queue`, one row per page waiting for review:

| column | |
|---|---|
| id | uuid |
| path | the page's path, keyed like the review tables (keyOf(pathOf)) |
| title | what the queue shows |
| kind | `new` or `changed` |
| branch | the page branch, e.g. `page/new-guide` |
| note | optional, one line for the client ("Draft 2: new pricing section") |
| state | `waiting`, `on_review_site`, `clash`, `shipped`, `removed` |
| clash | when state is clash: the other branch and the files, as JSON |
| head_sha | the page branch's latest commit, from the last review build |
| approved_by, approved_at, approved_head | the client's approval of this version, and the branch commit it was given on |
| added_by, added_at, updated_at | |

Plus one row of review-site facts: the sha the review site was last built from, when, and which branches it holds.

Approval belongs to the queue row, not to the page's path (my call). A live page signed off months ago and then queued
as `changed` starts unapproved; its old sign-off and status are left alone. The approval switch in the queued page's
panel on the page map writes to the queue row. When the page's branch moves on after approval (a new commit), the row says "Approved an
earlier version" until the client approves again. The client's approval of the row is the signal that a page is ready
to ship; shipping it is still a PR merged on Isaac's yes. When the page ships, its live status becomes `live` and the
row's approval is copied to `a_review_signoff` for the path, so the live record shows who approved it.

API, through the existing review route (signed in):

- `GET ?action=queue`: the open rows (not shipped or removed), each with its open comment count, status and sign-off,
  plus the review-site facts.
- `POST ?action=queue { path, title, kind, branch, note? }`: add or update (one open row per path).
- `POST ?action=unqueue { path }`: mark removed.
- `POST ?action=approve { path, approved }`: the client's approval of the queued version.
- `POST ?action=build { sha, branches, clashes, shipped }`: the rebuild script's report. Moves rows to `on_review_site`,
  `clash` or `shipped`, and records the review-site facts. Agent key or session.

Agent tools (mcp.ts): `queue_page_for_review`, `list_review_queue`, `remove_from_review_queue`,
`report_review_build`. Free.

### 5. Comments on review pages

- `a_review_comments` gains `on_review boolean default false`, set by the server when the comment is posted on the review
  deploy.
- The overlay on the review site shows the review comments for the page; the overlay on the live site shows the live ones.
  The page map's sheet and `list_review_comments` show both, each labelled. The queue's comment count counts review
  comments only.
- A new page's comments keep their path, so after the page ships they are still on its record.

### 6. The page map

- A "Waiting for review" strip at the top of the page map: count, then one row per queued page with title, kind, status,
  open comments and the "Open to comment" button. It is the first thing on the page when anything is queued.
- Queued pages that are not live yet also appear as cards in their own group on the canvas, so they sit with the site's
  structure. Queued changes to live pages mark the live page's card.
- A clash row says plainly what happened: "Not on the review site yet: it changes the same files as <other page>."
- The strip says when the review site was last rebuilt.

### 7. Rebuilding the review site (script, run by the site's session)

`core/bin/review-rebuild.mjs`, run in the site repo after a page branch is pushed or merged:

1. Fetch. Read the open queue rows through the agent endpoint (ANALYTICS_AGENT_KEY).
2. Shipped first (my call: by pull request, not by git ancestry, because squash merges break ancestry): a queued
   branch whose pull request is merged (`gh pr list --state merged --head <branch>`, a read, no GitHub compute) is
   reported shipped and left out of the build.
3. In a temporary worktree from `origin/main`, merge each remaining branch in the order it was queued. A branch that
   conflicts is skipped (merge aborted) and recorded as a clash with the files and the branch it clashed with; the rest
   continue.
4. Build the result locally with the site's own build command (my call). If it fails, add the branches back one at a
   time to find the one that breaks it, record that one as a clash ("the review build fails with this page"), and build
   without it.
5. Push the result to `review` with `--force-with-lease`. Vercel deploys it.
6. Wait for Vercel's deployment of that sha to be ready (read with the Vercel CLI), then report back: built sha,
   branches on the site, clashes, shipped. Only then do rows move to `on_review_site`. A failed or timed-out deploy is
   reported as such and the rows keep their state.

The script never touches main, never merges a page branch into main and never pushes anything but `review`. Shipping a page
to main stays a PR with Isaac's yes, as today. The git identity check from the deployment rules applies before the push.

## Setup per site (one time, outside core)

1. Push the `review` branch once, so Vercel gives it its fixed branch address. Confirm a signed-out browser reaches it
   (not stopped by Vercel Authentication). If it is stopped, Isaac chooses: a custom subdomain (a DNS record from the
   domain owner, then assign it to the branch in Vercel) or turning that protection off.
2. Set `ANALYTICS_REVIEW_URL` on Production to that address.
3. Branch-scoped variables on `review` as in section 1.
4. Lead forwarding: confirm the review branch cannot reach the real webhook (unset or test value, or the route only
   forwards on production).
5. Wire `reviewGate` into the site's middleware.
6. Run the verification below before telling the client.

## Verification (scripted, per site)

Against the review address: a page without a pass redirects to sign-in; every response carries noindex; robots.txt
disallows all; a handoff link signs in and lands on the page with the overlay; a comment posted there shows on the page
map labelled review; a form post does not reach the real webhook; the visit is stored as preview. Against the live site:
nothing changed (no noindex, no gate, overlay as before).

## Scope of the build

This plan is core only: the gate, handoff, queue, comments, page map, agent tools and the rebuild script, released as a
version like any other. Each site's setup (section "Setup per site") is done afterwards in that site's own session,
with Isaac's yes for DNS and environment changes, as with every release.

## Calls I made after the builder check

- Approval belongs to the queued version, not the path (section 4).
- Shipped is detected from the merged pull request (section 7).
- The review build is built locally and the deploy is waited for before the queue says a page is on the review site.
- The review pass lasts 12 hours and is renewed by the overlay.
- Core first; per-site setup after release.

## Left to the builder

- The exact layout of the strip and the clash wording, inside the dashboard's existing styles.
- How the rebuild script reads branch age and reports progress.
- Test layout, following the existing review and page map tests.
- Whether `/admin/api/handoff` lives in review.ts or auth.ts.
