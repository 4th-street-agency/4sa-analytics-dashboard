# Admin dashboard UI (`core/admin/`)

The live dashboard. Static files served at `/admin/*`; all data comes from `/admin/api/*` (see `docs/mvp-contract.md`). It is brand neutral: it carries no client names, domains, colors or logos. Each site supplies its own values at install time.

- `index.html`: the shell. `config.js`: the site's settings (see below).
- `files/admin-data.js`: the data layer (`Proto.load`, the synchronous `Proto.data`, `/me`, `/status`, login, logout, and the funnel writes `Proto.saveFunnel` and `Proto.deleteFunnel`).
- `files/proto-app.js`: router, sign-in card, loading and error states, chart and table hydration.
- `files/answer-md.js`: `Proto.answerMd(md, { level, sources })`, an AI answer's markdown as HTML that is safe to insert. The text is untrusted: it is escaped first, only http and https links are kept, and images are never fetched.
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
| `pages` | none | The site's own pages, added to the menu. See "Site pages" below. |
| `pageMap` | none | Optional groups for the Page map: `{ groups: [{ label, match: ['/prefix', ...] }] }`. See "Page map" below. |

## Site pages

A site can add its own pages to the dashboard, for example a launch plan. Each one gets an item in the menu, after the core pages and before Settings, and the hash route `#/<id>`. Its code lives in the site, outside `analytics/`, so package updates never touch it.

Declare each page in `config.js`, in the `defaults` object:

```js
pages: [
  { id: 'launch-plan', label: 'Launch plan', icon: 'map', script: '/admin/site/launch-plan.js', layout: 'full' }
]
```

| Field | What it does |
| --- | --- |
| `id` | Lowercase letters, digits and hyphens, up to 40 characters, starting with a letter. It becomes `#/<id>`. It cannot be a core page id (`summary`, `leads`, `traffic`, `ai`, `content`, `optimize`, `page-map`, `settings`). |
| `label` | The menu item and the page title. |
| `icon` | A core icon name (`map`, `page`, `search`, `eye` and the rest of `Proto.ICONS` in `files/proto-components.js`). Default `page`. |
| `script` | A path on this site. It must be same origin. Serve it from outside `analytics/`, and from somewhere the build does not wipe: for example keep the source in the site's own folder and copy it to `public/admin/site/` in the same prebuild step that copies `analytics/admin/`. |
| `layout` | `'full'` or `'page'` (the default). |

An entry that breaks a rule is left out of the menu, with a console warning that names it. Nothing else breaks.

### The script

The dashboard loads the script once, the first time someone opens the page, and only when they are signed in. The script registers the page:

```js
Proto.sitePage('launch-plan', {
  mount(el, ctx) {
    // Build the page inside el. Fetch your data from your own route, gated with the package's session check.
    fetch(ctx.api + '/launch-plan', { signal: ctx.signal }).then(r => {
      if (r.status === 401) return ctx.signedOut();
      return r.json();
    }).then(data => { /* draw */ }).catch(() => {});
    window.addEventListener('wheel', onWheel, { capture: true, passive: false, signal: ctx.signal });
    return () => { /* optional: anything ctx.signal does not clean up */ };
  }
});
```

`mount(el, ctx)` is called every time the page is shown. `el` is an empty element, the only thing in the content area. `ctx` holds:

| Field | What it is |
| --- | --- |
| `id` | The page id. |
| `me` | `{ email, people }` for the person signed in. |
| `api` | The data API base, `config.api` or `/admin/api`. |
| `config` | The whole `AdminConfig`. |
| `theme` | `'light'` or `'dark'` when the page mounts. The page follows later changes on its own if it styles with the dashboard's CSS variables (`--card`, `--ink`, `--ink-2`, `--line`, `--raised`, `--accent` and the rest). |
| `query` | The hash's query, for example `{ q: 'pricing' }` for `#/launch-plan?q=pricing`. |
| `signal` | An `AbortSignal`, aborted when the page is unmounted. Pass it to every `fetch` and every `addEventListener` on `window` or `document`, and they clean up on their own. |
| `navigate(path)` | Go to another dashboard page, for example `ctx.navigate('traffic/pages')`. |
| `signedOut()` | Call it on a 401 from your own route. It shows the sign-in card, as the core pages do. |

`mount` may return an unmount function. The dashboard aborts `ctx.signal` and then calls it whenever the page leaves the screen: another page opens, the person signs out, or a session expires. A page is mounted again on its next visit, without loading the script again.

If the script cannot be loaded, does not call `Proto.sitePage` with its id, or `mount` throws, the page shows the dashboard's error card with Retry. Retry loads the script again.

### Layouts

- `'page'`: the content area as on every core page, with its padding, scrolling the whole main column.
- `'full'`: the element fills everything below the header, to the right and bottom edges, and main does not scroll. Use it for a canvas. The page does not crossfade in or out.

Both layouts hide the period control and the freshness line, and leave the period out of the page's URL. The dashboard's own period is kept for when the person goes back to a core page.

### Keyboard and wheel

The dashboard listens for keys only while the phone menu or a sheet (a dialog) is open: Escape and Tab. It has no wheel handler and no other shortcuts, so a page's own keys and wheel do not fight it. Two rules keep a page from fighting the dashboard:

