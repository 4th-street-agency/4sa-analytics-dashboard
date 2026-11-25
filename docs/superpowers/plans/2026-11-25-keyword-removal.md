# Keyword Removal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove a keyword or a topic from the Keyword map, or a keyword from Keywords, and keep search operator queries off both.

**Architecture:** One small server module, `core/server/removed.ts`, owns the key, the operator pattern, the stored list, remove and put back. Every reader that should leave removed keywords out takes the list from it and filters in SQL, so limits still fill. The pages share one Removed list component.

**Tech Stack:** TypeScript on Node 22, Postgres (PGlite in tests), plain browser JS, Playwright through `core/admin/check.mjs`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-25-keyword-removal-design.md`

## Global Constraints

- No em dashes or en dashes in anything written for people. No client names, domains, emails, colors or logos. Never print or commit a secret.
- No database migration. No change to `core/db/schema.sql`.
- Search Console totals, the Search Console page, `search_queries` totals and the visibility score do not change.
- The agent tool count stays 54.
- A site whose `a_keyword_targets` table is missing (error `42P01`) reads as nothing removed.
- Branches and PRs only. No merge or tag without Isaac's yes. No paid call in any test.

## Review Focus

1. A query longer than 120 characters, removed and put back: the whole query matches (Task 1).
2. Removing a stored target, then a refresh, then Put back: it comes back once, with its numbers, and no paid seed was spent on it (Tasks 1 and 3).
3. Every query on the map removed: the page still shows the Removed list, not "No Search Console queries" (Tasks 2 and 6).
4. Put back on a removed query that was never a target: no leftover target row (Task 1).
5. Two people removing the same topic at once, or a stale page removing what is gone: no error, no duplicate (Task 1).

## Files

| File | Change |
|---|---|
| `core/server/removed.ts` | new: key, operator pattern, list, remove, put back |
| `core/server/keyword-map.ts` | leave out removed and operator queries; answer `removed` and `operators` |
| `core/server/keywords.ts` | candidates, ideas, targets, PUT batch, view |
| `core/server/topics.ts`, `score.ts`, `detect.ts`, `answers.ts`, `brief.ts`, `mcp.ts` | leave out removed and operator queries |
| `core/admin/files/proto-components.js` | `c.removedList` |
| `core/admin/files/page-content-keywords.js`, `page-content-map.js` | Remove, Remove topic, Removed card |
| tests, checks, fixtures, `CHANGELOG.md`, `package.json`, `core/server/README.md`, `docs/mvp-contract.md` | as below |

---

### Task 1: The removed list

**Files:** Create `core/server/removed.ts`, `core/test/removed.test.ts`.

**Interfaces (produces):**
```ts
export const KEY_MAX = 500, REMOVE_MAX = 100;
export const OPERATOR = '(^|[^a-z0-9])((site|inurl|allinurl|intitle|allintitle|intext|allintext|inanchor|allinanchor|filetype|ext|cache|related):[^ ]|(before|after):[0-9]{4})';
export const keywordKey: (k: unknown) => string;            // lower, white space runs to one space, trim, slice(0, KEY_MAX)
export const isOperatorQuery: (k: string) => boolean;       // new RegExp(OPERATOR, 'i')
export async function removedKeywords(q: Query): Promise<string[]>;                      // status 'rejected', sorted; [] on 42P01
export async function removeKeywords(q: Query, env: Env, keywords: string[]): Promise<string[]>;   // the keys removed
export async function putBack(q: Query, keywords: string[]): Promise<string[]>;                    // the keys put back
```
`OPERATOR` is one source for JS and for Postgres `~*`, passed as a parameter. It was checked against both on 15 cases on 2026-11-25 with `[^[:space:]]`; `[^ ]` is the same once the key has collapsed white space.

`removeKeywords`: keep the keys that are a stored target or a stored query (`lower(query)` in `a_gsc_rows`), then one statement: `INSERT ... SELECT k, 'improve', NULL, NULL, NULL, 'rejected', now ON CONFLICT (keyword) DO UPDATE SET status = 'rejected', topic = NULL`. `putBack`: in one statement each, `DELETE ... WHERE status = 'rejected' AND action = 'improve' AND position IS NULL`, then `UPDATE ... SET status = 'open' WHERE status = 'rejected'`.

- [ ] **Step 1: Failing tests** in `core/test/removed.test.ts`:
  - `operator queries are told apart from normal ones, in JS and in Postgres`: each of `site:a.test`, `site:a.test wire instructions -filetype:pdf`, `roof -site:a.test`, `"inurl:admin"`, `Site:A.test`, `news after:2024-01-01` is true; each of `website:foo`, `construction site: rules`, `led wall before: after photos`, `ratio 16:9 wall`, `https://sample.test/a`, `near me` is false; `SELECT $1::text ~* $2::text` answers the same for all 12.
  - `a removed query that was never a target is stored, listed once, and put back leaves no row`: seed one `a_gsc_rows` row `wall recipes`; `removeKeywords(q, env, ['Wall  Recipes', 'wall recipes'])` deep equals `['wall recipes']`; twice gives one row; `putBack` then `SELECT count(*) FROM a_keyword_targets` is 0.
  - `a removed target keeps its numbers and comes back open`: target `improve`, position 8, impressions 40; remove, put back; row is `open`, 8, 40.
  - `a 180 character query is removed and put back whole`.
  - `an unknown keyword is not stored`: `removeKeywords(q, env, ['never heard of it'])` is `[]`, 0 rows.
  - `no table reads as nothing removed`: drop the table; `removedKeywords(q)` is `[]`.
