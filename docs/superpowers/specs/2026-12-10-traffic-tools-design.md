# Traffic and leads tools for agents: design

Status: approved by Isaac on 2026-12-10 (short design). Core release 0.20.0.

## Why

A site's agents (a lead generation agent, an off-page agent) need the site's own traffic and leads, per page and per date range, to judge what works. The dashboard pages show all of it, but the agent connection (`/admin/api/mcp`) has no tool that reads visits, sources or leads. The off-page agent mainly needs referral visits and calls by source.

## Goals

- `get_traffic`: visitors, sessions and pageviews for a date range, optionally for one page, as a total or broken down by day, page or source, with calls, form sends and email clicks per row, and an optional conversion page.
- `list_leads`: every lead in a date range (call, form send, email click), with its time, page, landing page, source and device.
- The connection's instructions point at the A/B tools (`list_ab_tests`, `get_ab_test`), which already return per-version visitors, leads and the verdict.

## Non-goals

- No write tools. Both new tools are read only, so read-only keys get them.
- No new stored data, no migration, no new setting.
- No form-start or form-abandon events. The tracker records only form sends (the site fires `analytics:lead` with kind `form`), so "form events" means form sends.
- No site-specific conversion page in the core. The agent passes it per call (SDGDS would pass `/contact/thank-you`).

## Anti-goals

- Numbers that disagree with the dashboard. With no page filter, totals must equal the Traffic and Leads pages for the same range.
- Anything that identifies a person: no visitor or session ids, no IP, no user agent.
- Naming an AI vendor in tool text. Tool descriptions say "agent", as every other tool does; the smoke check already fails any tool text that names Claude or a data vendor.

## Constraints

- Same exclusions as the dashboard (`WINDOW` in `data.ts`): test events out, internal traffic out, removed leads out, share-only `mailto:?` clicks out.
- Same window rules as the dashboard (`windowOf`): `from` and `to` as `YYYY-MM-DD` in the site's time zone, at most 365 days, `to` not in the future; or `days` (1 to 365, default 28) ending yesterday. The answer also carries the previous window of the same length, as the pages do.
- Same attribution as the dashboard: each visitor counts once, under the source of their first event in the window, and their leads are credited to that source.
- Lead totals honour `ANALYTICS_LEAD_KINDS` the way the Leads page does: per-kind counts always count their own events; `leads` counts only the kinds the site counts.
- Free, no outside calls. `env` is production (default) or preview, like the A/B tools.

## Approaches

1. **Two new tools over a new read module** (chosen). A `traffic.ts` module with its own SQL built on the shared `WINDOW` filter, so a page filter and a conversion page can be applied in SQL. Totals are tested against `data()` on the same seed.
2. Wrap `data()`'s `build` output as one tool. Matches the pages exactly, but cannot filter to one page or count a conversion page, and the answer is the size of the whole dashboard.
3. One tool per question (visits, sources, calls, conversions). More tools for an agent to choose from, with the same SQL underneath.

## The tools

`get_traffic` arguments: `from`, `to` or `days`; `env`; `path` with `match` (`is`, default, or `starts`); `by` (`total`, default, `day`, `page`, `source`); `conversionPath` with `conversionMatch`.

- With `path`, only visitors who viewed a matching page count, with pageviews and leads on matching pages.
- A conversion is a visitor with a pageview on the conversion page in the window, credited to that visitor's source (by source) and to their landing page (by page).
- Rows for `page` and `source` are capped at 100, biggest first. A `source` row is channel, source, medium and campaign.
- Every row carries `visitors`, `sessions`, `pageviews`, `calls`, `forms`, `emails` and `leads`, plus `conversions` when a conversion page is given.
- The answer has `window` (from, to, prevFrom, prevTo), `totals`, `previous` (the same totals for the previous window) and `rows`.

`list_leads` arguments: `from`, `to` or `days`; `env`; `kind` (`call`, `form` or `email`); `path` with `match`; `limit` (default 100, max 500).

- Newest first. Each row has the local time, kind, whether the site counts that kind, page, landing page, channel, source, medium, campaign, keyword (`utm_term`), device and target. The target is the number or address clicked, or the form's name.
- The answer gives the count in the window and says when the list was cut.

## Agent wording (Isaac, 2026-12-10)

Some users run Codex, not Claude. The core already names no vendor: buttons say "Copy prompt for agent" (since 0.15.0), and Settings and INSTALL give the Claude Code command, the Codex command and JSON for any other client. The "Copy prompt for Claude" button Isaac saw comes from a site on a core older than 0.15.0 (MNRC carries v0.12.1); updating that site's core fixes it. This release keeps the rule for the two new tools.

## Left to the builder

The SQL shape, how `traffic.ts` shares helpers with `data.ts`, and the exact tests, provided totals with no filter equal `data()` on the same seed.
