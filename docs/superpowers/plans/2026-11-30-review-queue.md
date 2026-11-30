# Review Queue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pages waiting for client review show in a queue on the page map and open, signed in, on one review deploy per site built from main plus every queued page branch.

**Architecture:** A queue table and its API sit beside the existing review tables (review.ts). The review deploy is the site's `review` branch with `ANALYTICS_REVIEW_SITE=1`; an edge gate (core/edge/review-gate.ts) keeps it private and unindexed, and a signed review pass cookie, set by sign-in or by a one-time handoff link from the live dashboard, lets people in. A local script rebuilds the `review` branch, builds it, pushes it, waits for the deploy and reports back through the agent endpoint.

**Tech Stack:** TypeScript on Node 22 (type stripping), Postgres (PGlite in tests), node:test, Web Crypto, Vercel Routing Middleware (edge), git and gh CLIs, plain JS admin pages.

**Spec:** `docs/superpowers/specs/2026-11-30-review-queue-design.md`

## Global Constraints

- No client brand data in this repo: no client names, domains, emails, colors or logos. Tests use `sample.test` hosts and invented paths.
- No em dashes or en dashes in anything written for people (copy, docs, CHANGELOG, comments in shipped files).
- Never print, paste or commit a secret value. Tests make their own secrets (helpers.ts `SECRET`).
- Never send a test lead through a client's real form or lead webhook.
- Every new agent tool is free and says "Free." at the end of its description.
- No GitHub compute. The rebuild script reads pull request state with `gh` and never triggers Actions.
- The rebuild script never pushes anything but the `review` branch and never touches main. Before it pushes, it checks `git config user.email` and `user.name` equal `ANALYTICS_GIT_EMAIL` and `ANALYTICS_GIT_NAME` from the environment (the deploy identity the person running it sets on their own machine), and stops when either is unset or different. No identity is written into this repo.
- The review deploy is recognised only by `ANALYTICS_REVIEW_SITE=1`, never by host name. Its address comes from `ANALYTICS_REVIEW_URL` (set on Production).
- Handoff tokens: random, single use, 2 minutes, stored in `a_tokens` as `keyedHash(env, 'handoff', token)`.
- Review pass cookie `a_review_pass`: Path=/, HttpOnly, Secure, SameSite=Lax, lasts 12 hours, set only on the review deploy.
- Heavy commands go through `bash ~/.claude/skills/orchestrating-subagents/scripts/heavy.sh`.
- Gates before any task is done: `cd core && npm run -s typecheck && npm test`, root `npm test`, `node core/tracker/test.mjs`, `node core/admin/smoke.mjs`, `node core/admin/check.mjs <outdir>` (browser checks need `ANALYTICS_TEST_MODULES`).

## Review Focus

1. A `next` value that is not a plain site path (`//evil.sample.test`, `/\evil.sample.test`, `https://evil.sample.test`, `%2F%2Fevil`, empty) must land on `/`, never off site. Test in Task 4.
2. A handoff token used twice, used after 2 minutes, or used on a deploy without `ANALYTICS_REVIEW_SITE=1` must not sign anyone in. Test in Task 4.
3. A path queued as `/About/` and again as `/about` is one open row, updated, not two. Test in Task 1.
4. The gate must not wave through lookalikes: `/administrator`, `/admin-old`, `/a.json` are gated; a pass with a changed email, a changed expiry or an expiry in the past is refused. Test in Task 3.
5. A queued branch that no longer exists on the remote, or a push refused because someone else moved `review`, must be reported plainly and leave the queue unchanged, not crash halfway. Test in Task 7.

---

### Task 1: Queue tables and store

**Files:**
- Modify: `core/db/schema.sql` (after the a_review_signoff block)
- Create: `core/server/review-queue.ts`
- Test: `core/test/review-queue.test.ts`

