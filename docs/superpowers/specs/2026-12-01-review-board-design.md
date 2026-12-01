# Review board on open pull requests, a self-running review site, and a routing gate (design)

Status: draft for Isaac's approval, 2026-12-01. Release target v0.18.0. It replaces the queue intake, the rebuild script
and the gate of `2026-11-30-review-queue-design.md`. Comments, the handoff and the comment overlay stand.

## Why

Three things Isaac asked for on 2026-12-01:

1. **Every open pull request shows up on its own.** A page an agent or a person opens as a PR appears for review with no
   extra step. v0.17.0 needed an agent to call `queue_page_for_review`, and four page PRs on one site that day were missed.
2. **A board that shows the PR pipeline**, as a tab of the page map, kanban style.
3. **It runs without 4th Street in the loop**, so it keeps working if a client parts ways. v0.17.0 rebuilt the review site
   with a script on our machine. Everything now runs on the client's own accounts: their GitHub, their Vercel, their
   dashboard.

And from earlier the same day: the review gate must not use or touch the site's middleware, every site follows one
format, and the live site's code and pages never change for the review site.

## Goals

- A PR opened, updated, merged or closed reaches the board within a minute, and the review site within one deploy, with
  nobody running anything.
- One setup for every site.
- main and the live site's code are never written to by any of this.

## Non-goals and anti-goals

- Not a code review tool: the board shows status and links to the PR, not diffs.
- Anti-goal: GitHub Actions or other GitHub compute (standing rule). Webhooks are deliveries, not compute.
- Anti-goal: a review site that shows a page to a signed-out visitor and still reports itself ready.
- Anti-goal: anything that keeps working only while 4th Street's machines or accounts are involved.

## Measured facts (2026-12-01)

| | Site A | Site B | Site C |
|---|---|---|---|
| Own root middleware | yes (A/B split, 3 paths) | yes (case redirects, paths with capitals) | no |
| `vercel.json` in the repo | redirects, headers | redirects, headers, rewrites | redirects, headers, and `routes` |
| Open PRs that day | 5 (4 change or add a page) | 1 | 1 |
| Repo | private, personal account | private, personal account | private, personal account |

All three deploy every branch push to Vercel. Site C's source `vercel.json` mixes `routes` with `redirects` and
`headers` and is live, although Vercel's docs say the two cannot be combined; the build handles both shapes (section 4).

## Approaches considered

- **Intake:** an agent calls a queue tool (v0.17.0, misses PRs) / the rebuild script lists PRs (only as fresh as the last
  run) / **the dashboard reads the repo with a token and hears about changes by GitHub webhook (chosen: instant, no
  machine of ours)**.
- **Who builds the review branch:** the script on our machine (v0.17.0) / GitHub Actions (ruled out) / **the dashboard,
  through GitHub's API (chosen)**.
