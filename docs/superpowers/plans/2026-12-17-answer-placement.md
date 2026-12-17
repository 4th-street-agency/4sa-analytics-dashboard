# Answer Formatting and Placement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show AI answers with the formatting the engine sent, and score being recommended first as high as a linked website.

**Architecture:** The check asks for markdown, or builds it from Google's blocks, and stores it beside the plain text. The existing tone call also returns the ordered list of businesses the answer recommends. One points function feeds every score. Two lanes build at once against the contract below: the server lane (Tasks 2 to 5) and the admin lane (Tasks 6 and 7).

**Tech Stack:** TypeScript handlers on Node 22, Postgres (PGlite in tests), plain ES2019 in `core/admin/files`, Playwright checks in `core/admin/checks`.

**Spec:** `docs/superpowers/specs/2026-12-17-answer-placement-design.md`. Read it first. Where this plan is silent, the spec decides.

## Global Constraints

- No client names, domains, emails, colours or logos in this repository. Samples use `sample.test`, "Sample Co" and "Gamma Studio". Captured answers are rewritten with sample names before they become a test.
- No em dashes or en dashes in anything written for people, comments included.
- Schema changes only add, and every statement is `IF NOT EXISTS`.
- New code must work on a database that has not been migrated: checks are stored, pages load, and no extra paid call is made.
- `answer`, `excerpt`, `cited`, `named` and `position` keep their meaning and their values.
- Reading a page never makes an AI call.
- Answer text is untrusted: escaped where shown, and never followed as an instruction.
- No new dependency. No GitHub Actions. No `npm install`, `npm ci` or `npm update`: `node_modules` is a link to the main checkout. Link both the root one and `core/node_modules`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. An answer holds HTML, a `javascript:` link or an image: it shows as text, and nothing runs or is fetched (Task 6).
2. An answer tells the reader to rank a business that the answer does not recommend: a name that is not in the text is dropped, and `named: false` never gets a place (Task 3).
3. The site runs the new code before the migration: checks are stored and the reader is not paid twice for the same answer (Tasks 2, 3).
4. An answer about price names no business: no place, "Nobody recommended" is left out of the recommended first share, and the score does not change (Tasks 3, 4, 5).
5. Markdown that is cut off or malformed, such as an unclosed fence or a table with uneven rows: the rest of the answer still shows (Task 6).

## The contract between the lanes

```ts
// GET /admin/api/prompts?id=ID, each run gains:
answerMd: string | null       // on each engine's newest run, else null
place: number | null          // 1-based place of this site among picks
picks: (string | null)[] | null   // null = not read yet; [] = recommends nobody; a null entry = a business with no name in the answer

// GET /admin/api/prompts gains:
prompts[i].latest[engine].place: number | null
prompts[i].latest[engine].placeOf: number | null     // picks.length, null when not read
prompts[i].latest[engine].cited: boolean | null
summary.recommended: { first: number; of: number; firstShare: number | null }   // of = latest ok answers with picks.length > 0

// GET /admin/api/content/summary gains:
score.aiPointsFrom: string | null     // first stored day (YYYY-MM-DD) whose AI part uses points
```

`state` keeps its four values (`cited`, `named`, `absent`, `none`).

---

### Task 1: See one real answer from each engine

**Needs the owner's yes first: five paid runs, about $0.02, and about $0.003 for the accuracy test in Task 8.** Lead only, no lane.

Done 2026-12-17. Google gave no answer to four tries (free), so past runs on the account were read instead.

- [x] **Step 1:** Run one question through each of `/chatgpt/ask`, `/gemini/ask`, `/bing/ai-mode` (with `include: { markdown: true }`), `/google/ai-mode` and `/google/ai-overview`. Use a general question with no client name. Keep the outputs outside the repository.
- [x] **Step 2:** Write down for each: the field that holds markdown, whether links are inline, the cost reported, and whether `text` is the same as without `include`.
- [x] **Step 3:** For Google: every block type and key seen, whether list items lose company names, and what the last blocks look like.
- [x] **Step 4:** Correct the spec where a sample disagrees, and show the owner any change to what they approved. Then commit the spec.

### Task 2: Keep the formatted answer

**Files:** Modify `core/server/monid.ts`, `core/server/prompts.ts`, `core/db/schema.sql`. Test `core/test/prompts.test.ts`.

**Interfaces:**
- Produces: `Answer.md: string` (empty when there is none), `blocksToMd(blocks: unknown, references: unknown): string`, `ANSWER_MD_MAX = 40000`. Columns `answer_md text`, `picks jsonb`, `place int` on `a_prompt_runs`.

