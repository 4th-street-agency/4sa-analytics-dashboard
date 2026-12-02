# Review board cards: stage colours, tags, Preview, what changed, and drag to move (v0.18.1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every review board card reads at a glance (a colour per lane, tags), opens its page in one click, explains what its pull request changed in plain bullets (and marks those changes on the review site page), and can be dragged to another lane to approve, ask for changes or take an approval back.

**Architecture:** A pure module turns a page's HTML into visible blocks and compares two block lists. Production fetches the live page and the review site page through the guarded fetch, compares them, and stores the result per (PR, page, PR head, review build); the review deploy only reads stored results for its own build, and the overlay marks them. Commits and files come from GitHub, cached per head. Drops on the board call one new server action per move, each a single statement guarded by the PR head the board read.

**Tech Stack:** TypeScript on Node 22 (type stripping), Postgres (PGlite in tests), node:test, global `fetch` (GitHub REST and the two page fetches, `env.fetch` in tests), plain JS admin pages and the plain JS on-site overlay, Playwright and axe for the headless checks.

**Spec:** `docs/superpowers/specs/2026-12-02-review-cards-design.md` (approved by Isaac 2026-12-02; its "(my call)" lines are settled). Mockup with the colour values: `docs/superpowers/specs/2026-12-02-review-cards-mockup.html`. Context: `docs/superpowers/plans/2026-12-01-review-board.md`.

## Global Constraints

- No new package, no new setting (env name), no GitHub Actions. No HTML parsing package: the tokenizer is ours.
- Node 22 type stripping: no enums, no parameter properties, no `namespace`.
- Admin files (`core/admin/files/*.js`) and `review.js` stay plain scripts with no imports.
- Everything from a page or from GitHub (wording, alt text, file names, titles, commit messages, authors) is set as text, never as HTML, on the board and in the overlay.
- The review key, the GitHub token and `ANALYTICS_SECRET` never reach a browser. The `a_review_key` cookie for the page fetch is made on the server.
- Only Production compares. The review deploy (`ANALYTICS_REVIEW_SITE=1`) only reads stored results and never fetches a page. Marks never appear on the live site.
- Page fetches: 10 seconds each, at most 2 MB, at most 3 redirects, each within the same host or between the bare domain and its `www`.
- Lane colours (from the mockup, which the spec's goal 1 table names): `--info: oklch(50% 0.14 250)`, `--info-soft: oklch(94% 0.04 250)` light; `--info: oklch(76% 0.12 250)`, `--info-soft: oklch(28% 0.05 250)` dark. Approved ink `oklch(40% 0.11 150)` light, `var(--good)` dark, fill `var(--good-soft)`. Shipped ink `oklch(52% 0.08 150)` light, `oklch(70% 0.08 150)` dark, no fill, a 1px inset ring of the ink at 35%. Draft as in the mockup Isaac approved: ink `--ink-2` on a `--t3` fill in light, `--t8` in dark (the mockup wins over the spec's first table). Needs changes `--warn-ink` on `--warn-soft`. No page to review unchanged. Only `--info` and `--info-soft` are new tokens; the rest are lane-local properties. Overlay marks: `outline: 2px solid oklch(55% 0.14 250); outline-offset: 3px; background-color: oklch(95% 0.035 250)`.
- Copy, verbatim from the spec: "Preview opens once this is on the review site." / "What changed shows once this page is on the review site." / "No wording changed. Styling or layout changed." / "This page also has changes from #<n>" (several: "#184, #190 and #191") / "The review site is catching up with the live site. Some changes below may be the live site's own." / "Compared on <time>" / "and N more changes" / "and N more files" / "See the full diff on GitHub" / "What needs changing?" / "Approve and mark N open comments resolved?" (1: "1 open comment") / "This pull request changed. The board has refreshed." / "Show changes" / "Was: <old wording>" / "N removed" / "New page". Bullet forms: `Changed heading: "A" is now "B"`, `Added paragraph: "A"` (first 120 characters, then `...`), `Removed button: "A"`, `Changed image: a.jpg is now b.jpg` (images unquoted). Files: `+12 −3` (the minus is U+2212, as in the spec).
- Copy this plan fixes where the spec left it open (the builder may polish the wording, not the meaning): "Mark N open comments resolved?" / "Draft comes from GitHub." / "No page to review comes from GitHub." / "Shipped means the pull request is merged, which happens in GitHub on the Owner's yes." / "New comments came in. The board has refreshed." / "A site-wide change has no page to note this on. Leave a comment on the review site instead." / "What changed is worked out on the live dashboard." Tags: "New page", "Changed page", "Site-wide", "Draft PR", "Clash", "Preview failed", "1 comment" / "N comments".
- No em or en dashes in anything people read. No client names, domains, emails, colours or logos; fixtures use `sample.test` hosts and invented wording.
- Never send a test lead through a real form. Headless browsers only.
- Version 0.18.1. Tool count stays 59. Branches and PRs only; no merge or tag.
- Heavy commands go through `bash ~/.claude/skills/orchestrating-subagents/scripts/heavy.sh`.

## Review Focus

