# Admin dashboard UI (`core/admin/`)

The prototype, live. Static files served at `/admin/*`; all data comes from `/admin/api/*` (see `docs/mvp-contract.md`).

- `index.html`: the shell. `config.js`: the site's name, logo URL, accent hex and timezone (Bloom Creativ defaults; a site replaces the file or sets `window.AdminConfig` first).
- `files/admin-data.js`: the data layer (`Proto.load`, the synchronous `Proto.data`, `/me`, `/status`, login, logout).
- `files/proto-app.js`: router, sign-in card, loading and error states, chart and table hydration.
- `files/page-*.js`: the MVP pages (summary, leads, traffic, ai, settings). A card whose data field is missing is left out.
- `fixtures/sample-data.js`: the prototype's SAMPLE generator. Used only by the tests, never loaded by `index.html`.

## Checks

- `node core/admin/smoke.mjs` builds every page at 7, 28 and 90 days against the fixture (trimmed to the MVP shape, the full fixture, an all-zero one and an all-empty one).
- `node core/admin/check.mjs [screenshot dir]` serves this folder, mocks `/admin/api/*` with Playwright (from `~/Projects/ovw-web-analytics/node_modules`) and checks sign-in, Summary, period refetch, error and empty states, page errors and axe.
