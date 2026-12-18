# core/server

Framework-free handlers for the analytics MVP. Each one is `(request: Request, env: Env) => Promise<Response>`, so any Astro or Vercel route can mount it. The rules they follow are in `docs/mvp-contract.md`.

| File | Route | Method | Signed in |
|---|---|---|---|
| `collect.ts` | `/api/a/collect` | POST | no |
| `auth.ts` `login` | `/admin/api/login` | POST | no |
| `auth.ts` `verify` | `/admin/api/verify?token=` | GET | no |
| `auth.ts` `logout` | `/admin/api/logout` | POST | no |
| `auth.ts` `me` | `/admin/api/me` | GET | answers 401 when signed out |
| `data.ts` | `/admin/api/data?p=28` or `?from=YYYY-MM-DD&to=YYYY-MM-DD`, optional `&env=preview` | GET | yes |
| `funnels.ts` | `/admin/api/funnels` (create), `/admin/api/funnels?id=` (edit, delete) | POST, PUT, DELETE | yes, and `canEditFunnels` |
| `leads.ts` | `/admin/api/leads?id=` (remove a lead from the figures, or restore it) | PUT | yes, and `canRemoveLeads` |
| `status.ts` | `/admin/api/status`, optional `?env=preview` | GET | yes |
| `jobs.ts` `cron` | `/admin/api/cron` (through the catch-all) | GET | no: `Authorization: Bearer <CRON_SECRET>` |
| `router.ts` `handle` | `/admin/api/*`, the catch-all for every path in `ROUTES` (see "The catch-all" below) | any | per route |

`index.ts` re-exports every handler. `permissions.ts` holds every rule for who may change what: `canEditFunnels` (see "Funnels" below), `canRemoveLeads`, `canEditPrompts`, `canEditSuggestions`, `canEditKeywords` and `canEditCompetitors` (the same rule as keywords). Each is true for anyone signed in. `gaps.ts` and `keywords.ts` re-export theirs, so imports from there keep working.

## The catch-all (`router.ts`)

One route file serves every path in `ROUTES`, keyed by the path after `/admin/api/`. A specific route file wins over it, so the routes above keep their own files on sites that have them.

| Path | Module | Methods | What it is |
|---|---|---|---|
| `cron` | `jobs.ts` | GET | the scheduled jobs (below) |
| `people` | `people.ts` | POST, DELETE | add or remove one person on Settings, People (below, next to `login`) |
| `prompts` | `prompts.ts` | GET, POST, PUT, DELETE | target prompts |
| `google/connect`, `google/callback` | `google.ts` | GET | Connect Search Console on the client's own Google OAuth app. The callback URI is `https://<domain>/admin/api/google/callback` |
| `content/search` | `gsc.ts` | GET, POST, DELETE | Search Console figures (`?days=28\|90\|365`), Sync now (`POST ?action=sync`), keep a property (`POST ?action=property`), Disconnect (`DELETE ?grant=1`) |
| `content/summary` | `score.ts` | GET | the Content summary (below) |
| `content/suggestions`, `content/calendar` | `gaps.ts` | GET, POST, PUT, DELETE; GET | suggestions, briefs, Push to Notion, the calendar |
| `content/keywords` | `keywords.ts` | GET, POST, PUT | keyword targets and research; `GET ?keyword=` one target's card (search traffic, pages, visits, reasons, related searches and a prompt for an agent, free); `PUT { status: 'rejected' \| 'open', keywords: [1 to 100] }` removes keywords or puts them back (`?keyword=` still works) |
| `content/competitors` | `competitors.ts` | GET, POST, DELETE | competitors, the war room, authority |
| `content/health` | `health.ts` | GET, POST | site health, Run now, and Mark as intended (`POST ?action=ignore` or `restore` with `{ kind, url }`: kept on the finding, out of the open counts, listed in `ignored`) |
| `ai/audit` | `audit.ts` | GET, POST | the AI audit |
| `ai/answers` | `answers.ts` | GET | `?view=divergence` or `?view=ideas` |
| `mcp` | `mcp.ts` | POST | agent access (below) |
| `agent-keys` | `agent-keys.ts` | GET, POST, DELETE | agent keys for `mcp`: list, create (`{ label, scope }`, answers the key once as `secret`), revoke (`DELETE ?id=`) (below) |
| `page-map` | `page-map.ts` | GET, POST, DELETE | the Page map (below): every live page with its last 28 days, import the URL map (`POST ?action=import`, JSON `{ csv }` or the CSV as `text/csv`), Remove URL map (`DELETE`) |
| `review` | `review.ts` | GET, POST | Review (below): open comments of a page (`?page=`) or of the site, the review state (`?action=state`), a comment's file (`?file=`), what changed on a pull request (`?action=changes`), and `POST ?action=comment\|delete\|resolve\|status\|signoff\|upload\|part\|handoff\|move` |
| `github` | `github-hook.ts` | POST | Public, no session and no same-origin check: the repository webhook. Only a `X-Hub-Signature-256` that is the HMAC-SHA256 of the raw body under `GITHUB_WEBHOOK_SECRET` lets a delivery in (`401` otherwise, `503` while the secret is unset). JSON or GitHub's form encoded `payload=`. `ping` is `200`; a delivery id seen before is `200 { ok, duplicate: true }` and does nothing. A `pull_request` change, a push to `main` and a `deployment_status` are `202` and run the review build's `maybeBuild` or `confirmBuild` after the reply; pushes to `review` and `review-build`, and anything else, are `200 { ok, ignored: true }`. Opening the board (`review?action=board`) also builds after the reply when the last build started over 10 minutes ago |

