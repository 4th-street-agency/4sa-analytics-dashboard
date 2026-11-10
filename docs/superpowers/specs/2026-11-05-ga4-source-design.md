# GA4 as a data source for the analytics dashboard

Status: approved by Isaac as written, 2026-11-10: the script is required in GA4 mode, and no-script sites are decided in Part 2. Builder-checked. The build plan is written after 0.8.0 ships. Branch: `feat/ga4-source`, built on `feat/search-rollup` (9bf25c9). To build after 0.8.0 ships, ahead of heatmaps and A/B tests.

## Why

Some future clients will not want the custom stack. They already have a Google Analytics 4 property on their site and want to plug it in. Today the dashboard only reads the package's own tracker, so those clients cannot use it, and they cannot reach the Search Console, AI search and Content work that is the real value.

So each site chooses where its traffic numbers come from: the package's native tracker, or the client's GA4 property. Isaac's words: "a choice between our own tracker vs feeding in GA4 data. The overall functionality should stay the same."

## What success looks like

- A client with GA4 sees the same dashboard, with the same pages in the same places, and traffic history from the first day.
- Everything that does not depend on tracking works identically: Search Console, Target prompts, AI audit, Suggestions, Keywords, Competitors, Site health, Calendar, the score, agent access.
- A client with a site we cannot install into can still use it (Part 2).

## Non-goals and anti-goals

- **No blending.** A site uses one traffic source. The two count visitors differently, so mixed numbers would look wrong and be impossible to explain.
- **Not a GA4 reporting tool.** It fills the existing pages. No GA4 explorer, no custom dimensions browser, no audiences.
- **No change for native sites.** `ANALYTICS_SOURCE` unset means native, exactly as now.
- **Failure:** a GA4 number shown as if it were exact when it is not, a failed Google call read as zero, or a rate that divides two numbers that do not belong together.

## The choice

`ANALYTICS_SOURCE` is `native` (the default) or `ga4`, set per install. A site can switch either way, and stored events stay stored. Native to GA4 is clean. GA4 back to native is allowed, but periods before the switch hold only leads, so they read thin; INSTALL says so. Keeping a record of which source applied when is out of scope.

| | Native | GA4 |
|---|---|---|
| Traffic, sources, pages, devices, AI referrals | Package tracker | Client's GA4 property |
| Leads, lead log, Remove a lead | Package tracker | Package tracker, in leads-only mode |
| Database | Client's Neon | Client's Neon (still needed: sign-in, suggestions, prompts, leads) |
| History on day one | None | Traffic: whatever the property holds. Leads: from the day the script goes in |

## Leads in GA4 mode

GA4's API gives totals, never a row per lead, so it cannot supply the lead log, Remove a lead, or a lead's source. To keep functionality the same, the package's tracker stays on the site in **leads-only mode**: one script tag, `data-mode="leads"`.

- It keeps its session state (UTMs, referrer, first page of the visit) but sends no pageview or engage events. It sends only lead events: phone and email clicks, and `analytics:lead` form submits.
- Each lead event already carries the session's UTMs and referrer, so a lead's source works as now.
- It captures Google, Microsoft and Meta click ids (`gclid`, `msclkid`, `fbclid`) as a paid flag on the session, so an auto-tagged Ads click is not read as organic. `classify.ts` reads the flag. This fixes the same fault on native sites today, where an Ads click with no UTMs counts as Google organic.
- It must add the visit's first page to a lead event, because `data.ts` derives `landing` from stored pageviews, which leads-only mode does not have. New nullable column `a_events.lead_landing`; `data.ts` reads it first. The mode must fit the tracker's 3 KB gzip cap (2,817 bytes today).

**The script is required in GA4 mode** for Part 1, where the package is in the site's repo anyway (Isaac, 2026-11-10). A no-script path, with leads as totals from mapped GA4 key events, needs a third lead path across every Leads page; it is deferred to Part 2 and decided there.

**Before the script.** Traffic has history; leads do not. The dashboard keeps a "leads tracked since" date (`a_google.leads_since`, set when GA4 is connected). In a period that starts earlier, lead rate and lead deltas are hidden and a note gives the date, so history never reads as a real drop.

## What each page reads in GA4 mode

