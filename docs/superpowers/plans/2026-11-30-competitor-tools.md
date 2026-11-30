# Competitor Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two agent tools, `add_competitors` and `remove_competitor`, over the Competitors page's own functions.

**Architecture:** Thin wrappers in `core/server/mcp.ts` over `addCompetitor` and `removeCompetitor` in `core/server/competitors.ts`, in the shape `add_target_prompts` and `delete_target_prompt` already use.

**Tech Stack:** TypeScript on Node 22, PGlite in tests. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-30-competitor-tools-design.md`

## Global Constraints

- No database migration. No change to the page or its route.
- No paid or outside call, in the tools or the tests.
- No em or en dashes in anything people or agents read. No client names or domains. No provider names.
- Tool count becomes 56 everywhere it is stated.

## Review Focus

1. A batch that crosses the 20 limit: the ones before it are added, the rest skipped with `limit`, nothing errors (Task 1).
2. The same domain twice in one call, or written two ways (`https://www.Rival.example/x` and `rival.example`): one added, one `duplicate` (Task 1).
3. A read only key: both tools refused, and neither is listed for it (Task 1).
4. `remove_competitor` on a domain not on the list, or not a domain at all: a plain error, no SQL sent for the second (Task 1).
5. Removing deletes the snapshots and authority rows of that domain only (Task 1).

---

### Task 1: The two tools

**Files:** Modify `core/server/mcp.ts`; test `core/test/mcp-competitors.test.ts` (new), `core/test/mcp.test.ts` (TOOLS list, count), `core/test/mcp-prompts.test.ts` (count).

**Interfaces:** consumes `addCompetitor(q, env, email, input, request)`, `removeCompetitor(q, domain)`, `listCompetitors(q)`, `MAX_COMPETITORS` from `competitors.ts`. Produces the two tools; `remove_competitor` joins `DESTRUCTIVE`.

- [ ] **Step 1: Failing tests** in `core/test/mcp-competitors.test.ts`, through the real endpoint as `mcp-prompts.test.ts` does:
  - `add_competitors adds, skips with reasons, and counts`: 3 valid (one with name and aliases), one duplicate of an earlier one written as a URL, one own site, one `not a domain`; `added.length` 3, `skipped` reasons `duplicate`, `own-site`, `invalid` with field `domain`, `tracked` 3, `most` 20, `added_by` is the key's label.
  - `the 20 limit adds until full and skips the rest`: 18 stored, add 4; 2 added, 2 skipped `limit`.
  - `a read only key is refused and does not see either tool`.
  - `remove_competitor removes one with its snapshots and authority, and leaves the others`; then the same domain again is an error naming it not on the list; `remove_competitor({ domain: 'a\u0000b' })` is the same error.
  - `tools/list marks remove_competitor destructive and both not read only`.
- [ ] **Step 2:** `cd core && node --test test/mcp-competitors.test.ts`. Expected: FAIL, unknown tool.
- [ ] **Step 3:** Implement. `add_competitors` schema: `competitors` array of `{ domain (required, maxLength 200), name (maxLength 60), aliases (array of strings, maxItems 8) }`, `minItems 1`, `maxItems MAX_COMPETITORS`. Descriptions say free, full key, what is skipped and why, and for remove what is deleted. Pass `c.request` so the own site is known.
- [ ] **Step 4:** Same command PASS, then `npm test` in `core`.
- [ ] **Step 5: The tool count stops being a count.** A site may add tools of its own (one site adds 2 for a lead service), and the exact 54 in `core/admin/smoke.mjs` (around line 275) and in `core/test/mcp.test.ts` and `core/test/mcp-prompts.test.ts` failed on that site. Replace each exact count with: every one of the 56 core tool names (one list, `CORE_TOOLS`, kept in `core/test/core-tools.mjs` and imported by the three) is listed, no name twice, and the vendor and Claude wording check still runs over every listed tool, the site's own included. Test: a list with the 56 plus 2 extra names passes; a list missing one core name fails naming it.
- [ ] **Step 6:** Commit.

### Task 2: Release

- [ ] `CHANGELOG.md` 0.16.0 ("Added", "Action needed: none beyond the update. No migration."), `package.json` 0.16.0, `INSTALL.md` "There are 56 tools" with the two named, `docs/mvp-contract.md` 56 tools, `core/admin/smoke.mjs` if it asserts 54.
- [ ] Every gate from a clean tree: types, core, root, tracker, smoke, browser. Each 0 failed.
- [ ] Open the PR. Stop for Isaac.
