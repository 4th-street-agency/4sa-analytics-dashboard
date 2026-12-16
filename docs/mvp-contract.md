# MVP contract (first live release, 2026-10-21)

The lead owns this file. Lanes build to it; change it only through the lead.

## What ships
A working dashboard at `/admin` on a client's site, with its own tracking and the client's own Postgres.
Pages: Summary, Leads (summary, All leads, Forms, Calls, Emails), Traffic (summary, Sources, Pages, Audience, Funnels with the pinned funnel), AI search (summary, AI referrals, Target prompts), Settings (People, Connections status). Everyone signed in sees everything (no roles). One write permission, `canEditFunnels` in `core/server/permissions.ts`: everyone signed in creates, edits and deletes saved funnels (the client has the same access as the team).
Not in the MVP: AI crawlers and Pages AI reads, Improve (ideas, tests, heatmaps, recordings), the Site group, the digest, pinning a funnel by hand (the seeded default is pinned; deleting it pins the oldest one left). Search Console and PageSpeed arrived with the Search Dashboard rollup (the last section).

## Layout in this repo (`core/`)
- `core/db/schema.sql`: tables below. `core/db/migrate.mjs`: applies it idempotently to `DATABASE_URL`.
- `core/server/`: framework-free handlers, each `(request: Request, env) => Promise<Response>`, so any Astro or Vercel route can mount them:
  - `collect.ts` POST `/api/a/collect`
  - `auth.ts` POST `/admin/api/login`, GET `/admin/api/verify?token=`, POST `/admin/api/logout` (`?all=1` ends every session of the person signed in), GET `/admin/api/me`
  - `data.ts` GET `/admin/api/data?p=28` or `?from=YYYY-MM-DD&to=YYYY-MM-DD` (signed in only)
  - `funnels.ts` POST `/admin/api/funnels`, PUT and DELETE `/admin/api/funnels?id=` (signed in, `canEditFunnels`): saved funnels
  - `status.ts` GET `/admin/api/status` (signed in only): connections and last event time
- `core/tracker/tracker.js`: the browser script, served from the site as `/a.js`.
- `core/admin/`: the dashboard UI (the prototype, live), served at `/admin/*`.
- `core/README.md`: how a site mounts it.

## Env names (values never printed or committed)
- `DATABASE_URL` Postgres (Neon). Required.
- `ANALYTICS_SECRET` 32+ random bytes, base64. Signs session cookies and hashes tokens and IPs. Required.
- `ANALYTICS_ALLOWLIST` comma list of emails and `@domain` entries that may sign in. Required.
- `RESEND_API_KEY`, `ADMIN_EMAIL_FROM` for magic links. Optional: without them the sign-in link is written to the server log (preview and local only; production refuses to start sign-in without them and says so).
- `ANALYTICS_TIMEZONE` IANA zone, default `America/Chicago`.
- `MONID_API_KEY` optional: the client's own Monid key. Target prompts are checked only when it is set. `ANALYTICS_MONID_MONTHLY_CAP` optional, in US dollars, default 5. `CRON_SECRET` set by the Owner with the key; the scheduled sweep must carry it.
- `ANALYTICS_LEAD_KINDS` optional: the lead kinds that count as leads (`form`, `call`, `email`), comma separated. Default all three. Other kinds are still stored and reported as clicks, outside the lead totals.
- `ANALYTICS_INTERNAL_IPS` optional: addresses and CIDR ranges (IPv4 and IPv6) whose events are tagged internal, separated by commas, semicolons or spaces.
- `VERCEL_ENV` is read to tag each event as production or preview. The dashboard counts production only unless `?env=preview`.

