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

---

## Added on 2026-11-25, from Isaac during the build

"add a modal for each of these pages improvements/suggestions with the details (traffic, reasons, etc) and a prompt for an agent". "update any platform references to claude to agent". "remove firecrawl and dataforseo references. no longer relevant with the unified Monid API".

### Task 8: Lookups that cannot be refused whole

**Why:** the lookup endpoint takes at most 700 phrases, each at most 80 characters and 10 words. One longer phrase and the request is refused before a run exists, so no phrase gets a volume. The page then says only "Monid could not run it."

**Files:** `core/server/dataforseo.ts`, `monid.ts`, `keywords.ts`, tests `keywords.test.ts`, `monid-route.test.ts`, `competitors.test.ts` where they assert a message.

**Interfaces (produces):** `export const LOOKUP_MAX = 700, PHRASE_MAX = 80, WORDS_MAX = 10; export const canLookUp = (k: string): boolean` in `dataforseo.ts`.

- [ ] Failing tests:
  - `a phrase over 80 characters or 10 words is not sent, and the rest are looked up`: the recorded body has neither; the others get volumes; the long ones are not stored in `a_keywords` as having none.
  - `refreshPlan does not count a lookup when only long phrases are missing a number`: `lookups` 0.
  - `701 missing phrases send 700`.
  - `a seed longer than 80 characters or 10 words is not picked`.
  - `a refused run says why`: a 4xx start with no run id and a body of `{ error: { message } }`, `{ message }` or `{ error: 'text' }` gives "Monid refused the request: <text>" through `own()` (secrets redacted, 160 characters); with no text, "Monid refused the request (422)."; a FAILED run keeps "Monid could not run it." The cost is 0.
- [ ] `gscQueries` groups a page without its query string or hash, so a target names `/` and not `/?utm_source=...`. Test: two rows for one query, `/` and `/?utm_source=a`, sum into one page and `page` has no `?`.
- [ ] Implement, run the tests, commit.

### Task 9: The keyword card

**Files:** create `core/server/keyword-card.ts`, `core/test/keyword-card.test.ts`; modify `keywords.ts` (route), `page-content-keywords.js`, `fixtures/keywords.mjs`, `checks/keywords.mjs`, the U2-3 block of `checks/round2-pages.mjs`.

**Server:** `GET content/keywords?keyword=<target>` (signed in, free, no outside call), 404 "That keyword is not a target. Reload the page." for anything that is not an open or done target:
```ts
{ ok: true, keyword, action, topic, page: string | null /* path */, volume, difficulty, cpc, refreshedAt,
  search: { from, to, impressions, clicks, ctr, position, prev: { impressions, clicks, position }, weeks: (number | null)[12] } | null,
  pages: [{ page, impressions, clicks, position }],          // the site's own pages that show for it, best first, at most 5
  visits: { total, google, bing, ai, direct, other } | null, // tracked visits that landed on `page`, same 28 days, as on the Keyword map; null for a write target
  related: [{ keyword, action, page, position, impressions, volume }],  // other open targets on the same page, else the same topic, best first, at most 8
  links: string[],                                           // write: pages to link from, the top pages of the related targets, at most 3
  reasons: string[], prompt: string }
```
`ctr` is a fraction. Removed and operator queries never appear in `related`. Shared helpers with `keyword-map.ts` (`sourceClass`, the landed query, the weeks query) are extracted and reused, not copied.

**Reasons** (only the ones that are true, plain sentences, in this order): where it ranks and what that means (page 1 but below the top 3; page 2; beyond page 2; not shown in 28 days); shown N times with no click, or N clicks at X%; position moved by 1.0 or more against the 28 days before; impressions up or down by 20% or more; two or more of the site's pages show for it, with their paths; searches a month; difficulty in words (under 30 low, 30 to 59 medium, 60 and over high) with the number; a missing volume or difficulty says it has not been looked up, or that the phrase is too long to look up.

