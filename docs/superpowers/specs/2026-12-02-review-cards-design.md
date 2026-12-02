# Review board cards: stage colours, tags, one-click preview, what changed

Status: draft for Isaac's approval, 2 December 2026. Target release: 0.18.1, together with the already-made test fix that checks core tools by name (branch
fix/tool-count-local-tools), which is not part of this design.

## Intent

Isaac, from a client site session, for every site: "can we add simple colors to the different review stages? Lets make this
standard ... lets also make the cards a little richer with simple tags and one-click preview. clicking on card should
show change log/simple diff".

Asked who reads the change panel: "clients and our team". Then: "lets just make the diff a simple bullet list. If the
change is wording on an existing page (for example), can we also highlight it in the live preview page so its easy to
distinguish?"

The why, as far as he said it: the board should read at a glance (colour per stage), a card should say what it is
without opening it (tags), the page should be one click away (preview), and anyone, client or team, should see what a
pull request changed in plain words, then see those same changes marked on the page itself.

## Goals

1. **A colour per stage**, the same on every site, built from the dashboard's status colours plus one new blue, with
   light and dark values. The site accent is not used: a site whose brand is green or red would make On the review site
   look like Approved or like an error, and the default accent is grey, which would look like Draft.

   | Lane | Colour |
   |---|---|
   | Draft | neutral grey (`--ink-2` on `--t3`, `--t8` in dark, as in the mockup) |
   | On the review site | blue, new tokens `--info` and `--info-soft` (hue about 250, light and dark like `--good`) |
   | Needs changes | amber (`--warn-ink`, `--warn-soft`) |
   | Approved | green (`--good`, `--good-soft`) |
   | Shipped | green at rest: `--good` ink at reduced strength on `--raised`, so Approved stays the louder green |
   | No page to review | unchanged: dashed and muted, no colour |

   The colour shows on the lane heading (a dot and the heading's soft fill) and as a 3px left edge on each card in that
   lane. The lane body stays `--raised`. Colour is never the only signal: the lane name stays on screen, and the card's
   panel names its stage. Contrast of every ink on its fill meets WCAG AA in light and dark.

2. **Tags on each card**, small pills, at most four, in this order:
   - New page, Changed page, or Site-wide (exists today);
   - Draft PR (exists today);
   - Clash, in amber, when the pull request is held off the review site because it conflicts with another (today this
     is only the reason sentence);
   - Preview failed, in red, when its own preview build failed (today only the reason sentence);
   - a comment count, "3 comments", when there are open comments (today a line of text; the line goes).
   The reason sentence stays on the card for Clash and Preview failed, because it says what to do.

3. **One click to the page.** Every card gets a Preview button.
   - On the review site, Needs changes, Approved: opens the card's first page on the review site, signed in through the
     existing one-time handoff link, with changes highlighted (goal 5). The panel lists each page with its own Preview.
     A site-wide card opens the review site's home page.
   - Shipped: opens the live page (no handoff, no highlights).
   - Draft, and a card held off the review site: the button is shown disabled with the line "Preview opens once this is
     on the review site." A pull request's own Vercel preview is not used, because it can sit behind Vercel's sign-in,
     which would stop a client.
   - No page to review: no Preview button.
   "Open to comment" goes: Preview replaces it, and commenting is the overlay on the page it opens.

4. **Click a card for what changed.** The whole card (not only the title) opens the existing side panel. The panel keeps
   what it has (pages, approval switches, the link to the pull request) and adds, per page:
   - **What changed**: a plain bullet list, for clients and team alike. One bullet per change, at most 12, then
     "and N more changes":
     - Changed heading: "Book a free consult" is now "Book a free strategy call"
     - Added paragraph: "We work with founders who..." (first 120 characters)
     - Removed button: "See pricing"
     - Changed image: team-photo.jpg is now team-2026.jpg (by alt text when it has one, else the file name)
     - A new page: "New page" and one bullet per main heading (h1, h2).
     - Files changed but no wording or image did: "No wording changed. Styling or layout changed."
     - Not built yet: "What changed shows once this page is on the review site."
   - When another open pull request also changes the same page, the list says so above the bullets ("This page also has
     changes from #184"), because the review site holds both.
   Then, once per pull request:
   - **Change log**: one bullet per commit, newest first: its message's first line, author and how long ago. At most 20,
     then a link to the rest on GitHub.
   - **Files changed**: one bullet per file: its path and "+12 −3". At most 20, then "and N more files". Then "See the
     full diff on GitHub". No code is shown in the dashboard.

5. **Changes highlighted on the review site page.** When a page is opened from Preview, the on-site overlay (review.js)
   marks what changed:
   - each changed or added block (heading, paragraph, list item, button, link, image) gets a soft blue background and
     outline, in the `--info` colours (fixed values in the overlay, which does not load proto.css);
   - hovering or tapping a changed block shows "Was: <old wording>";
   - removed items cannot be marked on the page, so a small chip in the overlay's corner says "2 removed" and opens them
     as a list;
   - a "Show changes" switch in the overlay turns the marks off and on; it starts on when the page came from Preview.
   A change that cannot be found on the page (for example text built by a script after load) stays in the panel's list
   only. Marks never appear on the live site, and never for a visitor who is not signed in.

6. **Drag a card to another lane to change its stage**, like a Notion board. Isaac: "let me drag cards between statues
   to update (notion kanban style)". A lane today is worked out from facts, so a drop does the thing that puts the card
   in that lane, and the board then reads it back. The card moves at once and moves back, with a sentence, if the
   change fails.

   | Drop on | What it does | Allowed from |
   |---|---|---|
   | Approved | approves every page of the pull request at its head, as the approval switches do | On the review site; Needs changes after a confirm (below) |
   | On the review site | from Approved: takes the approvals off. From Needs changes: marks its open comments resolved, after a confirm that lists how many | Approved, Needs changes |
   | Needs changes | opens a short box, "What needs changing?"; sending it adds an open comment on the card's first page (not pinned to a spot), which is what puts the card there | On the review site, Approved |
   | Draft, Shipped, No page to review | refused, the card goes back, and a sentence says why: Draft and No page to review come from GitHub; Shipped means the pull request is merged, which happens in GitHub on the Owner's yes | nowhere |

   - From Needs changes to Approved: a confirm, "Approve and mark 4 open comments resolved?". Without the confirm the
     card would stay in Needs changes, because open comments decide that lane.
   - Lanes that refuse a drop show it while dragging (no highlight, a "not allowed" cursor), so nobody drops in vain.
   - Only someone who may approve can drag; for anyone else cards do not drag.
   - The same moves are in a "Move to" menu on each card, for the keyboard and for phones, where dragging is awkward.
   - A drop acts on the pull request as it was when the board was read. If its head moved since, the drop is refused
     with "This pull request changed. The board has refreshed.", as approvals are tied to a head today.

## Non-goals

- A code diff viewer. Files are a bullet list and a link to GitHub.
- AI-written summaries. The bullets come from comparing the two pages, so they are exact and cost nothing.
- Word-by-word marks inside a block. A block is marked as changed and the old wording sits in "Was:".
- New agent tools. The tool list stays as it is.
- Changes to how pull requests are picked or built. Merging, or marking a pull request draft or ready, from the board.

## Anti-goals

- A client sees code, a file path in place of wording, or a GitHub sign-in to understand a change.
- Anything shows or changes on the live site.
- The review gate key, or any token, reaches a browser.
- A new setting, a new deploy, or a new package for a site to install.

## Approaches considered

- **A. Compare the pages as visitors see them (chosen).** The dashboard fetches the live page and the review site page,
  takes their visible blocks, and compares them. It catches wording wherever it lives (components, data files, a CMS
  feed, shared blocks), and the same comparison drives the bullets and the marks on the page. It only works once the
  page is on the review site, which is when the client needs it.
- **B. Read the wording out of the code.** GitHub's line changes with the markup stripped. Works on drafts and costs
  little, but on Astro sites much of the text lives in components, props and JSON, so it would show stray code or miss
  changes, and it cannot place a mark on the page. Rejected.
- **A code diff panel**, the first idea for the team view. Isaac chose a bullet list instead.

## How it works

### The comparison (server)

- A new read, `GET /admin/api/review?action=changes&pr=<n>&path=<path>` (signed in, any role that can see the board),
  answers `{ ok, page: { state, bullets, removed, others }, commits, files, githubUrl }`:
  - `state`: `ready`, `new_page`, `not_built`, `no_change` (files changed, no wording or image did), or `error` with a
    plain sentence.
  - `bullets`: `[{ change: 'changed' | 'added' | 'removed', what: 'heading' | 'paragraph' | 'list item' | 'button' |
    'link' | 'image', text, was? }]`, page order.
  - `others`: other pull request numbers in the same build that also change this path, plus every site-wide pull
    request in that build (a nav or footer change shows on every page), each named in the note above the bullets.
  - `behind`: true when main has moved past the commit the review build was made from (`build_main`). The panel then
    says "The review site is catching up with the live site. Some changes below may be the live site's own." (my call)
  - `commits`: `[{ sha, message, author, at }]`; `files`: `[{ name, status, additions, deletions }]`.
  With no `path` (a site-wide card) the page part is left out.
- **Only Production compares.** (my call) The review deploy never fetches pages: it has neither the review address nor a
  reliable live address. Production computes, and stores the page result in the shared database keyed by the review
  build commit. On the review deploy (`ANALYTICS_REVIEW_SITE=1`), `GET ?action=changes&page=<path>` reads the stored
  result for its own build (`VERCEL_GIT_COMMIT_SHA`) and that path, and answers `none` when there is none. Preview on
  the board asks for the page's changes before it makes the handoff link, so a page opened from Preview always has a
  stored result. A page reached any other way shows no marks.
- **Fetching.** (my call on the live address) The live page from the origin of the request itself: the board is read
  on Production, which is served from the live site's own host. The review page from `ANALYTICS_REVIEW_URL`. Both
  through the existing guarded fetch, 10 seconds each, at most 2 MB, following at most 3 redirects within the same host
  or between the bare domain and its `www`. The review fetch carries the `a_review_key` cookie for the current key
  generation, made on the server; the key never leaves it. A live 404 means `new_page`.
- **Not built.** (my call) `not_built` whenever the pull request is not in the current confirmed build at its head
  (`built_head` is not the head), whatever the pages answer. That includes a pull request whose newer version is still
  building; its card is in Draft anyway.
- **Pages that change on every load.** (my call) Both fetches carry the core A/B test's assignment cookie for the control
  variant, so a running core test never shows as a change. Anything else that varies by request (a site's own split
  test, a date, a rotating quote) is accepted as noise; the panel's note "Compared on <time>" sets that expectation.
- **Blocks.** From each page's HTML, outside `script`, `style`, `noscript`, `template` and `svg`: headings h1 to h6,
  `p`, `li`, `blockquote`, `figcaption`, `td`, `dt`, `dd`, buttons, links with their own text, and images (alt, else
  file name). Text is whitespace-collapsed; empty blocks are dropped. No HTML package: a small tokenizer in core, as
  github.ts is a small client with no package.
- **Compare.** A longest-common-subsequence diff over the block sequences, keyed by kind and text. A removed block
  followed by an added block of the same kind becomes one `changed` bullet with `was`.
- **Stored results.** (my call) The result is stored per (pr, path, the PR's head, the review build's commit) and reused
  until either moves. Results are kept, not thrown away: when a pull request merges, its last result before the merge
  is what its Shipped card shows, kept for the 14 days a Shipped card stays on the board. A Shipped card with no stored
  result shows the change log and files only. Commits and files come from GitHub (`/pulls/{n}/commits`, and `/pulls/{n}/files`, which `prFiles` already
  reads; it gains the additions and deletions counts) and are cached per head the same way.
- **Card data.** Each card gains `reasonKind` (`clash`, `preview_failed`, `preview_pending`, or null), set where the
  reason sentence is set today, so the board can show the Clash and Preview failed tags without reading the sentence.

### The board (page-review-board.js, proto.css)

- Lane colours from goal 1, as CSS on `[data-rb-lane]`.
- Tags from goal 2; the comment line goes.
- Preview button from goal 3, using the existing handoff call with the page, plus a flag that turns the marks on.
- The panel opens from anywhere on the card except its buttons, and loads `action=changes` when it opens, per page, with
  a loading line, then the bullets. A failed load says so and offers Retry; the rest of the panel still works.

### The overlay (review.js, review site only)

- When the page came from Preview, the overlay reads `?action=changes&page=<path>`, finds each changed or added block
  by its kind and exact text (the first not-yet-marked match in page order), and marks it as in goal 5. Images are found
  by alt or file name.
- The marks are an outline and a background on the element, added by a class the overlay owns and removed by the switch.
  They never change the page's layout (no inserted boxes; outline, not border).

## Constraints

- Every rule in the repo's AGENTS.md: no client names or data in the repo, no secrets printed, no em or en dashes in
  anything people read, branches and pull requests only, no merge or tag without Isaac's yes.
- No new package, no new setting, no GitHub Actions.
- Admin files stay plain scripts with no imports, as today.
- Everything a page sends back (titles, wording, alt text, file names, commit messages) is shown as text, escaped, never
  as HTML, in the board and in the overlay.
- Works at phone width: the panel is already a sheet on narrow screens; bullets wrap.
- Checks run headless only.

## Left to the builder

- Exact tag and button copy beyond what is written here, the loading line, the order of the cache key's columns, and
  where the tokenizer lives.
- Whether the cache is a new table or columns on `a_review_queue` (a new table is the likely fit, since it is per path
  and per build).
- How to keep the page fetches from piling up when many panels open at once (a per-request limit is enough).
