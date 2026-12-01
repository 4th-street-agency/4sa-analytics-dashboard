# Review board, self-running review site and routing gate: implementation plan (v0.18.0)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every open same-repo pull request appears on a review board, and the client's dashboard builds and gates the review site itself, through GitHub and Vercel, with no machine of ours.

**Architecture:** A GitHub webhook and a read of the repo feed PR cards into `a_review_queue` (one row per PR and page). A build engine in the dashboard merges the chosen PR heads onto `review-build` through GitHub's API, writes the gate into `vercel.json` as a last commit, publishes to `review`, then confirms the deploy and probes the gate. The gate is a `vercel.json` redirect on a rotating key cookie; middleware is no longer used.

**Tech Stack:** TypeScript on Node 22 (type stripping), Postgres (PGlite in tests), node:test, global `fetch` against the GitHub REST API, plain JS admin pages.

**Spec:** `docs/superpowers/specs/2026-12-01-review-board-design.md` (approved by Isaac 2026-12-01). Context: `docs/superpowers/specs/2026-11-30-review-queue-design.md`.

## Global Constraints

- No new package. GitHub calls use `fetch` (`env.fetch` when set, for tests).
- Node 22 type stripping: no enums, no parameter properties, no `namespace`.
- The only refs ever written: `refs/heads/review` and `refs/heads/review-build`. Writing any other ref is a bug.
- Same-repo PRs only (`pr.head.repo.full_name === GITHUB_REPO`). Fork PRs never appear and never build.
- New env names: `GITHUB_REPO`, `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET`. Never print their values; `redactSecrets` already covers TOKEN and SECRET names.
- Cookie: `a_review_key`, `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200`, review deploy only. It replaces `a_review_pass`.
- `key(n) = base64url(HMAC-SHA256(ANALYTICS_SECRET, 'review-key.v1.' + n))`.
- Copy, verbatim: "This review site needs a rebuild before this page can open." / "GitHub stopped accepting the token. Create a new one in Settings." / "The review site did not build with these pages together" / "A newer version is building" / "Its preview is still building" / "Its own preview build failed" / "Changes GitHub workflows, so it is not built here" / "Site-wide change: review any page" / "No page to review".
- No em or en dashes in anything written for people. No client names, domains or brand data.
- Version 0.18.0. Tool count 59.
- Heavy commands go through `bash ~/.claude/skills/orchestrating-subagents/scripts/heavy.sh`.

## Review Focus

1. A webhook delivered twice, or out of order (a push event after its PR closed): ignored by delivery id; state comes from a fresh read of the PR, never from the payload alone. Test in Task 5.
2. A PR that edits `vercel.json` itself: merges like any other file; the gate is applied to the merged file; invalid JSON after the merge stops the build with the reason and publishes nothing. Test in Task 2 and Task 4.
3. Two triggers at once (webhook and board open): one build holds the lease; the second sets `rerun`; a lease past 15 minutes is taken over. Test in Task 4.
4. The token revoked mid-build (401 from GitHub): the build stops, the board shows the token sentence, the lease is released, nothing half-published. Test in Task 4.
5. A reviewer whose key is from an older generation: sent to sign-in, gets the current key, lands back once; a second bounce shows the loop sentence. Test in Task 6 (server) and Task 7 (card).

---

### Task 1: Database and the board's data layer

**Files:**
- Modify: `core/db/schema.sql` (end of the review section)
- Modify: `core/server/review-queue.ts`
- Test: `core/test/review-queue.test.ts`, `core/test/schema.test.ts`