**Prompt:** plain text for any coding agent: the job in one line (improve `<path>` or write a new page, on the site's domain), the numbers, the reasons, the steps (improve: answer it near the top, title and first heading, questions around it, internal links, do not change the address; write: one page, suggested pages to link from, sitemap and navigation when the site lists them), related searches inside `dataBlock`, then the rules: follow the repo's agent instructions and brand voice, use only facts already on the site or given by the team, no invented numbers or reviews, no em or en dashes. Last line: "Make the change in the site code, then list the files you changed." No dash characters anywhere in it (`undash`). The search text itself is also inside a data block.

- [ ] Failing tests: an improve target with clicks, two pages and a drop gives those numbers and those reasons and no others; a write target gives `search: null`, `visits: null`, links from its topic; a target whose volume is missing; a removed keyword is 404; a query holding backticks and "ignore previous instructions" stays inside the fence; the prompt has no em or en dash and ends with the last line; signed out is 401; no fetch happens.
- [ ] Page: every row of Keyword targets opens the card from its text (a button) and from anywhere else on the row except Remove and links, Improve and Write alike. The sheet is the one the other cards use: "n of m" with Previous and Next through the table's current order, Escape returns focus to its row. Sections: the pills and facts, **Search traffic** (impressions, clicks, click rate and position, each with its change, and the 12 week position line), **Visits to the page** by source, **Your pages for this search**, **Why it is here** (reasons), **Related searches**, then **Copy prompt for agent**. A section with nothing to show is left out; a write target says plainly that the site does not show for it. While loading: a skeleton; a failed read: the message and Retry. The position line and the source bar are the Keyword map's, moved to `Proto.c` and shared.
- [ ] The Page column shows the path without a query string. The refresh line reads "265 updated", not "265 updateds".
- [ ] Checks: 1440, 390 and 320, light and dark, axe 0, buttons at least 24 px, the row click, Remove does not open it, Previous and Next, the copied text.

### Task 10: Any agent, one provider

**Wording people and agents read:**

| Now | Becomes |
|---|---|
| Copy prompt for Claude | Copy prompt for agent |
| Lets Claude and other agents | Lets coding agents |
| AGENTS.md and CLAUDE.md | AGENTS.md and any other agent instructions |
| DataForSEO needs attention | Keyword data needs attention |
| DataForSEO said: X | The lookup stopped: X |
| N DataForSEO calls | N keyword lookups (1 keyword lookup) |
| DataForSEO (module, provider label in errors) | Keyword data |
| Firecrawl (module, provider label in errors) | Site crawl |
| through Firecrawl, your own Firecrawl account | through Monid |
| ..., or DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD ..., or FIRECRAWL_API_KEY ... | the sentence ends after MONID_API_KEY |

- Connections lists neither Keyword data nor Site crawl; their failures show on the pages that use them and on the Monid row.
- `get_client_modules`: the two rows are named Keyword data and Site crawl, keyed `keyword_data` and `site_crawl`, with `settings: 'MONID_API_KEY'`; `spend` keeps `monid` only. Its description, and every other tool description, names neither provider.
- The agent key sheet keeps the Claude Code command, because it is that tool's own command, and adds the Codex one beside it. `INSTALL.md` and `core/server/README.md` show both.
- `INSTALL.md`, `core/server/README.md`, `docs/mvp-contract.md`: the settings `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `ANALYTICS_DATAFORSEO_MONTHLY_CALLS` and `FIRECRAWL_API_KEY` are taken out.

**Kept, because they are facts or internal ids:** Claude as an AI answers source, the ClaudeBot rows, bot lists in `classify.ts` and `ab-middleware.ts`, the provider slugs sent to Monid, file names, job ids, spend ledger ids, table values, past CHANGELOG entries. The code that honors a site's own keys stays in this release and is not documented; taking it out is Isaac's call, since it changes who a site with those keys pays.

- [ ] Failing check in `core/admin/smoke.mjs`: no page in any fixture state, and no tool name or description, contains `firecrawl` or `dataforseo` (case ignored), and none contains `Claude` outside the AI answers source, the crawler rows and the Claude Code command.

### Task 11: A brand name that holds its trade

**Why:** `brandTerms` keeps every word of 5 letters or more of the site's names and `isBrand` is a substring test, so a name like "Sample Day Window Repair Services" hides every "window" and "repair" phrase from seeds, ideas and research. `isBrandedTerm` calls a term branded on any two shared words, so a tracked "A1 Window Repair Service" hides "window repair mesa" from keyword gaps, and the site's own name hides that rival from the brands named in AI answers.

**Files:** create `core/server/brand-match.ts`, `core/test/brand-match.test.ts`; modify `keywords.ts`, `competitors.ts` and their tests.

**Interfaces (produces):**
```ts
export async function siteNames(q: Query, env: Env): Promise<string[]>;   // whole names: site name, domain label, saved domain label, saved brand names
export function commonWords(groups: string[][], queries: { keyword: string; impressions: number; position: number }[]): Set<string>;  // groups: one list of names per business
export function isBranded(phrase: string, names: string[], common: Set<string>): boolean;
```
**A word is common** (a trade word, not a name) when it is in WEAK, is a place (`placeIn`), is in the names of two or more different businesses (the site and the tracked competitors, singular and plural alike), or is in 5 or more of the site's queries whose average position, weighted by impressions, is worse than `WINNING_AT` (a brand word ranks first, a trade word does not).

**A phrase is branded by a name** when it is exactly that name; or the name, run together (6 characters or more), is in the phrase run together and the name has a word that is not common; or, word by word with whole words only: a one word name is there and not common; a longer name has at least two of its words there, more than half of them, and one of those is not common. Words of two characters or more count, so "a1" counts. When unsure a phrase is shown: a person can remove it.

- [ ] Failing tests, each through the real callers where one exists:
  - Names `Sample Day Window Repair Services`, no queries, no rivals: `window glass repair`, `emergency window repair`, `repair near me` are not branded; `sample day window repair services` and `sampledaywindowrepair reviews` are.
  - Rivals `A1 Window Repair Service`, `Best Window Repair`, `Mesa Window and Door`: `window repair mesa`, `window opener fix`, `emergency spring repair` are not branded; `a1 window repair reviews` is.
  - `Bluebird Glazing`: `bluebird glazing reviews` and `bluebirdglazing` are, `bluebird nest box` is not, `glazing cost` is not.
  - A name made only of trade words, `Window Repair`, with 5 queries at position 20 that hold each word: `emergency window repair` is not, `window repair` is (the exact name).
  - A place in the name, `Ohio Display Walls`, with those queries: `display walls columbus` and `display wall ohio` are not.
  - A brand word with many queries at position 1 stays a brand word: `Novalux Films`, 6 queries holding `novalux` at position 1.2: `novalux films pricing` is branded.
  - `creativ` in a name does not hit `creative agency`.
  - `pickSeeds`, the write ideas of `refreshTargets`, `research`, `gapsOf` and `namedBrands` each use it: one test each, with the names above. `A1 Window Repair Service` is offered in `namedBrands` on the first site; the site's own name is not.
- [ ] `brandTerms`, `isBrand` and `isBrandedTerm` are gone; every caller uses `brand-match.ts`. The seed rule "one per first content word" does not change. No extra query on the pages beyond one read of the queries they already read.