## Tables (Postgres)
- `a_events`: id bigserial, ts timestamptz, env text, visitor text (random id from the tracker, first-party localStorage), session text, type text (`pageview`, `engage`, `lead`), path text, title text, referrer_host text, utm_source, utm_medium, utm_campaign, utm_term, utm_content text, channel text, device text, browser text, country text, lead_kind text (`form`, `call`, `email`), lead_target text (the tel:, mailto: or form id), engaged_ms int, is_test bool default false, is_internal bool default false, internal_reason text (`device` or `ip`), lead_ref text (a form lead's submission ID, a UUID; see "Form entries").
- `a_people`: email text primary key (lower case), added_at, added_by, last_sign_in.
- `a_access`: email text primary key (lower case, `CHECK (email = lower(email))`), added_by text not null, added_at timestamptz default now(), removed_by text, removed_at timestamptz. One row per address granted on Settings, People. An address is granted while `removed_at` is null. Adding a removed address again clears `removed_by` and `removed_at`. Rows are never deleted. `a_people` stays the sign-in record only.
- `a_tokens`: hash text primary key (sha256 of the token), email, expires_at, used_at. Single use, 15 minutes.
- `a_sessions`: hash text primary key, email, created_at, expires_at (12 hours).
- `a_rate`: key text, window_start timestamptz, count int, primary key (key, window_start). Sign-in: 5 per 15 minutes per IP and per email.
- `a_prompts`: id, text, topic, engines (text[]), active, created_by, created_at, deleted_at (a deleted prompt keeps its row, so its checks still count toward the month's spend).
- `a_prompt_runs`: one row per engine per check: prompt_id, engine, checked_at, ok, error, cited, named, position, sources (jsonb: domain, url, title, in order), brands (jsonb), excerpt (up to 600 characters), cost_micro, monid_run_id, attempts. ok false is a failed call: "no answer", never "not found".
- `a_prompt_settings`: the one row (id 1) of domain, brand_names, country, cadence (weekly or daily), and the sweep lease.
- `a_lead_removals`: event_id (the lead's `a_events.id`), removed_by, removed_at, note. A lead listed here is left out of every lead figure; `/admin/api/data` lists the period's removed leads in `leads.removed`, and `PUT /admin/api/leads?id=` adds or clears a row.
- `a_funnels`: id, name, steps jsonb, target numeric, pinned bool. Seeded with one default funnel per site from config; the team adds more (at most 12) through `/admin/api/funnels`.
Indexes on `a_events (env, ts)`, `(env, type, ts)`, `(env, session)`.

## Collect rules
- Accepts small JSON beacons (`navigator.sendBeacon` or fetch keepalive), max 4 KB, `content-type` text/plain or application/json.
- Drops known bots (user agent list including AI crawlers, headless browsers) and requests without a visitor id.
- Country from the `x-vercel-ip-country` header. Device and browser from the user agent (small built-in parser, no dependency).
- Channel from referrer and UTMs, following GA4's default groups plus "AI answers" (chatgpt.com, chat.openai.com, perplexity.ai, claude.ai, gemini.google.com, copilot.microsoft.com, or utm_source=chatgpt.com).
- Rate limit per IP hash: 120 events per minute. Never stores the raw IP.
- `is_test` events (sent with `"test": true`) are stored but excluded from every figure; they prove the pipeline without a fake lead.
- `is_internal` events (the team's and the client's own visits) are stored and excluded from every figure unless the dashboard asks for them with `?internal=1`. An event is internal when the tracker sends `"internal": true` (a tagged device) or the sender's address matches `ANALYTICS_INTERNAL_IPS`. The address is compared on arrival and never stored. A tagged device also tags its earlier events (same visitor id, same env).

## Tracker rules
- One small script (under 3 KB gzip), no cookies, no third parties. Visitor id in localStorage, session id in sessionStorage (new after 30 minutes idle).
- Sends: pageview on load and on client-side navigation (Astro view transitions `astro:page-load`); engage (focused time) on hide; lead on a click of any `a[href^="tel:"]` or `a[href^="mailto:"]` (kind call or email); lead of kind form when the page dispatches `window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: '<form id>' } }))` after the server confirms the submit. Sites call that event; the tracker never guesses a submit.
- Captures UTMs and the referrer host on the first pageview of a session and sends them with every event of that session.
- Respects `navigator.globalPrivacyControl` by not storing the visitor id (events still counted per session).
- Internal device tag: `?internal=1` on any page stores `_4sa_i = 1` in localStorage and every later event carries `"internal": true`; `?internal=0` stores `0` and stops it. The dashboard sets `1` when someone signs in, unless the browser holds `0`. Nothing else is stored for it.
- Never runs under `/admin`.
- Consent mode (opt-in per site, `data-consent="required"` on the tag): nothing stored and nothing sent until the first-party cookie `_4sa_consent=1`; the site fires `4sa:consent` after setting or removing it. Withdrawal removes the stored ids.

## Data endpoint shape
`/admin/api/data` returns exactly the shape of `Proto.data(p)` in `prototype/files/proto-data.js` for the MVP groups (`leads`, `traffic`, `ai` without crawlers and reads, `settings.site`), plus `meta: { live: true, env, from, to, prevFrom, prevTo, lastEventAt, unit, buckets, internal: { included, visitors, leads } }`. Every count is computed from `a_events` for the window; previous-period figures for deltas use the same window length just before. Delta pairs follow the prototype's form `[dir, text, 'small'?]` with the same small-sample rule (under 20 in either period). Fields the MVP cannot compute yet are omitted, and the UI hides what is missing.

## Admin UI rules
- Loads `/admin/api/me`; signed out shows the sign-in card (email field, "Email me a sign-in link", same answer for allowed and unknown addresses).
- Replaces the SAMPLE data with `/admin/api/data`, keeps the period in the URL, shows "Live" instead of "Sample data", and a loading state per card while fetching.
- Hides every group and page not in the MVP. Hides the prototype's control bar.
- Site pages: a site may declare its own menu items in `config.js` (`pages`). Each loads a site script that calls `Proto.sitePage(id, { mount })`; the contract is in `core/admin/README.md`, "Site pages".
- Empty states say what is missing in plain words ("No visits recorded yet. Tracking started Oct 21.").

## As built (backend, 2026-10-21)

- Beacon: one JSON object per request (an array is refused). Keys: type, visitor, session, path, title; referrer_host and utm_* when present; engaged_ms on engage (a delta, summed per session and path); lead_kind and lead_target on lead; `test: true` maps to is_test. Under Global Privacy Control, visitor equals session.
- `GET /admin/api/me`: 200 `{ signedIn, email, env, canEditFunnels, canApproveReview, people: [{ email, source: 'hosting' | 'added' | 'domain', lastSignIn, addedBy?, addedAt? }] }`, or 401. `canApproveReview` (`permissions.ts`, everyone signed in) opens the review board's approval switches and card moves. `env` is the deploy (`production`, `preview` or `development`); the dashboard reads data and status for it.
- `POST /admin/api/people` and `DELETE ?email=`: add one full address from any domain, or remove one that was added. Neither sends email. `POST` answers `200 { ok: true, message: 'Added. They can sign in now with that address.', people }` (the same answer when the address is already added), `400 { ok: false, message }` "Add one full email address. Domain rules are set in hosting." or "That address can already sign in. It is set in hosting.", and `409` "The list is full (200 people). Remove someone first.". `DELETE` answers `200 { ok: true, people }`, `404` "That person was not added here." and `400` "You cannot remove yourself.". Both: `401` signed out, `403` another site's Origin, and `503` "Run the database update first (INSTALL step 3)." before the migration; `POST` also `415` not `application/json` and `413` over 1 KB; any other method `405`. A removal also revokes the agent keys that person made. Remove also signs the person out of every browser and cancels their unused sign-in links. On the review site `POST` and `DELETE` answer `403` "Change people on the live dashboard.". Rules in `core/server/README.md`.
- `POST /admin/api/funnels`, `PUT` and `DELETE ?id=`: `{ ok: true, funnel }` or `{ ok: false, message, field? }`. Rules in `core/server/README.md`, "Funnels". `data` returns each funnel's definition as `traffic.funnels[].stepDefs`.
- `GET /admin/api/status`: `{ env, tracking: { ok, lastEventAt, lastTestEventAt }, database: { ok, detail? }, email: { ok, detail? }, timezone: { ok, zone, detail } }`.
- `GET /admin/api/verify`: 303 to `/admin/`, or to `/admin/?signin=expired` on failure.
- `POST /admin/api/login`: the same 200 body for any well-formed address, 429 for the rate limit, and a minimum response time of 700ms.
- Collect and the POST admin routes refuse a cross-site Origin (403).
- Attribution: a visitor counts once, under the source of their first event in the window, and their leads in that window go to the same source.
- Engaged session: 2 or more pageviews, 10 seconds or more engaged, or a lead.
- Optional env `ANALYTICS_DEFAULT_FUNNEL` (JSON) seeds the default funnel into an empty database.
- Not tracked in the MVP: form starts, so the Forms "started" figures stay hidden.

## Search Dashboard rollup (as built, 2026-10-30)

Design: `docs/superpowers/specs/2026-10-30-search-rollup-design.md`. Plan: `docs/superpowers/plans/2026-10-30-search-rollup.md`. Every outside service runs on the client's own key; each feature is off, with a locked card naming its setting, until the key is set. A failed outside call is "no answer" (`ok = false`), never absence, and is left out of every share, score and detector.

Pages:
- AI search: summary (adds the AI part of the visibility score and an AI audit card beside the Cited tile), AI referrals, Target prompts (adds competitors named, engines that disagree, prompt ideas, tone), AI audit.
- Content (between AI search and Settings): summary (the visibility score with its history and parts, open suggestions with the top three, published work and its verdicts, one card per area), Search Console, Keywords, Competitors, Site health, Suggestions, Calendar. Content pages and Target prompts and the AI audit have no period: they read their own endpoint and no period data.
- Settings > Connections: one row per optional module, with its last failure.

Routes, all through the catch-all `handle()` in `core/server/router.ts` (one site file, `/admin/api/[...path]`), except `prompts`, which keeps its own file:
- `GET /admin/api/cron` (Bearer `CRON_SECRET`): runs every due job under its lease (`jobs.ts`). Jobs in order: `entry-retention`, `gsc-sync`, `prompts`, `detect`, `notion-watch`, `measure`, `health`, `audit`, `score`, `content-index`.
- `GET /admin/api/google/connect`, `GET /admin/api/google/callback` (`google.ts`).
- `GET, POST, DELETE /admin/api/content/search` (`gsc.ts`): `?days=28|90|365`; `POST ?action=sync` is Sync now (one batch under the job's lease, 409 while one runs; with no property picked it lists them again first); `POST ?action=property` `{ property, site? }` keeps a property the grant can see, with no new Connect (`site: true` also sets Your site to its domain); `DELETE ?grant=1` disconnects. The GET also returns `fix` (the console link when the Search Console API is turned off), `reconnect`, `properties` and `siteFromHost`.
- `GET /admin/api/content/summary` (`score.ts`): `{ ok, score: { day, today, prev28, byDay }, parts, modules, suggestions: { counts, open, top }, published28, search: { clicks, prev, impressions, from, to }, health: { open, high, checkedAt }, keywords: { write, improve }, audit }`. `published28` is the suggestions published or measured in the last 28 days, with their verdicts.
- `GET, POST, PUT, DELETE /admin/api/content/suggestions` and `GET /admin/api/content/calendar?month=` (`gaps.ts`).
- `GET, POST, PUT /admin/api/content/keywords` (`keywords.ts`; `GET ?keyword=` is one target's card, `PUT` with `{ status, keywords }` removes keywords or puts them back, and `GET content/search?view=map` answers `removed` and `operators`), `GET, POST, DELETE /admin/api/content/competitors` (`competitors.ts`).
- `GET, POST /admin/api/content/health` (`health.ts`), `GET, POST /admin/api/ai/audit` (`audit.ts`), `GET /admin/api/ai/answers?view=divergence|ideas` (`answers.ts`).
- `POST /admin/api/mcp` (Bearer an agent key from `a_mcp_keys` or `ANALYTICS_MCP_KEY`; 503 only when neither exists): MCP over Streamable HTTP, 62 tools (`mcp.ts`), among them `get_traffic` and `list_leads` (read only), `list_review_comments` and `list_review_queue` (read only, the review board's cards), `resolve_review_comment`, `queue_page_for_review` and `remove_from_review_queue` (both answer that pages now come from pull requests), `add_competitors` and `remove_competitor`. A read only agent key sees and calls only the read only tools, without `get_lead_entries` (below).
- `GET, POST, DELETE /admin/api/agent-keys` (`agent-keys.ts`): list, create (the key is answered once) and revoke agent keys.

Write permissions, all in `core/server/permissions.ts`, each true for anyone signed in: `canEditPrompts`, `canEditSuggestions`, `canEditKeywords` (and `canEditCompetitors`, the same rule), `canManageAgentKeys`.

Tables added (`core/db/schema.sql`, idempotent): `a_google` (the one row: property, sealed grant, error, `synced_from` and `synced_to`, the range the sync has pulled without a gap), `a_gsc_rows` (day, query, page, device; 16 months), `a_jobs` (one row per job: lease, last run, more, note, error, runs today), `a_spend` (paid calls per provider per month), `a_alerts` (detector findings by stable identity), `a_gaps` (suggestions: status, priority, target date, Notion page, publish and measure dates, verdict, impact, brief), `a_keywords`, `a_keyword_targets`, `a_competitors`, `a_competitor_snapshots`, `a_authority`, `a_site_issues` (reconciled, with `resolved_at`), `a_pagespeed`, `a_audits`, `a_audit_pages`, `a_scores` (one row per day), `a_content_chunks` (embeddings, no pgvector), `a_mcp_calls` (tool, time, ok, `key_id`; never the arguments or a key), `a_mcp_keys` (agent keys: label, scope, SHA-256 hash and prefix, never the key; created, last used, revoked), `a_notion` (the picked database and its mapped properties). `a_prompt_runs` gains `tone` (read once and kept).

Impact windows: `measure_after = published_at + 31 days` (the 28 day after window plus Google's 3 day lag). Before is the 28 days before the publish day; after is the 28 days from the publish day. They never overlap.

Visibility score: search 0.5 (the 28 days ending on the newest Search Console day up to the score day), AI 0.35 (cited share of the latest ok answers), engagement 0.15 (engaged-visit rate that day). A part with no data is left out and the weights renormalize.

Env names added (all optional): `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `PAGESPEED_API_KEY`, `NOTION_TOKEN`, `OPENAI_API_KEY` or `GEMINI_API_KEY`, `ANALYTICS_MCP_KEY`. `CRON_SECRET` is needed with any of them. `MONID_API_KEY` is the route for keyword data, site crawls, embeddings, tone and the PageSpeed fallback (`server/via-monid.ts`); `OPENAI_API_KEY` or `GEMINI_API_KEY` are optional overrides that win when set.

## Review comments (as built, 2026-11-22)

Plan: `docs/superpowers/plans/2026-11-22-review-comments.md`. Signed in only: reading and writing both need an `/admin` session. Files live in the site's own database; there is no new store or account.

Route, through the catch-all: `GET, POST /admin/api/review` (`review.ts`). Signed out, every request is `401 { ok: false, message: 'Sign in to review.' }`; before the migration, `503 { ok: false, message }`. Every `POST` needs the site's own Origin (`403`), and every `POST` except `part` counts toward 30 writes a minute for the site (`429`).
- `GET ?page=/x`: `200 { ok, comments: ReviewComment[] }`, the open comments of that page, oldest first; without `page`, every open comment. Pages match by `keyOf(pathOf(page))` (`page-map.ts`) on both sides, so `/About/` counts on `/about`.
- `ReviewComment = { id, page, anchor, body, author, mine, created_at, attachments? }`. `author` is the name part of the poster's email; `mine` is true when the poster's email is the session's. `attachments` is `[{ id, filename, type, size, url: '/admin/api/review?file=<id>' }]`, present only when the comment has complete files.
- `GET ?action=state`: `200 { ok, status: { [pageKey]: { page, status, author, created_at } }, signoff: { [key]: { page, approved, author, created_at } }, counts: { [pageKey]: number } }`. The latest row per key wins (`created_at` desc, then `id` desc). Sign-off keys that start with `/open-item/` are kept as stored; other keys are page keys. `counts` holds open comments only.
- `GET ?file=<id>`: the bytes of a complete file whose comment is open, with `content-type` from the stored type, `content-disposition: inline; filename="<safe name>"`, `cache-control: private, no-store` and `x-content-type-options: nosniff`. `404` when the file is incomplete, or its comment is resolved, deleted or missing.
- `POST ?action=comment` `{ page, anchor, body, viewportWidth, attachments?: string[] }`: `201 { ok, comment }`. `400` with a plain reason for a missing or empty body, a body over 5,000 characters, an anchor that is not an object or is over 8 KB as JSON, a page `pathOf` refuses, more than 4 attachments, or an attachment id that is not a complete, unattached file. Attached files get `comment_id` set.
- `POST ?action=delete` `{ id }`: `200 { ok, id, deleted: true }`; `403` unless `author_email` is the session's email (imported comments have none, so always `403`); `404` when missing.
- `POST ?action=resolve` `{ id }`: `200 { ok, id, resolved: true }`; `404` when not open. Sets `resolved`, `resolved_at` and `resolved_by` (the session's email).
- `POST ?action=status` `{ page, status }`: `201 { ok, row }`; `status` is `draft`, `in_progress`, `approved` or `live`, else `400`.
- `POST ?action=signoff` `{ page, approved: boolean }`: `201 { ok, row }`; `page` must start with `/` (a page path or `/open-item/<slug>`), else `400`.
- `POST ?action=upload&filename=<name>&size=<bytes>`, no body: `201 { ok, id, parts, partBytes }`, `parts` being `ceil(size / partBytes)` and `partBytes` 3,000,000. Starts an `a_review_files` row for the session's email. `400` for a missing or empty filename, one over 200 characters, or a size that is not a whole number of 1 or more; `413` for a size over 10 MB, or when the bytes the site already stores plus `size` pass 500 MB. Each upload first removes files on no comment that are over 24 hours old.
- `POST ?action=part&id=<id>&n=<0-based>`, the raw bytes as the body (`application/octet-stream`): `200 { ok, id, received }`. Needs the session and the site's Origin, but is not counted as a write. `404` when the id is unknown, not the session's upload, or already complete; `409 { ok: false, message, received }` when `n` is not the next part; `413` for a body over 3,000,000 bytes (by `content-length` before reading, when sent) or one that passes the declared size. The last part checks the whole file: a total other than the declared size is `400`, and bytes that are not an accepted image or PDF are `415 { ok: false, message: 'Only images (png, jpeg, gif, webp, heic) or PDF.' }`; both remove the row. Otherwise `200 { ok, id, received, complete: true, type, size }`, `type` from the first bytes. Only a complete file can be attached.
- Resolved and deleted comments are never returned anywhere.

Sign-in marker (`auth.ts`): `verify` also sets `a_review=1; Path=/; Secure; SameSite=Lax; Max-Age=<the session's max age>`, not HttpOnly, so the site's inline loader can decide whether to load the overlay. It holds no secret and signs nobody in. A `200` from `me` sets it again, with the same max age, when the request lacks `a_review=1` or the session was renewed, so it lasts as long as the session. `logout` and a `401` from `me` clear it (`a_review=; Path=/; Max-Age=0; Secure; SameSite=Lax`). The session cookie is unchanged.

Tables added (`core/db/schema.sql`, idempotent): `a_review_comments` (id uuid, page, anchor jsonb, body, author, `author_email`, `viewport_width`, resolved, `resolved_at`, `resolved_by`, `deleted_at`, `created_at`; a partial index on open comments by page), `a_review_files` (id uuid, `comment_id`, filename, type, size, parts, `parts_received`, bytes bytea, complete, `uploaded_by`, `created_at`), `a_review_status` (id uuid, page, status `draft`, `in_progress`, `approved` or `live`, author, `created_at`), `a_review_signoff` (id uuid, page, approved, author, `created_at`). Status and sign-off are indexed on `(page, created_at desc)`.

Attachment limits (`core/server/review-files.ts`, no imports): images (png, jpeg, gif, webp, heic) or PDF, checked by their first bytes (`sniffType`); 10 MB a file, 4 a comment, 3 MB an upload part, 500 MB of files a site.

## Review board cards (as built, 2026-12-02)

Plan: `docs/superpowers/plans/2026-12-02-review-cards.md`. On the same route as review comments, with the same session, Origin and write rules.
- Board cards (`GET ?action=board`, `review-queue.ts` `PrCard`) gain `reasonKind`, `clash`, `preview_failed`, `preview_pending` or null, read from the reason sentence, and `openCommentIds`, the ids of the open review comments counted in `openComments`, oldest first per page.
- `GET ?action=changes&pr=<n>&path=<p>`: `200 { ok, page?, commits, commitCount, files, fileCount, githubUrl }` (`review-changes.ts` `changesFor`). `commits` `[{ sha, message, author, at }]` and `files` `[{ name, status, additions, deletions }]`, at most 20 each, or `null` when GitHub cannot be read; the counts are the totals. `page` only with `path`: `PageResult = { state: 'ready' | 'new_page' | 'no_change' | 'not_built' | 'error', message, bullets, removed, others, behind, comparedAt }`, a bullet being `{ change: 'changed' | 'added' | 'removed', what: 'heading' | 'paragraph' | 'list item' | 'button' | 'link' | 'image', text, was?, nth? }`. `nth` is set on changed and added bullets: the block's occurrence among the review page's blocks of the same kind and full text, 0 first. `behind` is worked out on each answer: true on Production when `VERCEL_GIT_COMMIT_SHA` and `a_review_site.current_main` are both set and differ. Only Production compares; elsewhere `page` is an `error`. `400` for a `pr` that is not a whole number, `404` when the pull request is not on the board or `path` is not one of its pages (or `/` on a site-wide card).
- `GET ?action=changes&page=<p>`, with no `pr`: `200 { ok, page: PageResult | null }`, the stored result for the review deploy's own build (`VERCEL_GIT_COMMIT_SHA`) and that page, `null` on any other deploy. With `pr=`, `page=` is ignored. The review deploy never fetches a page or asks GitHub.
- `POST ?action=handoff` `{ page, changes?: true }`: `changes: true` makes the one-time link open `<page>?_4sa_changes=1`, which turns on the overlay's marks.
- `POST ?action=move` `{ pr, head, to, note?, commentIds? }` (`review-move.ts` `moveCard`, `403` unless `canApproveReview`): `200 { ok, card }`, else `{ ok: false, code, message }` with `409 head`, `409 comments`, `409 lane`, `400 note` or `404 missing`. See `core/server/README.md` for what each lane does.

Tables added: `a_review_changes` (pr, path, head, build, result jsonb, `compared_at`; one row per pull request page), `a_review_pr_log` (pr, head, log jsonb, `fetched_at`), and `a_review_site.current_main`, main's commit of the build last confirmed current.

## Form entries (as built, 2026-12-16)

Design: `docs/superpowers/specs/2026-12-16-form-entries-design.md`. Plan, with the contract between the server and the dashboard: `docs/superpowers/plans/2026-12-16-form-entries.md`. What each part does: `core/server/README.md`, "Form entries".

- `saveLeadEntry(env, entry)`, exported from `core/server/index.ts` for the site's own form route. The tracker's form hook takes the same submission ID as `ref` and sends it as `lead_ref`.
- `GET, DELETE /admin/api/lead-entries` (`lead-entries.ts`), through the catch-all. `GET /admin/api/data` gains `leads.entries`, `leads.entryCleanup` and `entry` on the leads an entry belongs to. `GET /admin/api/status` gains `cron.entries`.
- Job `entry-retention` (`entry-retention.ts`), before every other job. MCP tool `get_lead_entries`, for a full agent key only.
- Table added: `a_lead_entries` (id, ref, ref_shared, created_at, env, status `accepted`, `blocked_filter`, `blocked_turnstile` or `test`, rule, form, first_name, last_name, company, message, answers jsonb, path, deployment, layout), unique on `(env, ref)`. Rows are deleted after 88 days. It holds no email address, phone number or IP address.