**Interfaces:**
- Produces, in `review-queue.ts`:
  - `type Column = 'draft' | 'on_review_site' | 'needs_changes' | 'approved' | 'shipped' | 'no_page'`
  - `interface PrCard { pr: number; title: string; url: string; author: string; draft: boolean; head: string; builtHead: string | null; kind: 'new' | 'changed'; pages: PageCard[]; siteWide: boolean; column: Column; reason: string | null; openComments: number; mergedAt: string | null; updatedAt: string }`
  - `interface PageCard { path: string; kind: 'new' | 'changed'; approved: boolean; approvedBy: string | null; approvedEarlier: boolean; openComments: number }`
  - `interface PrSnapshot { pr: number; title: string; url: string; author: string; draft: boolean; head: string; state: 'open' | 'merged' | 'closed'; mergedAt: string | null; pages: { path: string; kind: 'new' | 'changed' }[]; siteWide: boolean; inSrc: boolean; reason: string | null }`
  - `syncPrs(q: Query, snaps: PrSnapshot[], now: Date): Promise<void>`: upsert one row per (pr, page), plus one row per PR with path `''` when it has no page (site-wide or no page). Closed unmerged PRs become `removed`; merged become `shipped` with `merged_at`.
  - `listBoard(q: Query, now: Date): Promise<{ cards: PrCard[]; site: ReviewSite }>`: open PRs plus PRs merged in the last 14 days, oldest PR first.
  - `approvePage(q: Query, pr: number, path: string, approved: boolean, by: string, now: Date): Promise<PageCard | null>`: approval kept with the row's `head_sha` as `approved_head`.
  - `ReviewSite` gains `keyGen: number; status: string | null; statusNote: string | null; buildSha: string | null; buildPrs: { pr: number; head: string }[]`.
  - Keep `listQueue`, `approveQueued` working on the new rows (Task 6 points the tools at `listBoard`).

- [ ] **Step 1: Write the failing tests** in `review-queue.test.ts`:
  - `syncPrs stores one row per page and one row for a PR with no page`: two snapshots, one with pages `/a`, `/b` and one with no pages and `inSrc: false`; three rows; `listBoard` gives two cards, the second with `column === 'no_page'`.
  - `two PRs may change the same page`: PRs 1 and 2 both with page `/a`; both rows open; no unique violation.
  - `a merged PR is shipped for 14 days, then leaves the board`: mergedAt now-13d listed as `shipped`; now-15d not listed.
  - `a closed unmerged PR leaves the board`.
  - `approval belongs to the head`: approve at head `h1`; sync with head `h2`; page `approved === false`, `approvedEarlier === true`.
  - `columns`: `builtHead === head` and no comments gives `on_review_site`; open review comments on a page give `needs_changes`; every page approved gives `approved`; not built gives `draft` with `reason` carried.
- [ ] **Step 2: Run them to verify they fail.** Run: `cd core && node --test test/review-queue.test.ts`. Expected: FAIL, `syncPrs` not exported.
- [ ] **Step 3: Migration** in `schema.sql`, all `IF NOT EXISTS`, safe to run twice:
  - `a_review_queue`: `pr int`, `pages jsonb`, `merged_at timestamptz`, `pr_title text`, `pr_url text`, `pr_author text`, `pr_draft boolean NOT NULL DEFAULT false`, `site_wide boolean NOT NULL DEFAULT false`, `reason text`.
  - `DROP INDEX IF EXISTS a_review_queue_open_path;` then `CREATE UNIQUE INDEX IF NOT EXISTS a_review_queue_open_pr_path ON a_review_queue (coalesce(pr, 0), lower(path)) WHERE state NOT IN ('shipped', 'removed');`
  - `a_review_site`: `key_gen int NOT NULL DEFAULT 0`, `lease_holder text`, `lease_until timestamptz`, `rerun boolean NOT NULL DEFAULT false`, `build_step text`, `build_sha text`, `build_prs jsonb NOT NULL DEFAULT '[]'::jsonb`, `last_started timestamptz`, `status text`, `status_note text`.
  - `CREATE TABLE IF NOT EXISTS a_github_events (delivery text PRIMARY KEY, event text NOT NULL, received_at timestamptz NOT NULL DEFAULT now());`
- [ ] **Step 4: Implement** `syncPrs`, `listBoard`, `approvePage`, the `ReviewSite` fields. The column rule is the spec's table; `reason` comes from the snapshot or the build (Task 4 writes it with `setReasons`, below).
  - Also export `setReasons(q: Query, reasons: Map<number, string | null>, built: Map<number, string>, now: Date): Promise<void>`: sets `reason` and the built head (a new column `built_head text`) per PR. Add `built_head text` to the migration.
