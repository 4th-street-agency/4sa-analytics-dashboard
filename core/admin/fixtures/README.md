# Fixtures

`sample-data.js` is the period data every page module is built against (`/admin/api/data`).

Each `*.mjs` file here is one workstream's answers from its own endpoint, for `node core/admin/smoke.mjs`. It exports `shapes()`, returning a list of `[name, { group, page, x, err }]`:

- `group` and `page` name the page (`page` left out or `null` for a group summary).
- `x` is what the page's load function resolves to, as the page receives it in `ctx.x`. Use `null` for a failed read.
- `err` (optional, default 0) is what `Proto.loadError(group, page)` returns for that shape, for example `503` before the migration.

Smoke builds every shape with each of the four period data shapes and fails on a throw, a short or missing answer, `undefined`, `NaN`, `[object Object]`, `null`, an em or en dash, or `Sample data`. Cover at least: not configured (the locked card), configured with no data yet, a full answer, a failed read, and before the migration. Neutral names only: no client brand data.