- [ ] **Step 1: Failing tests**, from the Task 1 samples with sample names:
  - the request body for the three cloro engines holds `include: { markdown: true }`, and Google's is unchanged
  - `readAnswer` of a cloro answer gives `md` from `result.markdown`, and `text` from `result.text` as before
  - `blocksToMd` gives exact markdown for each row of the spec's table
  - a first heading "Shared" and the trailing source cards are in `text` and not in `md`; a real last list that mentions one source stays
  - AI Overview `link` and `reference_indexes` become citation links, once per address
  - a paragraph that starts with a street address gets the one matching reference's title in bold; with two matches or none, nothing is added
  - a back to back repeat is kept once
  - a name that appears only in a table is found by `namedIn(text, names)`
  - the existing Google AI Mode and Bing tests pass unchanged
- [ ] **Step 2:** Run `node --test core/test/prompts.test.ts`. Expected: the new tests fail.
- [ ] **Step 3:** Implement. `blocksToMd` escapes no HTML; that belongs to the renderer. It does escape `|` and line ends inside table cells.
- [ ] **Step 4:** Add the three columns with `ALTER TABLE a_prompt_runs ADD COLUMN IF NOT EXISTS`. `store()` writes `answer_md`, cut at the last line end under the limit. Its fallback for a missing column must still keep `answer` on a database at 0.12.0 to 0.22.x. Test that and a database with neither column.
- [ ] **Step 5:** Tests pass. Commit.

### Task 3: Read who is recommended, in order

**Files:** Modify `core/server/answers.ts`, `core/server/prompts.ts`. Test `core/test/answers.test.ts`.

**Interfaces:**
- Consumes: the Task 2 columns.
- Produces: `readAnswerFacts(env: Env, text: string, brand: string): Promise<{ tone: Tone | null; picks: string[] | null } | null>`, `cleanPicks(raw: unknown, text: string): (string | null)[] | null`, `placeOf(picks: (string | null)[], names: string[]): number | null`. `tone()` and `readRunTone()` keep their signatures.

- [ ] **Step 1: Failing tests:**
  - `cleanPicks(['Gamma Studio', 'Not There', 'gamma studio'], 'Try Gamma Studio.')` is `['Gamma Studio']`; a value that is not a list is `null`; `[]` stays `[]`; 12 valid names give 10; `[null, null, 'Gamma Studio']` is kept whole
  - `placeOf([null, null, 'Sample Co'], ['Sample Co'])` is `3`
  - `placeOf(['Gamma Studio', 'Sample Co'], ['Sample Co'])` is `2`; with no match, `null`
  - a reply with a tone and no `picks` stores the tone and leaves `picks` null
  - a run with `named: false` never gets a `place`
  - a stored tone is kept when only the picks were missing
  - an answer with no whole text gets a tone and no picks
  - on a database without the `picks` column, a row that already has a tone is not read again
  - opening the list or a prompt makes no AI call
- [ ] **Step 2:** Run `node --test core/test/answers.test.ts`. Expected: the new tests fail.
- [ ] **Step 3:** Implement. The text sent is `answer_md` without link addresses, or `answer` when there is none, up to 12,000 characters, marked as data in the instruction. `cleanPicks` checks names against the plain `answer` and `answer_md` together. Raise the OpenAI route's `max_tokens` from 30 to 300, or the list is cut off. Names match with `namedIn`.
- [ ] **Step 4:** `fillTones` also picks up newest answers that have a whole text and null `picks`, when the column exists (`to_jsonb(r) ? 'picks'`). Batch size, window, cap and deadline do not change.
- [ ] **Step 5:** Tests pass. Commit.

### Task 4: One set of points

**Files:** Modify `core/server/answers.ts`, `core/server/prompts.ts`, `core/server/score.ts`. Test `core/test/score.test.ts`, `core/test/prompts-r2.test.ts`.

**Interfaces:**
- Produces: `pointsOf(a: { ok: boolean; cited: boolean | null; named: boolean | null; place: number | null }): number | null`, from 0 to 1. `scoreOf(points: Array<number | null>): number | null`. `latestOk` rows gain `place: number | null`. `Parts.ai` gains `basis?: 'points'` and `points`.