1. **The review fetch is bounced to the sign-in card** (the key generation moved between the read and the fetch, or the gate refuses it): the answer is `state: 'error'` with a sentence, never a comparison of the sign-in card against the live page ("every block removed"). Test in Task 4.
2. **Text the server reads differently from the browser** (`&amp;`, `&nbsp;`, curly quotes as entities, `<em>` and `<br>` inside a paragraph): the server's block text equals the overlay's `textContent` with whitespace collapsed, so the marks land. Tests in Task 1 (server) and Task 9 (overlay on a host page with those cases).
3. **A drop racing a push or a new comment**: a moved head is refused with "This pull request changed. The board has refreshed."; a comment that arrived after the board was read is never resolved by a confirm that did not count it. Tests in Task 7 (server) and Task 8 (the card goes back).
4. **Hostile text from the page or from GitHub** (HTML in a heading, in an alt, in a commit message, in a file name): shown as text in the panel, in the "Was:" tip and in the removed list. Tests in Task 8 and Task 9.
5. **A long page or one with repeated blocks** (3000 list items, three identical "Learn more" links): the compare answers within the request and pairs repeats in order; past the block cap it answers a sentence. Test in Task 1.

---

### Task 1: Blocks and compare (pure)

Done first, not second as the brief sketched: the stored result's types (`Bullet`, `BlockKind`) come from this module, so the store in Task 2 imports them.

**Files:**
- Create: `core/server/review-blocks.ts`
- Test: `core/test/review-blocks.test.ts`

**Interfaces:**
- Produces:
  - `type BlockKind = 'heading' | 'paragraph' | 'list item' | 'button' | 'link' | 'image'`
  - `interface Block { what: BlockKind; text: string; level?: number }` (`level` 1 to 6 for headings)
  - `interface Bullet { change: 'changed' | 'added' | 'removed'; what: BlockKind; text: string; was?: string }`
  - `blocksOf(html: string): Block[] | null` (null past `MAX_BLOCKS`)
  - `compareBlocks(live: Block[], review: Block[]): Bullet[] | null` (null when the trimmed middle is past `MAX_CELLS`)
  - `MAX_BLOCKS = 3000`, `MAX_CELLS = 4_000_000`, `TEXT_MAX = 1000` (each `text` and `was` cut to this)

- [ ] **Step 1: Write the failing tests** in `review-blocks.test.ts`:
  - `reads headings, paragraphs, list items, quotes, captions, cells, buttons, links and images in page order`: one fixture page; kinds map `h1` to `h6` to heading with `level`, `p`, `blockquote`, `figcaption`, `td`, `th`, `dt`, `dd` to paragraph, `li` to list item, `button` and `a[role=button]` to button, `a` to link, `img` to image.
  - `skips script, style, noscript, template and svg, comments and the head`: their text never appears.
  - `text is textContent with whitespace collapsed`: `<p>Fast&nbsp;and <em>fair</em><br>quotes &amp; &#8220;more&#8221;</p>` gives `Fast and fairquotes & “more”` (tags vanish with no space, entities decoded, `\s+` to one space, trimmed).
  - `a link or button inside a text block is part of that block`: `<p>Read <a href=/x>more</a></p>` gives one paragraph `Read more` and no link.
  - `a link that wraps text blocks is not a block itself`: `<a href=/c><h3>Title</h3><p>Body</p></a>` gives heading `Title`, paragraph `Body`, no link.
  - `nested text blocks give the inner one`: `<li><p>x</p></li>` gives paragraph `x` only.
  - `an image is its alt, else its file name`: `alt="Team at work"`; no alt and `src="/img/team-2026.jpg?w=800"` gives `team-2026.jpg`; inside a link or paragraph it is still its own block.
  - `empty blocks are dropped`; `unclosed p and li close at the next p or li`; `attributes in single, double or no quotes`.
  - `past MAX_BLOCKS the answer is null`.
  - compare: `equal pages give no bullets`; `a changed heading is one changed bullet with was`; `an added paragraph`; `a removed button`; `two removed then two added of the same kinds pair in order`; `a removed heading and an added paragraph stay removed and added`; `repeated identical links match in order` (three `Learn more`, the middle one removed, gives one removed bullet); `a 3000 item list with one changed item answers one changed bullet`; `bullets are in review page order, removed ones where they were`; `text and was are cut to TEXT_MAX`.