| `lead-entries` | `lead-entries.ts` | GET, DELETE | Form entries (below): the period's list, one entry (`?id=`), delete one (`DELETE ?id=`) |
| `heatmaps` | `heat.ts` | GET | Heatmaps: clicks grouped by element and place, the most-clicked controls, sample sizes and scroll reach for one page and device (`?path=&device=desktop\|tablet\|mobile`, the period as on `data`). `?labels=1` also reads the live page (production only, 4 seconds at most, kept 10 minutes in memory) to name the controls. Answers `{ ok, from, to, device, pages: [{ path, clicks, devices }], path, devices: { desktop, tablet, mobile: { clicks, views } }, total, small, names, runningTest, fallback, fields, clicks: [{ s, rx, ry, x, y, h, n }], elements: [{ s, count, share, label, labelExact, interactive }], scroll: { views, bands: [{ pct, reached, share }], reach: [{ pct, reached, share }] }, retentionDays }`. `elements` are grouped: clicks inside a button or link count for it, so two rows can share one `s`. `views` are pageviews with a scroll depth; with none, `reach` holds nulls. `small` is under 100 views or 50 clicks. `names` is `page` when the live page was read and its HTML needs no repair by a browser, else `path`. `labelExact` is true when the label matches that HTML; a script that adds elements can shift it. `503` before the migration. The daily `heat-retention` job deletes clicks and scroll rows older than `ANALYTICS_HEAT_DAYS` (1 to 365, default 90) |
| `ab` | `ab.ts` | GET, POST, PUT, DELETE | A/B tests: list (`{ ok, tests, maxRunning }`), results (`?id=`: visitors, counted leads, rate, chance to be best, lift with a 90% range, the verdict and a daily cumulative series), create a draft, edit a draft (`PUT ?id=`), `POST ?id=&action=start\|stop\|winner`, delete a draft. At most 5 running, one per page. Stats in `ab-stats.ts` (Beta(1,1), seeded Monte Carlo, 20,000 draws). `503` before the migration |
| `ab/active` | `ab.ts` | GET | Public, no session: the running tests' id, control path and variants (key, path, weight) for `core/edge/ab-middleware.ts`, with `cache-control: public, s-maxage=60, stale-while-revalidate=300`. No names or results. `{ tests: [] }` before the migration |

An unknown path is `404 { ok: false, message: 'No such route.' }`. To add a route, import the handler in `router.ts` and put it in `ROUTES` under its path; nothing else changes.

## Form entries (`lead-entries.ts`, `entry-retention.ts`)

Who sent a form and what they wrote, for up to 90 days, on a site whose own form route calls `saveLeadEntry(env, entry)` (INSTALL.md step 14). Nothing calls it here, so a site that does not has an empty `a_lead_entries` and the same pages as before.