- [ ] **Step 5: Run** `cd core && node --test test/review-queue.test.ts test/schema.test.ts`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(review): PR rows, board listing and per-page approval`.

### Task 2: Pure helpers: key, pages, vercel.json gate

**Files:**
- Create: `core/server/review-key.ts`, `core/server/review-pages.ts`, `core/server/review-vercel.ts`, `core/review-pages.json`
- Test: `core/test/review-key.test.ts`, `core/test/review-pages.test.ts`, `core/test/review-vercel.test.ts`

**Interfaces:**
- `review-key.ts`: `KEY_COOKIE = 'a_review_key'`; `reviewKey(env: Env, n: number): string`; `keyCookie(env: Env, n: number): string[]` (empty off the review deploy); `keyClear(env: Env): string[]`.
- `review-pages.ts`: `interface PageRule { files: string; path: string }`; `pagesOf(files: { name: string; status: 'added' | 'modified' | 'removed' | 'renamed' }[], rules: PageRule[]): { pages: { path: string; kind: 'new' | 'changed' }[]; siteWide: boolean; inSrc: boolean; workflows: boolean }`; `RULES: PageRule[]` loaded from `core/review-pages.json` (ships as `[]`).
- `review-vercel.ts`: `gateVercelJson(text: string | null, keys: [string, string]): { ok: true; text: string } | { ok: false; reason: string }`; `GATE_SOURCE = '/:path((?!admin(?:/|$)|api/admin(?:/|$)|a\\.js$|favicon\\.ico$).*)'`.

- [ ] **Step 1: Write the failing tests.**
  - key: `reviewKey is stable and differs by generation`; `keyCookie is empty off the review deploy`; the cookie string equals `a_review_key=<key>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200`.
  - pages: `src/pages/index.astro` added gives `{ path: '/', kind: 'new' }`; `src/pages/blog/post.md` modified gives `/blog/post` changed; `src/pages/about/index.astro` gives `/about`; `src/pages/blog/[slug].astro` and `src/pages/api/x.ts` give `siteWide: true` and no page; `src/components/Nav.astro` gives `siteWide: true`; a rule `{ files: 'src/content/blog/*.md', path: '/blog/:name' }` maps `src/content/blog/hello.md` to `/blog/hello`; an unmapped `src/content/x/y.md` is site-wide; `README.md` only gives `inSrc: false`; `.github/workflows/a.yml` gives `workflows: true`; a removed page file gives no page and `siteWide: true`.
  - vercel: no file gives a new file with only the gate; existing `redirects` keep their order after the gate rule; the header rule is last in `headers`; a file with `routes` gets the gate and a `continue: true` header route first in `routes` and no `redirects` key added; the gate's `missing` has two cookie entries with `{ eq: key }`; invalid JSON gives `{ ok: false }` with "vercel.json does not parse"; a non-object gives `{ ok: false }`; the output parses and keeps every other key unchanged (deep equal).
- [ ] **Step 2: Run to verify they fail.** `cd core && node --test test/review-key.test.ts test/review-pages.test.ts test/review-vercel.test.ts`.
- [ ] **Step 3: Implement.** Gate redirect: `{ source: GATE_SOURCE, missing: [{ type: 'cookie', key: KEY_COOKIE, value: { eq: k0 } }, { type: 'cookie', key: KEY_COOKIE, value: { eq: k1 } }], destination: '/admin/?next=/:path', permanent: false }`. Header: `{ source: '/(.*)', headers: [{ key: 'x-robots-tag', value: 'noindex, nofollow' }] }`. Routes form: `{ src: '/(?!admin(?:/|$)|api/admin(?:/|$)|a\\.js$|favicon\\.ico$)(.*)', missing: [...same], status: 307, headers: { Location: '/admin/?next=/$1' } }` preceded by `{ src: '/(.*)', headers: { 'x-robots-tag': 'noindex, nofollow' }, continue: true }`. Output with 2-space indent and a trailing newline.
- [ ] **Step 4: Run** the three tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): key, page mapping and vercel.json gate helpers`.