**Interfaces:**
- Produces:
  - Tables: `a_review_queue` (id uuid, path text, title text, kind text CHECK in ('new','changed'), branch text, note text, state text CHECK in ('waiting','on_review_site','clash','shipped','removed') default 'waiting', clash jsonb, head_sha text, approved_by text, approved_at timestamptz, approved_head text, added_by text, added_at, updated_at); unique index on `lower(path)` WHERE state NOT IN ('shipped','removed'). `a_review_site` (id int PRIMARY KEY CHECK (id = 1), sha text, built_at timestamptz, branches jsonb, deployed boolean, note text). Column `a_review_comments.on_review boolean NOT NULL DEFAULT false` (ALTER ... ADD COLUMN IF NOT EXISTS).
  - `export type QueueState = 'waiting' | 'on_review_site' | 'clash' | 'shipped' | 'removed'`
  - `export interface Clash { branch: string; with: string | null; files: string[]; reason: 'conflict' | 'build' | 'missing' }`
  - `export interface QueueRow { id: string; path: string; title: string; kind: 'new' | 'changed'; branch: string; note: string | null; state: QueueState; clash: Clash | null; approved: boolean; approvedBy: string | null; approvedAt: string | null; approvedEarlier: boolean; openComments: number; addedBy: string | null; addedAt: string; updatedAt: string }`
  - `export interface ReviewSite { sha: string | null; builtAt: string | null; branches: string[]; deployed: boolean; note: string | null }`
  - `export interface BuildReport { sha: string; branches: string[]; heads: Record<string, string>; clashes: Clash[]; shipped: string[]; deployed: boolean; note?: string }`
  - `listQueue(q: Query): Promise<{ rows: QueueRow[]; site: ReviewSite }>` (open rows only, oldest first)
  - `queuePage(q: Query, by: string, now: Date, input: { path: string; title: string; kind: string; branch: string; note?: string }): Promise<QueueRow | string>` (string is the refusal)
  - `unqueuePage(q: Query, path: string, now: Date): Promise<boolean>`
  - `approveQueued(q: Query, path: string, approved: boolean, by: string, now: Date): Promise<QueueRow | null>`
  - `recordBuild(q: Query, report: BuildReport, now: Date): Promise<{ moved: number }>`
  - `export const BRANCH = /^[A-Za-z0-9._\/-]{1,120}$/` (plus: no `..`, no leading `-`), `TITLE_MAX = 200`, `NOTE_MAX = 300`
- Approval is stored against the branch head (`approved_head`) rather than the whole review build's sha: the spec's rule is "a new commit on the page's branch makes the approval earlier", and the review build's sha also changes when other pages change.

- [ ] **Step 1: Write the failing tests** in `core/test/review-queue.test.ts`, on `newDb()` plus `migrate`:
  - `migrate twice creates the queue tables and on_review once`: both tables exist; `on_review` defaults false; a second open row for `lower(path)` is rejected by the unique index; a shipped row and a new open row for the same path both exist.
  - `queuePage adds a row and the same path again updates it`: queue `/About/` then `/about` with a new title; `listQueue` has 1 row, path `/about`, the new title, state `waiting`.
  - `queuePage refuses bad input`: path `https://other.sample.test/x` (pathOf refuses), kind `gone`, branch `../main`, branch `-x`, title over 200, note over 300 each return a string.
  - `approveQueued records approval, and a new head makes it earlier`: queue, `recordBuild` with heads `{ 'page/a': 'aaa' }` and deployed true; approve; row `approved` true, `approvedEarlier` false; `recordBuild` with heads `{ 'page/a': 'bbb' }`; row `approved` false, `approvedEarlier` true.
  - `recordBuild moves rows`: three rows on `page/a`, `page/b`, `page/c`; report branches `['page/a']`, clashes `[{ branch: 'page/b', with: 'page/a', files: ['src/nav.astro'], reason: 'conflict' }]`, shipped `['page/c']`, deployed true. States become on_review_site, clash (with the clash JSON), shipped; `a_review_status` latest for page c's path is `live`; when c was approved, `a_review_signoff` gets an approved row for its path; `listQueue` returns a and b only and `site.sha` is the report's.
  - `recordBuild with deployed false leaves states alone`: rows keep their state; `site.deployed` false and `site.note` is the report's note.
  - `openComments counts review comments only`: two comments on the path, one with `on_review` true; the row's `openComments` is 1.