Checked against the fields `build()` in `core/server/data.ts` returns. Dimension and metric names are from Google's Data API docs; the builder confirms each against `getMetadata`.

| Dashboard field | GA4 source | Same? |
|---|---|---|
| Visitors (headline) | `activeUsers` from a report with no dimensions | Yes, matching GA4's reports |
| Visitors by day | `activeUsers`, `date` | Yes |
| Visitors by week (periods over 60 days) | None: a week's unique users cannot be built from days | **Changed**: those charts show sessions by week, labeled so |
| Sessions, views | `sessions`, `screenPageViews` | Yes |
| Engaged, average time | `engagementRate`, `userEngagementDuration` per session | Yes |
| New and returning | `newUsers`, `activeUsers` | Yes |
| Channels, sources, mediums, campaigns | `sessionSource`, `sessionMedium`, `sessionCampaignName`, run through the package's own `classify.ts` | Yes, and AI answers stays a channel. **Rows can overlap**: unlike native, a person with two kinds of visit counts in both, so rows can sum past the headline. A note says so |
| Referrers | `sessionSource` where medium is referral | Yes |
| Pages: views, visitors, time, entries | `pagePath`, `landingPage` | Yes |
| Pages: exits and exit rate | Not in the Data API (checked) | **Hidden**: the column, the Exit pages tab and the sentence that quotes it |
| Devices, countries, browsers | `deviceCategory`, `countryId`, `browser` | Yes |
| AI referrals, platforms, landings | `sessionSource` filtered to the known AI hosts, `landingPage` | Yes |
| Leads, by source, by page, by device | Leads-only tracker | Yes; visitor totals for lead rate come from GA4 |
| Lead rate, and rates by source, channel and page | Tracker leads divided by GA4 visitors, classified the same way through `classify.ts` | Yes, with one note on Sources and Leads that says these mix two sources |
| Saved funnels | `runFunnelReport` for page steps; tracker leads for the lead step | **Approximate** |
| Today period | GA4 intraday | Yes, with a note that recent hours lag |
| Internal traffic switch | The client's own GA4 internal filter | **Hidden**; a note says where it lives. Lead events still honor the device tag |
| Preview data separation | GA4 has one property | **Hidden** for traffic; leads stay per environment |

The visibility score's engagement part (`score.ts` reads `a_events` today) reads GA4's engagement rate for the day. Settings > Connections' Tracking row and the freshness line (both read the last event today) instead report GA4's newest day, and a separate line reports the last lead, so a quiet week does not look broken.

**Funnels.** `runFunnelReport` is still in Google's v1alpha API, with its own quota. Page steps use it. The lead step is the tracker's lead count for the period, capped at the step before it, with a note that it is not tied to the same visitors. If Google changes or drops the alpha call, funnels show a plain "not available from GA4 right now" card, and nothing else breaks.

**Not available in GA4 mode:** heatmaps and A/B tests, when they are built, since they need the full tracker. Those pages show a locked card that offers native tracking.

## Connecting

Reuses the Search Console connection (`google.ts`).

- With `ANALYTICS_SOURCE=ga4`, Connect also asks for `https://www.googleapis.com/auth/analytics.readonly`. Native sites never ask for it. A site that connected before switching connects again.
- One Google grant covers Search Console and GA4, so one Google user needs access to both. Search Console stays optional: a client without it still connects GA4. `a_google` gains `ga4_property`, `ga4_property_name`, `ga4_stream` and `ga4_error`, so one failing does not show as the other. After Connect, the person returns to the page they started from.
- After Connect, list properties with the Admin API's `accountSummaries`, then read each property's data streams to match the site's domain (summaries carry no streams). If several match or none does, the page asks.
- The client's own Google Cloud project needs the Google Analytics Data API and Admin API enabled.
- The Google user needs Viewer on the property.

## How it runs

