# Search Dashboard rollup: an expanded AI search tab and a new Content tab

Status: for Isaac's approval, 2026-10-30. Builder-checked; Isaac's answers on agent access, the audit, history and the test site are in. Branch: `feat/search-rollup` (built on `feat/target-prompts`, PR 24, with v0.7.1 merged in).

## Why

The analytics package already shows what happened on a client's site (leads, traffic, funnels, AI referrals). What it lacks is what the 4SA Search Dashboard did well: watching search and AI visibility every day and turning changes into concrete content suggestions. Isaac's words: the biggest gap in the package is "a lot of the proactive search and content suggestions from our prior search dashboard."

So the Search Dashboard's feature sets and workflows move into the package, one to one, and the Search Dashboard is then sunset. Where its code can be ported cleanly, it is; where it cannot, it is the reference. It is not redesigned from scratch.

## Where it lands

**AI search tab** (exists; grows):

| Page | From | Notes |
|---|---|---|
| AI search summary | package | gains the Cited tile (PR 24) and the AI part of the visibility score |
| AI referrals | package | unchanged |
| Target prompts | PR 24 + Search Dashboard `ai-search` | becomes the AI monitor; gains the Search Dashboard's extras (below) |
| AI audit | Search Dashboard agency `audits` | moved from the agency view into the client's tab |

**Content tab** (new top-level group, between AI search and Settings). This is the "Content" group reserved in the prompts and calendar spec, which lives in the 4SA Hub at `4th-street/web/analytics-dashboard-package/prompts-calendar-spec.md` (section 2, "Content calendar", including the seven sections of a brief). The Content tab replaces the prototype's "Search" group (`page-search.js` on the prototype branch) and Improve > Ideas; use them as visual references only.

| Page | From (Search Dashboard) |
|---|---|
| Content summary | `[clientSlug]/page.tsx` overview + `history`: visibility score and its history, open suggestions, what was published and what it did |
| Search Console | `gsc`: queries, pages, devices, trends, drops |
| Keywords | `keywords`: keyword targets (write new or improve existing), research, topic map |
| Competitors | `competitors`: the war room, competitor keywords, backlinks and domain authority |
| Site health | `health`: technical findings cross-checked with Search Console, PageSpeed |
| Suggestions | `gaps`: the gap board, fed by the detectors, with Brief and Push to Notion |
| Calendar | `content`: the publishing calendar (month view of gap target dates) |

Settings > Connections gains a row for each new key.

## What carries over, feature by feature

Reference code is the Search Dashboard repo, `main` at `056d5e1` (2026-10-09). Paths below are under its `src/lib/`.

