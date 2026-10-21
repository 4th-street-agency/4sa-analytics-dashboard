# Dashboard prototype (v3, Health direction)

A clickable HTML prototype of the client dashboard. Every figure is SAMPLE. It is not the product build.

- Open `index.html` in a browser. Routes are hash based, for example `#/traffic/funnels`.
- The bar at the top switches the client color, light or dark, width, and Team or Client.
- Spec: `4SA Hub/4th-street/web/analytics-dashboard-package/design/pages-spec.md`.

## Layout

- `files/proto.css`: every shared style and token (the tinted scale, cards, charts, sheets).
- `files/proto-data.js`: the SAMPLE data set. `Proto.data(p)` returns all groups for a period of `p` days.
- `files/proto-components.js`: pure string components (no DOM). The page module contract is in its header.
- `files/proto-app.js`: the shell (menu tree, router, period control, chart and table hydration, `Proto.sheet`, `Proto.confirm`).
- `files/page-<group>.js`: one module per menu group.

## Checks

- `node files/proto-smoke.mjs files/page-*.js` runs every page builder at 7, 28 and 90 days for both roles.
- `node tools/audit-actions.mjs` clicks every action in headless Chromium (Playwright from `~/Projects/ovw-web-analytics/node_modules`).
- `node tools/verify-shell.mjs [shots dir]` checks the shell: axe on every route in light and dark, keyboard, sheets, tables, charts and the router.
- `tools/sync-preview.sh` copies the build into the visual companion folder so the browser pane shows it.