- **A new adapter, `core/server/ga4.ts`,** returns the same `traffic` and `ai` shapes `build()` returns. `build()` mixes leads into `sources`, `pages`, `platforms` and `rate`, so it is split to take visitor rows from either source, and the Leads page, which reads `traffic.sources` and `traffic.pages`, keeps working. When Google fails, a traffic shell with zero visitors and an error flag is still sent, so lead breakdowns still show.
- **Pages change where they must:** Pages drops the exit column, tab and sentence; charts over 60 days say sessions; the chip, notes and locked cards are added; Connections gains the GA4 row and property picker. Smoke and check build every page in both shapes.
- **What is counted.** Reports cover the property as a whole, to match GA4. When the property has more than one data stream, reports filter to the chosen web stream (`streamId`), and a note says so.
- **Time zones.** GA4 days follow the property's time zone. When it differs from `ANALYTICS_TIMEZONE`, the Connections row says "Check this".
- **Quota.** A standard property allows 14,000 tokens an hour per project per property and 200,000 a day. One period needs about 15 reports, sent through `batchRunReports` (5 per call, each counted), one batch at a time, because every report in a batch counts toward the limit of 10 concurrent requests. So answers are cached in the client's database for one hour per period key (`a_ga4_cache`), with `returnPropertyQuota` read on each call. Past the quota, the page shows the cached answer and says how old it is.
- **Failed calls are never zero.** A revoked grant, a removed property, a quota stop or a Google error shows on the page and in the Connections row, as Search Console does.
- **Data quality flags.** When a response reports `dataLossFromOtherRow`, `samplingMetadatas`, `subjectToThresholding` or `dataTruncationReasons`, the page says so in plain words.
- **Honest labels.** A "Source: Google Analytics" chip replaces the Live chip's meaning, and the freshness line says "Google Analytics data through <day>" in place of "Last visit recorded".

## Part 2: hosted, for sites we cannot install into

The package needs to live in the site's repo. A WordPress, Webflow or Squarespace site cannot take it. GA4 mode removes the need for first-party routes on the site, so the dashboard can run as its own small project, on the client's own Vercel and Neon, at something like `analytics.client.com`.

- A thin starter repo holds the package, its catch-all route and `config.js`.
- `ANALYTICS_SITE_ORIGIN` names the real site. It feeds the domain setting, sitemap reads and crawls.
- **Collect must accept that one origin.** Today `collect` refuses other origins (`sameOrigin`). It gains CORS for exactly `ANALYTICS_SITE_ORIGIN`. The script tag points at the dashboard's address with `data-endpoint`.
- **Forms.** A hosted site has no server hook to confirm a submit. An optional `data-forms="auto"` counts a browser `submit` event as a form lead, and the note says it may include failed submits.
- **No-script sites** are decided here: leads as totals from mapped GA4 key events, for a client who will not add one script tag.

Part 2 is separate work, after Part 1 is proven on a real property.

## Decided

- One source per site; no blending (Isaac, 2026-11-05).
- GA4 for traffic, the tracker for leads (Isaac, 2026-11-05).
- After 0.8.0, ahead of heatmaps and A/B tests (Isaac, 2026-11-05).
- The adapter and the hosted version are separate pieces of work (Isaac, 2026-11-05).
- Functionality stays the same; anything GA4 cannot supply is the exception and is stated on the page (Isaac, 2026-11-05).

## My calls (Isaac to check)

- `ANALYTICS_SOURCE` is a hosting setting, not a switch on the Settings page, since changing it also changes the script tag and the Google grant.
- Visitors use `activeUsers`, so the dashboard matches what clients see in GA4.
- One Google user holds both grants. Different users for GA4 and Search Console are out of scope.
- Rates that mix tracker leads and GA4 visitors stay on the page with a note, rather than being hidden.
- Over 60 days, charts show sessions rather than an overstated sum of daily users.
- A one-hour cache. Numbers can lag by up to an hour, on top of GA4's own lag.
- Exit rate, the internal switch and Preview separation are hidden in GA4 mode, not faked.

## Constraints

- Everything in `AGENTS.md`: keys are the client's, no secret values, no client brand data, no dashes in anything written for people, no merge or tag without Isaac's yes.
- All gates pass; smoke and check gain a GA4 data shape beside the native ones, so every page is built in both.
- Google calls go through `env.fetch`, mocked in tests.
- No new runtime dependency: plain `fetch` to Google's REST APIs, as `gsc.ts` does.
- A native site's behavior, queries and tracker bytes stay as they are, apart from the new mode check.

## Left to the builder

The exact report list and batching, cache keys, how `build()` is split, the property picker sheet, and test fixtures.