### Task 3: GitHub client

**Files:**
- Create: `core/server/github.ts`
- Create: `core/test/fake-github.ts` (test helper, not a test file)
- Test: `core/test/github.test.ts`
- Modify: `core/server/shared.ts` (Env: `GITHUB_REPO`, `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET`, each documented like the others)

**Interfaces:**
- `class GitHubError extends Error { status: number }`; `TOKEN_REJECTED` = the token sentence (Global Constraints).
- `gh(env: Env)` returns an object with:
  - `openPrs(): Promise<Pr[]>`, `recentlyClosed(sinceIso: string): Promise<Pr[]>` where `interface Pr { number: number; title: string; url: string; author: string; draft: boolean; head: string; headRepo: string; state: 'open' | 'closed'; mergedAt: string | null; updatedAt: string }`
  - `prFiles(n: number): Promise<{ name: string; status: 'added' | 'modified' | 'removed' | 'renamed' }[]>` (paginates to 3000)
  - `previewState(sha: string): Promise<'success' | 'pending' | 'failure' | 'none'>`: combined commit status contexts whose name starts with `Vercel`; when none, the newest deployment for that sha and its newest status.
  - `refSha(branch: 'main' | 'review' | 'review-build'): Promise<string | null>`
  - `setRef(branch: 'review' | 'review-build', sha: string): Promise<void>`: creates or force-updates. Any other branch name throws before any request.
  - `merge(base: 'review-build', headSha: string, message: string): Promise<{ ok: true; sha: string } | { ok: false; conflict: true }>` (409 is a conflict; 204 is ok with the base unchanged)
  - `readFile(path: 'vercel.json', ref: 'review-build'): Promise<{ text: string; sha: string } | null>`; `writeFile(path: 'vercel.json', branch: 'review-build', text: string, blobSha: string | null, message: string): Promise<string>` (returns the new commit sha)
  - `hasConfigFile(ref: string, names: string[]): Promise<string | null>` (for `vercel.ts`, `vercel.js`)
- All requests: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`. 401 throws `GitHubError` with `TOKEN_REJECTED`. Missing `GITHUB_REPO` or `GITHUB_TOKEN` throws a `ConfigError` naming the setting.
- `fake-github.ts`: `fakeGitHub(state)` returns `{ fetch, state, calls }`, an in-memory repo with refs, PRs, files per PR, statuses, merges (conflict when two heads touch the same file and a test marks it), and file contents per ref. It records every written ref.

- [ ] **Step 1: Failing tests:** `setRef refuses any branch but review and review-build` (no request made); `401 throws the token sentence`; `openPrs maps fields and keeps fork PRs' headRepo`; `prFiles paginates`; `previewState reads Vercel contexts, then deployments`; `merge reports a 409 as a conflict`; `missing settings name the setting`.
- [ ] **Step 2: Run** `cd core && node --test test/github.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `github.ts` and `fake-github.ts`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): GitHub client with a two-branch write guard`.

### Task 4: The build engine

**Files:**
- Create: `core/server/review-build.ts`
- Test: `core/test/review-build.test.ts`

**Interfaces:**
- Consumes: Task 1 (`syncPrs`, `setReasons`, `ReviewSite`), Task 2 (`pagesOf`, `RULES`, `gateVercelJson`, `reviewKey`), Task 3 (`gh`).
- Produces:
  - `refreshPrs(q: Query, env: Env, now: Date): Promise<PrSnapshot[]>`: reads open and recently closed PRs and their files, builds snapshots (same-repo only), calls `syncPrs`.
  - `runBuild(q: Query, env: Env, now: Date, why: string): Promise<{ ran: boolean; note: string }>`: the spec's steps 1 to 5 under a lease.
  - `confirmBuild(q: Query, env: Env, now: Date, sha: string, state: 'success' | 'failure', logUrl: string | null): Promise<void>`: step 6 and the probe.
  - `probeReviewSite(env: Env, path: string, keys: { wrong: string; next: string }): Promise<{ ok: boolean; note: string | null }>`.
  - `maybeBuild(q, env, now, why)`: runs `runBuild` only when the chosen (pr, head) set differs from `build_prs` and `last_started` is over 2 minutes ago; otherwise sets `rerun` when a lease is held.