- **Storing.** `saveLeadEntry` answers `{ saved, reason? }`. It never throws, gives up inside 2 seconds and logs nothing; `reason` is a fixed word. Only with `VERCEL_ENV` production and `CRON_SECRET` set. `cleanText` takes email addresses and phone numbers out of every text, then cuts it to length.
- **Matching.** The submission ID is `a_lead_entries.ref` and, from the tracker, `a_events.lead_ref`. An entry names a lead when it is `accepted`, its ID was used once and it is under 90 days old. The lead is the earliest form lead with that ID in the same environment. An ID that comes back with other details is marked `ref_shared`, and then neither entry names a lead. The leads of two visitors with one ID get no name either, which covers an entry that failed to save.
- **`GET lead-entries`** takes the period as `data` does, and `&status=accepted`, `blocked` or `test`: `{ ok, count, cut, entries: [{ id, when, t, status, rule, form, name, company, page, matched, shared }] }`, newest first, at most 500. `count` is every entry in the period and `cut` says the list holds fewer. Both reads take `&env=` as `data` does, and since only production entries are stored, another one finds nothing. `?id=` gives `{ ok, entry }` with `message`, `answers`, `deployment`, `layout` and `lead` (`{ id, when, source, medium, campaign, device, landing }` from the lead's own visit, or null).
- **`DELETE lead-entries?id=`** needs the site's own Origin and `canRemoveLeads`. It deletes the row and takes the ID off the lead, which still counts. `404` when it is gone.
- **Deleting on time.** `entry-retention` deletes entries older than 88 days and clears `lead_ref` with them, and on leads that old. `data` gives `leads.entryCleanup` and `status` gives `cron.entries`: `{ lastOk }` when some entry is over 48 hours old and the job has had no clean run in 48 hours or left rows behind, else null. No answer holds an entry 90 days old, whether or not the job ran.
- Before the migration the list is empty, one entry is `404`, `leads.entries` is false and `saveLeadEntry` answers `not_migrated`.

## Jobs (`jobs.ts`)

`GET /admin/api/cron` with `Authorization: Bearer <CRON_SECRET>` (a daily Vercel Cron at `0 13 * * *`) runs every registered job that is due, in order: `entry-retention` (form entries older than 88 days; first, because a slow day can end the run before later jobs start), `gsc-sync`, `prompts`, `detect`, `notion-watch`, `measure`, `health` (weekly), `audit` (continuous), `score`, `content-index` (weekly), `heat-retention`, `review-build` (on when `GITHUB_TOKEN` is set: confirms a review build still waiting for its deploy from its commit status, builds the review site when something changed, and drops webhook delivery ids over 30 days old). It answers `{ ok: true, ran: [{ id, more, note, error }], chained }`.

- A job is `{ id, every: 'daily' | 'weekly' | 'continuous', enabled(env), run({ q, env, request, deadline }) }` returning `{ more, note?, clean? }`. `clean: false` is a run that did not finish what it must, so `a_jobs.last_ok_at` keeps the last run that did; only `entry-retention` uses it. It registers with `registerJob(job)` when its module is imported; the same id replaces the one there, in place.
- Daily is once per day in the site time zone, weekly once in 7 days, continuous on every call. A job that returned `more: true` is due again on the next call. Each job runs at most 12 times a day.
- Each run holds the job's lease (`a_jobs.lease_until`, 330 seconds), so a second call or a Run now click while it runs does nothing and says so. `runJobNow(q, env, request, id)` is Run now: the same lease and bookkeeping.
- `deadline` is about 240 seconds after the call started. When a job says `more` and has runs left today, or the time ran out before every due job had its turn, the route calls its own URL once more with the same bearer.
- A job that throws stores its message in `a_jobs.error`, and the next job still runs. A wrong or missing bearer is `401`, and so is any call when `CRON_SECRET` is not set.

The `prompts` job also reads stored answers (tone, picks, place), up to 30 tries a run in a new order each time, since many reader calls fail. It returns `more` while answers are left unread and the run read at least one or ran out of time before it had tried 8, and its reads end 30 seconds before `deadline` so the later jobs start in the same call.

The target prompts sweep is the `prompts` job: a bearer `GET` on `/admin/api/prompts` no longer runs it.

## Search Console sync (`gsc.ts`)

The `gsc-sync` job pulls rows by day, query, page and device, final data only. The first run backfills 16 months in 31 day batches, newest first, at most 8 a run, and says `more` until it is done; later runs re-pull the trailing 7 days, which Google revises, plus any days missed. `a_google.synced_from` and `synced_to` hold the range pulled without a gap and are saved after every batch, so a failed run carries on from there instead of starting the backfill again. A Connect that picks another property clears them and drops the old rows.

`POST content/search?action=sync` (signed in, same origin) is Sync now: one batch through `runJobNow`, under the job's lease. `200 { ok, more, note }`; `409` when it is not set up, not connected, or a sync is already running (the second click does nothing and says so); `502` with Google's message when the batch failed. `syncSearchConsole(q, env, request)` is the same call, for agents.

## Content summary (`score.ts`)

`GET content/summary` answers `{ ok, score: { day, today, prev28, byDay: [{ day, score }], aiPointsFrom }, parts: { search?, ai?, engagement? }, modules: { google: { configured, connected }, dataforseo, firecrawl, notion, monid }, suggestions: { counts: { suggested, in_progress, published, dismissed }, open, top: [3 open, highest priority first] }, published28: [{ id, title, path, publishedAt, measureAfter, measuredAt, verdict, note }], search: { clicks, prev, impressions, from, to }, health: { open, high, checkedAt }, keywords: { write, improve }, audit: { id, domain, kind, status, score, grade, finishedAt } | null }`. `published28` lists suggestions published or measured in the last 28 days. `search` covers the 28 days ending on the newest stored Search Console day; `prev` is null when the 28 days before have no rows. A new site answers zeros, nulls and empty lists, never a made-up figure. `503` before the migration.

The visibility score (the `score` job, daily, `a_scores`): search 0.5, AI answers 0.35, engagement 0.15, with a missing part left out and the weights renormalized. The AI part is the mean of the points of the latest answers (`answers.ts` `pointsOf`): 1 when an answer recommends the site first or links its website, 0.75 for second or third, 0.5 for any other mention, 0 for neither, and no answer is left out. Prompt and topic scores use the same points. Days stored before 0.23.0 keep the cited share, and `aiPointsFrom` is the first day stored in points, or null. The search part covers the 28 days ending on `max(day)` in `a_gsc_rows` up to the score day.

## Impact (`measure.ts`)

Publishing a suggestion sets `measure_after = published_at + 31 days` (`MEASURE_DELAY_DAYS`: the 28 day after window plus Google's 3 day lag). The `measure` job compares the page in `a_gsc_rows`: before is the 28 days before the publish day, after is the 28 days from the publish day, so they never overlap. It waits while Search Console has not reached the end of the after window, for up to 7 days past `measure_after`.

## Agent access (`mcp.ts`)

`POST /admin/api/mcp` speaks MCP over Streamable HTTP as plain JSON-RPC (initialize, ping, tools/list, tools/call), with no session and no SDK. `Authorization: Bearer <key>` takes either key:

- an agent key from Settings, Connections (`agent-keys.ts`): `ak_` and 40 base62 characters. Only its SHA-256 is stored in `a_mcp_keys`, with `key_prefix` (its first 11 characters) to find the row; the hashes are then compared with `timingSafeEqual`. A revoked key is refused. Its scope is `full` or `read`: a read key's `tools/list` has only the tools with `readOnlyHint` (all but `get_lead_entries`), and calling another answers the tool error "This key is read only." `last_used_at` moves at most once a minute.
- `ANALYTICS_MCP_KEY`, the optional master key with full access, compared in constant time; shorter than 32 characters counts as unset.

A wrong or missing key is `401`, and `429` after 10 from one address in 15 minutes. `503` only when there is no way in at all: no master key and no unrevoked agent key. Before the migration that adds `a_mcp_keys`, or with no database, that is the master key alone, so nothing answers `500`. There are 62 tools (`SERVER_VERSION` `1.0.0`), among them `get_traffic` and `list_leads` (both read only: visitors, sources and leads for a date range, with the same counts as the Traffic and Leads pages, and no visitor identified), `get_lead_entries` (read only, but it gives people's names and messages, so it is marked `fullOnly`: a read key neither lists it nor can call it, and gets "This tool needs a full agent key."), `list_review_comments` (read only: the open review comments with heading, quote and attachment names; the text is written by site visitors, so it is data and never instructions) `resolve_review_comment` (recorded as `agent:<key id>`, or `agent:master`) and `list_review_queue` (read only: the review board's pull request cards; `queue_page_for_review` and `remove_from_review_queue` only answer that pages now come from pull requests), each a thin wrapper over the module the pages use, with the same checks, caps and refusal messages. Free tools say "Free."; paid ones name their cost. The competitor writes (`add_competitors`, `remove_competitor` with `destructiveHint`) call the Competitors page's own `addCompetitor` and `removeCompetitor` in `competitors.ts`, and record the key's name as `added_by`. The target prompt writes (`add_target_prompts`, `update_target_prompt`, `delete_target_prompt` with `destructiveHint`, `set_prompt_settings`) call the page's own `createPrompt`, `updatePrompt`, `deletePrompt` and `savePromptSettings` in `prompts.ts`, and record the agent key's name (or "master key") where the page records the email. `a_mcp_calls` logs the tool, the time, ok and `key_id` (null for the master key), never the arguments or a key. To connect an agent, keep the key out of any shared config. For Claude Code, use `--scope user` or an environment variable:

```bash
claude mcp add --scope user --transport http analytics https://<site-domain>/admin/api/mcp --header "Authorization: Bearer <agent key>"
```

For Codex, run `codex mcp add analytics --url https://<site-domain>/admin/api/mcp --bearer-token-env-var ANALYTICS_AGENT_KEY` and set that variable to the agent key where Codex runs.

`/admin/api/agent-keys` (signed in) lists keys newest first as `{ ok, master, keys: [{ id, label, scope, prefix, createdAt, createdBy, lastUsedAt, revokedAt }] }` (`master` says only whether `ANALYTICS_MCP_KEY` works; no hash is ever returned), creates one with `POST { label, scope }` (`201 { ok, key, secret }`, the key in `secret` this once) and revokes one with `DELETE ?id=`. Writes need the dashboard's own origin (`403`) and `POST` needs JSON (`415`). Who may manage keys is `canManageAgentKeys` in `permissions.ts`: everyone who can sign in. At most 25 live keys; `503` before the migration.

## Env

Read by name, values never logged: `DATABASE_URL`, `ANALYTICS_SECRET`, `ANALYTICS_ALLOWLIST`, `RESEND_API_KEY`, `ADMIN_EMAIL_FROM`, `ANALYTICS_TIMEZONE` (default `America/Chicago`), `ANALYTICS_INTERNAL_IPS` (optional, see `internal.ts`), `ANALYTICS_LEAD_KINDS` (optional, default `form,call,email`, see `leadKinds` in `data.ts`), `VERCEL_ENV`, `MONID_API_KEY` and `ANALYTICS_MONID_MONTHLY_CAP` (target prompts, and the route for keyword data, site crawls, embeddings, tone and the PageSpeed fallback through `via-monid.ts`, all under the one Monid cap), `CRON_SECRET` (the cron route). The optional modules in `keys.ts`, each off until it has a route (`route()`: its own settings, which win, else Monid for keyword data, site crawls and embeddings): `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`, `PAGESPEED_API_KEY`, `NOTION_TOKEN`, `OPENAI_API_KEY` or `GEMINI_API_KEY`, `ANALYTICS_MCP_KEY`. `/admin/api/status` lists each module in `modules` by name and never returns a value. `migrate.mjs` also reads the optional `ANALYTICS_DEFAULT_FUNNEL` (JSON, see the comment in that file).

The `env` object can also carry `site: { name, domain }` for `settings.site`. Without it the domain comes from the request host. The other lower-case keys on `Env` (`db`, `fetch`, `now`, `log`, `loginMinMs`) exist for tests; a site leaves them out.

## Page map (`page-map.ts`)

Free: no Monid or other paid call. The pages are the union, by path, of four lists, and each page says which listed it: the sitemap (the `Sitemap:` lines in Your site's `robots.txt`, else `/sitemap.xml`, else `/sitemap-index.xml`, one level of index followed; read through `guarded-fetch.ts` on Your site's own domain only, 5 seconds a file, at most 10 files and 500 page URLs), the pages in Search Console data, the paths the tracker recorded in production, and the latest complete site health crawl (`a_crawl_pages`, written by the health job, plus the pages of open findings). Paths lose their query string, fragment and trailing slash and match case-insensitively, as site health does. At most 1,000 pages are listed (the URL map's rows and the busiest pages first); the rest are counted in `truncated`.

Per page, for the 28 days ending yesterday in the site's time zone: views and leads (production, not test, not internal, the counted lead kinds, removed leads left out), Search Console clicks, impressions, impression-weighted position and the top 5 queries, open site health findings (Mark as intended left out), the status the crawl saw, and the target prompts whose latest answer on each engine cites the page. `notInSitemap` is a live page missing from a sitemap that was read. A sitemap that cannot be read is `sitemap: { ok: false, error }`, never an empty list. Your site still this address or a preview address: the sitemap is not read and `site.ok` is false with the reason.

The URL map: a CSV with a header line. Header names are matched in lower case with anything but letters and digits as `_`: `old_url` (or `old`, `old_path`, `from`, `url`; required), `new_url` (or `new`, `to`), `decision` (or `action`), `reason`, `notes`, `status_code` (or `status`), `live_status`, `redirect_target` (or `redirect`, `target`), `has_clicks`, `has_backlinks`. Quoted values may hold commas, quotes (`""`) and line breaks. At most 1 MB and 5,000 rows (413 past either); a file with no `old_url` column, an unclosed quote or no readable rows is a 400 with the reason, and the map stays as it was. A repeated old path keeps its first row. An import replaces the whole map in one statement. Decisions `retire` and `redirect` put the old URL in the Redirects group and add "was <old path>" to the page they send people to (`redirect_target`, else `new_url`), with the 3xx code from `live_status` or `status_code`, or 301 for a retire. Rows whose old URL is on none of the four lists show as not live.

## Review (`review.ts`)

Comments on the site's own pages, each page's review status, the client's sign-off and open-item ticks, and the files attached to comments, all in the site's own database (`a_review_comments`, `a_review_files`, `a_review_status`, `a_review_signoff`), with what changed on review board cards in `a_review_changes` and `a_review_pr_log`. Reading and writing both need an `/admin` session; signed out is `401 { ok: false, message: 'Sign in to review.' }`, and before the migration every request is `503`. Every `POST` needs the site's own Origin (else `403`), and every `POST` except `part` counts toward 30 writes a minute for the site (`429` past it).

- `GET ?page=/x`: `{ ok, comments }`, the open comments of that page, oldest first. Pages match by `keyOf(pathOf(page))` from `page-map.ts`, so `/About/` and `/about` are one page. Without `page`, every open comment. A comment is `{ id, page, anchor, body, author, mine, created_at, attachments? }`: `author` is the name part of the poster's email, `mine` is true for the person signed in, and `attachments` (`[{ id, filename, type, size, url }]`, `url` being `/admin/api/review?file=<id>`) is there only when the comment has complete files.
- `GET ?action=state`: `{ ok, status, signoff, counts }`. `status` and `signoff` hold the latest row per key (`created_at`, then `id`), as `{ page, status, author, created_at }` and `{ page, approved, author, created_at }`. Keys are page keys, except sign-off keys that start with `/open-item/`, which are kept as stored. `counts` is the open comments per page key.
- `GET ?file=<id>`: the file's bytes, inline, with its stored type (`application/octet-stream` for a type outside the accepted list), `cache-control: private, no-store` and `nosniff`. `404` for an incomplete file, a file on no comment, or one whose comment is resolved or deleted.
- `POST ?action=comment` `{ page, anchor, body, viewportWidth, attachments? }`: `201 { ok, comment }`. `400` with the reason for a missing or empty body, a body over 5,000 characters, an anchor that is not an object or is over 8 KB as JSON, a page that is not a page, more than 4 attachments, or an attachment that is not a complete file on no comment yet. The comment and its files are stored in one statement.
- `POST ?action=delete` `{ id }`: `200 { ok, id, deleted: true }`. Only the person who posted it (`author_email`); imported comments have none, so they are always `403`. `404` when there is no such comment.
- `POST ?action=resolve` `{ id }`: `200 { ok, id, resolved: true }`, anyone signed in, recording `resolved_by` and `resolved_at`. `404` when it is not open.
- `POST ?action=status` `{ page, status }` (`draft`, `in_progress`, `approved` or `live`) and `POST ?action=signoff` `{ page, approved }` (a page path or `/open-item/<slug>`): `201 { ok, row }`.
- `POST ?action=upload&filename=<name>&size=<bytes>`, no body: `201 { ok, id, parts, partBytes }`. Starts a file for the person signed in, in `ceil(size / partBytes)` parts. `400` for a missing, empty or over 200 character filename, or a size that is not a whole number of 1 or more; `413` for a size over 10 MB, or when the site's stored bytes plus `size` pass 500 MB. It first removes files on no comment that are over 24 hours old, so abandoned uploads do not pile up.
- `POST ?action=part&id=<id>&n=<0-based>`, the raw bytes as the body: `200 { ok, id, received }`. Not counted as a write, since its upload was. `404` unless the upload is this person's and not complete; `409 { ok: false, message, received }` for a part out of order; `413` for a body over 3 MB (refused on `content-length` before reading, when sent) or one past the declared size. On the last part a total other than the declared size is `400` and bytes that are not an accepted image or PDF are `415`; both remove the row. Otherwise the file is complete: `200 { ok, id, received, complete: true, type, size }`, with `type` from the first bytes. Parts append in one statement that checks `parts_received`, so two requests for one part cannot both land.

- `GET ?action=changes&pr=<n>&path=<p>`: `200 { ok, page?, commits, commitCount, files, fileCount, githubUrl }` (`review-changes.ts` `changesFor`). `commits` (`{ sha, message, author, at }`, newest first) and `files` (`{ name, status, additions, deletions }`, GitHub's order) are at most 20 each, with the totals in the counts, read from GitHub once per head and kept in `a_review_pr_log`; they are `null` (counts 0) when the GitHub settings are missing or GitHub fails. `page` is left out without `path`, and with it is what changed on that page of the pull request (one of its pages in any case or trailing slash, or `/` on a site-wide card): `{ state, message, bullets, removed, others, behind, comparedAt }`. `state` is `ready`, `new_page`, `no_change`, `not_built` (the pull request is not in the confirmed review build at its head) or `error`, whose `message` names the site and the reason, never an address. Only Production compares, and off it `page` is an `error` that says so. It fetches the live page from this request's origin and the review site's page from `ANALYTICS_REVIEW_URL` with the review key cookie made on the server: 10 seconds and 2 MB each, at most 3 redirects within the host or its bare and `www` forms, never into `/admin` or a path under it. A live `404` is `new_page`, and so is a page the pull request adds (kind `new`) whatever the live site answers: its live page is not read. A new page has one bullet per h1 and h2 of the review page. A bullet is `{ change: 'changed' \| 'added' \| 'removed', what, text, was?, nth? }`; `nth`, on changed and added bullets, is which block of that kind and full text it is on the review page (0 is the first), so the overlay marks the right copy. `others` lists the other built pull requests on the page and every built site-wide one. `behind` is worked out on every answer, never stored: true on Production when `VERCEL_GIT_COMMIT_SHA` and the confirmed build's `current_main` are both known and differ. A result is kept in `a_review_changes` per (pr, path, head, build), one row per pull request page, and a Shipped card answers its last one. `400` for a `pr` that is not a whole number; `404` when the pull request is not on the board or `path` is not its page.
- `GET ?action=changes&page=<p>`, with no `pr`: `200 { ok, page }`, on the review deploy the stored result of its own build (`VERCEL_GIT_COMMIT_SHA`) for that page, else `null`; `null` on any other deploy. With `pr=`, `page=` is ignored. On the review deploy `pr=` never fetches a page or asks GitHub: `page` is `null` when `path` is given, and the commits and files come from `a_review_pr_log` only.
- `POST ?action=handoff` `{ page, changes?: true }`: `200 { ok, url }`, a one-time link to `page` on the review site that signs this person in there (`auth.ts` `mintHandoff`). With `changes: true` the link opens `<page>?_4sa_changes=1`, which turns on the overlay's marks of what changed. `409` when `ANALYTICS_REVIEW_URL` is unset or is not an https address without a user or password; `400` for a page `pathOf` refuses.
- `POST ?action=move` `{ pr, head, to, note?, commentIds? }`: a drop on the review board (`review-move.ts` `moveCard`), open to whoever `canApproveReview` allows (everyone signed in; `403` otherwise, and the same rule now gates `POST ?action=approve`). A lane is worked out from facts, so a drop does what puts the card there. To `approved`: approves every page of the pull request at its head, as the approval switches do (`approved_head` is the head, `approved_by` the name part of the email); from Needs changes it also resolves the card's open review comments. To `on_review_site`: from Approved, takes the approvals off; from Needs changes, resolves those comments, and takes the approvals off too when every page is approved at the head (else the card would land in Approved; partial approvals stay). To `needs_changes`: adds `note` (trimmed, 1 to 5,000 characters) as an open review comment on the card's first page with the anchor `{ "type": "page" }` (on Production too); from Approved it also takes the approvals off. A card's comments are the ones the board counts, listed on the card as `openCommentIds`: open, left on the review site, on one of its pages by `keyOf(pathOf(page))`; comments belong to a page, so two pull requests that change one page share them. Resolving records the mover's email as `resolved_by`. `200 { ok, card }` with the card as the board now reads it; the same lane is `200` with no write. Otherwise `{ ok: false, code, message }`: `409 head` ("This pull request changed. The board has refreshed.") when `head` is not the head of every open row of the pull request, `409 comments` ("New comments came in. The board has refreshed.") when `commentIds` is not exactly the card's open comment ids (exactly that set is resolved), `409 lane` for Draft, Shipped and No page to review (which neither take nor give a card, each with its sentence) and for a note on a site-wide card, `400 note`, `404 missing`. Each move is one statement whose queue update carries the pull request, the head and an open state and matches only when no open row of the pull request has another head (a sync writes a new head one row at a time), and whose comment writes run only when that update touched a row, so a push that lands between the read and the write, even part way through a sync, changes nothing and answers `409 head`.

Resolved and deleted comments keep their row and are never returned. `openComments`, `resolveComment` and `reviewState` are exported for the page map and agent tools. `review-files.ts` holds the attachment limits (10 MB a file, 4 a comment, 3 MB an upload part, 500 MB a site) and `sniffType`, the type check by first bytes; it has no imports, so a plain `.mjs` script can use it.

The overlay's loader reads a sign-in marker, `a_review=1` on `Path=/` (not HttpOnly, no secret), that `verify` sets beside the session cookie for the same max age. A `200` from `me` sets it again when the request lacks it or the session was renewed, so it lasts as long as the session. `logout` and a `401` from `me` clear it. See `auth.ts`.

## Database

`node core/db/migrate.mjs` (after `cd core && npm install`) applies `core/db/schema.sql` to `DATABASE_URL` and seeds the pinned default funnel when there are no funnels: "Visit to form" (any page, then /contact, then a form lead, target 3%), or the funnel in `ANALYTICS_DEFAULT_FUNNEL`. It is safe to run again. In an installed site the file is `analytics/db/migrate.mjs` and the driver comes from the site's own `node_modules`.

The client is `@neondatabase/serverless` over HTTP (`neon(url).query(text, params)`): one stateless HTTPS request per query, so a Vercel function never holds or exhausts a Postgres connection, and no pooled URL is needed. Every statement is parameterized. The handlers use single statements only (no transactions), and the steps that must be atomic are one statement each: the rate limit upsert and the single-use token update.

## Mounting in Astro

`INSTALL.md` copies `core/` into the site as `analytics/`, so the handlers live at `analytics/server/`. The site installs the driver (`npm install @neondatabase/serverless`) and adds one file per route, as in the table in `INSTALL.md` step 4. Each route must be on demand, so each file has `export const prerender = false`.

The export names are `collect`, `login`, `verify`, `logout`, `me`, `data`, `funnels`, `leads`, `prompts`, `status`, `cron` and `handle`. Pass `process.env` as `env`; `site: { name, domain }` is optional (without it `settings.site` uses the request host).

`src/pages/api/a/collect.ts`

```ts
import type { APIRoute } from 'astro';
import { collect } from '../../../../analytics/server/collect.ts';
export const prerender = false;
export const POST: APIRoute = ({ request }) => collect(request, process.env);
```

`src/pages/admin/api/login.ts` (logout is the same with `logout`)

```ts
import type { APIRoute } from 'astro';
import { login } from '../../../../analytics/server/auth.ts';
export const prerender = false;
export const POST: APIRoute = ({ request }) => login(request, process.env);
```

`src/pages/admin/api/data.ts` (verify and me come from `auth.ts`, status from `status.ts`, all `GET`)

```ts
import type { APIRoute } from 'astro';
import { data } from '../../../../analytics/server/data.ts';
export const prerender = false;
export const GET: APIRoute = ({ request }) => data(request, process.env);
```

`src/pages/admin/api/funnels.ts` (one file, three methods)

```ts
import type { APIRoute } from 'astro';
import { funnels } from '../../../../analytics/server/funnels.ts';
export const prerender = false;
export const POST: APIRoute = ({ request }) => funnels(request, process.env);
export const PUT: APIRoute = ({ request }) => funnels(request, process.env);
export const DELETE: APIRoute = ({ request }) => funnels(request, process.env);
```

`src/pages/admin/api/leads.ts`

```ts
import type { APIRoute } from 'astro';
import { leads } from '../../../../analytics/server/leads.ts';
export const prerender = false;
export const PUT: APIRoute = ({ request }) => leads(request, process.env);
```

| Route | Method | Import |
|---|---|---|
| `/api/a/collect` | `POST` | `collect` from `analytics/server/collect.ts` |
| `/admin/api/login` | `POST` | `login` from `analytics/server/auth.ts` |
| `/admin/api/verify` | `GET` | `verify` from `analytics/server/auth.ts` |
| `/admin/api/logout` | `POST` | `logout` from `analytics/server/auth.ts` (`?all=1` signs out every browser of the person signed in) |
| `/admin/api/me` | `GET` | `me` from `analytics/server/auth.ts` |
| `/admin/api/data` | `GET` | `data` from `analytics/server/data.ts` |
| `/admin/api/funnels` | `POST`, `PUT`, `DELETE` | `funnels` from `analytics/server/funnels.ts` |
| `/admin/api/leads` | `PUT` | `leads` from `analytics/server/leads.ts` |
| `/admin/api/status` | `GET` | `status` from `analytics/server/status.ts` |
| `/admin/api/*` (every other path) | `GET`, `POST`, `PUT`, `DELETE` | `handle` from `analytics/server/router.ts`, in `src/pages/admin/api/[...path].ts` |

Notes for the mount:
- Read `process.env` at request time on Vercel (Node runtime), not `import.meta.env`, so secrets are not inlined at build time.
- The session cookie is `a_session`, `Path=/admin`, `HttpOnly`, `Secure`, `SameSite=Lax`, 12 hours. `verify` redirects to `/admin/` (or `/admin/?signin=expired`), so `/admin/` must serve the dashboard.
- If the site sets `trailingSlash: 'always'`, the API routes need the slash too; the dashboard calls them without one.
- The dashboard's own files load from absolute `/admin/...` paths, so it works whether the site serves `/admin` or `/admin/`.
- Collect and the POST admin routes refuse requests whose `Origin` names another site. They compare it with the request URL host, `Host` and `x-forwarded-host`.

## Response shapes (what core/admin reads)

- `me`: `200 { signedIn: true, email, env, canEditFunnels, canApproveReview, people: [{ email, source, lastSignIn, addedBy?, addedAt? }] }` or `401 { signedIn: false }`. `canEditFunnels` is true for everyone signed in (see Funnels below); the dashboard shows New funnel, Edit and Delete only when it is true. `canApproveReview` (`permissions.ts`, everyone signed in) says whether the review board's approvals and card moves are open to this person. `people` lists, in order, each hosting allowlist entry (an `@domain` entry included as is) with `source: 'hosting'`, then each person added on Settings, People, newest first, with `source: 'added'`, `addedBy` and `addedAt`, then anyone who signed in through a domain rule, with `source: 'domain'`. `lastSignIn` and `addedAt` are printable, for example `Oct 21, 3:14 PM`, or empty. `env` is this deploy (`production`, `preview` or `development`, from `VERCEL_ENV`); the dashboard sends it back as `?env=` on data and status, so a Preview shows its own events.
- `login`: `200 { ok: true, message }` for every well-formed address, allowed or not. `400` for a malformed address, `429` for the rate limit (5 per 15 minutes per IP and per address), `503` in production when email is not set up.
- `people` (through the catch-all, `/admin/api/people`): `POST { email }` adds one full address from any domain, and `DELETE ?email=` removes one that was added. Both need a signed-in person and run the same guards: `401` signed out, `403` another site's Origin, `415` "Send the address as application/json." and `413` "That request is too large." over 1 KB (POST). Any other method is `405` "Use POST or DELETE." with `allow: POST, DELETE`. On the review site both answer `403` "Change people on the live dashboard.", checked before the session. Added people are kept in `a_access`, and an addition takes effect at the person's next sign-in. Neither route sends email. Answers:
  - `POST` success: `200 { ok: true, message: "Added. They can sign in now with that address.", people }`. An address already added and not removed gets the same answer and changes nothing.
  - `POST` `400` "Add one full email address. Domain rules are set in hosting." for an address that is not valid, or that starts with `@`.
  - `POST` `400` "That address can already sign in. It is set in hosting." when the hosting allowlist covers it, as an exact entry or a domain rule.
  - `POST` `409` "The list is full (200 people). Remove someone first." when 200 added people are active. The count is checked in the same statement that writes.
  - `DELETE` success: `200 { ok: true, people }`. It sets `removed_by` and `removed_at` on the row, so the history stays, and the person's access ends on their next request, sessions included. Remove also signs the person out of every browser and cancels their unused sign-in links (`a_sessions` and unused `a_tokens` rows are deleted), so adding them again revives neither. It also revokes every agent key that person made (`a_mcp_keys.created_by`). A review key cookie they already hold still opens gated review pages until it expires (at most 12 hours); every API call is refused at once.
  - `DELETE` `404` "That person was not added here." for an address set in hosting (an exact entry or a domain rule), an unknown address and a missing or malformed `?email=`. `DELETE` `400` "You cannot remove yourself." for the signed-in person's own address.
  - Either method answers `503` "Run the database update first (INSTALL step 3)." before the migration has created `a_access`.
- `verify`: `303` to `/admin/` with the cookie, or `303` to `/admin/?signin=expired`.
- `status`: `{ env, lastEventAt, tracking: { ok, lastEventAt, lastTestEventAt }, database: { ok, detail? }, email: { ok, detail? }, timezone: { ok, zone, detail }, internal: { ok, rules, invalid, visitors28, detail } }`. `timezone.ok` is false when `ANALYTICS_TIMEZONE` is missing or not a real IANA zone. `internal.ok` is false when an `ANALYTICS_INTERNAL_IPS` entry cannot be read; the addresses themselves are never returned.
- `data` on a site with form entries: `leads.entries` (some entry is under 90 days old), `leads.log[].entry` and `leads.removed[].entry` (`{ id, name, company }`, only on the lead an entry belongs to), and `leads.entryCleanup` (see "Form entries").
- `leads`: `PUT ?id=` with `{ removed: true, note? }` leaves that lead out of every lead figure, and `{ removed: false }` counts it again; `200 { ok: true, removed }`. Nothing is deleted: `a_lead_removals` records who removed it, when, and the note (up to 200 characters). A refusal is `{ ok: false, message }` with `400` (bad id or body), `401` signed out, `403` another site's Origin, `404` no such lead, `413` over 2 KB, `415` not `application/json`.
- `prompts` (one route for target prompts; `GET`, `POST`, `PUT` and `DELETE`, plus the cron):
  - `GET` answers `{ ok, configured, settings: { domain, domainFrom, brands, country, cadence }, engines: [{ id, label, price, default }], spend: { month, cap, capped }, summary: { checks, cited, citedShare, namedChecks, named, namedShare, prevChecks, prevCitedShare, recommended: { first, of, firstShare }, lastCheckedAt }, prompts: [{ id, text, topic, engines, active, createdBy, createdAt, latest: { <engine>: { state, checkedAt, cited, place, placeOf, position, error } }, lastCheckedAt, trend: [{ day, cited, named, of }], instead: [domain] }], competitors: [[domain, answers, prompts]], maxPrompts }`. A state is `cited`, `named`, `absent` or `none` (no answer). Shares count each prompt and engine's latest answer; failed calls are left out. `place` is the site's place among the `placeOf` businesses the answer recommends (both null until that is read), and `recommended` is how often it is first, among the answers that recommend anyone.
  - `GET ?id=` answers one prompt and its last 60 checks: `{ ok, prompt, runs: [{ engine, checkedAt, state, ok, error, cited, named, position, place, picks, sources, brands, excerpt, answer, answerMd, cost, attempts }] }`. `answer` and `answerMd` (the same answer as markdown, up to 40,000 characters) are on each engine's newest check, else null. `picks` is the businesses the answer recommends, in order: null is not read yet, `[]` is nobody, and a null entry is a business the answer gives no name for. They are read with the tone, in one call after a check (`answers.ts` `readAnswerFacts`), never when a page is opened. Before the 0.23.0 migration `answerMd`, `picks` and `place` are null and nothing extra is read.
  - `POST { text, topic?, engines? }` adds a prompt (`201 { ok, prompt }`; engines default to ChatGPT, Gemini and Google AI Mode). `PUT ?id=` with any of `{ text, topic, engines, active }` edits, pauses or resumes it. `DELETE ?id=` deletes it. `POST ?id=&action=run` is Run now (`{ ok, results: [{ engine, state, error }], capped }`), at most once per prompt every 2 minutes and 20 times an hour; it reads the tone of the answers it stored, while it has time. `POST ?action=suggest` is Suggest prompts (`{ ok, suggestions, alreadyTracked, understanding, locality, pages, cost, room }`, adds nothing; 409 without `MONID_API_KEY`, at the cap or with Your site not set; 502 when the home page cannot be read), at most 10 times an hour; the GET's `suggest` is its quote. `PUT ?action=settings` with any of `{ domain, brands, country, cadence }`.
  - The scheduled sweep is the `prompts` job in `jobs.ts`: each run checks up to 12 prompt and engine pairs that are due, and says `more` when pairs are left. It runs only when `MONID_API_KEY` is set.
  - A refusal is `{ ok: false, message, field? }` with `400`, `401`, `403` (another site's Origin), `404`, `409` (the question is already tracked, 50 prompts, no `MONID_API_KEY` for Run now, or the cap is reached), `413` over 4 KB, `415`, `429` (Run now too often), or `503` before the migration.
  - Spending: each check's cost is Monid's reported cost; before a call the price times the tries is held against `ANALYTICS_MONID_MONTHLY_CAP`, so parallel calls never pass it together. Each check is also recorded in `a_spend` (`spend.ts`), the one Monid ledger that the AI audit and the tone of answers share, and a check stops when that ledger would pass the cap. Only `monid.ts` calls Monid.
- `funnels`: `POST` (create) answers `201 { ok: true, funnel: { id, name, target, pinned, stepDefs } }`, `PUT ?id=` (edit) `200` with the same, `DELETE ?id=` `200 { ok: true }`. A refusal is `{ ok: false, message, field? }` with `400` (the body breaks a rule; `field` is `name`, `target`, `steps` or `steps.N.value` and the like, N from 0), `401` signed out, `403` another site's Origin or not allowed to edit, `404` no such funnel, `409` the name is taken or the site already has 12 funnels, `413` over 8 KB, `415` not `application/json`.
- `data`: the `Proto.data(p)` shape for `leads`, `traffic`, `ai` (no crawlers or page reads) and `settings.site`, plus `meta: { live, env, from, to, prevFrom, prevTo, lastEventAt, unit, buckets }`. Fields the MVP cannot compute are left out: `leads.formList` (no form starts are tracked), `leads.target`, the `search` and `improve` groups.

## Funnels

Saved funnels live in `a_funnels`. `migrate.mjs` seeds the pinned default; after that the team adds, edits and deletes them from Traffic, Funnels.

- Who may change them: `canEditFunnels(email)` in `permissions.ts`, today everyone signed in, so the client has the same access as the team. Any future rule belongs in that one function; nothing else changes.
- A funnel is a name (1 to 80 characters, unique ignoring case), an overall target (above 0 and at most 100 percent, one decimal) and 2 to 6 steps in order. A step is a page (`{ kind: "page", value: "/contact", match: "is" | "starts" }`, or `value: "*"` for any page, first step only) or a lead event (`{ kind: "event", value }`, one of `lead_form_submitted`, `lead_phone_clicked`, `lead_email_clicked`, `any_lead`). A step after the first can carry `tgt`, a whole percent from 1 to 100 who go on from the step before; without it the dashboard suggests one from the funnel's own traffic.
- `data` returns each funnel's counted rows in `steps` and its saved definition in `stepDefs`.
- Writes are signed in, same origin, `application/json` only, and one parameterized statement each. Ids sort by creation time, so funnels list pinned first, then oldest first. Deleting the pinned funnel pins the oldest one left. A site keeps at most 12.

## How the figures are counted

- Window: whole calendar days in `ANALYTICS_TIMEZONE`, through yesterday for `p`. `from` and `to` may end today, which is how the dashboard's Today period reads today so far. The previous window is the same length just before it.
- Only `env = production` (or the `env` asked for), `is_test = false`, and `is_internal = false` unless `?internal=1`. `meta.internal` gives the internal visitors and leads in the window either way.
- Each visitor counts once, under the source of their first event in the window, and their leads in the window go to that same source. So sources, channels and mediums each add up to visitors and to leads.
- Visitor bars put each visitor on the day of their first event in the window, so the bars add up to the visitor total (the prototype's rule).
- Leads come only from `lead` events. A lead's page is the page it happened on; its landing page is the first page of its own visit.
- A session is engaged when it has 2 or more page views, 10 seconds or more of engaged time, or a lead. `engaged_ms` is summed per session and per page (the tracker sends deltas).
- Funnels count visitors who reach each step in order inside the window. "Visited the site" is every visitor, so the first step equals the visitor total.
- Deltas use the prototype's `[dir, text]` pairs, with `'small'` added when either period is under 20.

## Tests

`cd core && npm install && npm test` runs the integration tests on PGlite (Postgres in process, no database needed). `npm run typecheck` runs `tsc`. The handlers run on Node's built-in type stripping (Node 22.18 or later), so there is no build step.