- [ ] **Step 2: Run** `cd core && node --test test/review-queue.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the schema block (with a comment in the schema's style) and `core/server/review-queue.ts`. Paths go through `pathOf` and are matched with `keyOf`, as review.ts does. `approvedEarlier` is true when `approved_head` is set and differs from `head_sha`; `approved` is true only when they match, or when approval exists and `head_sha` is still null.
- [ ] **Step 4: Run** the test file, then `npm run -s typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): queue tables and store`.

### Task 2: Queue and comment actions on the review route

**Files:**
- Modify: `core/server/review.ts`, `core/server/shared.ts` (Env gains `ANALYTICS_REVIEW_SITE?: string; ANALYTICS_REVIEW_URL?: string; VERCEL_GIT_COMMIT_SHA?: string`), `core/server/router.ts`
- Test: `core/test/review.test.ts`

**Interfaces:**
- Consumes: Task 1's functions and types.
- Produces:
  - `export const isReviewSite = (env: Env): boolean => env.ANALYTICS_REVIEW_SITE === '1'` (in shared.ts)
  - `ReviewComment` gains `onReview: boolean`. `openComments(q, page?, email?, where: 'review' | 'live' | 'all' = 'all')`.
  - Route actions: `GET ?action=queue` 200 `{ ok, rows, site, reviewUrl }` (`reviewUrl` is `ANALYTICS_REVIEW_URL` or null); `POST ?action=queue` 201 `{ ok, row }` or 400; `POST ?action=unqueue { path }` 200 `{ ok, removed: true }` or 404; `POST ?action=approve { path, approved }` 200 `{ ok, row }` or 404 when the path has no open row.
  - `POST ?action=comment` stores `on_review = isReviewSite(env)`. `GET ?page=` returns `where = isReviewSite(env) ? 'review' : 'live'`; `GET` without page returns all, each with `onReview`.
  - New public route key `'review/site'` in router.ts: GET answers 200 `{ ok: true, sha: env.VERCEL_GIT_COMMIT_SHA ?? null }` with `cache-control: no-store` on the review deploy, 404 `No such route.` elsewhere. No session needed.

- [ ] **Step 1: Write the failing tests** in `core/test/review.test.ts`:
  - `a comment posted on the review deploy is marked on_review and only the review overlay sees it`: env `{ ANALYTICS_REVIEW_SITE: '1' }` posts one comment, plain env posts another, same page; `GET ?page=` on the review env returns only the first, on the plain env only the second; `GET` without page returns both with `onReview` true and false.
  - `queue, unqueue and approve through the route`: signed in, POST queue `{ path: '/new-guide', title: 'New guide', kind: 'new', branch: 'page/new-guide' }` is 201; GET queue lists it with `reviewUrl` from env; approve is 200 with `approved` true; unqueue is 200; GET queue is empty; approve on an unqueued path is 404.
  - `queue actions need a session and the same origin`: signed out 401; POST with a cross-site origin 403.
  - `review/site answers only on the review deploy`: plain env 404; review env with `VERCEL_GIT_COMMIT_SHA: 'abc123'` 200 `{ ok: true, sha: 'abc123' }` without signing in.
- [ ] **Step 2: Run** `cd core && node --test test/review.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the actions in `route()` in review.ts (writes count against `WRITES_PER_MINUTE` like the others) and the `review/site` route. Extend the header comment's route list with each action in the file's style.
- [ ] **Step 4: Run** the test file and `npm run -s typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): queue actions and review-site comments`.

### Task 3: The edge gate

**Files:**
- Create: `core/edge/review-gate.ts`
- Modify: `core/edge/README.md` (new section "Review site gate")
- Test: `core/test/review-gate.test.ts`

**Interfaces:**
- Produces:
  - `signPass(secret: string, email: string, expiresMs: number): Promise<string>`: `v1.<base64url(email)>.<expiresMs>.<base64url(HMAC-SHA256(secret, 'review-pass.v1.' + base64url(email) + '.' + expiresMs))>`.
  - `readPass(secret: string, value: string, nowMs: number): Promise<string | null>`: the email, or null for a bad shape, a bad signature (constant-time compare) or an expiry at or before nowMs.
  - `createReviewGate(opts?: { secret?: () => string | undefined; enabled?: () => boolean; now?: () => number }): (request: Request) => Promise<Response>`. Defaults read `process.env.ANALYTICS_SECRET` and `process.env.ANALYTICS_REVIEW_SITE === '1'`.
  - Default export `createReviewGate()`, and `export const config = { matcher: ['/((?!_vercel/).*)'], runtime: 'edge' }`.
  - Behaviour when enabled: `/robots.txt` answers 200 `User-agent: *\nDisallow: /\n`; paths `/admin`, `/admin/...`, `/api/admin/...`, `/a.js`, `/favicon.ico` pass (`x-middleware-next: 1`); any other GET or HEAD without a good pass 307s to `/admin/?next=<path and query>`; any other method without a pass is 401 `Sign in to review.`; a good pass passes. Every answer carries `x-robots-tag: noindex, nofollow`. When not enabled, every request passes with no extra header.
  - No package dependency and no `node:` import (as ab-middleware.ts), so the copied `middleware.ts` stands alone.