1. **Search Console monitoring** (`gsc/sync.ts`, `gsc/queries.ts`). Daily sync that re-pulls a trailing window and upserts, because Google revises the last 2 to 3 days. Rows by date, query, page and device. Pages: top queries and pages, trends, position and CTR changes.
2. **Change detectors** (`alerts/detect.ts`, `alerts/persist.ts`): ranking drops, high impressions with low CTR, AI citation loss, AI engine failures. Each compares two windows, has a minimum volume floor, and has a stable identity so it does not re-alert. Keep the thresholds as they are.
3. **Suggestions (gaps)** (`gaps/flow.ts`, schema `GapCard`): cards raised by the detectors, by the site health sweep and by keyword targets, plus manual ones. Status: suggested, in progress, published, dismissed. Priority. Evidence. Target date (the calendar). On publish, the measure date is set.
4. **Impact measurement** (`measure/impact.ts`): a set number of days after publish, compare the before and after windows in Search Console for the page and its queries. Verdicts improved, no change, declined, inconclusive, stored, with the minimum-impressions floor. A null result is a real result.
5. **Keyword targets and topic map** (`keywords/targets.ts`, `research.ts`, `dataforseo.ts`, `topics.ts`, `clean.ts`, `stage.ts`, `labs.ts`): Search Console says whether a page already ranks (improve) or not (write new); DataForSEO adds volume and difficulty. Targets are stored and refreshed on purpose, since each refresh costs money. Topic clusters group them. The monthly DataForSEO call budget becomes a setting.
6. **Competitors and the war room** (`competitors/war-room.ts`, `suggest.ts`, `backlinks/rank.ts`): AI citation share per competitor from answers already paid for (free), and organic footprint and ranked keywords from DataForSEO (paid, on demand). Domain authority and backlinks.
7. **Site health** (`health/audit.ts`, `health/pagespeed.ts`): Firecrawl crawl plus checks (broken page, noindex with traffic, missing or long or duplicate title, missing meta description, missing alt text), each weighted by whether the page earns Search Console impressions. Findings are reconciled, not appended. PageSpeed scores. Weekly.
8. **Visibility score and history** (`score/compute.ts`, `history/queries.ts`): one 0 to 100 number per day from search (0.5), AI citation (0.35) and engagement (0.15). Engagement comes from the package's own tracking instead of Humblytics. Only comparable with the same client's past.
9. **AI monitoring extras** onto PR 24's target prompts (`citations/*`): competitors named in each answer (matched against the competitor list), engines that disagree (`find_platform_divergence`), prompt suggestions (`citations/suggest-prompts.ts`), and the tone of the answer (`parsers/sentiment.ts`). Answers come through Monid, as in PR 24, not the five direct provider APIs the Search Dashboard used.
10. **AI audit** (`audit/*`, agency pages `audits`): audits the client's own site, or a competitor's domain to compare against. Results stay behind sign-in, with Copy and download `.md` of the report; there is no public share link (Isaac, 2026-10-30). Five page pillars (machine readability, structured data, answerability, trust signals, technical), site-level grading, PageSpeed, and the AI visibility pillar (prompts across engines, through Monid). Cost meter checked before each call. Runs in steps so a long crawl survives a timeout.
11. **Notion briefs** (`notion/adapter.ts`, `notion/watch.ts`): from a suggestion, build the brief and push it as a draft page into the client's Notion database, with property names mapped by reading the database. The Notion status is read back, so a page set to published there moves the card to published and starts the impact clock. Copy brief and download `.md` (from the prompts spec) stay alongside.
12. **Site content index** (`content/crawl.ts`, `index-site.ts`, `embed.ts`): the site's own pages, embedded, so briefs and suggestions can see what the site already covers and which pages to link. Needs pgvector (Neon supports it) and an embeddings key.
13. **Agent access (the Claude tools)** (`mcp/server.ts`, route `app/api/mcp/route.ts`): ported per site (Isaac, 2026-10-30). Each install gets its own MCP endpoint at `/admin/api/mcp`, authed with a bearer key the Owner sets (`ANALYTICS_MCP_KEY`, a random value like `ANALYTICS_SECRET`; refused when unset). It carries the Search Dashboard's per-client tools for that one client: suggestions (list, get, create, update, schedule, push to Notion), the calendar and content pipeline, Search Console queries, keywords and topics, competitors and the war room, authority, site health, AI prompts and citations, alerts, the content index, and the client's audits. The agency-only tools (list_clients, client setup and modules across clients, prospect audits) are not carried. Agents keep drafting from gap evidence exactly as before, one client per connection.

## Not carried over

- The agency-wide home page and the multi-client model: the package is one client per install.
- Prospect audits and the public `report/[slug]` page. Prospect audits need a home of their own before the Search Dashboard is sunset (outside this work).
- History: every client starts fresh (Isaac, 2026-10-30). Search Console is backfilled 16 months from Google. Gap cards, keyword targets, AI citation history, score history, audits and running impact measurements in the Search Dashboard are not moved.
- Humblytics: the package has its own tracking.
- The Search Dashboard's direct provider connectors (OpenAI, Anthropic, Perplexity, Gemini, SerpAPI, Bing as "Copilot"): replaced by Monid.
- The GitHub repo page (`health/repo`) and the bulk client tools.

## Decided

- **Keys are the client's.** Every outside service runs on the client's own account and key. Each feature is off, with a plain locked card, until its key is set. No 4SA key, no Isaac Google login.
- **Port the logic, rebuild the screens.** Server logic moves into `core/server` as framework-free TypeScript in the package's style: handlers `(request, env) => Response`, one parameterized SQL statement at a time, no Prisma, PGlite in tests. Screens are rebuilt as page modules with the package's components, so they look like the rest of the dashboard. The Search Dashboard is React and cannot be dropped in.
- **One scheduled entry point.** A single daily Vercel Cron route runs whatever is due, each job under its own lease and within the function's time: Search Console sync, detectors, prompt checks, the weekly health crawl, the score, impact measurement, the Notion read-back. Target prompts' sweep (PR 24) moves under it. The Search Dashboard used Inngest; the package does not add a job service.
- **Failed calls are "no answer", never "not found".** Stored with `ok = false` and left out of every share. The Search Dashboard wrote failures as `wasMentioned: false`; that is not repeated.
- **Briefs:** Copy, download `.md`, and Push to Notion, each from the same brief.
- **Everyone signed in can do everything**, as with funnels and prompts.
- **All of it on `feat/search-rollup`**, tested first on Bloom's Preview with Bloom's own keys (Isaac, 2026-10-30), before it goes to `main`.

