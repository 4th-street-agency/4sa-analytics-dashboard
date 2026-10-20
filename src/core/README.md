# core

Core is identical for every client and is updated from the package. It owns:

- Layout, grid, breakpoints, spacing and radius
- Components, states, copy, tooltips and answer-line templates
- Type scale, font weights and motion
- Semantic colors: good, bad and flat deltas, plus neutrals and light and dark surfaces
- HogQL queries
- API routes and rate limits
- Auth
- The allowlist rule (`allowlist.ts`, implemented and tested)
- Funnel math and KPI logic

A theme cannot override any of these. A theme supplies only brand color, logo, favicon, fonts, default mode, client name, time zone, sender name, lead event name overrides, and default KPI target and funnel. Setup rejects a theme whose brand color fails 3:1 against the card surface.

## Status

Only the allowlist is real. Every other module here is a placeholder that exports a TODO marker. The Phase 2 extraction source is the existing OVW build, which is NOT copied in this scaffold.