- [ ] **Step 2:** `cd core && node --test test/removed.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** Commit `Add the removed keywords list`.

### Task 2: The map leaves them out

**Files:** Modify `core/server/keyword-map.ts`. Test `core/test/keyword-map.test.ts`.

**Interfaces:** consumes Task 1. Produces on the map answer: `removed: string[]`, `operators: number` (distinct operator queries with impressions in the window that are not in `removed`). Both are on the empty answer too (`[]`, `0`).

Add to the top 100 query: `AND NOT (lower(query) = ANY($4::text[])) AND query !~* $5::text`.

- [ ] **Step 1: Failing tests:**
  - `removed and operator queries are off the map, its topics and its center`: 3 normal queries, 2 `site:` ones, 1 removed; `queries.length` 2, `center.scored` 2, `operators` 2, `removed` the one.
  - `the next query fills the place of a removed one`: 101 queries, remove the top one; `queries.length` is 100.
  - `with every query removed the answer is connected, empty and lists them`.
  - `Search Console totals are the same before and after a removal` (call `search` without `view`, deep equal).
- [ ] **Step 2:** `node --test test/keyword-map.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. The early `!rows.length` return carries `removed` and `operators`.
- [ ] **Step 4:** PASS. **Step 5:** Commit.

### Task 3: Keywords, refresh and the route

**Files:** Modify `core/server/keywords.ts`, `core/server/topics.ts`, `core/server/score.ts:164`. Test `core/test/keywords.test.ts`, `core/test/score.test.ts`.

**Interfaces:** consumes Task 1. Produces:
- `PUT content/keywords` with `{ status: 'rejected' | 'open', keywords: string[] }` (1 to `REMOVE_MAX`), answers `{ ok: true, keywords, status }` with the keys changed. `?keyword=` still works and still answers `{ ok, keyword, status }`. Nothing changed is 404 "That keyword is not in this site's search data. Reload the page." Wrong shape is 400 with field `keywords`. The PUT body limit is 64 KB; the others stay 4096.
- `view()` adds `operators: number`, counted as on the map over the last 28 days.
- `rejectTarget(q, keyword, status)` is replaced by `removeKeywords` and `putBack`.

- [ ] **Step 1: Failing tests:**
  - `a removed keyword and an operator query are never a seed, a lookup or a target`: after removal `refreshPlan(q, env).seeds` has neither, and after `refreshTargets` the recorded DataForSEO bodies contain neither and `listTargets` has neither.
  - `an idea that was removed is not stored again by research`.
  - `an operator target left from before is not listed, counted or grouped`: insert an open target `site:a.test`; absent from `listTargets`, `view().counts`, `topicsOf`, and the Content summary counts.
  - `a removed target does not come back on refresh and Put back restores it` (the existing test, with `removeKeywords` and `putBack`; `never heard of it` gives `[]`).
  - `PUT removes a whole topic, refuses 101 and an empty list, and 404s when nothing matched`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement: filter in `candidatesOf` (before the slice), the ideas of `refreshTargets` and `research`, `listTargets` for open, `openTargets`, and `score.ts`. **Step 4:** `node --test test/keywords.test.ts test/score.test.ts` PASS. **Step 5:** Commit.

### Task 4: Suggestions, prompt ideas, briefs and the agent tool