- **Gate:** middleware (v0.17.0, collides with sites' own middleware) / Vercel's protection and share links (needs a Vercel
  token, admits anyone with the link) / **a redirect rule in `vercel.json`, review branch only (chosen)**.

## Design

### 1. Setup each site adds (Owner's yes, all in the client's own accounts)

- **A fine-grained GitHub token** (`GITHUB_TOKEN`, with `GITHUB_REPO` as `owner/name`), created on **the GitHub account
  linked to the client's Vercel account**. Commits the dashboard makes are authored by the token's account, and Vercel
  refuses to build commits from an author it does not recognise. One repo only. Permissions: Pull requests read,
  Commit statuses read, Deployments read, Contents read and write. Write is needed to move the `review` and
  `review-build` branches. Set it not to expire, or note the expiry: when GitHub rejects the token the board says
  "GitHub stopped accepting the token. Create a new one in Settings." and nothing else breaks.
- **One webhook** on the repo (`GITHUB_WEBHOOK_SECRET`) to `https://<live domain>/admin/api/github`, using the exact host
  the site serves, since GitHub does not follow redirects. Events: Pull requests, Pushes, Deployment statuses. Setup checks
  the first delivery answers 200 in GitHub's "Recent deliveries".
- **One Vercel project setting:** Ignored Build Step skips the `review-build` branch, so intermediate build commits never
  deploy. This changes which branches build, not the live site.
- v0.17.0's review settings stand: `ANALYTICS_REVIEW_SITE=1` and the branch-scoped values on `review`,
  `ANALYTICS_REVIEW_URL` on Production.

The token could push to any branch; fine-grained tokens cannot be limited to branches. The code writes only
`refs/heads/review` and `refs/heads/review-build`, and a test asserts no other ref is ever written. Protecting main in
GitHub closes this fully where the client's GitHub plan allows it.

### 2. The board

- A **Review board** tab under the page map. One card per open PR from the repo itself, plus PRs merged in the last 14
  days. PRs from forks are not shown and never built, since the review deploy holds production settings.
- **Pages in a PR** come from its changed files:
  - `src/pages/**` maps to a path the way Astro routes it (extension and `index` dropped, dynamic segments shown as the
    file name).
  - Content collections map by rules in `analytics/admin/config.js`, `reviewPages: [{ files: 'src/content/blog/*.md',
    path: '/blog/:name' }]`. Unmapped content files count as site-wide.
  - Any other change under `src/` is a **site-wide change**: it goes on the review site, and the card says "Site-wide
    change: review any page".
  - A PR with no changes under `src/` sits in a muted lane, **No page to review**, with its title and a link.
- **Columns:**

  | Column | A card is here when |
  |---|---|
  | Draft | open, not in the current review build (just opened, its preview failed or is building, or it clashes) |
  | On the review site | the head built into the current review build is its newest head |
  | Needs changes | on the review site with open comments from the client |
  | Approved | every page in it is approved at its current head |
  | Shipped | merged in the last 14 days |

  A GitHub draft PR is built like any other and tagged "Draft PR". A closed, unmerged PR leaves the board.
- **A card shows:** title and number; new or changed; its pages; open comments; approval; why it is not on the review
  site ("Its preview is still building", "Its own preview build failed", "Clashes with #182 in
  src/pages/x.astro", "Changes GitHub workflows, so it is not built here"); and **Open to comment** when it is on the
  review site. Clicking a card opens the side panel with an approval switch per page, as today.
- **Approval** belongs to a page in a PR at that PR's head commit. A new push shows "Approved an earlier version".
- The page map's **Waiting for review** strip stays, as a one-line summary linking to the board.

### 3. The review site builds itself

**Triggers:** a webhook for a PR opened, pushed, closed, reopened or merged; a successful preview of a PR head; a push to
main; the site's existing daily cron; and opening the board when the last build is over 10 minutes stale. The webhook is
answered at once and the build runs after the reply (`waitUntil`). A redelivered webhook is ignored by its delivery id.
Pushes to `review` and `review-build` are ignored.

**Only when something changed:** a build runs when the set of (PR, head) it would include differs from the current build,
and no sooner than 2 minutes after the last one started, so a burst of pushes makes one build.

**One at a time:** a lease in `a_review_site` (holder, expiry 15 minutes). A trigger during a build sets "run again" for when
it ends. A lease past its expiry is taken over.

**Steps** (each recorded as it completes, so a function that runs out of time resumes from the last step on the next
trigger):

1. **Pick the PRs:** every open same-repo PR with changes under `src/`, at its newest head that has a successful Vercel
   preview status. A PR whose newest head is still building keeps its last good head on the review site and says "A newer
   version is building". A PR whose files include `.github/workflows` is left out with that reason. Oldest PR first.
2. **Reset** `refs/heads/review-build` to main's head.
3. **Merge each PR's head SHA** into `review-build` with GitHub's merge endpoint. A conflict leaves that PR out as a
   clash, naming the earlier PR that touched the same file when there is one.
4. **Write the gate:** a last commit on `review-build` replaces `vercel.json` with the merged file plus the gate (section
   4), built from the file as it stands after the merges, then parsed again and checked that both gate rules are present.
   Any failure stops the build with the reason on the board; nothing is published.
5. **Publish:** move `refs/heads/review` to that commit, checking the expected old value first. Vercel deploys it.
6. **Confirm:** the `deployment_status` webhook for that commit (one for `review-build` is ignored, since it ends on the
   same commit), or, when none arrives, the commit's status read by the daily job, or by a board view once the build
   started over 2 minutes ago.
   - Success: run the probe (section 5). Pass: the build becomes current, the key generation moves on, cards move to
     **On the review site**. Fail: the build is not current, the board says why, and
     `review` moves back to the last good build when there is one, so the deploy that failed the check does not stay live.
   - Failure: the board shows "The review site did not build with these pages together", with the Vercel log link. The
     last good build stays live.

The review deploy is another Vercel deploy per change, counted in the client's Vercel plan. The build's API calls run in
the site's production functions: a few calls per PR change, nothing per page view.

### 4. The gate (in `vercel.json`, review build only)

- A redirect rule first in `redirects`: any path except `/admin`, `/admin/...`, `/api/admin/...`, `/a.js`, `/favicon.ico`,
  when the cookie `a_review_key` equals neither of two keys (`missing` with value `{ "eq": key }` for each), answers 307
  to `/admin/?next=/<path>`.
- A header rule on every path: `x-robots-tag: noindex, nofollow`.
- A file that uses `routes` gets the same two rules as the first `routes` entries instead.
- Nothing else in the file changes, so the site's own redirects, headers, routes and middleware keep working.
- No `vercel.json`: one is created. A `vercel.ts` or `vercel.js`: the build stops with that reason.
- **The key:** `key(n) = base64url(HMAC-SHA256(ANALYTICS_SECRET, 'review-key.v1.' + n))`, generation `n` in
  `a_review_site.key_gen`. A build accepts `key(n)` and `key(n + 1)`. The dashboard hands out `key(n)`, and moves to `n + 1`
  when that build passes its probe, compare and set on `n`. Every build rotates the key, so a copied cookie and a removed
  allowlist entry stop working within two builds; sign-out clears the cookie at once.
- **The cookie** `a_review_key` (HttpOnly, Secure, SameSite=Lax, Path=/, 12 hours) is set on the review deploy at sign-in,
  handoff, `me` and a review read, and cleared at sign-out. It replaces `a_review_pass`.
- **No redirect loop:** the sign-in card returns a signed-in visitor to the page with `_rk=1`. If the page sends them
  straight back with `_rk=1`, the card shows "This review site needs a rebuild before this page can open." and stops.

### 5. The probe

Run by the dashboard against the review address, redirects not followed, on one page from the build:

1. No cookie: 307, a `Location` on the review address itself, path `/admin/`, with a `next` that starts with `/` once
   decoded. Vercel compiles `/admin/?next=/:path` to `/admin/?next=%2F<path>`, so the `Location` is parsed, not compared
   as text.
2. A wrong key: the same.
3. The key the build hands out next: anything but a redirect to `/admin/`, and `x-robots-tag: noindex, nofollow`.

### 6. What goes away or changes

- Removed: `core/bin/review-rebuild.mjs`, `core/edge/review-gate.ts`, `a_review_pass`, and the tool
  `report_review_build`.
- `list_review_queue` lists the board's cards. `queue_page_for_review` and `remove_from_review_queue` answer that pages
  now come from pull requests. Tool count 59.

### 7. Database (migration; safe to run twice)

- `a_review_queue`: add `pr int`, `pages jsonb`. Replace the open-path unique index with one on (`pr`, `lower(path)`) for
  open rows, since two PRs may change one page.
- `a_review_site`: add `key_gen int default 0`, `lease_holder text`, `lease_until timestamptz`, `rerun boolean`,
  `build_step text`, `build_sha text`, `build_prs jsonb`, `status text`, `status_note text`.
- `a_github_events`: delivery id (unique), event, received time. Rows older than 30 days are dropped by the daily cron.

## Calls I made (Isaac can overrule)

- Version v0.18.0.
- Same-repo PRs only; forks never reach the review site.
- Any `src/` change goes on the review site; others sit in the muted lane.
- GitHub draft PRs are built and tagged.
- Shipped cards stay 14 days.
- A PR changing GitHub workflows is not built, so the token needs no workflow permission.
- robots.txt is gated like any page; every answer is noindex.
- Loop message: "This review site needs a rebuild before this page can open."

## Left to the builder

- GitHub API client (fetch, no new package), webhook signature check (HMAC-SHA256, constant time), the board's layout in
  the existing page map styles, the `vercel.json` merge code, and the Astro path mapping.

## Not verified until a real site

- That Vercel's `missing` cookie `eq` match gates as documented. The probe fails closed if not.
- That Vercel sends `deployment_status` for branch deploys on these projects. The status read is the fallback.
- That the merge endpoint accepts a head SHA. If it does not, a temporary branch per PR head is the fallback.
- Each site's function time limit and plan.

## Verification

- Unit tests with a fake GitHub and a fake Vercel: intake from webhooks and listings, page mapping, columns, each build
  step and its failure and resume paths, the lease, the ref guard (only the two review refs are written), key rotation and
  its compare and set, the probe, the webhook signature and redelivery.
- Full gates as for v0.17.0.
- First real run on one site in a session with Isaac: open a test PR, watch it reach the board, the review site and a
  comment, then close it.