## My calls (Isaac to check)

- **Search Console access:** an in-dashboard "Connect Search Console" button using the client's own Google OAuth client (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`), with the refresh token stored encrypted in the client's database (keyed from `ANALYTICS_SECRET`). A service account is not the default, since org policy blocked service account keys for at least one client before.
- **Keys and settings, by name:** `MONID_API_KEY` (AI engines, AI audit), `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` (Search Console), `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` (keywords, competitors, authority), `ANALYTICS_DATAFORSEO_MONTHLY_CALLS` (default 200), `FIRECRAWL_API_KEY` (site health crawl, audit crawl), `PAGESPEED_API_KEY` (optional; PageSpeed works keyless at low volume), `NOTION_TOKEN` (the client's Notion integration; the database is picked on the page), `OPENAI_API_KEY` or `GEMINI_API_KEY` (embeddings for the content index, and the tone of answers unless Monid offers an LLM endpoint).
- **Releases:** one PR per workstream into `feat/search-rollup`, then one release when it is tested, unless Isaac wants each part released on its own.
- **Visibility score inputs:** the AI part (0.35) is the cited share from target prompts (the latest answer per prompt and engine, failures left out), and the citation-loss detector watches cited. Named stays a separate number beside it. Engagement (0.15) is the package's own engaged-visit rate for the day. The score starts fresh with these inputs; it is not comparable with the Search Dashboard's old scores.
- **Search Console storage:** daily rows by date, query, page and device (no country), kept 16 months and pruned after. The first sync reaches back 16 months, in batches. The content index is optional and off until an embeddings key is set, so a free Neon database is not filled by default.
- **Long work:** the daily cron route may continue itself. When work is left and time is running out, it calls its own URL again with `CRON_SECRET`, up to 12 times a day, each run under the job's lease. Run now and Refresh buttons on the pages start the same batches. Work that is still left waits for the next day.
- **Google OAuth:** the person who clicks Connect needs access to the client's Search Console property; a client-owned Google user is recommended, since a grant from an agency user ends when that access is removed. The client's OAuth app must be set to "In production", because a "Testing" app's refresh tokens expire after 7 days. Connect works from the production domain only, so there is one redirect URI; Preview deploys read the same stored grant.

## Constraints

- Repo rules in `AGENTS.md`: no client brand data, no secret values anywhere, no em or en dashes in anything written for people, branches and PRs only, no merge or tag without Isaac's yes.
- Every check passes before a push: typecheck, tests, smoke, tracker (3 KB cap), check.mjs (axe in light and dark, 390 and 320 wide, 24px targets, no sideways scroll).
- Each new table comes in through the idempotent migration. Before it runs, the new pages say so and every other page still works.
- One function run has about 300 seconds. Long work (crawls, audits, syncs) runs in batches with leases, as PR 24's sweep does.
- No GitHub Actions or Dependabot. Browser tests headless only.
- Costs stay visible: each paid feature shows its spend against a cap, like target prompts.

## Sunset of the Search Dashboard

Done when every carried-over feature above is released, installed and running on each client the Search Dashboard serves, and checked on that client's data, and prospect audits have a home. Which clients it serves is in its database, not its code, so the first sunset step is to list them (read only) and check each one is on the package; a client still mid-migration (for example SDGDS on sdgds-web) holds the sunset until it is. Then: stop its crons, keep one database dump for the record, set the repo to archived, pause its Supabase project and Vercel deploy, and rotate the shared keys it held (the Google grant, the AI keys, Notion, DataForSEO, Firecrawl, MCP).

## Left to the builder

Table and column names, how the page modules split, chart choices within the existing components, batch sizes and leases, the exact Google OAuth flow, test fixtures, and the order of work inside each workstream.
