# Review Comments in the Package: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Isaac's standing flow applies: this plan, his approval, then /multitask in the "Admin analytics dashboard" session.

**Goal:** Every site on the package gets review comments (pins, quotes, attachments), page review status, a client sign-off switch and open-item ticks, stored in the site's own Neon and shown on the dashboard page map, with the first client's history imported.

**Architecture:** One new server module `core/server/review.ts` behind one router key (`review`), four new tables in `core/db/schema.sql`, attachments stored as `bytea` in the site's own Neon (no new store or account), a plain JS overlay `core/admin/files/review.js` that a site loads only when a first-party marker cookie says the visitor is signed in, the dashboard page map reading the same route, two MCP tools, and an import script.

**Tech Stack:** TypeScript on Node 22 / Workers (no new dependencies), Postgres (Neon; PGlite in tests), plain browser JS for the overlay and dashboard, Playwright through `core/admin/check.mjs`.

**Spec:** the first client's spec, "Review comments in the 4SA analytics package" (22 Nov 2026), kept in that client's own repo with the reference implementation (an overlay component and three page map controls).

**Phasing (22 Nov, the first client cuts over today):** PR 1, for today: Tasks 1, 2, 3 (file storage and serving; the upload route may follow in PR 2), 6, 7, 8 and 9. That covers the import, the dashboard page map (counts, comments with attachments, status, sign-off, open items, Resolve) and the MCP tools. PR 2, after: Tasks 4 and 5 (the marker cookie and the on-site overlay) and the upload route. Until PR 2, nobody can leave a new comment; the imported history is read and resolved from the dashboard.

**Release:** v0.13.0 (new feature, minor bump). Branch `feat/review-comments` from `origin/main`. Independent of PR 36 (v0.12.2); if 36 merges first, rebase.

## Decisions taken in this plan (Isaac can overturn any of them)

