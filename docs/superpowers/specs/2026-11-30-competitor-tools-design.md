# Agent tools to add and remove competitors

Status: design approved by Isaac, 2026-11-30. Size: a small change. Branch: `feat/competitor-tools`. Release: v0.16.0.

## Why

Agents can read competitors (`get_war_room`, `suggest_competitors`) and start paid refreshes, but cannot add or remove one. On one site an agent added 20 target prompts with `add_target_prompts`, and Isaac then typed 7 competitors by hand on the Competitors page. The page's route refuses an agent: a change needs the page's origin and a signed-in session.

## Goals

1. `add_competitors` adds 1 to 20 competitors in one call, with the page's checks, and says what was added and what was skipped and why.
2. `remove_competitor` removes one, as the page's Remove does.
3. Accepting a suggestion is the same call: an agent passes a domain from `suggest_competitors`, or a brand from the brands named in AI answers, to `add_competitors`.

## Not goals

- Editing a competitor's name or other names. Isaac left it out; removing and adding again is the way, and it deletes the paid data.
- Pulling keyword data on add. That stays a separate, paid refresh.
- Any change to the page, the route or the database.

## Approaches

| Approach | Trade-off |
|---|---|
| **Agent tools over the page's own functions (picked)** | `addCompetitor` and `removeCompetitor` already hold every check; the tools reuse them, as the prompt tools reuse the prompt functions. No new rule to keep in step. |
| Let an agent key call the page's route | Opens the page's route to a second kind of caller, with origin and session rules to bend. |

## How it behaves

```
add_competitors({ competitors: [{ domain, name?, aliases? }] })      1 to MAX_COMPETITORS (20)
  -> { added: [competitor], skipped: [{ index, domain, reason, message, field? }], tracked, most: 20 }
     reason: duplicate | limit | own-site | invalid
remove_competitor({ domain })
  -> { removed: domain }   or an error "That competitor is not on the list."
```

- Both need a full agent key (not read only), both are free, and both are listed as such.
- `added_by` is the agent key's name, as `created_by` is for prompts (`c.by`).
- `remove_competitor` is marked destructive. Its description says it also deletes that competitor's keyword data and authority numbers, which cost money to pull, as the page's Remove does.
- The 20 limit is the page's: a call that would pass it adds until the limit and skips the rest with reason `limit`.
- The own site is refused with reason `own-site`. The domain is reduced to its bare host before any check, as on the page.
- Tool count goes from 54 to 56.

## Left to the builder

- Mapping `addCompetitor`'s answers to reasons: a 409 on the domain field is `duplicate`, another 409 is `limit`, "That is your own site." is `own-site`, any 400 is `invalid` with its field.
- Where the two tools sit in `mcp.ts`: next to `suggest_competitors` and `get_war_room`.