- Skip your keys when the target is an input, a textarea or a select, and when a dialog is open (`document.querySelector('.fx-host')`).
- On `window` wheel listeners, act only when `el.contains(event.target)`, so the menu still scrolls.

## Page map

`#/page-map` (`files/page-map.js`) puts every live page of the site on one canvas, from `GET /admin/api/page-map` (`server/page-map.ts`). The pages are the union of the sitemap, Search Console, recorded visits and the latest site health crawl, each with its last 28 days. A site that imported a URL map sees each row's decision on its card, and old URLs it retires or redirects in a Redirects group.

Groups, in this order: Home for `/`; the groups in `pageMap.groups`, in config order; Pages, for a top-level page with nothing under it; one group per first path segment with two or more pages, title-cased (`/case-studies/a` goes in Case Studies); then Redirects. A configured group takes every page whose path is one of its `match` prefixes or is under one (`'/blog'` takes `/blog` and `/blog/a`; `'/blog/'` takes only what is under it; `'/'` takes only the home page). The first group that matches wins.

```js
pageMap: {
  groups: [
    { label: 'Company', match: ['/about', '/team', '/careers'] },
    { label: 'Legal', match: ['/privacy-policy', '/terms'] }
  ]
}
```

Card places and the zoom are kept per browser, in `localStorage` under `4sa-page-map:<domain>:v1`. Reset layout clears them.

## Optimize

The Optimize group (`#/optimize`) sits after Content and before Page map. Its summary has one card per page.

- **Heatmaps** (`#/optimize/heatmaps`, `files/page-heatmaps.js`) reads `GET /admin/api/heatmaps` for the period on screen, a page (`?path=`) and a device (`?device=desktop|tablet|mobile`). It keeps the period control on the page. The page is shown in a same-origin frame of `<path>?_4sa_nt=1` named `_4sa_nt`, so the tracker records nothing inside it, at 1280, 834 or 390 px and scaled to fit. Clicks are drawn over it at their element, or at their page position when the element changed (the page says how many). Fold lines mark 25, 50, 75 and 100% of the page with the share of pageviews that reached them. A side list names the most clicked controls as the page names them ("Portfolio (top menu)"), with clicks inside a button or link counted for it; selecting one outlines it on the page. The names come from the live page as it is now (`labels=1`). When the server read that page and the frame shows it too, a name the server could not settle is taken from the frame if its path matches one element there, and a settled name the frame contradicts is marked approximate. Otherwise it says it is approximate. After a redirect the page says so and draws clicks at their page positions. The page also gives clicks and pageviews for each device, a note when the sample is small, and a note when an A/B test is running on the page.
- The frame needs the site to allow framing by itself. A site that sends `X-Frame-Options: DENY`, or a `frame-ancestors` that leaves out `'self'`, gets a plain message with the fix: send `X-Frame-Options: SAMEORIGIN` or `Content-Security-Policy: frame-ancestors 'self'` on the site's pages. The side list and the scroll figures still show.
- **A/B tests** (`#/optimize/ab`, `files/page-ab.js`) reads `GET /admin/api/ab`, and `ab?id=` for one test (`#/optimize/ab?id=<id>`). New test makes a draft; Start, Stop, Declare winner and Delete draft each ask first. Results give each page's visitors, leads, conversion rate, chance to be best and lift against the original with its 90% range, a chart of the conversion so far, and the verdict in plain words. Variant pages must be `noindex`, with a canonical link to the original page.

Before the database migration both pages say they need a database update. The data layer calls are `Proto.heatmaps`, `Proto.abTests`, `Proto.abTest`, `Proto.saveAbTest`, `Proto.abAction` and `Proto.deleteAbTest` (`files/admin-data.js`).

## Form entries

On a site that stores form entries (`leads.entries` in `GET /admin/api/data`), Leads shows who sent each form. All leads gets a Name column, and the name opens the entry with its message, answers and Delete entry. Forms gets a Form entries card that lists every entry of the period, blocked ones included, from `GET /admin/api/lead-entries`. When old entries are not being deleted, every Leads page and the Scheduled jobs row on Settings, Connections say so. A site that stores none shows nothing new and asks for nothing more.

Everything in an entry was typed by a stranger, the form and rule names included, so it reaches the page only through `c.esc` or a component that escapes. The data layer calls are `Proto.leadEntries`, `Proto.leadEntry`, `Proto.deleteLeadEntry` and `Proto.entryCleanupText` (`files/admin-data.js`).

## Checks

- `node core/admin/smoke.mjs` builds every page at 7, 28 and 90 days against the fixture (trimmed to the MVP shape, the full fixture, an all-zero one and an all-empty one), as a client and as a funnel editor.
- `node core/admin/check.mjs [screenshot dir]` serves this folder at `/admin` (no trailing slash), reads the brand from this folder's `config.js` (so it also runs as `node analytics/admin/check.mjs` on a branded site), mocks `/admin/api/*` with Playwright and checks sign-in, the monogram, Summary, period refetch, error and empty states, page errors and axe in light and dark, the funnel editor (keyboard, axe light and dark, phone width, reduced motion), and site pages (a dummy canvas page: menu item, one script load, mount and unmount, full layout geometry at 1440, 390 and 320, error and Retry). Playwright and axe-core load from the `node_modules` folder named by `ANALYTICS_TEST_MODULES`, else from the repo's own `node_modules`. Screenshots go to the folder you pass, else to a temp folder.