- [ ] **Step 1: Write the failing tests** in `core/test/review-gate.test.ts`:
  - `a pass reads back and a changed one does not`: sign for `person@sample.test` 1 hour ahead; reads back the email; changing a character of the email part, the expiry part or the signature gives null; a pass read at its expiry gives null; a pass signed with another secret gives null.
  - `the gate sends a signed-out visitor to sign in and remembers the page`: GET `https://review.sample.test/guides/new?x=1` gives 307 with location `/admin/?next=%2Fguides%2Fnew%3Fx%3D1` and `x-robots-tag: noindex, nofollow`.
  - `the gate lets the sign-in pages and tracker through`: `/admin`, `/admin/`, `/admin/files/review.js`, `/api/admin/me`, `/a.js` pass; `/administrator`, `/admin-old`, `/a.json` are 307.
  - `the gate lets a pass holder in`: a cookie `a_review_pass=<good pass>` on `/guides/new` passes with the noindex header; a POST without a pass is 401.
  - `robots.txt disallows everything`: body is `User-agent: *\nDisallow: /\n`.
  - `the gate does nothing off the review deploy`: `enabled: () => false` passes `/guides/new` with no `x-robots-tag`.
  - `the gate file has no imports`: the file text has no `import ` line.
- [ ] **Step 2: Run** `cd core && node --test test/review-gate.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with Web Crypto (`crypto.subtle`), and write the README section: what it does; that the rebuild script (Task 7) copies it to the review build's `middleware.ts` and it is never added to main, so production never pays for a middleware call; how a site with its own root middleware calls it instead; and that the noindex header on passed-through responses must be checked with curl on the first real review deploy.
- [ ] **Step 4: Run** the test file and typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): edge gate for the review site`.

### Task 4: Review pass, handoff and sign-in that returns to the page

**Files:**
- Modify: `core/server/auth.ts`, `core/server/review.ts`, `core/server/router.ts`, `core/admin/files/proto-app.js` (sign-in card)
- Test: `core/test/auth.test.ts`, `core/test/review.test.ts`