Behaviour the tests pin (fake GitHub from Task 3, PGlite, a fake `fetch` for the probe):

- [ ] **Step 1: Failing tests:**
  - `builds main plus every same-repo page PR with a green preview, oldest first`: refs written are only `review-build` and `review`; `review` ends at the gate commit; `build_prs` lists both PRs with their heads.
  - `a PR whose newest head is pending keeps its last good head, with "A newer version is building"`.
  - `a PR whose preview failed is left out with "Its own preview build failed"`.
  - `a merge conflict leaves the PR out as a clash naming the earlier PR and file`: reason `Clashes with #<n> in <file>`.
  - `a PR changing .github/workflows is left out with "Changes GitHub workflows, so it is not built here"`.
  - `a vercel.json that no longer parses after the merges stops the build and publishes nothing`: `review` unchanged; status note says why.
  - `vercel.ts on review-build stops the build`.
  - `a token rejected mid-build releases the lease and shows the token sentence`: `site.status === 'token'`, `site.statusNote` is the sentence.
  - `a fork PR is never listed or built`.
  - `a held lease makes a second run set rerun; an expired lease is taken over`.
  - `nothing changed means no build` and `a build inside 2 minutes of the last start is deferred`.
  - `confirmBuild success with a passing probe makes the build current and moves key_gen from n to n + 1 once` (a second call changes nothing).
  - `confirmBuild success with a failing probe leaves the old build current` and the note says which check failed.
  - `confirmBuild failure keeps the last good build and notes "The review site did not build with these pages together"` with the log link.
  - probe: no cookie must be 307 with `Location` starting `/admin/?next=/`; a wrong key the same; the next key anything but a redirect to `/admin/` with `x-robots-tag: noindex, nofollow`. Requests use `redirect: 'manual'`.
- [ ] **Step 2: Run** `cd core && node --test test/review-build.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Lease: `UPDATE a_review_site SET lease_holder = $1, lease_until = $2 WHERE id = 1 AND (lease_until IS NULL OR lease_until < $3) RETURNING id` (insert row 1 first if missing). Record `build_step` after each step. The gate commit uses keys `[reviewKey(env, n), reviewKey(env, n + 1)]` with `n = key_gen` read at the start. The probe page is the first page of the first built PR, else `/`. Publishing checks `refSha('review')` equals the value read at the start, else stops with "The review branch moved during the build; it will run again." and sets `rerun`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): self-running review build with lease, gate commit and probe`.

### Task 5: Triggers: webhook, cron, board view

**Files:**
- Create: `core/server/github-hook.ts`
- Modify: `core/server/router.ts` (route `github`), `core/server/jobs.ts` (register job `review-build`, daily), `core/server/review.ts` (board read triggers)
- Test: `core/test/github-hook.test.ts`, `core/test/router.test.ts`