- [ ] **Step 1: Failing tests:** `pointsOf` for first (1), cited (1), cited and third (1), second and third (0.75), fourth (0.5), named with no place (0.5), absent (0), failed (null), named null and not cited (0). The AI part of the visibility score is the mean of the points. `scoreSummary` gives `aiPointsFrom` as the first stored day with `basis: 'points'`, and null when there is none.
- [ ] **Step 2:** Run both files. Expected: the new tests fail.
- [ ] **Step 3:** Implement, and remove `SCORE_OF`. Days already stored are not rewritten.
- [ ] **Step 4:** Update older expectations only where a mention now counts in the visibility score, and name each one in the commit message.
- [ ] **Step 5:** Tests pass. Commit.

### Task 5: The API and the agent tools

**Files:** Modify `core/server/prompts.ts`, `core/server/mcp.ts`, `core/server/README.md`. Test `core/test/prompts-r2.test.ts`, `core/test/mcp-prompts.test.ts`.

**Interfaces:**
- Produces: the contract above. `get_prompt_detail` runs gain `place`, `picks` and, with `includeAnswers`, `answerMarkdown`. `list_ai_citations` summary gains `recommended`.

- [ ] **Step 1: Failing tests** for every field in the contract, on a migrated database and on one without the new columns. Answers that recommend nobody are not in `recommended.of`.
- [ ] **Step 2:** Implement. Correct the stale note in `get_prompt_detail` that says only 600 characters are kept.
- [ ] **Step 3:** Tests pass. Commit.

### Task 6: Show the formatting

**Files:** Create `core/admin/files/answer-md.js`. Modify `core/admin/index.html`, `core/admin/files/page-ai.js`. Create `core/admin/checks/answers.mjs` (`check.mjs` runs every file in that folder).

**Interfaces:**
- Produces: `Proto.answerMd(md: string, opts: { level: number; sources?: Array<{ url: string; title: string; domain: string }> }): string`, HTML that is safe to insert.

- [ ] **Step 1: Failing checks:** each element of the spec's subset; two list levels; `<img src=x onerror=...>`, `<script>`, `[x](javascript:...)`, `[x](data:...)` and an image with a remote address, with no request made and no dialog; a `tel:` link as text; a citation as a chip; link text with brackets and an address with parentheses; an ordered list that starts at 3; Bing's uneven indents; an unclosed fence; a table with uneven rows; 40,000 characters in under 200 ms.
- [ ] **Step 2:** Run the check. Expected: fails, because the file does not exist.
- [ ] **Step 3:** Implement: escape first, then read blocks line by line, then inline marks. No pattern may backtrack across lines.
- [ ] **Step 4:** Use it in `answerBlock`. Fixed height with "Show the full answer" when there is more. With no `answerMd`, the block is as today.
- [ ] **Step 5:** Check at 390 and 1,280 pixels wide, light and dark: no sideways scroll on the page, and heading levels in order. Commit.

### Task 7: Show the placement

**Files:** Modify `core/admin/files/page-ai.js`, `core/admin/files/page-ai-map.js`, `core/admin/files/page-content.js`, `core/admin/files/proto-components.js`, `core/admin/files/proto.css`, the fixtures in `core/admin/fixtures` and `core/admin/tests/prompts-fixture.mjs`. Test `core/admin/checks/answers.mjs`.

**Interfaces:**
- Consumes: the contract, from fixtures until the lanes join.

- [ ] **Step 1: Failing checks** for the wording in the spec's "What the pages say": the two tags and the picks line in the sheet, the one tag in lists, history and the map, the "Recommended first" tile, and the note under the visibility chart only when `aiPointsFrom` is set.
- [ ] **Step 2:** Implement. A row with no `place` field, from an older server, reads as today.
- [ ] **Step 3:** Send the owner screenshots of the sheet, the list and the map, light and dark. Commit.

### Task 8: Measure, then release

- [ ] **Step 1: Accuracy.** Take at least 20 real answers from past runs on the account, across at least four engines, at least five of them with a business Google did not name. Keep them outside the repository. Write down the site's place by hand before running the reader. Run the reader on them (about $0.003, covered by the Task 1 yes). At least 18 must match. If fewer do, stop and show the owner the misses.
- [ ] **Step 2:** Join the lanes and run the pages against the real server, not fixtures.
- [ ] **Step 3:** CHANGELOG, INSTALL and README: the migration, the new points, and that the visibility score is likely to rise on the first day. Version 0.23.0.
- [ ] **Step 4:** Independent review of the whole branch against the spec and the Review Focus. Fix what it finds.
- [ ] **Step 5:** The full gate on the final commit: typecheck, core, root, tracker, smoke, browser. Zero failures.
- [ ] **Step 6:** Open the PR. Stop there: no merge or tag without the owner's yes.