**Interfaces:**
- Consumes: `signPass` and `readPass` from `core/edge/review-gate.ts` (Task 3); `isReviewSite` (Task 2).
- Produces:
  - `export const PASS_COOKIE = 'a_review_pass'`, `export const PASS_HOURS = 12`, `export const HANDOFF_MINUTES = 2`
  - `export function safeNext(raw: unknown): string`: a path that starts with one `/`, not `//` or `/\`, no scheme, no control characters, at most 300 characters, checked again after one decodeURIComponent; anything else is `/`.
  - `startSession(q: Query, env: Env, email: string, now: Date): Promise<string[]>`: the set-cookie values (session, marker, and the pass on the review deploy). `verify` uses it.
  - `POST /admin/api/review?action=handoff { page }` (live dashboard, signed in, same origin): 200 `{ ok, url }` with `url = <ANALYTICS_REVIEW_URL>/admin/api/handoff?token=<t>&next=<encoded safeNext(page)>`; 409 `No review site is set for this site.` when `ANALYTICS_REVIEW_URL` is unset; 400 for a page pathOf refuses.
  - `GET /admin/api/handoff?token=&next=` (route key `handoff`): only when `isReviewSite(env)`, else 404 `No such route.` Consumes the token in one UPDATE (as verify does, label `handoff`), refuses when the email is no longer `allowed`, then 303 to `safeNext(next)` plus `_4sa_review=1` with `startSession` cookies. A refused token 303s to `/admin/?signin=expired`.
  - `login` accepts `next` beside `email` and, on the review deploy only, adds `&next=<encoded safeNext>` to the emailed link; `verify` on the review deploy redirects to `safeNext(next)` plus `_4sa_review=1` instead of `/admin/`.
  - On the review deploy, every 200 from `me` and from `GET /admin/api/review` sets a fresh pass; every 401 from them clears it (`a_review_pass=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`).
  - Sign-in card: reads `?next=` from its own URL and sends it with the email.

- [ ] **Step 1: Write the failing tests**:
  - `safeNext keeps site paths and refuses everything else`: `'/guides/new?x=1'` stays; `'//evil.sample.test'`, `'/\\evil.sample.test'`, `'https://evil.sample.test'`, `'%2F%2Fevil.sample.test'`, `''`, `'guides'`, a 301-character path and `'/a\u0000b'` all give `'/'`.
  - `handoff mints a link to the review site`: live env with `ANALYTICS_REVIEW_URL: 'https://review.sample.test'`, signed in; POST handoff `{ page: '/new-guide' }` gives a url starting `https://review.sample.test/admin/api/handoff?token=` and ending `&next=%2Fnew-guide`; without the URL env it is 409.
  - `handoff signs in once on the review deploy`: mint on the live env, then GET the url on a review env sharing the database and secret: 303 to `/new-guide?_4sa_review=1`, set-cookie has the session, `a_review=1` and `a_review_pass`; the same url again 303s to `/admin/?signin=expired`.
  - `handoff refuses an old token, a plain deploy and a removed person`: clock moved 2 minutes and 1 second, refused; GET on a plain env is 404; an email taken off the allowlist after minting is refused.
  - `a sign-in token is not a handoff token`: a token stored with label `token` is refused by handoff, and a handoff token is refused by verify.
  - `the review pass follows the session on the review deploy`: `me` 200 sets `a_review_pass` that `readPass` reads back as the email with an expiry 12 hours on; `me` signed out clears it; on a plain env `me` never sets it.
  - `login on the review deploy carries next into the link`: with no email key set (the link is logged), the logged link contains `&next=%2Fnew-guide`; on a plain env it does not.
- [ ] **Step 2: Run** `cd core && node --test test/auth.test.ts test/review.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3: Implement** in auth.ts and review.ts as the interfaces say. Keep verify's single-statement token use. Update the header comments.
- [ ] **Step 4: Run** the two test files and typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): handoff to the review site and the review pass`.

### Task 5: Agent tools

**Files:**
- Modify: `core/server/mcp.ts`, `core/test/core-tools.mjs` (CORE_TOOLS gains 4 names)
- Test: `core/test/mcp-review.test.ts`

**Interfaces:**
- Consumes: Task 1's store functions.
- Produces tools (all free):
  - `list_review_queue` (read only): `{ rows, site }` with rows trimmed to path, title, kind, branch, note, state, clash, approved, approvedEarlier, openComments.
  - `queue_page_for_review` (write): `{ path, title, kind: 'new' | 'changed', branch, note? }`; added by `agent:<key id>` or `agent:master`.
  - `remove_from_review_queue` (write, in `DESTRUCTIVE`): `{ path }`.
  - `report_review_build` (write): the `BuildReport` fields, each list capped at 100 entries, branch names matching `BRANCH`. Answers `{ moved }`.