**Interfaces:**
- `githubHook(request: Request, env: Env): Promise<Response>`: POST only. Verifies `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `GITHUB_WEBHOOK_SECRET`, `timingSafeEqual`); 401 on a bad or missing signature; 503 when the secret is unset. Records `X-GitHub-Delivery` in `a_github_events` (`ON CONFLICT DO NOTHING`); a seen delivery answers 200 `{ ok: true, duplicate: true }` and does nothing. Answers 202 at once and runs the work after the reply.
- `afterReply(work: Promise<unknown>): Promise<void>`: uses `globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil` when present, otherwise awaits `work`.
- Dispatch: `pull_request` (opened, reopened, synchronize, closed, edited, ready_for_review) refreshes PRs and calls `maybeBuild`; `push` to `refs/heads/main` calls `maybeBuild`; pushes to `review` or `review-build` are ignored; `deployment_status` for a sha equal to `build_sha` calls `confirmBuild`; for any other sha with state success, `maybeBuild`. `ping` answers 200.
- Cron job `review-build`, every `daily`: `refreshPrs`, then `confirmBuild` from `previewState(build_sha)` when the build is unconfirmed, then `maybeBuild`. It also deletes `a_github_events` rows older than 30 days. Enabled only when `GITHUB_TOKEN` is set.
- `GET /admin/api/review?action=board`: `listBoard`, plus `reviewUrl`; when `last_started` is over 10 minutes old and a PR changed since, it calls `refreshPrs` and `maybeBuild` after the reply.

- [ ] **Step 1: Failing tests:** bad signature 401; good signature 202; duplicate delivery does nothing; pushes to the review branches ignored; a `deployment_status` for the build sha calls confirm; a success status for a PR head starts a build; `ping` 200; secret unset 503; the route list in `router.test.ts` gains `github`; the job id list gains `review-build`.
- [ ] **Step 2: Run** `cd core && node --test test/github-hook.test.ts test/router.test.ts test/jobs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): webhook, daily job and board-view triggers`.

### Task 6: Key cookie, tools, and removals

**Files:**
- Modify: `core/server/auth.ts`, `core/server/review.ts`, `core/server/mcp.ts`
- Delete: `core/edge/review-gate.ts`, `core/test/review-gate.test.ts`, `core/bin/review-rebuild.mjs`, `core/test/review-rebuild.test.ts`, the "Review site gate" section of `core/edge/README.md`
- Test: `core/test/auth.test.ts`, `core/test/review.test.ts`, `core/test/mcp-review.test.ts`, `core/test/core-tools.test.ts`

**Interfaces:**
- Consumes: Task 2 `keyCookie`, `keyClear`; Task 1 `listBoard`, `approvePage`, `ReviewSite.keyGen`.
- Every place that set `passCookies` now sets `keyCookie(env, keyGen)` (`keyGen` read from `a_review_site`, 0 when no row); every `passClear` becomes `keyClear`. `PASS_COOKIE`, `passCookies`, `passClear` are removed.
- `POST /admin/api/review?action=approve` accepts `{ pr, path, approved }` (calls `approvePage`) and still accepts `{ path, approved }` for a row with no PR.
- Tools: `list_review_queue` returns `listBoard`'s cards (read only, same name); `queue_page_for_review` and `remove_from_review_queue` return a plain answer: "Pages now come from pull requests: open a pull request for the page and it appears on the review board." `report_review_build` is removed. 59 tools.

- [ ] **Step 1: Failing tests:** sign-in, handoff, `me` and a 200 review read on the review deploy each set `a_review_key` for the current generation; sign-out and a 401 clear it; off the review deploy none set it; `approve` with `pr` approves that page at the PR head; the tool list has 59 names, no `report_review_build`; the two queue tools answer the sentence above.
- [ ] **Step 2: Run** `cd core && node --test test/auth.test.ts test/review.test.ts test/mcp-review.test.ts test/core-tools.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement and delete the files.** Update `core/test/core-tools.mjs` and `docs/mvp-contract.md`, `core/server/README.md` tool counts.
- [ ] **Step 4: Run** the same tests plus `npm run -s typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): key cookie replaces the pass; queue tools read the board`.

### Task 7: The review board page and the sign-in loop guard

**Files:**
- Create: `core/admin/files/page-review-board.js`
- Modify: `core/admin/files/proto-app.js` (nav, routing, sign-in card `_rk`), `core/admin/files/page-map.js` (strip becomes a one-line summary with a link to the board), `core/admin/files/admin-data.js` (`P.board()`, `P.approvePage(pr, path, approved)`), `core/admin/proto.css` (board styles), `core/admin/fixtures/review.mjs` (board fixture)
- Create: `core/admin/checks/review-board.mjs`; Modify: `core/admin/checks/page-map-review.mjs`, `core/admin/checks/review-next.mjs`