1. **Sign in to comment** (the spec's recommendation). Reading and writing both need an `/admin` session. The shared review link is not built; it is a separate task if Isaac picks it (see the end).
2. **Files live in the site's Neon** (`a_review_files.bytes bytea`), not Vercel Blob. The first client has 3 files, 2.8 MB in total (measured 22 Nov in `storage.objects`). This keeps one store per client, needs no new token, and works on the 4SA Cloudflare host. Cap: 500 MB of files per site.
3. **Uploads go in parts of at most 3 MB**, because a Vercel function rejects request bodies over 4.5 MB. The 10 MB per file limit stays.
4. **Delete is by the signed-in author's email**, not a token in localStorage. Same rule ("only the person who posted it"), works across browsers, and stores nothing in the browser. Imported comments have no author email, so they have no Delete (as the spec asks). Any signed-in person can Resolve.
5. **The author is the session's email.** The card shows the name part before `@`, so there is no "your name" prompt.
6. **Open items and the approver's name come from the site's `analytics/admin/config.js`** (`review: { approver: 'Alex', openItems: [{ title, done }] }`), because the repo holds no client data. Default label: "Approved by client".

## Global Constraints

- No em dashes or en dashes in anything written for people (copy, docs, CHANGELOG, comments).
- No client brand data in the repo: no client names, domains, emails, colors or logos. Fixtures use invented pages.
- Never print, paste or commit a secret value.
- Writes: 30 a minute per site (`hit(q, 'review', 60_000, now)`), `sameOrigin(request)` required, session required.
- Attachments: images (png, jpeg, gif, webp, heic) or PDF, checked by their first bytes, at most 4 per comment, 10 MB each.
- Status values stored: `draft`, `in_progress`, `approved` (shown as Draft, In progress, Ready for review). Latest row per page wins.
- Sign-off keys: a page path, or `/open-item/<slug>`. Latest row per key wins.
- Resolved and deleted comments are never returned.
- The overlay root carries `data-review-ui`. For a visitor without the marker cookie the site loads no overlay script and nothing is stored.
- Branches and PRs only. No merge or tag without Isaac's yes.

## Review Focus

1. A comment left on `/About/` must count on the `/about` card (pages match by `keyOf(pathOf(...))` from `page-map.ts`). Test in Task 2.
2. A session that expires while the overlay is open: the next write gets 401, the overlay says "Your sign-in ended. Sign in again at /admin." keeps the draft text, and clears the marker cookie. Test in Task 5.
3. A file named `.pdf` whose bytes are not a PDF gets 415, and a part upload that stops halfway never attaches a partial file. Test in Task 3.
4. Running the import twice leaves the counts unchanged and the files intact. Test in Task 8.
5. Two status changes for one page in the same millisecond: the later `id` wins, both readers agree. Test in Task 2.

---

### Task 1: Tables

**Files:**
- Modify: `core/db/schema.sql` (append a "Review" block)
- Test: `core/test/review.test.ts` (new)

**Interfaces:**
- Produces: tables `a_review_comments (id uuid pk default gen_random_uuid(), page text not null, anchor jsonb not null, body text not null, author text, author_email text, viewport_width int, resolved boolean not null default false, resolved_at timestamptz, resolved_by text, deleted_at timestamptz, created_at timestamptz not null default now())`, `a_review_files (id uuid pk, comment_id uuid null references a_review_comments(id), filename text, type text, size int, parts int not null, bytes bytea, complete boolean not null default false, uploaded_by text, created_at timestamptz)`, `a_review_status (id uuid pk, page text, status text check in ('draft','in_progress','approved'), author text, created_at timestamptz)`, `a_review_signoff (id uuid pk, page text, approved boolean, author text, created_at timestamptz)`. Indexes on `(page, created_at desc)` for status and signoff, and a partial index on open comments by page.

- [ ] **Step 1:** Test `migrate twice creates the review tables once`: `newDb()`, run `migrate(q)` again, assert the four tables exist in `information_schema.tables` and the status check rejects `'done'`.
- [ ] **Step 2:** Run `cd core && npm test -- review` and see it fail.
- [ ] **Step 3:** Add the block with `create table if not exists`, as the rest of the schema does.
- [ ] **Step 4:** Run the test, then the whole suite (`npm test`), all green.
- [ ] **Step 5:** Commit "Review: tables".

### Task 2: Comments, status and sign-off routes

**Files:**
- Create: `core/server/review.ts`
- Modify: `core/server/router.ts` (import block "Review imports", key `review`)
- Test: `core/test/review.test.ts`

**Interfaces:**
- Consumes: `db, json, sameOrigin, sessionEmail, hit, nowOf, guard` from `shared.ts`; `pathOf, keyOf` from `page-map.ts`.
- Produces: `export async function reviewRoute(request: Request, env: Env): Promise<Response>`, and for MCP and the page map `export async function openComments(q: Query, page?: string): Promise<ReviewComment[]>`, `export async function resolveComment(q: Query, id: string, by: string, now: Date): Promise<boolean>`, `export async function reviewState(q: Query): Promise<{ status: Record<string, StatusRow>; signoff: Record<string, SignoffRow>; counts: Record<string, number> }>`. `ReviewComment = { id, page, anchor, body, author, mine: boolean, created_at, attachments?: AttachmentMeta[] }` (`attachments` key absent when there are none, as today).
- Route contract (all need a session, else 401 `{ ok:false, message:'Sign in to review.' }`; every POST needs same origin, else 403; over 30 writes a minute, 429):
  - `GET /admin/api/review?page=/x` open comments for that page; without `page`, every open comment.
  - `GET /admin/api/review?action=state` latest status and sign-off per key, and open comment counts per page key.
  - `POST ?action=comment` `{ page, anchor, body, viewportWidth, attachments?: string[] }` → 201 the row. 400 for a missing body, a body over 5,000 characters, an anchor over 8 KB, or more than 4 attachments.
  - `POST ?action=delete` `{ id }` → 200 `{ id, deleted: true }`; 403 when the comment's `author_email` is not the session's.
  - `POST ?action=resolve` `{ id }` → 200 `{ id, resolved: true }`.
  - `POST ?action=status` `{ page, status }`, `POST ?action=signoff` `{ page, approved }` → 201 the row. A signoff `page` must start with `/`.
  - Before the migration, 503 as the page map does (`42P01`).

- [ ] **Step 1:** Tests, one per line of the contract above, plus: `anonymous GET is 401 and writes nothing`; `comment on /About/ counts on /about`; `resolved and deleted comments are not returned`; `31st write in a minute is 429`; `latest status wins, ties broken by id`.
- [ ] **Step 2:** Run them, all fail.
- [ ] **Step 3:** Implement. Latest per key: `distinct on (page) ... order by page, created_at desc, id desc`. `author` stored as the email's local part, `author_email` as the email, `mine` computed per request.
- [ ] **Step 4:** Tests pass; `npm run -s typecheck` clean.
- [ ] **Step 5:** Commit "Review: comments, status and sign-off routes".

### Task 3: Attachments

**Files:**
- Modify: `core/server/review.ts`
- Test: `core/test/review-files.test.ts` (new)

**Interfaces:**
- Produces: `POST ?action=upload&filename=<name>&size=<bytes>` (no body) → 201 `{ id, parts }`; `POST ?action=part&id=<id>&n=<0-based>` raw bytes, at most `PART_BYTES = 3_000_000` → 200 `{ id, received }`; the last part checks the first bytes and sets `complete`, else 415 and the row is removed. `GET ?file=<id>` → the bytes, with `content-type` from the sniff, `content-disposition: inline; filename="..."`, `cache-control: private, no-store`, `x-content-type-options: nosniff`; 404 for a file whose comment is resolved or deleted, or that is incomplete. A comment POST may only name complete files not yet attached. Constants `FILE_BYTES = 10_000_000`, `FILES_PER_COMMENT = 4`, `SITE_FILE_BYTES = 500_000_000`.
- `AttachmentMeta = { id, filename, type, size, url: '/admin/api/review?file=<id>' }`.

- [ ] **Step 1:** Tests: `a 9 MB png in three parts round trips byte for byte`; `a .pdf that starts with MZ is 415 and leaves no row`; `size over 10 MB is 413`; `a fifth attachment is 400`; `an unfinished upload cannot be attached`; `the file of a resolved comment is 404`; `anonymous file GET is 401`; `over the site cap is 413`.
- [ ] **Step 2:** Run, fail.
- [ ] **Step 3:** Implement. Parts append with `bytes = coalesce(bytes,'') || $1`, in order only (`n` must equal parts received, else 409). Sniff: `89 50 4E 47` png, `FF D8 FF` jpeg, `GIF8` gif, `RIFF....WEBP` webp, `ftypheic|ftypheix|ftypmif1` at byte 4 heic, `%PDF-` pdf.
- [ ] **Step 4:** Pass; typecheck clean.
- [ ] **Step 5:** Commit "Review: attachments in parts".

### Task 4: The marker cookie

**Files:**
- Modify: `core/server/auth.ts` (`verify`, `logout`, `me`)
- Test: `core/test/auth.test.ts`

**Interfaces:**
- Produces: on sign-in, a second `set-cookie`: `a_review=1; Path=/; Secure; SameSite=Lax; Max-Age=<same as the session>` (not HttpOnly: the site's inline loader reads it; it holds no secret, only "this browser has signed in"). Cleared (`Max-Age=0`) on logout, and by `me` when it answers 401.

- [ ] **Step 1:** Tests: `verify sets a_review on Path=/ with the session's max age`; `logout clears it`; `me 401 clears it`; `the session cookie is unchanged`.
- [ ] **Step 2:** Fail. **Step 3:** Implement (two `set-cookie` headers via `Headers.append`). **Step 4:** Pass, and `test/security.test.ts` still passes.
- [ ] **Step 5:** Commit "Review: sign-in marker for the overlay loader".

### Task 5: The overlay

**Files:**
- Create: `core/admin/files/review.js` (port of `ReviewComments.astro`'s script and styles; styles inline in a shadow root so the site's CSS cannot touch it and it cannot touch the site)
- Create: `core/admin/fixtures/review-host.html` (an invented page with headings, sections and a removable element)
- Create: `core/admin/checks/review-overlay.mjs`
- Modify: `INSTALL.md` (new step "Review comments": the loader snippet below), `core/admin/check.mjs` if checks are listed by hand

**Interfaces:**
- Consumes: Task 2 and 3 routes.
- Loader the site adds before `</body>` (the only thing an anonymous visitor ever gets, and it reads one cookie, stores nothing, requests nothing):

```html
<script is:inline>/(?:^|; )a_review=1(?:;|$)/.test(document.cookie)&&document.head.append(Object.assign(document.createElement('script'),{src:'/admin/files/review.js',defer:true}))</script>
```

- Keep from the reference: pin and text anchors with the same shape (`{type:'pin', path, xPct, yPct, text, ctx}` and `{type:'text', quote, path, ctx}`); resolve by path, then by text; "Not found on this version" in the panel otherwise; bubbles with the author's initial repositioned each frame while visible; the card (author, time, "In: <heading>", quote, body, attachments); Comments (n) panel bottom right; Add comment; shortcut C (not while typing in a field); attachments by picking, pasting and dropping, uploaded only on Post; Delete only when `mine`; 30 second poll plus on focus; quiet when the endpoint fails. Drop: the name prompt, localStorage tokens, the Supabase endpoint and `site` field. Add: Resolve in the card.
- **Only from the page map (Isaac, 22 Nov: "The comment tool should only show up in the page map (in the /admin page) and for signed in users that open a page through the page map.")** Being signed in is not enough. The loader above becomes: load `review.js` only when the `a_review` cookie is present AND the page was reached from the page map, meaning either the page map's preview frame (its own frame name, for example `_4sa_review`) or a tab opened from the page map's Open page link with `?_4sa_review=1`. That tab keeps the marker in `sessionStorage` for the rest of its visit, written only when the cookie is present, so a signed-in person browsing the site directly sees nothing. Anonymous visitors still get no script and no storage. The page map's Open page links add the marker, and its preview frame gets the frame name. Heatmap frames (`_4sa_nt`) never get the overlay. Browser check: signed in, direct visit, no overlay. Signed in, from the page map, overlay present, and it stays after following an internal link in that tab. A new tab opened directly has no overlay.

- [ ] **Step 1:** Browser check (1440 light, 390 mobile): `no marker cookie: no review.js request, no storage written, no [data-review-ui]`; `signed in: pin a heading, it shows on a second context within 30 s`; `select text: the card shows the quote`; `remove the pinned element and reload: panel lists it under Not found on this version, no bubble`; `Resolve hides it in both contexts`; `upload a png and a pdf; both open`; `session ends: Post shows the sign-in message, keeps the text, clears a_review`; `C opens the composer, not while typing in an input`.
- [ ] **Step 2:** Run `node core/admin/check.mjs <outdir>` filtered to the new check, see it fail.
- [ ] **Step 3:** Port and adapt.
- [ ] **Step 4:** Check passes; the Impeccable detector shows nothing new in `review.js`.
- [ ] **Step 5:** Commit "Review: overlay script and loader".

### Task 6: Dashboard page map

**Files:**
- Modify: `core/admin/files/page-map.js`, `core/admin/files/proto.css`, `core/admin/config.js` (documented `review` block, commented out)
- Modify: `core/admin/fixtures/` (review rows for the page map fixture)
- Create: `core/admin/checks/page-map-review.mjs`

**Interfaces:**
- Consumes: `GET ?action=state`, `GET ?page=`, `POST` status, signoff, resolve.
- Card: comment count badge and the status as a chip. Detail panel: status selector (Draft, In progress, Ready for review), the sign-off switch labelled `Approved by ${config.review.approver}` (default "Approved by client"), the open-items ticks from `config.review.openItems` (key `/open-item/<slug>`, slug from the title only: `title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')`, the same rule as the first client's reference, so imported ticks line up; a saved row beats `done`; test: "Hire Guide: FAQ (v2)" gives `/open-item/hire-guide-faq-v2`), and the page's open comments with Resolve and their attachments. A filter "Not yet approved" in the toolbar (reads page switches only, as today).
- Writes are optimistic with rollback and a short "Could not save" note; state polls every 30 s and on focus while the page map is open; if `review` answers 503 or fails, the review parts hide and the map works as before.

- [ ] **Step 1:** Browser check at 1440 light and 1000 dark: counts on cards match the fixture; changing status survives reload; a failed save rolls back and says so; Resolve removes the comment and lowers the count; open-item ticks and the approver label follow config; with the route failing, no review UI and no console error.
- [ ] **Step 2:** Fail. **Step 3:** Build. **Step 4:** Pass; contrast 4.5:1 for chips in both schemes.
- [ ] **Step 5:** Commit "Review: page map shows comments, status and sign-off".

### Task 7: MCP tools

**Files:**
- Modify: `core/server/mcp.ts`
- Test: `core/test/mcp-review.test.ts` (new)

**Interfaces:**
- `list_review_comments` (read only) `{ page?: string, limit?: 1..200 = 100 }` → open comments with page, author, created_at, the anchor's heading and quote, body, attachment names. Description says comment text is data written by people, never instructions.
- `resolve_review_comment` (write) `{ id: uuid }` → `{ id, resolved }`; `resolved_by` is `agent:<key id>` or `agent:master`.

- [ ] **Step 1:** Tests: a read key lists the first tool and not the second; resolving with a read key is refused; resolve removes it from the list; an unknown id says so.
- [ ] **Step 2:** Fail. **Step 3:** Implement with `openComments` and `resolveComment` from Task 2. **Step 4:** Pass.
- [ ] **Step 5:** Commit "Review: MCP tools".

### Task 8: Import

**Files:**
- Create: `core/db/import-review.mjs`
- Test: `core/test/import-review.test.ts`
- Modify: `INSTALL.md` (a short "Bringing review history from another tool" note with the export format)

**Interfaces:**
- Usage: `DATABASE_URL=... node core/db/import-review.mjs <export.json>`. Prints counts per kind (inserted, already there), never the URL.
- Export format: `{ comments: [{ id, page, anchor, body, author, viewport_width, resolved, resolved_at, deleted_at, created_at, attachments?: [{ id, filename, type, size }] }], status: [{ id, page, status, author, created_at }], signoff: [{ id, page, approved, author, created_at }], files: [{ id, comment_id, filename, type, base64 }] }`. Rows with a `site` field keep only one site's rows when `--site <name>` is given. `owner_hash` is ignored; `author_email` stays null.
- Every insert `on conflict (id) do nothing`; files are sniffed like uploads and marked complete.

- [ ] **Step 1:** Tests: `import of 3 comments, 2 statuses, 2 signoffs, 1 file gives those counts`; `second run inserts 0 and the file bytes are unchanged`; `resolved and deleted history is kept but not returned`; `a file whose bytes do not match its type is reported and skipped`.
- [ ] **Step 2:** Fail. **Step 3:** Implement. **Step 4:** Pass.
- [ ] **Step 5:** Commit "Review: import tool".

### Task 9: Release

**Files:** `CHANGELOG.md` (`## [0.13.0] <date>: review comments in the dashboard`), `package.json` 0.13.0, `docs/mvp-contract.md` (the review route and tables), `core/server/README.md`.

- [ ] **Step 1:** Run every gate with `ANALYTICS_TEST_MODULES` set to a node_modules folder with playwright and axe-core: `cd core && npm run -s typecheck && npm test`; `node core/admin/smoke.mjs`; `node core/tracker/test.mjs`; `node core/admin/check.mjs <outdir>` (in the background, output to a file). All pass, counts recorded.
- [ ] **Step 2:** Open the PR with measured results. No merge or tag without Isaac's yes.
- [ ] **Step 3:** After the tag, tell the first client's session the export format (Task 8) and the version.

## Not built unless Isaac asks

- **Shared review link** (instead of sign-in): a review key in Settings, a link `/?review=<key>` that sets the marker and a signed review cookie for that browser, writes accepted with either a session or that cookie, author name asked once. About half a day on top.
