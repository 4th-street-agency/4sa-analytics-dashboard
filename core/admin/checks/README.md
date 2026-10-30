# Per-workstream browser checks

`node core/admin/check.mjs [screenshot dir]` runs its own sections, then imports every `*.mjs` file in this folder in name order and runs it. Each workstream of the Search Dashboard rollup adds one file here, so no two of them edit `check.mjs`.

A check file exports:

- `run(H)` (required, async). `H` is `{ open, ok, BASE, OUT, AXE, errors, json }`:
  - `open(width, height, state, { scheme, url, motion, init, routes })` opens a headless page with the mock API and resolves to `{ ctx, page }`. `state` is the mock's state object: `{ signedIn: true }` at least. Close `ctx` when done.
  - `ok(name, pass, info)` records a result. Start each name with the area, for example `search: ...`.
  - `BASE` is the dashboard's URL (`BASE + '#/content/search'`), `OUT` the screenshot folder, `AXE` the axe-core source to inject with `page.addScriptTag({ content: AXE })`.
  - `errors` collects page and console errors; the run fails at the end if it is not empty.
  - `json(route, status, body)` answers a Playwright route, for a test's own `routes` mocks.
- `mock(ep, req, url, s, answer)` (optional). The mock API asks every check file's `mock` first, for every request: `ep` is the path after `/admin/api/` (`content/search`), `req` the Playwright request, `url` a `URL`, `s` the state object given to `open`. Return `answer(status, body)` to answer, or `undefined` to pass. The first answer wins, so only answer for your own paths, and only when your state says so (for example `if (!s.search) return undefined`).

Until a workstream answers for them, the rollup routes (`content/*`, `ai/audit`, `ai/answers`, `google/*`, `mcp`) answer `503 { ok: false, message: 'Not built yet.' }`, as the server stubs do.

Rules for every new page (from the plan): axe 0 violations in light and dark, no sideways scroll at 390 and 320, targets at least 24px, keyboard reachable, Escape closes sheets. Browsers are headless only.

`00-plumbing.mjs` is Workstream 0's: the menu, the stub pages, and page loaders.
