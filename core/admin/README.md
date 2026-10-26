# Admin dashboard UI (`core/admin/`)

The live dashboard. Static files served at `/admin/*`; all data comes from `/admin/api/*` (see `docs/mvp-contract.md`). It is brand neutral: it carries no client names, domains, colors or logos. Each site supplies its own values at install time.

- `index.html`: the shell. `config.js`: the site's settings (see below).
- `files/admin-data.js`: the data layer (`Proto.load`, the synchronous `Proto.data`, `/me`, `/status`, login, logout, and the funnel writes `Proto.saveFunnel` and `Proto.deleteFunnel`).
- `files/proto-app.js`: router, sign-in card, loading and error states, chart and table hydration.
- `files/page-*.js`: the MVP pages (summary, leads, traffic, ai, settings). A card whose data field is missing is left out. `page-traffic.js` also holds the funnel editor (New funnel, Edit, Delete), shown only when `/me` says `canEditFunnels`.
- `fixtures/sample-data.js`: a made-up "Sample Co" (domain `sample.test`) used only by the tests, never loaded by `index.html`.

## Site settings (`config.js`)

The install step reads these values from the site's own config and writes them into `config.js` (or sets `window.AdminConfig` before `config.js` runs). Every field has a neutral default, and a missing field never breaks the page.

| Field | Default | What it does |
| --- | --- | --- |
| `name` | `"Your site"` | The site's name. Shown in the menu, the sign-in card and the page title. |
| `logoUrl` | `null` | URL of a square logo image. When `null`, the sidebar mark is a monogram: the first letters of up to two words of `name`, on the accent, with a 12px radius. The text is white or near-black, whichever reaches 4.5:1 on the accent. |
| `accent` | `"#5E6673"` | A hex color (`#RGB` or `#RRGGBB`) that tints the whole dashboard. The default is a neutral slate. |
| `timezone` | `"America/Chicago"` | IANA zone used for "yesterday" and for the dates on every page. |
| `domain` | `location.hostname` | The site's domain, without a scheme. |
| `api` | `"/admin/api"` | Optional base path of the data API. |
| `sitemap` | auto | Optional path, or list of paths, of the sitemap the funnel editor's page picker lists pages from. When unset, the picker reads the `Sitemap:` lines in `/robots.txt`, then tries `/sitemap.xml` and `/sitemap-index.xml`. Sitemap indexes are followed, and every URL becomes a path on the current host, so a Preview reads its own copy. |

## Checks

- `node core/admin/smoke.mjs` builds every page at 7, 28 and 90 days against the fixture (trimmed to the MVP shape, the full fixture, an all-zero one and an all-empty one), as a client and as a funnel editor.
- `node core/admin/check.mjs [screenshot dir]` serves this folder at `/admin` (no trailing slash), reads the brand from this folder's `config.js` (so it also runs as `node analytics/admin/check.mjs` on a branded site), mocks `/admin/api/*` with Playwright and checks sign-in, the monogram, Summary, period refetch, error and empty states, page errors and axe in light and dark, and the funnel editor (keyboard, axe light and dark, phone width, reduced motion). Playwright and axe-core load from the `node_modules` folder named by `ANALYTICS_TEST_MODULES`, else from the repo's own `node_modules`. Screenshots go to the folder you pass, else to a temp folder.