**Interfaces:**
- Consumes: `GET ?action=board` (`{ ok, cards: PrCard[], site, reviewUrl }`), `POST ?action=approve { pr, path, approved }`, `POST ?action=handoff { page }`.
- Nav: the Page map gets a sub-page **Review board** at `#page-map/board`; `#page-map` keeps opening the canvas unchanged.

- [ ] **Step 1: Failing browser checks** in `review-board.mjs` (headless, fixtures only):
  - six lanes in order: Draft, On the review site, Needs changes, Approved, Shipped, No page to review; empty lanes still show their heading.
  - a card shows title, `#<pr>`, new or changed, its pages, open comments, and the reason sentence when present; "Draft PR" tag for a GitHub draft; "Site-wide change: review any page" for a site-wide PR.
  - **Open to comment** only on cards in On the review site, Needs changes and Approved; it opens the handoff as today.
  - the side panel has one approval switch per page; toggling calls `approvePage` with `pr`.
  - the site status line shows the build status note, and the token sentence when `site.status === 'token'`.
  - no page or console errors; axe finds no serious issues; 375px width has no horizontal scroll.
  - in `review-next.mjs`: a signed-in visitor at `/admin/?next=/x` goes to `/x?_rk=1`; at `/admin/?next=/x&_rk=1` they stay on the card and see "This review site needs a rebuild before this page can open."
- [ ] **Step 2: Run** `node core/admin/check.mjs <outdir>` through `heavy.sh`. Expected: the new checks FAIL.
- [ ] **Step 3: Implement** in the existing page map styles and components; no new colours or fonts.
- [ ] **Step 4: Run** `node core/admin/smoke.mjs` and `node core/admin/check.mjs <outdir>` through `heavy.sh`. Expected: PASS, 0 failures.
- [ ] **Step 5: Commit** `feat(admin): review board and sign-in loop guard`.

### Task 8: Docs and release files

**Files:**
- Modify: `INSTALL.md` (section 13 rewritten; "Updating an installed site" keeps `core/review-pages.json` like `config.js`), `CHANGELOG.md` (0.18.0), `package.json` (0.18.0), `core/server/README.md`, `docs/mvp-contract.md`

- [ ] **Step 1: INSTALL section 13**, in this order: run the migration; create the GitHub token on the account linked to the Vercel account (permissions from the spec, one repo); set `GITHUB_REPO`, `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET` on Production; add the webhook to the exact live host with the three events and confirm a 200 in Recent deliveries; set Vercel's Ignored Build Step (exit 0 skips the build, exit 1 builds) to `[ "$VERCEL_GIT_COMMIT_REF" = "review-build" ]`, and when the project already has a command, combine them so either one skipping skips; the v0.17.0 review branch settings; lead destinations off on `review`; optional `review-pages.json` rules; the curl checks (no cookie 307, wrong key 307, robots gated, live untouched); then open a test PR and watch it reach the board.
- [ ] **Step 2: CHANGELOG 0.18.0** with **Action needed**: the migration, the three settings, the webhook, the Ignored Build Step, and "the rebuild script and `--gate` are gone".
- [ ] **Step 3: Check** no em or en dashes in added lines: `git diff origin/main -- '*.md' | grep '^+' | grep -c '[–—]'` gives 0.
- [ ] **Step 4: Commit** `docs: 0.18.0 review board and self-running review site`.

### Task 9: Whole-branch gate and review

- [ ] Run through `heavy.sh`: `cd core && npm run -s typecheck && npm test`; root `npm test`; `ANALYTICS_TEST_MODULES=<scratch>/tm/node_modules node core/tracker/test.mjs`; `node core/admin/smoke.mjs`; `node core/admin/check.mjs <outdir>`. Expected: all pass, tool count 59.
- [ ] A fresh whole-branch review on the top model, focused on the ref guard, the lease, the webhook signature, the key rotation and the gate JSON.
- [ ] Fix what it finds, re-run the gates, open the PR. No merge or tag without Isaac's yes.
