# Settings layout: design

Status: direction A (one card per group) picked by Isaac on 2026-12-10. Short design, awaiting approval.

## Why

The Settings pages feel cramped, Connections most of all (Isaac, 2026-12-10, from a live dashboard). Connections is one card holding 13 rows under small 12px group labels, with 11px row padding. Each description shares a wrapping line with the setting names, and Agent access (the URL, the key list, Create agent key) sits inside one row of the list.

## Goals

- Connections becomes one card per group, each with a title and a one-line description:
  - **Your site and search:** Your site, Search Console.
  - **Platforms:** Monid, Embeddings, PageSpeed Insights, Scheduled jobs.
  - **Agent access:** the URL with Copy URL, the keys, Create agent key. This is its own card now, taken out of the Platforms list.
  - **Dashboard:** Tracking, Database, Email, Time zone, Internal traffic.
  - The note "Keys are kept in your hosting settings..." stays, under the last card.
- Every row gets room. The name and status pill sit on the first line, the description on its own line, the setting names (`Uses MONID_API_KEY`) on a quieter line of their own, then the row's buttons. Rows have 16px padding and an 8px gap before the buttons.
- The same row and spacing rules apply to the other four Settings pages:
  - Company: more space between fields.
  - Search Console: the status and property header, then its row.
  - AI platforms: the engine grid gets more padding and gap.
  - People: the person rows and the Add person form.

## Non-goals

- No change to what any row says, does or links to, beyond the group titles and descriptions.
- No server change and no new data.

## Anti-goals

- Breaking a deep link or a check: `#/settings/connections?setup=<key>` still scrolls to and focuses its row (`id="conn-<key>"`, now including `conn-mcp` in the Agent access card), and the row flash still plays.
- Losing density on phones: at narrow widths the cards stack, and rows fall back to one column as they do now.

## Approaches

- **A, one card per group** (picked). It matches how the dashboard's other pages already use cards and needs no new layout pattern.
- B, two columns (group title on the left, rows on the right). It is calmer on wide screens but needs a separate narrow layout, and no other page uses it.

## Left to the builder

The exact CSS within `page-settings.js`'s own style block (no change to `proto.css` shared components unless a token is missing). The group descriptions, in the dashboard's plain voice. Existing checks (`connections.mjs`, `agent-keys.mjs`, `round2-pages.mjs`, `round2-shell.mjs`) keep passing, updated only where they assert the old single card. Proof is before and after screenshots of all five pages at desktop and phone width, from a headless browser.