- [ ] **Step 2: Run** `cd core && node --test test/review-blocks.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Tokenizer rules (no package, as `github.ts` is a small client):
  - Skip `<!-- ... -->`, `<!...>` and `<?...>`. Tags by `/<\/?([a-zA-Z][\w:-]*)([^>]*)>/` from the cursor; attributes by `/([^\s=\/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g`.
  - `script` and `style` are raw text: skip to the matching `</script` or `</style` (any case). `head`, `noscript`, `template`, `svg` are skipped by depth until their end tag.
  - Void tags (`area base br col embed hr img input link meta source track wbr`) and `/>` never open. An end tag closes up to the nearest open element of that name; an unmatched end tag is ignored. A start `p` closes an open `p`; a start `li`, `dt`, `dd`, `td`, `th`, `tr` closes the nearest open one of the same name opened after the last `ul`, `ol`, `dl` or `table`.
  - Entities: `&#N;`, `&#xN;`, and `amp lt gt quot apos nbsp hellip mdash ndash lsquo rsquo ldquo rdquo copy reg trade` (`nbsp` to U+00A0); others kept as written.
  - A text block's text is its text nodes, minus those inside a nested text block. A link or button is a block only when it is not inside a text block and holds no text block; its text is all its text. Blocks are listed in the order of their start tags.
  - Compare, after trimming the common prefix and suffix (equal by `what` and `text`), with a classic LCS table over the middle (refuse past `MAX_CELLS`). Walk the edit script; in each run of non-matching steps between two matches, pair the k-th removed block of a kind with the k-th added block of the same kind:
    ```ts
    // inside one run: removed[] and added[] in page order
    for (const a of added) {
      const r = removed.find(x => !x.used && x.what === a.what);
      if (r) { r.used = true; out.push({ change: 'changed', what: a.what, text: a.text, was: r.text }); }
      else out.push({ change: 'added', what: a.what, text: a.text });
    }
    // unpaired removed blocks go before the run's first added bullet, in their own order
    ```
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): visible blocks of a page and a block compare, no package`.

### Task 2: Schema and stored results

**Files:**
- Modify: `core/db/schema.sql` (end of the review section), `core/server/review-build.ts` (`confirmBuild`, one column)
- Create: `core/server/review-changes-store.ts`
- Test: `core/test/review-changes-store.test.ts`, `core/test/schema.test.ts`, `core/test/review-build.test.ts`, and the `REVIEW_TABLES` list in `core/test/review.test.ts` (it lists every `a_review_%` table and must gain the two new ones)

**Interfaces:**
- Consumes: Task 1 `Bullet`.
- Produces, in `review-changes-store.ts`:
  - `type ChangeState = 'ready' | 'new_page' | 'no_change' | 'not_built' | 'error'`
  - `interface PageResult { state: ChangeState; message: string | null; bullets: Bullet[]; removed: number; others: number[]; behind: boolean; comparedAt: string | null }` (`removed` is the count of removed bullets, for the overlay's chip; `bullets` hold at most `MAX_BULLETS = 200`)
  - `interface ChangesKey { pr: number; path: string; head: string; build: string }` (`path` stored as `keyOf(path)`)
  - `saveChanges(q: Query, key: ChangesKey, result: PageResult, now: Date): Promise<void>`: upsert, then delete the other rows of the same (pr, path), so one row per PR page is kept and the last one before a merge survives.
  - `readChanges(q: Query, key: ChangesKey): Promise<PageResult | null>`
  - `readLastChanges(q: Query, pr: number, path: string): Promise<PageResult | null>`: any head and build (a Shipped card).
  - `readBuildChanges(q: Query, build: string, path: string): Promise<PageResult | null>`: the newest for that build and path, any PR (the review deploy).
  - `interface Commit { sha: string; message: string; author: string; at: string }`; `interface FileChange { name: string; status: FileStatus; additions: number; deletions: number }`; `interface PrLog { commits: Commit[]; commitCount: number; files: FileChange[]; fileCount: number }` (at most 20 of each kept; the counts are the totals)
  - `saveLog(q: Query, pr: number, head: string, log: PrLog, now: Date): Promise<void>` (deletes the PR's other heads); `readLog(q: Query, pr: number, head: string): Promise<PrLog | null>`

- [ ] **Step 1: Failing tests:**
  - schema: `the review cards migration: two tables and current_main, safe to run twice` (migrate twice; a second changes row with the same key is refused; `a_review_site.current_main` exists and is nullable).
  - store: `saveChanges then readChanges round trips`; `a second save for the same PR page replaces the first, whatever its head or build`; `readLastChanges finds it after the head moved`; `readBuildChanges finds a row by build and path whatever the PR, and matches /About as /about`; `readChanges with another build is null`; `saveLog keeps one head per PR`.
  - build: `confirmBuild success records the build's main as current_main`; a probe failure leaves it unchanged.
- [ ] **Step 2: Run** `cd core && node --test test/review-changes-store.test.ts test/schema.test.ts test/review-build.test.ts test/review.test.ts`. Expected: FAIL.
- [ ] **Step 3: Migration**, all `IF NOT EXISTS`:
  - `CREATE TABLE IF NOT EXISTS a_review_changes (pr int NOT NULL, path text NOT NULL, head text NOT NULL, build text NOT NULL, result jsonb NOT NULL, compared_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (pr, path, head, build));` and `CREATE INDEX IF NOT EXISTS a_review_changes_build ON a_review_changes (build, path, compared_at DESC);`
  - `CREATE TABLE IF NOT EXISTS a_review_pr_log (pr int NOT NULL, head text NOT NULL, log jsonb NOT NULL, fetched_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (pr, head));`
  - `ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS current_main text;` with a comment: main's commit of the build last confirmed current (`build_main` belongs to whichever build ran last, so it cannot answer "behind").
- [ ] **Step 4: Implement** the store, and in `confirmBuild`'s success `UPDATE` add `current_main = build_main`.
- [ ] **Step 5: Run** the same tests. Expected: PASS.
- [ ] **Step 6: Commit** `feat(review): stored page changes and PR logs`.

### Task 3: Commits and files from GitHub

Done before the route (the brief had it fifth), because the route's answer carries commits and files.

**Files:**
- Modify: `core/server/github.ts`, `core/test/fake-github.ts`
- Create: `core/server/review-changes.ts` (this task adds `prLog`; Task 4 adds the rest)
- Test: `core/test/github.test.ts`, `core/test/review-changes.test.ts`

**Interfaces:**
- Consumes: Task 2 `PrLog`, `saveLog`, `readLog`.
- Produces:
  - `github.ts`: `interface PrFile { name: string; status: FileStatus; additions: number; deletions: number }`; `prFiles(n)` now returns `PrFile[]` (`pagesOf` reads only `name` and `status`, so its callers do not change). `prCommits(n: number): Promise<{ sha: string; message: string; author: string; at: string }[]>`: `GET /pulls/{n}/commits?per_page=100&page=p` for p 1 to 3 (GitHub's cap is 250), newest first; `author` is `author.login`, else `commit.author.name`, else `''`; `at` is `commit.author.date`.
  - `fake-github.ts`: `FakeState.prCommits: Record<number, { sha, message, author, at }[]>` (oldest first, as GitHub sends them); `prFiles` entries take optional `additions`, `deletions`.
  - `review-changes.ts`: `prLog(q: Query, env: Env, pr: number, head: string, now: Date): Promise<PrLog | null>`: the cached log for (pr, head), else GitHub's (first 20 commits newest first, first 20 files in GitHub's order, the totals), saved. Null when GitHub settings are missing or GitHub fails (`ConfigError`, any `GitHubError`); nothing is saved then.

- [ ] **Step 1: Failing tests:** `prCommits pages, caps at 250 and answers newest first`; `prCommits takes the login, else the commit author's name`; `prFiles carries additions and deletions`; `prLog reads GitHub once per head and then the cache` (calls counted); `prLog keeps 20 of each with the totals`; `prLog is null without GITHUB_TOKEN, and on a 401, and saves nothing`.
- [ ] **Step 2: Run** `cd core && node --test test/github.test.ts test/review-changes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests and `test/review-build.test.ts` (it uses `prFiles`). Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): commits and file counts per pull request, cached per head`.

### Task 4: The changes read on Production

**Files:**
- Modify: `core/server/review-changes.ts`, `core/server/review.ts` (`GET ?action=changes`; the route list in its header), `core/server/guarded-fetch.ts` (two optional fields)
- Test: `core/test/review-changes.test.ts`, `core/test/security.test.ts` (the guarded fetch's new options)

**Interfaces:**
- Consumes: Task 1 `blocksOf`, `compareBlocks`; Task 2 store; Task 3 `prLog`; `listBoard` (to find the card); `reviewKey`, `KEY_COOKIE`; `reviewOrigin` (auth.ts); `gh(env).refSha('main')`.
- Produces:
  - `guarded-fetch.ts`: `guardedFollow(env, url, init: { headers?; signal?; maxHops?: number; follow?: (from: URL, to: URL) => boolean })`; defaults unchanged (`MAX_HOPS`, every allowed hop followed). A hop `follow` refuses answers null, like a refused hop.
  - `review-changes.ts`:
    - `PAGE_TIMEOUT_MS = 10_000`, `PAGE_BYTES = 2_000_000`, `PAGE_HOPS = 3`
    - `controlCookie(q: Query, path: string): Promise<string>`: for each running A/B test whose `control_path` is `path`, `_4sa_ab_<id>=<variants[0].key>` (the edge middleware's cookie and control), joined with `; `; `''` when none or before the migration.
    - `fetchPage(env: Env, url: string, cookie: string): Promise<{ status: number; html: string } | { error: 'timeout' | 'too_big' | 'off_site' | 'sign_in' | 'failed' }>`: `user-agent: AnalyticsReviewCompare/1`, `accept: text/html`, the cookie header when not empty, `AbortSignal.timeout(PAGE_TIMEOUT_MS)`; `follow` allows the same host or bare and `www`, and refuses any hop whose path starts with `/admin` (`sign_in`); the body is read with a reader and cancelled past `PAGE_BYTES`.
    - `interface ChangesAnswer { page?: PageResult | null; commits: Commit[] | null; commitCount: number; files: FileChange[] | null; fileCount: number; githubUrl: string }`
    - `changesFor(q: Query, env: Env, pr: number, path: string | null, liveOrigin: string, now: Date): Promise<ChangesAnswer | null>`: null when the PR is not on the board, or `path` is neither one of its pages nor `/` on a site-wide card. With no path, `page` is left out.
  - `GET /admin/api/review?action=changes&pr=<n>&path=<p>` (signed in): 200 `{ ok, ...ChangesAnswer }`; 400 for a `pr` that is not a whole number; 404 for null. `liveOrigin` is `new URL(request.url).origin`.
- The page part, in this order:
  1. A shipped card: `readLastChanges`, never a fetch (null when none).
  2. Not on Production (`!isProduction(env)`): `{ state: 'error', message: 'What changed is worked out on the live dashboard.' }`, no fetch. (The review deploy is Task 5's branch, checked before this one.)
  3. `not_built` when the card's `builtHead` is not its `head` or `a_review_site.sha` is null, whatever the pages answer; nothing is fetched or stored.
  4. A stored result for (pr, path, head, `a_review_site.sha`) is answered as is.
  5. Otherwise fetch the live page (`liveOrigin + path`, cookie `controlCookie`) and the review page (`reviewOrigin(env) + path`, cookie `a_review_key=<reviewKey(env, key_gen)>` plus the control cookie). Live 404: `new_page`, bullets one `added` heading per review `h1` and `h2`. Any fetch error or other non-200 is `error` with a sentence naming which site and why (wording is the builder's). Equal blocks: `no_change`. Else `ready`. `others`: the other PRs whose rows for this path have `built_head` set, plus every PR with `site_wide` and `built_head` set, ascending. `behind`: `refSha('main') !== current_main` (false when either is unknown or GitHub fails). `comparedAt`: now. Only `ready`, `new_page` and `no_change` are stored, so a passing failure is tried again on the next read.
- [ ] **Step 1: Failing tests** in `review-changes.test.ts` (PGlite, `syncPrs` and `setReasons` to make PR 7 with page `/about` at head `h7` built, `a_review_site` with `sha = 'gate1'`, `key_gen = 3`, `current_main = 'm1'`; `env.fetch` routes `api.github.com` to `fakeGitHub` and the two page hosts to fixtures; `ANALYTICS_REVIEW_URL = 'https://review.sample.test'`):
  - `a changed page answers its bullets and is stored`: exact bullets; then a second read makes no page request.
  - `a new head or a new build compares again`.
  - `a PR not built at its head is not_built and fetches nothing`.
  - `a live 404 is new_page with one bullet per h1 and h2`.
  - `the same wording is no_change`.
  - `the review fetch carries a_review_key for the current generation and the control cookie; the live fetch only the control cookie` (a running test on `/about` with variants `a`, `b`).
  - `a redirect to /admin on the review site is an error and nothing is compared` (Review Focus 1).
  - `www and bare redirects are followed; another host is refused; a fourth hop is refused`.
  - `a page over 2 MB is an error`; `a fetch that times out is an error and is not stored` (the fake throws a `TimeoutError`).
  - `others names another built PR on the same page and every built site-wide PR`.
  - `behind is true when main moved past current_main`.
  - `a shipped card reads its last stored result and never fetches; with none, page is null`.
  - `no path leaves page out and still answers commits and files`; `GitHub down answers commits null and the page part still works`.
  - `off Production the page part says so and nothing is fetched`.
  - route: `signed out 401`, `pr not a number 400`, `a PR not on the board 404`, `a path that is not its page 404`.
  - security: `guardedFollow with maxHops 3 refuses the fourth`; `follow returning false answers null`.
- [ ] **Step 2: Run** `cd core && node --test test/review-changes.test.ts test/security.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** One page compare per request (the panel asks page by page, Task 8), so fetches cannot pile up past two per open request.
- [ ] **Step 4: Run** the same tests and `test/review.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): what changed on a page, compared on Production and stored`.

### Task 5: The review deploy reads stored results; Preview's flag

**Files:**
- Modify: `core/server/review.ts` (`GET ?action=changes&page=`, `POST ?action=handoff` takes `changes`)
- Test: `core/test/review-changes.test.ts`, `core/test/review.test.ts`

**Interfaces:**
- Consumes: Task 2 `readBuildChanges`.
- Produces:
  - `GET ?action=changes&page=<path>`: on the review deploy, `{ ok, page: PageResult | null }` from `readBuildChanges(VERCEL_GIT_COMMIT_SHA, path)` (null is the spec's `none`, also when the sha is unset). On any other deploy, `{ ok, page: null }`. Never a fetch on either. This branch is checked before Task 4's.
  - `POST ?action=handoff { page, changes?: true }`: with `changes === true` the link's `next` is `<pathOf(page)>?_4sa_changes=1`, so the landing is `<path>?_4sa_changes=1&_4sa_review=1` (`reviewLanding` keeps the query).
- [ ] **Step 1: Failing tests:** `the review deploy answers the stored result of its own build`; `another build's result is not answered`; `no stored result is page null`; `the review deploy never calls fetch` (a fetch that throws); `on Production page= answers null and fetches nothing`; `handoff with changes carries _4sa_changes=1 in next`; `handoff without it is unchanged`.
- [ ] **Step 2: Run** `cd core && node --test test/review-changes.test.ts test/review.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): the review site reads stored changes; Preview's marks flag`.

### Task 6: reasonKind on cards

**Files:**
- Modify: `core/server/review-queue.ts`, `core/server/mcp.ts` (the `list_review_queue` description names the field)
- Test: `core/test/review-queue.test.ts`

**Interfaces:**
- Produces: `type ReasonKind = 'clash' | 'preview_failed' | 'preview_pending'`; `reasonKindOf(reason: string | null): ReasonKind | null`; `PrCard.reasonKind: ReasonKind | null`, set in `listBoard` beside `reason` (only where `reason` is kept: Draft and No page to review). Derived from the stored sentence, so no column is added: a `Clashes with ` prefix is `clash`; `Its own preview build failed` is `preview_failed`; `Its preview is still building` and `A newer version is building` are `preview_pending`; anything else null. The strings are literals here, because `review-build.ts` imports this module.
- [ ] **Step 1: Failing test** `reasonKind follows the build's sentences`: imports `PREVIEW_FAILED`, `PREVIEW_PENDING`, `NEWER_BUILDING`, `WORKFLOWS` from `review-build.ts` and asserts each; `Clashes with #3 in src/a.astro` and `Clashes with main` give `clash`; `WORKFLOWS` gives null. A board card in Draft with a clash reason carries `reasonKind: 'clash'`; one On the review site carries null.
- [ ] **Step 2: Run** `cd core && node --test test/review-queue.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** that test and `test/mcp-review.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): cards say what kind of reason holds them back`.

### Task 7: Moves behind each drop

**Files:**
- Create: `core/server/review-move.ts`
- Modify: `core/server/permissions.ts` (`canApproveReview`), `core/server/auth.ts` (`me` gains `canApproveReview`), `core/server/review.ts` (`POST ?action=move`; `approve` also checks `canApproveReview`)
- Test: `core/test/review-move.test.ts`, `core/test/auth.test.ts`

**Interfaces:**
- Consumes: `listBoard`, `PrCard`, `Column` (review-queue.ts); `BODY_MAX` (review.ts, or moved to `review-move.ts` and re-exported to avoid an import cycle).
- Produces:
  - `permissions.ts`: `canApproveReview(email: string): boolean`, everyone signed in, like the file's other rules.
  - `review-move.ts`:
    - `interface MoveInput { pr: number; head: string; to: Column; note?: string; comments?: number }`
    - `MOVES: Record<Column, Column[]>`: `on_review_site: ['approved', 'needs_changes']`, `approved: ['on_review_site', 'needs_changes']`, `needs_changes: ['approved', 'on_review_site']`, every other column `[]`.
    - `REFUSED: Record<'draft' | 'shipped' | 'no_page', string>`: the three sentences in Global Constraints.
    - `type MoveResult = { ok: true; card: PrCard } | { ok: false; status: 400 | 404 | 409; code: 'head' | 'comments' | 'lane' | 'note' | 'missing'; message: string }`
    - `moveCard(q: Query, input: MoveInput, email: string, now: Date): Promise<MoveResult>`
  - `POST ?action=move` (same origin, signed in, one write toward the 30 a minute, `canApproveReview` else 403): body `MoveInput`; 200 `{ ok, card }`; else the result's status with `{ ok: false, code, message }`.
- Rules. Each move is one SQL statement (CTEs) whose writes all carry `pr = $1 AND head_sha = $2 AND state NOT IN ('shipped', 'removed')`, so a head that moves between the read and the write changes nothing (answered as `head`):
  - The card is read with `listBoard`; missing is 404 `missing`. `input.head !== card.head` is 409 `head`, "This pull request changed. The board has refreshed." A target in `REFUSED` is 409 `lane` with its sentence; any other target not in `MOVES[card.column]` is 409 `lane`. The same column is 200 with no write.
  - A card's comments: open (`NOT resolved AND deleted_at IS NULL`), `on_review` comments whose `keyOf(pathOf(page))` is one of the card's page keys, the set `listBoard` counts. A move that resolves them needs `comments` equal to that count, else 409 `comments`, "New comments came in. The board has refreshed."; resolving sets `resolved_by` to the mover's email, as the Resolve button does.
  - `approved`: from `on_review_site`, approves every open row of the PR (`approved_head = head_sha`, by the name part of the email, as `approvePage`); from `needs_changes`, resolves the comments and approves, in one statement.
  - `on_review_site`: from `approved`, clears every approval; from `needs_changes`, resolves the comments.
  - `needs_changes`: `note` trimmed, 1 to `BODY_MAX` characters, else 400 `note`. Inserts one comment on the card's first page (`pages[0].path`) with `anchor = { "type": "page" }`, `on_review = true` (on Production too: the column counts only review comments, and `postComment` would store false there), author and `author_email` as `postComment` sets them. From `approved` it also clears the approvals in the same statement. A site-wide card with no page is 409 `lane` with the site-wide sentence.
- [ ] **Step 1: Failing tests:** `approve every page at the head`; `a head that moved is refused and nothing changes`; `needs_changes to approved resolves the counted comments and approves`; `a comment count that does not match is refused and nothing is resolved`; `approved to on_review_site takes the approvals off`; `needs_changes to on_review_site resolves only open review comments on the card's pages` (a live comment and another page's comment stay open); `to needs_changes adds one open review comment with a page anchor on the first page, even on Production, and the card is in Needs changes`; `from approved to needs_changes the approvals come off`; `an empty note and a note over BODY_MAX are 400`; `a site-wide card cannot go to needs_changes`; `draft, shipped and no_page targets are refused with their sentences`; `a card in Draft, Shipped or No page to review cannot move`; route: `cross-origin 403`, `signed out 401`, `the 31st write in a minute 429`; auth: `me says canApproveReview for a signed-in person`.
- [ ] **Step 2: Run** `cd core && node --test test/review-move.test.ts test/auth.test.ts test/review.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Update the route list at the top of `review.ts` and `core/server/README.md`'s review section.
- [ ] **Step 4: Run** the same tests and `npm run -s typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(review): move a card between lanes, guarded by its head`.

### Task 8: The board: colours, tags, Preview, What changed, drag and Move to

**Files:**
- Modify: `core/admin/files/page-review-board.js`, `core/admin/files/proto.css` (tokens in `.scope` and `.scope.dark`, `.pill.info`, `rb-` styles), `core/admin/files/admin-data.js` (`P.changes`, `P.moveCard`, `lastMe.canApproveReview`), `core/admin/fixtures/review.mjs` (board data, `changes` answers, `move` mock, smoke shapes), `core/admin/checks/review-board.mjs`

**Interfaces:**
- Consumes: `GET ?action=board` (cards carry `reasonKind`), `GET ?action=changes&pr&path` (Task 4), `POST ?action=handoff { page, changes: true }` (Task 5), `POST ?action=move` (Task 7), `/me` `canApproveReview`.
- Produces, in `admin-data.js`: `P.changes(pr, path)`: `GET review?action=changes&pr=<pr>` plus `&path=<encoded>` when given, read fresh; `P.moveCard(body)`: `P.write('POST', 'review?action=move', body)`.
- Behaviour:
  - Lanes: colour by `[data-rb-lane]` (Global Constraints): a dot and the heading's soft fill; each card a 3px left edge in the lane ink (a pseudo-element, so nothing in the card moves). The lane body stays `--raised`; No page to review unchanged.
  - Tags in order, at most four: kind ("New page" `info`, "Changed page" `neutral`, "Site-wide" `neutral`), "Draft PR", "Clash" (`warn`) for `reasonKind === 'clash'`, "Preview failed" (`bad`) for `preview_failed`, "N comments" (`neutral`) when `openComments > 0`. The "N open comments" / "No open comments" text leaves the card; the reason sentence stays. The panel keeps "Site-wide change: review any page" as its line.
  - Preview on every card but No page to review. On the review site, Needs changes, Approved: open the tab inside the click (as today), `P.changes(pr, firstPath)`, then the handoff with `changes: true`; a site-wide card uses `/`. A failed changes read still hands off. Shipped: `location.origin + firstPath`, no handoff. Draft (clash and preview failed included): disabled, with "Preview opens once this is on the review site." "Open to comment" goes from the card and the panel.
  - The card opens the panel on a click anywhere but its buttons and menu; the title stays the keyboard opener.
  - The panel, per page in order, one request at a time: a loading line, then the state's sentence or the bullets (12, then "and N more changes"), the `others` note, the `behind` sentence, "Compared on <time>", and a Preview for that page. A failed read says so with Retry; the switches still work. Then, once per PR from the first answer: Change log (message's first line, author, how long ago; 20, then a link to `<url>/commits`), Files changed (path and `+a −d`; 20, then "and N more files"), then "See the full diff on GitHub" (`<url>/files`). A site-wide card asks once with no path. A null `commits` or `files` says it could not be read from GitHub.
  - Drag, only when `canApproveReview`: `draggable="true"` on cards whose column has moves (the script keeps its own copy of Task 7's `MOVES`). While dragging, lanes in `MOVES[from]` highlight on hover; every other lane gets `rb-no`, the `none` drop effect (a "not allowed" cursor) and its sentence for Draft, Shipped and No page to review. A drop moves the card at once (busy, so a poll does not redraw), then `P.moveCard({ pr, head, to, ... })`; on 409 `head` or `comments` the board reads again and the card shows the sentence (`data-rb-say`); any other failure puts the card back with the message. Needs changes opens a sheet "What needs changing?" (textarea, Send, Cancel; Cancel puts the card back). From Needs changes: a sheet confirm, "Approve and mark N open comments resolved?" or "Mark N open comments resolved?", sending `comments: N`.
  - "Move to" on each draggable card: a button opening a small menu of "Move to <lane>" for each allowed target; the same calls. Escape closes it and focus returns to the button.
- [ ] **Step 1: Failing checks** in `review-board.mjs`. Fixtures: 102 gets `reasonKind: 'clash'`; a new Draft card 108 with `reasonKind: 'preview_failed'`; 104 keeps 2 comments; `s.board.changes['<pr>:<path>']` answers; `boardMock` answers `move` by Task 7's rules and records it; `s.moveFail`, `s.moveDelay`.
  - colours: each lane's heading fill and card edge are the computed values of its tokens, light and dark; Needs changes and Approved differ; axe 0 in both schemes covers the text contrast.
  - tags: 102 shows "Changed page" and "Clash" (warn); 108 "Preview failed" (bad); 104 "2 comments"; 107 "Site-wide"; no card has more than four; no card shows "open comment" text.
  - Preview: 103 sends `changes?pr=103&path=/guides/sample-new-guide`, then `handoff:{"page":"/guides/sample-new-guide","changes":true}`, and the tab gets the url; 107 hands off `/`; 99 opens `<origin>/contact` with no write; 101 is disabled with the sentence; 106 has none; no "Open to comment" anywhere.
  - panel: a click on 103's page list opens it, a click on its Preview does not; the bullets read exactly `Changed heading: "Old" is now "New"`, `Added paragraph: "<120 characters>..."`, `Removed button: "See pricing"`, `Changed image: a.jpg is now b.jpg`; 14 bullets show 12 and "and 2 more changes"; each state's sentence; the others note; the behind sentence; 22 commits show 20 and a commits link; 23 files show 20, "and 3 more files" and "See the full diff on GitHub"; a failed read shows Retry and the switches still work; a site-wide card asks with no path; hostile HTML in a bullet, a commit message and a file name stays text (`window.__pwned` unset).
  - drag: 103 to Approved writes `move:{"pr":103,"head":"h103","to":"approved"}` and is in Approved before the answer; with `moveFail` 409 `head` it goes back, the sentence shows, and the board was read again; while dragging 103, Draft, Shipped and No page to review carry `rb-no` and their sentences; a drop on Draft writes nothing; 103 to Needs changes opens "What needs changing?", Send writes the note, Cancel writes nothing and the card is back; 104 to Approved confirms "Approve and mark 2 open comments resolved?" and sends `comments: 2`; 104 to On the review site confirms "Mark 2 open comments resolved?".
  - Move to: by keyboard on 105, "Move to On the review site" writes the move; Escape returns focus.
  - with `canApproveReview: false` from `/me`, no card is draggable and no Move to shows.
  - 375px: Move to works, the panel fits, no sideways scroll; axe 0 with the panel and with the menu open; buttons at least 24px; no page or console errors.
  - Rewrite the existing assertions that named "Open to comment", the open comments line and the site-wide sentence pill.
- [ ] **Step 2: Run** `bash ~/.claude/skills/orchestrating-subagents/scripts/heavy.sh env ANALYTICS_TEST_MODULES=<tm>/node_modules node core/admin/check.mjs <outdir>`. Expected: the new board checks FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node core/admin/smoke.mjs` and the check above. Expected: PASS, 0 failures; screenshots `review-board-*.png` in `<outdir>`.
- [ ] **Step 5: Commit** `feat(admin): lane colours, tags, Preview, what changed and moving cards`.

### Task 9: The overlay's marks, and page notes

**Files:**
- Modify: `core/admin/files/review.js`, `core/admin/fixtures/review-host.html` (add blocks with `&amp;`, `&nbsp;`, `<em>`, `<br>`, an image with alt, an image without), `core/admin/checks/review-overlay.mjs`

**Interfaces:**
- Consumes: `GET ?action=changes&page=<location.pathname>` (Task 5), the `_4sa_changes=1` landing flag (Task 5), page-anchored comments (Task 7), `TEXT_MAX` (Task 1, copied as a constant).
- Behaviour:
  - Only when the URL carries `_4sa_changes=1` does the overlay ask for changes; otherwise it makes no such request and draws no marks. It reads them once on load.
  - For each `changed` and `added` bullet, in order: candidates by `what` (heading `h1` to `h6`; paragraph `p, blockquote, figcaption, td, th, dt, dd`; list item `li`; button `button, a[role=button]`; link `a`; image `img` by `alt`, else the file name of `src`), compared by `textContent` with `/\s+/g` collapsed and trimmed; the first unmarked exact match outside the overlay's own UI gets the class `_4sa-rv-changed`. A bullet whose text is `TEXT_MAX` long matches by prefix. Unfound bullets are left alone.
  - The mark's style is one `<style data-review-ui>` in the page's head with the Global Constraints values and `!important`, outline and background only, so no box moves.
  - A changed block's hover or tap shows "Was: <old>" in the shadow root, as text. A chip "N removed" (when `removed > 0`) opens the removed items as a list, as text. A "Show changes" switch in the overlay starts on and turns the marks' style off and on.
  - A comment whose anchor is `{ type: 'page' }` is listed at the top of the panel as a note on the page, never under "Not found on this version", and gets no pin.
- [ ] **Step 1: Failing checks** in `review-overlay.mjs` (the mock answers `changes` for `/garden` with bullets naming the host's own blocks, one bullet that is not on the page, and two removed):
  - with `_4sa_changes=1`: the named blocks, the entity, nbsp, `<em>` and `<br>` cases and both images included, carry the mark; the missing one marks nothing and raises no error; every marked element's bounding box equals its box before the marks.
  - hover on a changed heading shows `Was: <old>`; the chip says "2 removed" and lists both; hostile text in `was` and in a removed item stays text.
  - "Show changes" off removes the outline (computed `outline-style` is `none`), on brings it back.
  - without `_4sa_changes=1`: no `action=changes` request and no marks.
  - a page note shows at the top of the list and not under "Not found on this version".
  - axe 0 with the chip and the list open, light and dark; at 390 the chip and switch are at least 24px.
- [ ] **Step 2: Run** the check command from Task 8. Expected: the new overlay checks FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it again. Expected: PASS, 0 failures.
- [ ] **Step 5: Commit** `feat(review): mark what changed on the review site page`.

### Task 10: Docs, release and the full gate

**Files:**
- Modify: `CHANGELOG.md` (0.18.1), `package.json` (`"version": "0.18.1"`), `INSTALL.md` (section 13: one paragraph on Preview, What changed and moving cards; nothing new to set), `core/server/README.md` (review section: `changes`, `move`, `handoff`'s `changes`, the two tables), `docs/mvp-contract.md` (the new reads and write, `reasonKind`, `canApproveReview`)

- [ ] **Step 1: CHANGELOG 0.18.1.** Added: lane colours, tags, one-click Preview with marks, What changed, change log and files, drag and Move to. The test fix from `fix/tool-count-local-tools` keeps its own line when that branch merges. **Action needed:** run the migration (INSTALL step 3; safe to run twice). No new setting; the existing GitHub token already reads commits and files.
- [ ] **Step 2: Check** no em or en dashes in added lines: `git diff origin/main | grep '^+' | perl -CSD -ne '$n++ if /[\x{2013}\x{2014}]/; END { print $n+0, "\n" }'` prints 0. No client names or domains: fixtures use `sample.test`.
- [ ] **Step 3: Full gate**, each through `heavy.sh`:
  - `cd core && npm run -s typecheck && npm test`
  - root `npm test`
  - `ANALYTICS_TEST_MODULES=/private/tmp/claude-501/-Users-isaacwinters/ce78c996-f990-4fd2-9549-db3ef70004b0/scratchpad/tm/node_modules node core/tracker/test.mjs`
  - `node core/admin/smoke.mjs`
  - `ANALYTICS_TEST_MODULES=<same> node core/admin/check.mjs <outdir>`
  Expected: all pass, 0 check failures, tool count 59.
- [ ] **Step 4: The failure modes, named in the PR description with their tests:** the review deploy never fetches (Task 5); the gate bounce is an error, not a comparison (Task 4); a moved head changes nothing (Task 7); marks never load without `_4sa_changes=1` (Task 9).
- [ ] **Step 5:** A fresh whole-branch review on the top model, focused on the page fetch (redirect rule, size cap, cookies), the move statements and their head guard, and text escaping on the board and in the overlay. Fix, re-run the gate, commit `docs: 0.18.1 review cards`, push the branch and open the PR. No merge or tag without Isaac's yes.