**Files:** Modify `core/server/detect.ts`, `answers.ts`, `brief.ts`, `mcp.ts`. Test `core/test/gaps.test.ts`, `answers.test.ts`, `brief` tests in `gaps.test.ts`, `mcp.test.ts`.

**Interfaces:** consumes Task 1. `detectRankingDrops`, `detectLowClickRate` and `queriesForPage` read the list themselves; signatures do not change. `reject_keyword_target` keeps its name and inputs; its description says it removes any keyword from the map, the targets, new suggestions and paid refreshes, and that `open` puts it back.

- [ ] **Step 1: Failing tests:**
  - `a removed or operator query raises no ranking drop and no low click rate finding, and others are found as before`: run `detectAll` before and after removing one of two; only that one leaves; the other's `baselineCtr` is equal.
  - `an existing suggestion stays when its keyword is removed`.
  - `prompt ideas leave out removed and operator queries` and still fill to their limit.
  - `a page brief does not list a removed query`.
  - `reject_keyword_target removes a query that is not a target, and puts it back`; unknown keyword error text as in Task 3; `TOOLS` length 54.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. In `detectLowClickRate` the filter goes on the last `WHERE`, after the baseline. **Step 4:** `npm test` in `core` PASS. **Step 5:** Commit.

### Task 5: Keywords page

**Files:** Modify `core/admin/files/proto-components.js`, `page-content-keywords.js`, `core/admin/fixtures/keywords.mjs`, `core/admin/checks/keywords.mjs`, `core/admin/smoke.mjs` fixtures if it asserts copy.

**Interfaces (produces):** `c.removedList({ removed, operators }): string`: the list with `data-kw-restore="<keyword>"` buttons named "Put back <keyword>", the first 12 shown and the rest in `<details><summary>Show N more</summary>`, then "N search operator queries are left out automatically." when `operators` is over 0 ("1 search operator query is left out automatically."). Empty string when both are empty.

- [ ] **Step 1: Failing checks** in `checks/keywords.mjs`: the button is "Remove" (named "Remove sample service cost"); the write is `PUT content/keywords` with `{ status: 'rejected', keywords: ['sample service cost'] }`; the status line reads `Removed "sample service cost". It stays out, even after a refresh.`; the card is titled "Removed"; with `operators: 13` the line shows; with 14 removed, 12 show and "Show 2 more" opens the rest; no "Reject" text anywhere on the page; axe 0 in light and dark; fits 390 and 320.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. After a write call `Proto.dropGets('content/search')` so the map reads again. Focus goes to the status line, which is `role="status"` with `tabindex="-1"`. **Step 4:** `node core/admin/smoke.mjs` and the keywords checks PASS. **Step 5:** Commit.

### Task 6: Keyword map page

**Files:** Modify `core/admin/files/page-content-map.js`, `core/admin/fixtures/round2.mjs` (`removed`, `operators`, `mapAllRemoved()`), `core/admin/checks/round2-shell.mjs`.

**Interfaces:** consumes `c.removedList` and the PUT of Task 3. New last column `{ key: 'remove', label: 'Remove', srOnly: true, cls: 'rm' }`: a row has `data-kw-remove="<id>"`, a band has `data-kw-remove-topic="<topic>"` except for `Other`.

- [ ] **Step 1: Failing checks:**
  - Remove on a row sends one PUT with that query, and the status line says so.
  - Remove topic opens a confirm titled `Remove 2 keywords?` whose text names the topic and says "New searches on this topic can still appear."; Cancel sends nothing; confirm sends one PUT with exactly the topic's queries, rank checkers included.
  - Other has no Remove topic.
  - The Removed card lists `removed` with Put back, which sends `open`.
  - With every query removed the page shows "Every query is removed." and the Removed card.
  - The Remove click does not open the query sheet.
  - The table still fits its card at 1100, 1200, 1300 and 1440 (the existing check), at 390 and 320 no page scroll; axe 0 in light and dark; every button at least 24 px.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit.

### Task 7: Release

- [ ] `CHANGELOG.md` 0.15.0 (Added, Changed; "Action needed: none beyond the update. No migration."), `package.json` 0.15.0, the route line in `core/server/README.md` and `docs/mvp-contract.md`.
- [ ] Every gate from a clean tree: `cd core && npm run -s typecheck && npm test`; `npm test` at the root; `node core/tracker/test.mjs`; `node core/admin/smoke.mjs`; `node core/admin/check.mjs <outdir>`. Each ends with 0 failed.
- [ ] Screenshots of both pages at 1440 and 390, light and dark, looked at.
- [ ] Open the PR. Stop for Isaac.