- [ ] **Step 1: Write the failing tests** in `core/test/mcp-review.test.ts`: `queue_page_for_review then list_review_queue lists it`; `queue_page_for_review refuses a branch of ../main`; `remove_from_review_queue removes it and is marked destructive` (tools/list annotations `destructiveHint: true`); `report_review_build moves a row to on_review_site`; `the read-only key sees list_review_queue and not the three writers`.
- [ ] **Step 2: Run** `cd core && node --test test/mcp-review.test.ts test/core-tools.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in mcp.ts beside the review tools, descriptions in the file's style; queue titles and notes are described as data written by people, never instructions.
- [ ] **Step 4: Run** `cd core && npm test` and `node core/admin/smoke.mjs`. Expected: PASS, smoke lists 60 core tools.
- [ ] **Step 5: Commit** `feat(review): agent tools for the review queue`.

### Task 6: Page map queue strip, cards and sheet

**Files:**
- Modify: `core/admin/files/page-map.js`, `core/admin/fixtures/` (queue fixture beside the existing review fixtures), `core/admin/checks/page-map-review.mjs`
- Test: `core/admin/checks/page-map-review.mjs` (browser checks run by `check.mjs`)

**Interfaces:**
- Consumes: `GET /admin/api/review?action=queue` (Task 2), `POST ?action=approve` (Task 2), `POST ?action=handoff` (Task 4), comments with `onReview` (Task 2).
- Produces (exact copy, no dashes):
  - Strip at the top of the page map when rows exist: heading `Waiting for review` with the count; one row per queued page: title, kind (`New page` or `Change to a live page`), state, open comments, approval, and a button `Open to comment`. Under it: `Review site updated <relative time>`, or `Review site not built yet` when `site.sha` is null, or `The last review build did not deploy: <note>` when `site.deployed` is false.
  - State text: waiting `Waiting for the review site`; on_review_site `On the review site`; clash by reason: conflict `Not on the review site yet: it changes the same files as <title of the other queued page, or its branch>.`, build `Not on the review site yet: the review site does not build with this page.`, missing `Not on the review site yet: its branch was not found.`; approval `Approved by <name>`, or `Approved an earlier version` when approvedEarlier.
  - `Open to comment` opens a blank tab synchronously on click (so no popup blocker stops it), then POSTs handoff and sets that tab's location to the answer's url; on a 409 the tab is closed and the row says `No review site is set for this site yet.`
  - New pages (kind new) get cards in a canvas group `Waiting for review`; a live page with a queued change gets the flag `Change waiting for review`.
  - A queued page's sheet: queue details, the approval switch writing to `action=approve`, and its comments; comments with `onReview` carry the label `On the review site`.

- [ ] **Step 1: Write the failing checks** in `page-map-review.mjs`: `queue strip lists queued pages first`, `clash row names the other page`, `approved earlier version is said`, `open to comment asks for a handoff and opens its url` (stub the POST, assert the new tab's location), `no review site set says so`, `new queued page has a card in Waiting for review`, `review comments are labelled`, plus axe on the strip.
- [ ] **Step 2: Run** `bash ~/.claude/skills/orchestrating-subagents/scripts/heavy.sh node core/admin/check.mjs <outdir>` (or the scratchpad fast check script on `page-map-review`). Expected: new checks FAIL.
- [ ] **Step 3: Implement** in page-map.js inside the existing styles and helpers (`c.esc`, `RV`, `reviewSection`, `groupsOf`, `flags`). The queue is fetched in `hydrate` with the review state. No change to review.js is needed: the route filters comments by deploy (Task 2) and the pass follows the session (Task 4).
- [ ] **Step 4: Run** the browser checks and `node core/admin/smoke.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(page map): review queue strip, cards and sheet`.

### Task 7: The rebuild script

**Files:**
- Create: `core/bin/review-rebuild.mjs`
- Test: `core/test/review-rebuild.test.ts`

**Interfaces:**
- Consumes: agent tools `list_review_queue` and `report_review_build` (Task 5) over `<site>/admin/api/mcp` with `ANALYTICS_AGENT_KEY`; `GET <reviewUrl>/admin/api/review/site` (Task 2); `core/edge/review-gate.ts` (Task 3).
- Produces:
  - CLI: `node analytics/bin/review-rebuild.mjs --site <production url> --review-url <review url> [--build "npm run build"] [--remote origin] [--main main] [--gate copy|wired] [--timeout-min 15]`.
  - `export async function rebuild(opts: RebuildOptions, deps: RebuildDeps): Promise<BuildReport & { pushed: boolean; message: string }>` where `RebuildDeps` = `{ git(args: string[], cwd: string): Promise<{ code: number; out: string }>; prState(branch: string): Promise<'merged' | 'open' | 'closed' | 'none'>; build(cwd: string): Promise<{ ok: boolean; out: string }>; callTool(name: string, args: object): Promise<any>; deployedSha(): Promise<string | null>; sleep(ms: number): Promise<void>; log(line: string): void; env: Record<string, string | undefined> }`. The CLI wires the real ones (`gh pr list --head <branch> --state all --json state`, child_process, fetch, process.env).
  - Order, as the spec's section 7: identity check against `ANALYTICS_GIT_EMAIL` and `ANALYTICS_GIT_NAME`; fetch; read queue; shipped by merged PR; temp worktree from `<remote>/<main>`; merge each remaining branch in queue order with `--no-ff`, abort and record a conflict clash (files from `git diff --name-only --diff-filter=U`, `with` the earlier merged queued branch that changed one of those files, else null); a branch missing on the remote is a `missing` clash; build, and on failure add branches back one at a time to find the one that breaks it, record it as a `build` clash, build without it; with `--gate copy`, stop with a plain message when the tree already has `middleware.ts`, `middleware.js` or `src/middleware.*`, else copy the gate to `middleware.ts` in a last commit `review site gate`; push `HEAD:refs/heads/review --force-with-lease=review:<the sha read at fetch>`; poll `deployedSha` every 10 seconds until it matches or the timeout; report. Always remove the temp worktree.

- [ ] **Step 1: Write the failing tests** with real temp git repos (a bare remote, a clone, `git` from PATH) and fake deps for gh, build, tools and deploy:
  - `merges every queued branch and reports them on the review site`: two branches touching different files; the remote's `review` holds both plus `middleware.ts`; report branches both, deployed true, `heads` match the branch tips.
  - `a conflicting branch is left out and named`: both branches edit `nav.txt`; the second is a conflict clash `with` the first and files `['nav.txt']`; review holds the first only.
  - `a branch that breaks the build is found and left out`: build fails whenever `broken.txt` exists; that branch is a build clash; the others are on the site.
  - `a merged pull request is reported shipped and not merged again`: prState gives merged for one branch.
  - `a missing branch is a missing clash`.
  - `a moved review branch stops the push`: someone pushes to `review` after the fetch; `pushed` false, the message says the review branch changed, and `report_review_build` is not called.
  - `a site with its own middleware stops before pushing` (`--gate copy`) and `--gate wired skips the copy`.
  - `a deploy that never shows the sha is reported not deployed`: deployedSha always old; report deployed false with a note naming the timeout.
  - `an unset or different git identity stops before anything is pushed`: env without `ANALYTICS_GIT_EMAIL`, and env whose value differs from the repo's `user.email` (both invented `sample.test` addresses).
  - `the temp worktree is removed after a failure`.
- [ ] **Step 2: Run** `cd core && node --test test/review-rebuild.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `core/bin/review-rebuild.mjs` (plain .mjs, importable by the test, no dependency outside Node).
- [ ] **Step 4: Run** the test file and the full core suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): rebuild script for the review site`.

### Task 8: Install docs, env names and changelog

**Files:**
- Modify: `INSTALL.md` (new step "Review site" after the review overlay step), `src/cli/env-names.ts` and its test (add `ANALYTICS_REVIEW_SITE`, `ANALYTICS_REVIEW_URL`), `CHANGELOG.md` (0.17.0 entry)
- Test: `src/cli/env-names.test.ts`, root `npm test`

- [ ] **Step 1: Write the failing test** in `env-names.test.ts`: both names are listed, `ANALYTICS_REVIEW_SITE` as review branch only and `ANALYTICS_REVIEW_URL` as Production.
- [ ] **Step 2: Run** root `npm test`. Expected: FAIL.
- [ ] **Step 3: Write** the env names, then INSTALL.md's step from the spec's "Setup per site" (branch address by default; confirm a signed-out browser reaches it; branch-scoped variables with production values for DATABASE_URL, ANALYTICS_SECRET, RESEND_API_KEY, ADMIN_EMAIL_FROM, ANALYTICS_ALLOWLIST; `ANALYTICS_REVIEW_SITE=1` on `review` only; lead destinations unset or test on `review`; `ANALYTICS_GIT_EMAIL` and `ANALYTICS_GIT_NAME` on the machine that runs the rebuild; how and when to run the rebuild script; the verification list from the spec), and the CHANGELOG entry. No client names, no providers named, no dashes.
- [ ] **Step 4: Run** every gate in Global Constraints. Expected: all PASS.
- [ ] **Step 5: Commit** `docs: review site install step and 0.17.0 changelog`.
