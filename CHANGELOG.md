# Changelog

All notable changes to this package are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow v0.x semver.

## [Unreleased]

### Changed

- **Google AI Mode has a backup.** When all 3 tries on the usual provider (litescrape) fail on its side, with a 5xx error, no answer in time or an empty answer, the check asks cloro's Google AI Mode once. Its cited pages are read the same way as the other cloro engines. That call costs about $0.0048 and is charged only when it runs. A request the provider refused as wrong (a 4xx), or a key or wallet problem, never goes to the backup. A check that went to the backup has its run id stored as `cloro:<id>`, whether or not the backup answered. When a backup is set, the usual provider's tries stop 25 seconds before the sweep's deadline so the backup still has time. The most a Google AI Mode check can cost, which is held against the monthly cap, goes from $0.00045 to $0.00525. No database change.

## [0.23.1] 2026-12-21: Ad clicks count as paid search

### Fixed

- **Google Ads and Microsoft Ads visits without UTMs read as organic or Direct.** Auto-tagged ads add a click id to the landing URL but no UTMs, and the tracker kept only UTMs, so a Google Ads visit counted as "Google organic", or as "Direct" when the browser sent no referrer. The tracker now reads `gclid`, `gbraid` or `wbraid` as `google` / `cpc`, and `msclkid` as `bing` / `cpc`, when the URL has no `utm_source` and no `utm_medium`. A numeric `campaignid` becomes the campaign, unless `utm_campaign` is set. The click id itself is never stored or sent.

UTMs on the URL still win. Visits recorded before the update keep their old source. There is no new step and no migration: copy the new `tracker/` folder. From a version before 0.22.0, follow the 0.22.0 notes below.

## [0.23.0] 2026-12-17: Answers as the engine wrote them, and who it recommends first

### Added

- **Formatted answers.** Target prompts shows an answer with its headings, bold, lists, tables and links. Citations show as small chips with the website's name. An answer checked before this release stays plain until its next check.
- **Your place in the answer.** Each answer says where it recommends the business, such as "Recommended 1st of 3", next to whether it cites the website. The sheet lists the businesses in the order the answer gives them, and a new "Recommended first" tile shows how often the business comes first.
- **For agents:** `get_prompt_detail` gives `place`, `picks` and `answerMarkdown`, and `list_ai_citations` gives the share of answers that recommend the business first.

### Changed

- **Scores count recommendations.** First place, or a cited website, is 100 points. Second or third place is 75, any other mention is 50, and neither is 0. No prompt or topic score falls because of this.
- **The visibility score uses the same points for its AI part.** Before, only cited answers counted there, so the score will probably rise on the first day after the update. Past days keep their scores, and a note under the chart gives the date the new count began.

### Fixed

- **A business named only in a table reads as named.** Table text was lost before.
- **More answers get a tone.** The AI reader fails often, and the daily job tried only 12 answers. It now keeps going the same day, within the limit of 12 runs a day. The provider does not bill a read that fails. One that times out is counted at its full price, $0.00015, inside the same monthly cap.
- **Daily jobs are no longer skipped when time runs out.** A slow batch of checks could leave the jobs after it, such as the visibility score, for the next day. They now run the same day.
- **A failed check shows the provider's reason.** Some providers nest the reason one level deeper, and the page showed only "answered with an error (400)".

### Good to know

- The order is read by an AI. On 37 cases marked by hand it was right 36 times, and the last one got no reply. It can still be wrong, so open the answer when a place matters.
- Google leaves some business names out of its answers. Such a business keeps its place in the list as "a business the answer did not name", unless its street address matches one of the answer's sources. Then that source's name is used, and it counts as named.
- An answer waiting to be read shows "Named" or "Cited" in lists, as before. Opened, it shows "Named" next to whether it cites the website.
- A name the AI gives that is not in the answer is never shown, but it still holds its place. So a place can read lower than it should, and not higher.

**Action needed:** run the migration (INSTALL.md step 3). It adds three columns to `a_prompt_runs`. Until it runs, there is no formatting and there are no places. The visibility score counts mentions from the day you update, with or without the migration. Places appear after the next daily job.

From a version before 0.22.0, follow the 0.22.0 notes below too. One run of the migration covers both. From a version before 0.20.2, Copilot checks stop failing: they now ask Bing AI Mode, because the provider closed its Copilot address.

## [0.22.2] 2026-12-17: Intended findings stay out of every count

### Fixed

- **The Site health card counted findings marked as intended.** Marking a finding as intended took it out of the Site health page, but the Site health card and the "Open site issues" tile still counted it. All three now agree.
- **No new suggestion to fix a finding marked as intended.** The daily job raised one when the finding was high severity. A suggestion it already raised stays open until you dismiss it.

There is no new step and no migration. From a version before 0.22.0, follow the 0.22.0 notes below.

## [0.22.1] 2026-12-17: Clearer names for widgets

### Fixed

- **Heatmap rows for custom elements.** A chat widget whose tag is `chat-widget` was listed as "chat [data-loader-instance-id]". The row now reads "Chat widget". Any custom element is named by its whole tag this way. The name is still marked approximate, and counts do not change.

From 0.22.0 there is no new step. From an older version, follow the 0.22.0 notes below, which include a migration.

## [0.22.0] 2026-12-16: Who sent the form

### Added

- **Form entries, for sites that turn them on.** A site's own form route can call `saveLeadEntry`, and the dashboard then shows the name and company on the lead, with the message and answers behind it. Blocked submissions are kept too, with the rule that blocked them, so a wrongly blocked person can be found. INSTALL.md step 14 has the four checks to make first, the code, and the privacy line.
- **An exact match, or no name.** The browser makes an ID for each submission, and the same ID goes with the lead event (`ref` on `analytics:lead`). Nothing is matched by time or page. If a site is seen to use one ID for two people, neither name shows on a lead.
- **Deleted within 90 days.** The new `entry-retention` job runs before every other job and deletes entries older than 88 days. Leads and Settings, Connections say so when it has not finished cleanly in 48 hours, and nothing 90 days old is shown either way. One entry can be deleted at any time; its lead still counts.
- **`get_lead_entries` for agents**, with a full agent key only. A read only key does not see it. There are 62 tools.

### Good to know

- Email addresses and phone numbers are taken out of every text before it is stored. This is pattern matching, so some ways of writing one get through.
- A site must make a new ID for each submission. If it reuses one, a lead can in rare cases show the other person's name, such as when the first entry was not saved or the bot check blocked it. The stored data cannot always reveal that.
- Only the live site stores entries, and only with `CRON_SECRET` set.
- A site that changes nothing in its forms works as before. Its leads have no names, and no page changes.
- Once a site turns this on, every full agent key already issued can read its entries.
- A site that keeps entries needs the privacy line in INSTALL.md step 14 in place of the one in step 11, which says no typed text is recorded and nothing is shared with third parties.

**Action needed:** run the migration (INSTALL.md step 3). It adds the `a_lead_entries` table and one column on `a_events`. Until it runs, leads are stored as before.

## [0.21.0] 2026-12-15: Heatmaps that name what was clicked

### Added

- **Names.** The Heatmaps page and `get_heatmap` name each control as the page does, such as "Portfolio (top menu)", with the CSS path kept beneath it. The dashboard reads the live page for this, for 4 seconds at most, and keeps it for 10 minutes. A name it cannot be sure of says it is approximate. Names come from the page as it is now, and never from what anyone typed.
- **Sample sizes.** Clicks and pageviews for desktop, tablet and mobile, and a small sample note under 100 pageviews or 50 clicks.
- **Two date ranges in one read, for agents.** `get_heatmap` takes `from` and `to`, and `compareFrom` and `compareTo`, and gives the change in share and in clicks per 100 pageviews, with both sample sizes. Dates older than the retention setting are refused. The page has no compare control yet.
- **Finer scroll reach, and click positions.** `get_heatmap` gives reach at every 10% next to the 25, 50, 75 and 100% bands, and the most clicked places when `positions` is true.
- **Notes** when a row is a click on a non-interactive element, and when a running A/B test mixes its versions in one heatmap.

### Changed

- **One control is one row.** Clicks on a button's or link's inner parts count for it, and a widget that makes up a new `data-loader-instance-id` on each load is one row. `elements` holds these grouped rows, so a row's count can be higher than before for the same clicks. Totals do not change.
- **Pageviews, not visits,** in the scroll figures. The count was always one per pageview.

### Good to know

- A button nested 6 or more levels deep joins its inner parts only when the live page can be read. Otherwise they stay separate rows, because joining them could mix two different buttons.
- A page whose HTML has mistakes a browser would repair, such as a tag that is never closed, gets approximate names only. So does a page that now redirects or is gone.
- For agents, `labelExact` means the name matches the page's HTML. A script that adds elements to the page can shift it. The Heatmaps page checks for this and marks the name approximate.
- The first look at a page's heatmap fetches that page from the live site, never `/admin` or `/api`. Nothing that records clicks has changed.

**Action needed:** none. Update the package; no migration or setting changes.

## [0.20.2] 2026-12-16: Bing AI Mode in place of Copilot

### Changed

- **The Copilot engine in Target prompts is now Bing AI Mode**, the AI answer page at bing.com/copilotsearch. cloro closed its Copilot app endpoint because Copilot blocks logged-out sessions, so every Copilot check failed with a 400. Bing AI Mode is the replacement cloro names, and it gives the pages the answer cites. It is a different product from the Copilot app. A check costs about $0.0048 (Copilot was listed at $0.008). The engine keeps its id, `copilot`, in the API, the database and the agent tools, so prompts that had Copilot on are checked on Bing AI Mode from the next sweep, and past failed Copilot checks show under the new name.
- **A business that Bing AI Mode lists from Bing's own place data counts as a brand the answer names, not as a cited page**, the same as a Google AI Mode local card. It does not change the site's position among the sources.

Visits that come from copilot.microsoft.com are still reported as Copilot in Traffic.

**Action needed:** none. Update the package; no migration or setting changes.

## [0.20.1] 2026-12-14: Settings with room to read

### Changed

- **Connections is four sections in two columns.** Each section's title and what it is for sit on the left, its rows on the right: Your site and search (Your site, Search Console), Platforms (Monid, Embeddings, PageSpeed Insights, Scheduled jobs), Agent access (the address, the keys and Create agent key, now its own section) and Dashboard (Tracking, Database, Email, Time zone, Internal traffic). Below 720px wide the sections stack into one column.
- **Every Settings row has room.** A row's name and its small status pill share the first line, what it does sits on its own line, the setting names (`Uses MONID_API_KEY`) sit on a quieter line of their own, and its buttons follow with a gap. Rows have 16px of padding instead of 11px.
- **The same spacing on the other Settings pages.** Company's fields, the AI platforms grid and People's rows and Add person form are roomier. People's Remove button is the small size the other row buttons use.
- **Search Console shows its status once.** The page's head now holds only the property; the status is the pill on the row below it, as on Connections.

Nothing a row says, does or links to has changed. `#/settings/connections?setup=<key>` still scrolls to and focuses its row.

**Action needed:** none. Update the package; no migration or setting changes.

## [0.20.0] 2026-12-10: Traffic and leads for agents

### Added

- **`get_traffic`, a read-only agent tool for visits and sources.** For a date range (`from` and `to`, or `days`, default the last 28), it gives visitors, sessions and pageviews with the calls, form sends and email clicks on each row, as the total or by day, page or source (channel, source, medium, campaign). The previous range of the same length comes with it. `path` limits it to visitors who viewed one page (`match: starts` for a section). `conversionPath` counts the visitors who reached a page, such as a thank you page, as conversions, by source and by landing page. Each visitor counts once, under the source of their first visit in the range, and test traffic, internal traffic and removed leads are left out, so with no filter the numbers equal the Traffic and Leads pages.
- **`list_leads`, a read-only agent tool for the lead log.** Every call, form send and email click in a date range, newest first, with the time, page, landing page, source, device and the number, address or form name, and whether the site counts that kind as a lead. No visitor is identified. Filters: `kind`, `path`, `limit` (up to 500).
- **The agent connection's instructions point at the A/B tools.** `list_ab_tests` and `get_ab_test` already give each version's visitors, leads, conversion rate and the verdict; the instructions now name them next to the two new tools.

Both tools are free and read only, so read-only agent keys get them too. The tool list is 61 tools.

**Action needed:** none. Update the package; no migration or setting changes.

## [0.19.3] 2026-12-10: Ready to review

### Changed

- **The review board's "On the review site" lane is now "Ready to review".** The same words show on the page map's board strip, on a queued page's pill, and in the Move to menu ("Move to Ready to review"). Sentences about the review site itself keep their wording, for example "Preview opens once this is on the review site." and the "On the review site" label on a comment left there. The column value stays `on_review_site` in the API, the database and the MCP `list_review_queue` tool, so nothing that reads the board changes.

### Fixed

- **INSTALL, step 13: Vercel's sign-in protection on the review site.** Item 6 no longer offers a custom subdomain on the `review` branch as a way around Vercel Authentication. Standard Protection covers custom domains on preview branches too, so the fix is to turn Vercel Authentication off for the project, or use a plan or setting that leaves the review address unprotected. "Verify before telling the client" now says that a 302 to `vercel.com/sso-api` means the protection is on again.
- **INSTALL, step 13: check a setting saved.** `vercel env update` without `--yes` can end without saving and without an error. Items 3 and 6 now say to check each setting's `updatedAt` (names and dates only, never values) and redeploy Production after any change to `GITHUB_TOKEN` or `GITHUB_WEBHOOK_SECRET`.

**Action needed:** none. Update the package; no migration or setting changes.

## [0.19.2] 2026-12-03: C types in every field again

### Fixed

- **The C shortcut on the review overlay no longer eats the letter c.** The overlay decided "is this person typing?" from where the key landed. A text field inside a closed shadow root (many chat widgets and embedded forms are built that way) hides itself from the page, so a c typed there was cancelled and the "click a spot" banner opened instead. The overlay now leaves the key alone and starts a comment only when that key typed nothing, which the browser itself reports. Pressing C on the page, away from any field, still starts a comment, and typing in inputs, contenteditable areas and the comment box works as before.

**Action needed:** none. Update the package; no migration or setting changes.

## [0.19.1] 2026-12-03: review site robots check in INSTALL

### Fixed

- **INSTALL step 13, Verify before telling the client.** The first check no longer expects `x-robots-tag: noindex, nofollow` on the 307 a signed-out visitor gets. Vercel does not add the gate's headers to a redirect, so a real review site answers that 307 with Vercel's own `noindex` on a `.vercel.app` address, or with no robots header on its own domain. Pages that pass the gate still say `noindex, nofollow`, and every review build already checks that before it goes live.

**Action needed:** none. Docs only; no code, migration or setting changes.

## [0.19.0] 2026-12-03: add people from the dashboard

Settings, People gains **Add person**: one full email address, from any domain, added from the dashboard with no redeploy. It takes effect at that person's next sign-in, and no email is sent. **Remove** ends the access of anyone added there, and revokes the agent keys they made; people set in hosting show "Set in hosting" and have no Remove. `@domain` rules stay in `ANALYTICS_ALLOWLIST` in the hosting settings.

**Action needed:** run the migration (INSTALL step 3, safe to run twice) before or with the update. Until it runs, Add person says the database update is needed, and everyone in the hosting allowlist signs in as before.

## [0.18.1] 2026-12-02: review board cards

### Added

- **Lane colours.** Each lane of the Review board has its own colour, the same on every site, in light and dark: grey for Draft, blue for On the review site, amber for Needs changes, green for Approved and a quieter green for Shipped. No page to review stays muted. The lane name stays on screen, so colour is never the only signal.
- **Tags on each card**, at most four: New page, Changed page or Site-wide, Draft PR, Clash, Preview failed, and the number of open comments.
- **One-click Preview with marks.** Preview replaces "Open to comment". It opens the card's first page on the review site, signed in through the one-time handoff link, with what changed marked on the page: an outline and a soft tint on each changed or added block, "Was: <old wording>" on hover or tap, a chip that lists what was removed, and a "Show changes" switch. A Shipped card's Preview opens the live page. Until a card is on the review site its Preview waits, with "Preview opens once this is on the review site."
- **What changed.** A click anywhere on a card opens its panel. For each page, a plain list of the headings, paragraphs, list items, buttons, links and images that changed, were added or were removed, worked out on the live dashboard by comparing the live page with the review site's page. A new page lists its main headings.
- **The change log and the files.** For each pull request, its commits (newest first, at most 20) and its changed files with their line counts (at most 20), then a link to the full diff on GitHub. No code is shown in the dashboard.
- **Drag and Move to.** A card can be dragged to another lane, or moved with its Move to menu from the keyboard or on a phone. Approved approves every page; On the review site takes the approvals off, or resolves the open comments after a confirm; Needs changes asks "What needs changing?" and adds the answer as a comment. Draft, Shipped and No page to review refuse a drop and say why. A pull request that changed since the board was read is refused with "This pull request changed. The board has refreshed."

### Fixed

- **The review tool test now checks core tools by name**, so a site with its own tools passes.

**Action needed:** run the migration (INSTALL step 3, safe to run twice) before the Production deploy. Until it runs, What changed, the change log and the files do not load on the board, and pages open from Preview without marks. No new setting: the existing GitHub token already reads commits and files. A compare can take up to about 10 seconds plus GitHub's time; the function's `maxDuration` from INSTALL step 4 covers it.

## [0.18.0] 2026-12-01: a review board and a self-running review site

### Added

- **A Review board on the page map.** Every open pull request of the site's repo is a card, in columns: Draft, On the review site, Needs changes, Approved and Shipped (merged in the last 14 days). A card shows its title, its pages, whether it is new or a change to a live page, its open comments, its approval, and why it is not on the review site yet. "Open to comment" is on every card that is. A pull request with no change under `src/` sits in a muted "No page to review" lane. Approval belongs to a page at its pull request's newest commit, so a new push shows "Approved an earlier version". Pull requests from forks are never shown or built.
- **Pull requests reach the board on their own.** A GitHub webhook tells the dashboard when a pull request is opened, pushed, merged or closed. Nobody queues a page. Pages come from the changed files: `src/pages/` is mapped the way Astro routes it, content files by rules in `analytics/review-pages.json`, and any other change under `src/` is a site-wide change.
- **The dashboard builds the review site itself**, through GitHub's API, on the client's own accounts. It merges every open pull request onto a temporary `review-build` branch, leaves out and names any pull request that clashes, adds the gate as a last commit, and moves `review` to it. It runs only when something changed, one build at a time. It then checks the deploy and probes the gate as a signed-out visitor, and only then moves cards to "On the review site". If a build fails, the last good review site stays up and the board says so.
- **A new gate, in `vercel.json` on the review build only.** A redirect sends any page asked for without the right `a_review_key` cookie to the sign-in card, and every answer says `noindex, nofollow`. The site's own middleware is not used or touched. The key rotates with every build, so a copied cookie stops working.
- **Three new settings on Production:** `GITHUB_REPO`, `GITHUB_TOKEN` and `GITHUB_WEBHOOK_SECRET`. The token is a fine-grained GitHub token limited to one repo (Pull requests read, Commit statuses read, Deployments read, Contents read and write). The dashboard writes only the `review` and `review-build` branches.

### Changed

- **`list_review_queue` lists the board's cards.** `queue_page_for_review` and `remove_from_review_queue` now answer that pages come from pull requests.
- **The "Waiting for review" strip on the page map** is a one-line summary that links to the board.
- **Section 13 of INSTALL is now a setup checklist.** "Updating an installed site" keeps `analytics/review-pages.json` the same way it keeps `config.js`.

### Removed

- **The rebuild script `analytics/bin/review-rebuild.mjs` and its `--gate` option.** The dashboard builds the review site itself.
- **The middleware gate and the `a_review_pass` cookie**, replaced by the `vercel.json` gate and `a_review_key`.
- **The agent tool `report_review_build`.** There are now 59 tools.

**Action needed:** (1) run the migration (INSTALL step 3) before or with the update. It is safe to run twice. (2) On a site that uses the review site, follow INSTALL step 13 with the Owner's yes: create the GitHub token, set `GITHUB_REPO`, `GITHUB_TOKEN` and `GITHUB_WEBHOOK_SECRET` on Production, add the webhook to `https://<live domain>/admin/api/github` (check for a 200 under Recent deliveries), and set Vercel's Ignored Build Step to skip the `review-build` branch. (3) Stop running the rebuild script. The old gate was only ever copied into the review branch, so no site has it on main. When updating, keep `analytics/review-pages.json` as you keep `config.js`. A site that does not use a review site needs nothing else.

## [0.17.0] 2026-11-30: a review queue and a review site

### Added

- **A review queue on the page map.** Pages waiting for the client's review sit in a "Waiting for review" strip at the top of the page map: the count, then one row per page with its title, whether it is new or a change to a live page, its status, its open comments and an "Open to comment" button. A page that is not live yet also gets a card on the map, in its own group. The strip says when the review site was last rebuilt, and says plainly when a page is not on it yet and why ("it changes the same files as another page"). Approval belongs to the queued version of a page, not to its path: when the page's branch moves on after the client approved it, the row says "Approved an earlier version" until they approve again. A page that ships has its approval copied to the live record and its status set to live.
- **A review site.** Each site can have a `review` branch, deployed on its own address, that holds the live site plus every page waiting for review, one branch per page. A page ships by merging its own branch, so an approved page never waits on another. Setting `ANALYTICS_REVIEW_SITE=1` on that branch (and nowhere else) makes the dashboard treat that deploy as the review site, never by its host name.
- **A gate that keeps the review site private.** On the review site only, every answer says `noindex, nofollow`, `/robots.txt` disallows everything, and a page asked for without a review pass is sent to the sign-in card, which brings the person back to the page after they sign in. The pass is a signed cookie that lasts 12 hours, is checked at the edge with no database call, and is renewed while the person's session is good. Nothing changes on the live site. A site with no middleware gets the gate copied into the review build; a site that already has one calls it from there (`core/edge/README.md`).
- **A handoff from the dashboard to a review page.** "Open to comment" asks the live dashboard for a one-use link that lasts 2 minutes. It signs the person in on the review site with no second email, and lands them on the page with the comment overlay on. A link that is used twice, is too old, or is opened on a deploy that is not the review site signs nobody in. A refused link sends the person to the sign-in card and keeps the page they wanted.
- **Comments left on the review site are kept apart.** The overlay on the review site shows the review comments for the page, and the live overlay shows the live ones. The page map's sheet and `list_review_comments` show both, each labelled. The queue's comment count counts review comments only. A new page's comments keep their path, so they are still on its record after it ships.
- **Four agent tools:** `queue_page_for_review`, `list_review_queue`, `remove_from_review_queue` and `report_review_build`. An agent that builds a page can put it in the queue as part of the same work, and take it off again. All four are free. `list_review_queue` is read only; the other three need a full agent key, and the removal is marked as destructive. There are now 60 tools.
- **A rebuild script**, `analytics/bin/review-rebuild.mjs`, run on the site's own machine after a page branch is pushed or merged. It merges each queued branch onto the live site in a temporary copy, leaves out and names any page that clashes or breaks the build, builds, pushes the result to the `review` branch only, waits for that deploy, and reports back. It never touches the main branch, never merges a page, and stops when the git identity is not the deploy identity. When the deploy is live it asks the review site for a page as a signed-out visitor and exits with an error if the page is shown instead of the sign-in redirect, so a gate that is not on is caught at once. `--gate wired` is for a site that already has a middleware.
- **Two new settings.** `ANALYTICS_REVIEW_SITE` (`1`, on the `review` branch only) and `ANALYTICS_REVIEW_URL` (the review site's address, on Production, so the dashboard knows where to send people). The machine that runs the rebuild script also sets `ANALYTICS_GIT_EMAIL` and `ANALYTICS_GIT_NAME` to the deploy identity. These are settings for the site's own accounts and hold no secret.
- **A new install section, "13. Review site"**, with the setup, the settings and a scripted check to run before telling the client.

### Changed

- **`/admin/api/me` says whether this deploy is the review site** (`reviewSite`). Someone who is still signed in and is sent to `/admin/?next=<page>` on the review site, because their 12-hour pass ran out, now goes straight back to the page with the overlay on instead of staying on the dashboard. On the live site the same address stays on the dashboard.
- **The queue keeps its order when two pages are queued at the same moment**: oldest first, and by insertion within the same second.

### Fixed

- **The page map's sheet shows its query numbers, URL map values and "Sent here by" values again.** A style rule meant for an old page title hid them on every site since 0.2.0.
- **An agent tool that reads a column the migration has not added yet says the migration is needed**, instead of "Something went wrong".

**Action needed:** run the migration (INSTALL step 3) before or with the update. Until it runs, review comments do not load (the review route answers that the migration is needed). It adds the review queue tables, a column that marks review comments, and the queue's order column. It is safe to run twice. Nothing else changes for a site that does not use a review site; to set one up, follow INSTALL step 13 with the Owner's yes for the settings.

## [0.16.0] 2026-11-30: agents can add and remove competitors

### Added

- **Two agent tools, `add_competitors` and `remove_competitor`.** An agent can now keep the Competitors list itself. `add_competitors` takes 1 to 20 rivals (a domain, with an optional name and other names) and answers what was added and what was skipped, with why: `duplicate`, `limit`, `own-site` or `invalid`. A domain from `suggest_competitors`, or a brand named in AI answers, is accepted the same way. `remove_competitor` removes one, as the page's Remove does, and also deletes that rival's keyword data and authority numbers. Both need a full agent key, are free, and use the page's own checks and its limit of 20. Adding pulls no keyword data; that stays the separate paid refresh. There are now 56 tools.

### Changed

- **Tests and the smoke check no longer count tools.** A site may add tools of its own, so they now check that every core tool is listed once (`core/test/core-tools.mjs`) and that no tool names a vendor.

**Action needed:** none beyond the update. No migration.

## [0.15.1] 2026-11-30: rivals' own searches stay theirs

### Fixed

- **A rival's searches for its own name no longer show as keyword gaps.** 0.15.0 let them through two ways. A site often shows low in Google for a rival's name, which made the rival's own word look like a trade word; a word only one rival's names hold now stays that rival's. And a short search of a long name ("lumen windows" for Lumen Window Service) was not "most of the name"; once a name's trade words are known, its own words with one more word of the name are enough. Trade phrases rivals share are still shown, and a name of trade words alone still hides nothing until there is search data.
- **A site named only with trade words is no longer offered as its own rival** under the brands named in AI answers, whatever its spacing, plurals or closing words ("LLC", "Services").

**Action needed:** none beyond the update. No migration. The war room reads the stored rival keywords again, so nothing is paid for.

## [0.15.0] 2026-11-25: remove keywords, a card for every keyword, any agent

### Added

- **Remove a keyword or a whole topic.** On Keywords, Remove replaces Reject. On the Keyword map, each query has Remove and each topic has Remove topic, which asks first. Both pages list what was removed under Removed, with Put back, and a removed keyword stays out after a sync or a refresh. It also leaves new suggestions, prompt ideas and the paid refresh. Search Console totals, the Search Console page and the visibility score do not change. Put back returns a target as it was.
- **Search operator queries are left out on their own** (`site:`, `inurl:`, `filetype:` and the like). Both pages say how many.
- **A card for every keyword target, Write and Improve alike.** Click anywhere on its row. It shows the search traffic with its change and a 12 week position line, the visits that landed on the page by source, the site's own pages for the search, why it is on the list, related searches, and Copy prompt for agent: a ready prompt with the numbers, the steps and the rules, for any coding agent.
- **The agent key sheet shows the Codex command** beside the Claude Code one. Codex reads the key from an environment variable (`--bearer-token-env-var ANALYTICS_AGENT_KEY`), so the key is never on its command line.

### Fixed

- **Keyword volumes no longer fail all at once.** The lookup takes phrases of up to 80 characters and 10 words. One longer phrase made the whole request refused, so no phrase got a number and the page said only "Monid could not run it." Longer phrases are no longer sent, and a refused request now says why.
- **A brand name that holds its trade no longer hides that trade.** A site named for what it does ("Sample Window Repair", say) had those trade words treated as its brand, so its main phrases were dropped from refresh seeds, new targets, research and competitor keyword gaps, and rivals sharing those words were left out of the brands named in AI answers. A phrase now counts as a brand only when it holds the whole name, or most of it with a word that is the brand's own. Words several businesses share, places, words searches put in front of any trade ("same day", "emergency"), and words the site ranks for below position 3 are trade words. A phrase is a brand only when every word that is the brand's own is in it, so a rival named "Canyon Window Repair" no longer hides "window repair". A name made only of trade words, or a domain that spells out the trade, hides nothing. Mesa is now a known place. When unsure, the phrase is shown.
- **A brand name that an AI answer runs into the next word is found** ("GoogleSample Studio"). Google AI Mode joins its labels this way. New checks only.
- **A page in Keywords is named without its tracking tags** (`/` instead of `/?utm_source=...`), and the same query on two such addresses counts once.
- **The refresh line reads "265 updated"**, not "265 updateds".
- **A keyword removed by an older version with extra spaces in it** stays out and can be put back.
- **An AI answer naming "iPhone Repair" no longer counts as naming "Phone Repair".**
- **The agent prompts put what people searched, and the site's page paths, inside fenced data blocks** that the agent is told to read as evidence only.
- **The Monid row on Connections says when keyword data or a site crawl failed**, now that those two have no row of their own.

### Changed

- **Any coding agent, one provider.** Copy prompt for Claude is now Copy prompt for agent, and briefs ask an agent to follow the site's agent instructions. Pages, messages and agent tools no longer name the providers behind keyword data and crawls: they read Keyword data and Site crawl, run through Monid, and need only `MONID_API_KEY`. Errors stored by older versions are shown in the new words. Connections no longer lists the two; a failed keyword lookup or site health crawl shows on the Monid row (an AI audit of another site does not). `get_client` and `get_client_modules` key them `keyword_data` and `site_crawl`. `list_keyword_targets` with status `rejected` or `all` returns a removed search that was never a target as `{ keyword, removed: true }`, with no action. A site that set its own provider login or crawl key keeps working with it, but those settings are no longer documented.
- **Paid counts read as lookups**: "Refresh, up to 3 lookups", and the monthly limit says "keyword lookups".

**Action needed:** none beyond the update. No migration. The first Refresh targets after the update looks up the volumes that failed before, and clears a Monid row that a failed lookup from an older version turned to Needs attention. Competitor keyword gaps that were hidden come back without a new paid pull.

## [0.14.3] 2026-11-25: an item opens its own card

### Fixed

- **An item opens its own card, not the page that lists it.** On the AI search summary, a prompt under Target prompts (its text or anywhere on its row) or under Cited instead of you opens that prompt. On the Content summary, a suggestion or a published item opens that suggestion. On Search Console, a query or a mover opens that query. A page in any list opens its card on the Page map (`#/page-map?page=/path`). The Target card opens the pinned funnel (`#/traffic/funnels?funnel=id`).
- **Review all on the AI search summary is laid out as on the AI audit page.** A finding's sheet had its styles only on the audit page. Sheets that can open from another page now bring their styles with them. Why it matters no longer repeats the finding's own title, and a severity pill is as wide as its text.

### Changed

- **Cited instead of you shows the three sites cited most**, with two prompts each and how many prompts each has. Show all opens every site and prompt in place, on the AI search summary and on Target prompts.

**Action needed:** none beyond the update. No migration.

## [0.14.2] 2026-11-24: Site health grades only pages

### Fixed

- **A sitemap is no longer graded as a page.** A crawl can return the sitemap, robots.txt or a file beside the pages. Site health then reported a missing title and meta description on the sitemap, and its fix prompt asked for a title in the XML. Only HTML pages are graded and listed on the page map now: by the content type the crawl gives, else by the address. A file that answers an error is still a broken page. The AI audit leaves the same files out.
- **A crawl that read no HTML page is a failed run.** It no longer resolves every open finding.

**Action needed:** none beyond the update. No migration. The sitemap findings close on the next Site health crawl. "Checked N pages" counts each page once, so it can read lower than before.

## [0.14.1] 2026-11-24: false noindex findings and embeddings through Monid

### Fixed

- **Site health no longer calls a page noindex because of a frame in it.** The crawler writes the document of each frame into the page's HTML and merges the frame's meta tags with the page's, so a page with a Turnstile form was reported as noindex. Frame documents are now taken out before a page is read, and on a page with a frame the robots value comes from the page's own tags. The AI audit's robots check had the same fault and is fixed with it. A real noindex is still found.
- **The end of a page with a large frame is read again.** A frame document of several hundred KB could push the rest of the page past the size limit, so links, images and schema below it were not seen.
- **Embeddings through Monid work.** The reader did not know the shape Octen answers in (`data.results`), so each call was paid for and then failed with "answered 0 vectors". A site with no `OPENAI_API_KEY` or `GEMINI_API_KEY` had no content index.

**Action needed:** none beyond the update. No migration. The first content index run after it embeds every page, at Octen's listed $0.04 per million tokens, within the Monid cap. The false noindex findings close on the next Site health crawl.

## [0.14.0] 2026-11-22: leave review comments on the site's own pages

### Added

- **Comment on the page itself.** From a page's detail on the page map, "Open the page to comment" opens the live page with the review tool: click a spot or select text to leave a comment, attach up to 4 images or PDFs (10 MB each) by picking, pasting or dropping, and see everyone's comments as pins where they were left. A comment whose spot is gone from the page is listed as not found on this version, never pinned in the wrong place. Resolve from the page or the page map; Delete is there for your own comments. INSTALL step 12.
- **Only for signed-in people, only from the page map.** The tool loads only in a tab opened from the page map by someone signed in to `/admin`. Visitors, and signed-in people browsing the site directly, get no script and nothing stored. Staff review visits are not counted in analytics.
- **Uploads** go to the site's own database in parts of up to 3 MB, so they work within the hosting's request size limit. Each file's type is checked from its bytes.

**Action needed:**

- Add the one-line loader from INSTALL step 12 to the site's layout, before `</body>`.

## [0.13.1] 2026-11-22: a Live review status

### Added

- **Live**, a fourth review status on the page map, after Ready for review, for pages that are published. It shows as its own chip on the card. A Live page counts as past review: it leaves the Not yet approved filter even when its sign-off switch is off. The import accepts it too.

**Action needed:**

- Run the migration (INSTALL step 3). It lets an already-migrated database store Live. Until it runs, choosing Live fails to save and rolls back, and every other status works as before.

## [0.13.0] 2026-11-22: review comments on the page map

### Added

- **Review on the page map.** Each page card shows its open comment count and its review status (Draft, In progress, Ready for review). A page's detail adds a status selector, an "Approved by" switch, and the page's open comments: who left each one, when, the section it was left in, any quoted text and any attachments, with a Resolve button. A toolbar filter shows the pages not yet approved, and a list of open items can be ticked off. Changes from other people arrive within 30 seconds. Everything is stored in the site's own database, files included, and only people signed in to `/admin` can see or change it. INSTALL step 12.
- **Import of review history** from another tool: `analytics/db/import-review.mjs`, safe to run again. INSTALL step 12.
- **Agent tools** `list_review_comments` (read only) and `resolve_review_comment`.

**Action needed:**

- Run the migration (INSTALL step 3) for the review tables.
- Optional: name the approver and the open items in `analytics/admin/config.js` (INSTALL step 12, item 2).
- Leaving new comments on the site's own pages arrives in the next release.

## [0.12.2] 2026-11-19: map labels that fit, and dark mode on the maps

### Fixed
- **Topic map and Keyword map canvas: labels no longer pile on top of each other.** Each topic and place label now takes the largest form that fits inside its own slice and clears every other label: the name with its score and cited line, then the name alone, then the name along the radius (on two lines when that keeps it whole), and last a name cut with an ellipsis. A slice too thin for any of them shows no label, and hovering it names it, with the topic's score and cited count. Text is measured in the browser with the dashboard's font. A wide topic places its block where the ring runs flat, at the top or bottom, when the middle has no room.
- **The picked prompt** is marked by a short dark arc outside its wedge, in place of the heavy outline around the wedge.
- **Prompt labels outside the ring** show up to 44 characters on the Topic map (was 30) and 40 on the Keyword map, so prompts that start the same way can be told apart. The full text is in the tip and the side panel.
- **Dark mode on the maps.** The ring segments used the light tone scale in both schemes, so labels were near white on near white. They now use new map tones (`--mp-0` to `--mp-4`) with dark steps under dark mode; the condensed half ring follows the same tones.

## [0.12.1] 2026-11-13: page map dot grid follows pan and zoom

### Changed
- Page map: the dot grid behind the cards now sits on the map. It pans with the cards, and the dots spread apart as you zoom in (24px at 100%, 58px at 240%), so the gap shows the scale. Zoomed out, the grid steps to every second or fourth dot so it never gets denser than 12px.

## [0.12.0] 2026-11-13: consent mode, the whole AI answer, rewrite fix

### Added

- **Consent mode, for sites that ask visitors before analytics.** With `data-consent="required"` on the tracker tag, the tracker stores nothing and sends nothing until the first-party cookie `_4sa_consent=1` is set. The site's consent banner sets or removes that cookie and fires `4sa:consent`: tracking starts on the page where the visitor agreed, and a withdrawal removes the stored ids and stops sending. Sites without the attribute behave exactly as before. INSTALL step 6, item 4.
  - The A/B middleware takes the same cookie: `createMiddleware({ consentCookie: '_4sa_consent' })` splits only visitors who agreed. Everyone else gets the original page and no cookie, and an assignment cookie from before is removed.
  - The first pageview after a visitor agrees on a test page was served unsplit by design, so it is marked (`ab.consent = "late"`) and the test page's split check leaves it out instead of warning.
- **The whole AI answer on a target prompt.** The prompt sheet shows the start of each engine's answer, as before, and now a Show the full answer button (or a click on the answer) opens all of it with its line breaks, bold and headings. Links show as their text only. Checks from before this release kept only the first 600 characters, and the sheet says so; the next check keeps the whole answer. New column `a_prompt_runs.answer` (up to 20,000 characters). `get_prompt_detail` with `includeAnswers` returns it as `answer` on each engine's newest check.

### Fixed

- **INSTALL's `rewrites` example broke Heatmaps.** Vercel adds a named source parameter the destination does not use to the query string, so `/admin/api/:path*` sent `?path=` to every route and Heatmaps read it as the page to show. The example now uses `:analyticsRoute*`.
- **`GET /admin/api/ab/active` answered 500 on a site with no database set up yet.** It now answers `{ tests: [] }`, as it already did before the migration, so the middleware serves the original page without logging an error.
- INSTALL now says, in step 11, that a site with its own root middleware (`.ts` or `.js`) calls the split from it rather than adding a second file, and links the example.

**Action needed:**

- Run the migration (INSTALL step 3) for the new `answer` column. Until it runs, checks are stored without their whole answer and the page shows only the start, as before.
- A site whose `vercel.json` uses the `rewrites` form with `:path*` changes it to `:analyticsRoute*`.
- A site that asks visitors for consent before analytics adds `data-consent="required"` and the banner lines from INSTALL step 6, item 4. Other sites change nothing.

## [0.11.0] 2026-11-12: agents run A/B tests, the split only on the page under test

### Added

- **Agent tools for Optimize** (52 tools in all). `list_ab_tests`, `get_ab_test`, `create_ab_test`, `update_ab_test`, `start_ab_test`, `stop_ab_test`, `declare_ab_winner` and `delete_ab_draft` work A/B tests through the page's own code, and `get_heatmap` reads a page's clicks and scroll depth, so an agent that builds the variant page can run the whole test. Read only keys get the three readers.
  - `start_ab_test` reads the original and each variant page from the live site first, and refuses with a list of problems when a page does not answer 200, redirects, or a variant is not noindex with a canonical link to the original.
  - Each answer carries `setup`: the `middleware.ts` matcher for that page and what each variant page needs.
- **The A/B test page shows the site setup.** A draft lists the steps before Start, with the exact matcher line. A running test warns when visitors to its page are not being split (at least 5 visitors since the start, and at least half of them, with no version), which means `middleware.ts` is not matching the page. `GET /admin/api/ab?id=` gains `results.split` (`assigned`, `unassigned`, `ok`) while a test runs.

### Changed

- **The A/B middleware is installed only while a test runs, and matches only the page under test.** On two live Previews the middleware added about 35 ms to first byte on every page it matched, with no test running, on the Edge runtime as on Node, so it no longer runs site wide. Its `config.matcher` is now a placeholder (`'/replace-with-the-test-page'`) that matches no page until the site sets the test's page; an unedited copy costs nothing and splits nothing. INSTALL step 11 and `core/edge/README.md` give the order: variant page and middleware in one deploy, start, check the split, and remove both in the deploy that ends the test.
- **The middleware runs on the Edge runtime.** Its `config` sets `runtime: 'edge'`; without it Vercel built `middleware.ts` as a Node function, billed as active CPU on every call.
- **A config refresh no longer holds up a page view.** After the 30 second memory cache, the cached tests keep being used while the fresh read runs in the background (through the platform's `waitUntil`), for up to 5 minutes. Only the first request a new instance handles waits for the read, still at most 75 ms. A failed refresh still serves the control, as before.

**Action needed:**

- Do not install `middleware.ts` with this update. A site that already has the 0.10.0 copy at its root should remove it (or replace it with the new file and set the matcher, if a test is about to start). No migration beyond 0.10.0's.
- Agents: reconnect, or refresh the tool list, to see the nine new tools.

## [0.10.0] 2026-11-12: Optimize (Heatmaps and A/B tests), every page polished

### Added

- **Optimize** (a new menu group between Content and Page map), with a summary card for each of its two pages.
- **Heatmaps** (Optimize > Heatmaps). Where people click on each page, and how far down they scroll, on Desktop, Tablet and Mobile.
  - The tracker records each click's element as a short CSS path (ids, data attributes, tag and position; never text or form values), the click's place inside that element, and its place on the page, plus the deepest share of the page seen per pageview. A click in a form field records only the field. At most 50 clicks a pageview. `data-heat-sample` on the tracker tag records a share of sessions; `data-heat="off"` turns it off.
  - The page shows the live page in a same-origin frame at the device's width and draws the heat over it at each element. A click whose element is gone is drawn at its page position, and the page says how many. Fold lines at 25, 50, 75 and 100% say what share of visits reached them. A side list ranks the most-clicked elements.
  - A site whose pages refuse to be framed is told so in plain words, with the fix.
  - New tables `a_heat_clicks` and `a_heat_scroll`, kept 90 days (`ANALYTICS_HEAT_DAYS`, 1 to 365) and purged by the new daily `heat-retention` job. New route `GET /admin/api/heatmaps`.
- **A/B tests** (Optimize > A/B tests). Split visitors to one page between it and one or two variant pages, at the edge, with no flicker, and see which brings more leads.
  - `core/edge/ab-middleware.ts`, a Vercel Routing Middleware for any framework, assigns each visitor a variant with a 90 day cookie and rewrites to the variant's page at the control's address. Crawlers and the dashboard's own frame always get the control, and on any error or timeout reading the tests it serves the control and sets no cookie.
  - The tracker adds each visitor's assignments to pageview and lead events (new column `a_events.ab`).
  - Results per page: visitors, counted leads, conversion rate, the chance each page is best, the lift against the control with a 90% range, and a daily chart. A Bayesian model on leads per visitor says Keep running, with what is missing, until one page is at least 95% likely to be best, each has 100 visitors and the test has run 7 days. Never a p-value.
  - Create, edit while draft, Start, Stop, Declare winner and Delete draft, with confirms. At most 5 running tests, and one per page.
  - New table `a_ab_tests`. New routes `GET, POST, PUT, DELETE /admin/api/ab` (signed in) and the public, cached `GET /admin/api/ab/active` (running tests' paths and splits only, no names or results).

### Changed

- **Every page polished** (impeccable and Stageshow pass, UI only; no server, database, tracker or route changes).
  - Summary: Leads by day splits by kind (Form submits, Phone clicks, Email clicks) with a legend, as on Leads, and falls back to one series when per-kind data is missing.
  - Traffic: the Funnels status pill sits beside the rate, worded as on the Summary target card; the Sources Channel table is sorted by visitors, as its header says; Audience "More" reads "Show browsers".
  - Content: the Visibility score card leads with today's score and its change; the Search Console Pages table hides its Change column when no row has an earlier position; tables use tabular numbers; "War room" is retitled "Competitor comparison"; Calendar status is a dot instead of a colored side border.
  - AI search, Page map, Settings and the sign-in card: chart end labels apart, clamped long paths with the full text on hover, field styles instead of browser defaults, 44px sign-in controls, and hover and focus states throughout.
  - Shared shell: palette selection, caret and scrollbars; a real disabled state on buttons; text cut short by an ellipsis or line clamp shows its full text on hover and focus; the page error card leads with the fact.
- The Heatmaps page picker has its own padding and chevron instead of the browser's.

### Fixed

- **KPI sparklines show again on every tile.** Since 0.5.0 every tile was its own size container narrower than 720px, so a phone rule hid every sparkline at every width. In a tile narrower than 260px the sparkline now drops under the change.
- The half funnel (Summary target card, Traffic pinned funnel) no longer overlaps its first two step names and counts at 1440 and 390.
- A missing content brief shows the error card instead of "undefined".

**Action needed:**

- Run the migration (`INSTALL.md` step 3) for Preview and Production, once. It adds `a_heat_clicks`, `a_heat_scroll`, `a_ab_tests` and the column `a_events.ab`, and is safe to run twice. Until it runs, the tracker and collect work as before and both Optimize pages say they need a database update.
- Copy `analytics/edge/ab-middleware.ts` to `middleware.ts` at the site root (`INSTALL.md` step 11).
- Allow SAMEORIGIN framing on the site's own pages (not `/admin`) for Heatmaps (`INSTALL.md` step 11).
- Build each A/B variant page with `noindex` and a canonical to the control, out of the sitemap and menus (`INSTALL.md` step 11).
- Optional: tell the client about the privacy line in `INSTALL.md` step 11.

## [0.9.1] 2026-11-11: Page map Search Console dates, Keyword map ring, Connections trimmed

### Changed

- Settings > Connections no longer lists DataForSEO or Notion. DataForSEO runs through Monid, and a site that sets its own `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` or `NOTION_TOKEN` keeps those features as before; `/admin/api/status` still reports both.

### Fixed

- **Page map Search Console dates.** The Page map's search clicks, impressions, positions and top queries now cover the same 28 days as Content > Search Console (ending on Search Console's newest final day), instead of the 28 days ending yesterday, which held only about 25 days of Search Console data. Views and leads keep the 28 days ending yesterday, and the page says which days each covers. Shared through `searchWindow` in `gsc.ts`; the API's `search` gains `from` and `to`.
- The Page map browser checks no longer fail on a site whose `config.js` sets `pageMap.groups`: they load the site's config without it, and a new check proves a site's own groups come after Home in config order.
- **Condensed half ring (Content > Keyword map and AI search > Topic map).** A topic label now shows only when its measured box fits inside its segment, a step smaller before it is hidden and never under 11px, so labels no longer straddle segment edges or run into the hub. The score arc is drawn on its track with the track's radius and width, starting at the track's left end (the track is visible, the cap no longer overhangs the baseline, and the fill is a plain length instead of a `pathLength` share). The card header, the ring and the table share one gap. New browser checks measure all of it at 1440 and 390 in light and dark.

## [0.9.0] 2026-11-11: agent keys, agents write target prompts, Page map

### Added

- **Agent access URL in Settings.** The Agent access row in Settings > Connections shows the site's MCP address (`/admin/api/mcp` on this site) in a read-only field with **Copy URL**. The row says whether agent access is on.
- **Agent keys.** The dashboard now issues its own keys for agent access, so nobody has to read a hosting setting back (hosting providers never show a sensitive value again).
  - On the Agent access row, **Create agent key** asks for a name and **Full** or **Read only**. The new key is shown once, in a sheet with copy buttons for the URL, the Claude Code command with the key filled in, a JSON snippet for other MCP clients, and the key alone. Closing the sheet takes the key off the page; it cannot be shown again.
  - The row lists each key by name, scope, its first characters (`ak_xxxxxxxx…`) and when it was last used, with **Revoke** behind a confirm. A revoked key stops working at once.
  - A key is `ak_` and 40 random characters. Only its SHA-256 hash is stored, in the new table `a_mcp_keys`; the key itself is never stored or logged. `/admin/api/mcp` finds the key by its first characters and compares the hashes in constant time. Wrong keys keep the same 401, the same 429 after 10 from one address, and the same 503 when there is no way in at all.
  - **Read only** keys list only the read only tools, and calling any other tool answers "This key is read only." They cannot change anything or spend money.
  - `ANALYTICS_MCP_KEY` keeps working, with full access, and is now optional once a dashboard key exists. With only it set, the row says agents connect with that key and that a key can be created here.
  - `a_mcp_calls` gains `key_id`, the agent key behind each call (empty for `ANALYTICS_MCP_KEY`), beside the tool. Arguments and keys are never logged.
  - New route `GET, POST, DELETE /admin/api/agent-keys` (signed in; writes only from the dashboard's own page). Everyone who can sign in may create and revoke keys, the same rule as the company settings. Before the migration it answers 503 and the row says the database needs an update.
- **Agents can write target prompts.** Four new agent tools (43 in all) work the AI search, Target prompts page through the page's own code, so the checks, the limit of 50 prompts, the duplicate rule (the same words, ignoring case and spacing), the engine names, topics and pausing are the same as on the page:
  - `add_target_prompts` adds a batch of `{ text, topic?, engines? }` and answers what was added and what was skipped, with why: duplicate, limit or invalid. Adding never runs a check and spends nothing.
  - `update_target_prompt` changes one prompt's question, topic or engines, or pauses and resumes it.
  - `delete_target_prompt` deletes one, as Delete prompt does: it stops being checked and leaves the page, and its checks still count toward the month's spend. It is marked destructive.
  - `set_prompt_settings` changes the schedule (weekly, daily or off), Your site's domain, the brand names and the country, as What the checks look for does.
  - None is read only, so a Read only key cannot see or call them. Where the page records the person's email, these record the agent key's name, or "master key". The call log keeps only the tool and the key, never the arguments.

- **Page map** (a new menu item between Content and Settings, `#/page-map`). One card for every live page of the site on a canvas, built from data the dashboard already has, with no paid call. The pages are the union of the sitemap (read on Your site's own domain through the guarded fetch, at most 500 page URLs), the pages in Search Console data, the paths the tracker recorded in production and the latest site health crawl, one card per path. Each card shows the path, the page title when the crawl or the tracker knows it, views, leads and search clicks for the 28 days ending yesterday, its open site health issues (or OK once crawled), and a Not in sitemap mark for a live page the sitemap leaves out. A card opens a sheet with impressions, average position, the top Search Console queries, the open issues with a link to Site health, the target prompts whose latest answer cites it, and a link to the live page.
  - Cards sit in groups (Home, Pages, one group per first path segment, Redirects) and can be dragged anywhere; the places and the zoom are kept in the browser. Drag empty space to pan, scroll to move, Cmd or Ctrl and scroll to zoom, 100%, Fit and Reset layout. Search filters on path, title, decision and note. Arrow keys move a focused card.
  - `pageMap: { groups: [{ label, match: ['/prefix', ...] }] }` in `config.js` sets a site's own groups (`INSTALL.md` step 5).
  - A sitemap that cannot be read is said plainly, never shown as no pages; the other lists still show.
- **URL map overlay.** Import URL map takes the CSV a migration writes (`old_url` required; `new_url`, `decision`, `reason`, `notes`, `status_code`, `live_status`, `redirect_target`, `has_clicks`, `has_backlinks`) and lays it on the Page map: each row's decision and note on its card, old URLs that are retired or redirected in a Redirects group, and "was /old-path, 301" on the page they now reach. Rows whose old URL is not live still show, marked Not live. Up to 5,000 rows and 1 MB. Importing again replaces it; Remove URL map deletes it.
- New route `GET, POST, DELETE /admin/api/page-map` through the catch-all (`POST ?action=import`). New tables `a_page_map` (the URL map) and `a_crawl_pages` (the pages of the latest site health crawl, with the status and title it saw, written by the health job from now on).

### Changed

- The ring maps (Topic map and Keyword map) and the Page map share one pan and zoom (`Proto.maps.panZoom` in `proto-map.js`). The ring maps behave as before.
- A site page can no longer use the id `page-map`; an entry that does is left out of the menu with a console warning, as for any core id.

### Fixed

- **The site's name for agents.** `get_client` answered `name: null` on every install, because the route files pass plain `process.env` with no `site`. The name now falls back to the first brand name on Settings, Company, and is null only when neither is set. The AI audit uses the same rule (it already fell back the same way). Brand detection in AI answers and the branded keyword filter already read every brand name, so they are unchanged.

**Action needed:**

- Run the migration (`INSTALL.md` step 3) for Preview and Production, once. It adds the tables `a_mcp_keys`, `a_page_map` and `a_crawl_pages` and the column `a_mcp_calls.key_id`, and is safe to run twice. Until it runs, `ANALYTICS_MCP_KEY` works as before, the Agent access row says agent keys need a database update, and the Page map says it needs a database update.
- A site with its own Page map site page (an entry with the id `page-map` in `pages` in `analytics/admin/config.js`) removes it once on this release: the entry, its script, and its own route file at `/admin/api/page-map` (for example `src/pages/admin/api/page-map.ts`), which would otherwise answer instead of the catch-all. Any build step that only fed that page can go too. Then import the site's URL map CSV on the Page map, if it has one.
- The cards' crawl status and titles fill in after the next site health crawl (weekly, or Run now on Content > Site health).

## [0.8.0] 2026-11-11: Search Dashboard rollup, Monid first, AI search and Content tabs

The Search Dashboard's per-client features move into the package: a new **Content** tab, a larger **AI search** tab, and agent access. Every outside service runs on the client's own account and key. Each feature is off, with a locked card that names its setting, until its key is set.

### Added

- **Stay signed in.** A browser now stays signed in for 30 days after its last visit to the dashboard, instead of 12 hours from sign-in. Each visit renews it, at most once a day. The optional `ANALYTICS_SESSION_DAYS` setting (1 to 90) changes the length. Settings > People has **Sign out of every browser**, which ends every session of the person signed in (`POST /admin/api/logout?all=1`). The cookie keeps `HttpOnly`, `Secure`, `SameSite=Lax` and `Path=/admin`, and removing someone from the allowlist still ends their sessions at once. `/admin/api/me` returns `sessionDays`.
- **Target prompts** (AI search > Target prompts). The questions a site wants AI answers to cite it for, put to ChatGPT, Gemini and Google AI Mode (Copilot and Google AI Overviews optional, per prompt) through Monid, on the client's own `MONID_API_KEY`. Off until the key is set; prompts can be written before.
  - For each prompt and engine: Cited (the site's domain or a subdomain is among the answer's sources, with its place), Named (a brand name appears in the text), Not found, or No answer (a timeout or a provider error, including a 503 inside a completed run). No answer is left out of both shares, and the two shares are never averaged.
  - The page: Cited and Named shares with the change since the previous check, prompts checked, this month's spend against the cap, a table of prompts with a trend and who is cited instead, the sites cited most across all prompts, and what the checks look for (domain, brand names, country, weekly, daily or off). Each prompt opens a sheet with every engine's answer excerpt and sources, Run now, Edit, Pause and Delete.
  - Checks run from the daily cron (`/admin/api/cron`), a batch of 12 at a time, weekly by default. Google surfaces get 3 tries and the others 2. Spending stops at `ANALYTICS_MONID_MONTHLY_CAP` (default $5) for the rest of the month.
  - From the Search Dashboard: the tracked competitors each answer names or cites, prompts where the engines disagree, prompt ideas from Search Console questions and keyword targets (no AI call), and the tone of each answer. Tone is read through Monid (Gemini) by default, or on the client's own `OPENAI_API_KEY` or `GEMINI_API_KEY` when one is set, which then wins. It is read right after a check (Run now, or the cron sweep) and kept with the answer, so opening a prompt never waits for it; until then it shows Not checked.
  - **Suggest prompts**, next to Add a prompt. It reads the site's home page and up to two pages the home page links to (the ones that look like services, products, locations or about), then asks one AI engine through Monid for about 15 questions a buyer would ask. Before anything runs it shows the estimated cost at Monid's listed prices (about $0.008 with Monid's Firecrawl, at most about $0.013 if the engine needs a second try) and what is left of the month's Monid limit, and it counts against `ANALYTICS_MONID_MONTHLY_CAP`. The questions come back as a checklist with nothing ticked, without the ones already tracked; only the ticked ones are added, up to the 50 prompt limit, and nothing is checked until the next sweep or Run now. No Monid key, the limit, Your site not set, and a home page that cannot be read are each said plainly. It reuses the AI audit's prompt suggester. New `POST /admin/api/prompts?action=suggest`; `GET /admin/api/prompts` returns `suggest: { cost, most, left, cap, error }`.
  - On a Preview with no site domain set, What the checks look for says the checks look for this address, which no AI answer cites, and offers Set your domain. The empty table's example question no longer names one industry, and points to Suggest prompts.
  - Settings > Connections gains a **Monid** row with this month's spend, the cap and the wallet balance.
  - New route `GET, POST, PUT, DELETE /admin/api/prompts`. `/admin/api/status` returns `monid: { ok, configured, balance, spentMonth, cap, detail }`.
- **Content summary** (Content). The visibility score with its history chart and its three parts, open suggestions with the top three, what was published and what it did, and one card per area that opens its page. An area whose key is not set is a locked card naming the setting.
- **Visibility score.** One 0 to 100 number a day: search 50% (how high the site ranks on the queries with impressions, the 28 days to the newest Search Console day), AI answers 35% (the cited share of the latest answers to target prompts), engagement 15% (the site's own engaged-visit rate). A part with no data is left out and the others share its weight, so it never reads as 0. It compares only with the same site's own past.
- **Search Console** (Content > Search Console). Connect Search Console on the client's own Google OAuth app; the refresh token is stored encrypted with `ANALYTICS_SECRET`. A daily sync backfills 16 months in batches and re-pulls the last 7 days, which Google revises. Clicks, impressions, CTR and position against the period before, clicks by day, devices, the top queries and pages, and the queries that moved most. **Sync now** runs one batch on demand; a second click while one runs does nothing and says so. Disconnect forgets the grant.
  - **Settings > Connections** can connect it too: the Search Console row has Connect Search Console (Google sends the person back to Settings), and once connected the property, who connected it, the last sync, Sync now, Connect again and Disconnect. The Content page keeps its own buttons. `/admin/api/status` returns these on the `google` module row (`connected`, `property`, `account`, `lastSyncAt`, `fix`, `reconnect`, `properties`, `siteFromHost`).
  - **The Search Console API turned off** in the Google Cloud project (Google's 403 with `accessNotConfigured` or `SERVICE_DISABLED`) is now stored as the error instead of reading as no data, from Google's structured error, so the link keeps its `?project=` part. Content > Search Console, the Settings row and `/admin/api/status` say to turn on the API in that project, link to Google's console, and say to wait a few minutes and select Sync now. Connect again leads only for a token or permission problem, and stays as a second action whenever there is an error. The error is said once, and while there is one the page no longer says the first sync is coming or that a new site takes weeks.
  - **No property for Your site.** When the Google user can see properties but none is Your site (on a Preview, Your site is often still the preview address), the page and the Settings row offer them: one property is one click, which also sets Your site to its domain while Your site is still this address; several open a picker. The grant is kept, so no new Connect is needed (`POST /admin/api/content/search?action=property`). A property is now found for `www.` and bare domains alike, and `http://` properties count.
  - A sync with no property picked lists the properties again, and a sync that pulls clears the stored error, so turning the API on or changing Your site and then Sync now is enough.
- **Suggestions and Calendar** (Content > Suggestions, Content > Calendar). Cards raised by the detectors (a ranking drop, a high-impression query with a low click rate, a lost AI citation, an engine that keeps failing), by site health and by keyword targets, plus any a person adds. Suggested, in progress, published, dismissed, with a priority and a target date that puts it on the calendar. The menu shows the open count.
  - **Briefs:** each suggestion builds a brief in seven sections from stored data, with no AI call: Copy brief, Download `brief-<slug>.md`, or **Push to Notion** as a draft page in the team's database. A page set to published in Notion moves its card to published.
  - **Impact:** 31 days after a suggestion is published, its page is compared in Search Console, the 28 days before publishing against the 28 days from the day it was published: improved, no change, declined or inconclusive. A result of no change is shown as a real result.
- **Keywords and Competitors** (Content > Keywords, Content > Competitors). Keyword targets to write or to improve, from Search Console plus DataForSEO volume and difficulty, grouped into topics, refreshed on purpose since each refresh costs money; keyword research for one phrase. Competitors: each one's share of AI citations (free, from target prompt answers), their ranked keywords, and domain authority and backlinks for the site and each competitor. Every paid button says its cost first. Through Monid (the default) the pages show the month's Monid spend against `ANALYTICS_MONID_MONTHLY_CAP` and each confirm estimates dollars at Monid's listed prices; on the client's own DataForSEO login they count calls against `ANALYTICS_DATAFORSEO_MONTHLY_CALLS` (default 200) as before. The two paid routes answer with `cost`, and the GETs with `refreshCost`, `researchCost` and `authorityCost` (null on the direct route).
- **Site health** (Content > Site health). A weekly Firecrawl crawl (through Monid by default) with checks for broken pages, noindex pages that earn impressions, missing, long or duplicate titles, missing meta descriptions and missing alt text, each weighted by the page's Search Console impressions, plus PageSpeed for the pages that earn the most. Findings are reconciled, so a fixed one is marked fixed. Run now.
- **AI audit** (AI search > AI audit). How ready a site is for AI answers, for the site itself, a competitor or any other public domain: page pillars, site signals, PageSpeed and AI visibility through Monid, graded and kept behind sign-in, with Copy and download `.md`. It runs in steps, so a long crawl survives the time limit.
- The **AI search summary** gains the AI part of the visibility score and an AI audit card, beside the Cited in AI answers tile.
- **Site content index.** With an embeddings key, the site's own pages are indexed weekly, so briefs can name the pages that already cover a topic and which to link.
- **Monid first, fewest keys.** `MONID_API_KEY` is now the default route for every paid feature, so a site runs everything on it plus the Google OAuth pair (`INSTALL.md` step 7, "Smallest key set"). Without their own keys, DataForSEO (keyword volume and research, competitor keywords, authority), Firecrawl (Site health and AI audit crawls), embeddings (the content index, on Octen's `octen-embedding-4b` at 1536 dimensions) and the tone of answers (Gemini) run through Monid, and a PageSpeed call that Google limits (429) is measured through Monid's Lighthouse instead. `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD`, `FIRECRAWL_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY` stay as optional overrides: when set, they win, and work exactly as before. Everything through Monid shares `ANALYTICS_MONID_MONTHLY_CAP` (default $5, unchanged), is checked before it starts and is recorded at Monid's reported cost; the DataForSEO call cap applies to the direct login only. Settings > Connections says "Uses Monid." on a module Monid runs and names its own keys as optional. A site that moves embeddings between a direct key and Monid re-embeds its pages, since each model's vectors are kept apart.
- **Agent access:** a per-site MCP endpoint for Claude Code with the Search Dashboard's per-client tools. `POST /admin/api/mcp` with `Authorization: Bearer <ANALYTICS_MCP_KEY>`; unset, it answers 503. 39 tools; free ones say so, and paid ones name their cost and refuse past the cap in the page's own words. The call log keeps the tool, the time and whether it worked, never the arguments.
- **One scheduled entry point.** `GET /admin/api/cron` runs every job that is due, each under its own lease, so a second cron call or a Run now click while a job runs does nothing and says so. A job with work left calls the route again, up to 12 times a day. A failed outside call is recorded as a failed run with the provider's message, never as "nothing found".
- **One catch-all route.** `/admin/api/*` for every path in `server/router.ts`: the cron, the Content pages, the AI audit, Search Console's connect and callback, and the agent endpoint. Later routes need no new file.
- Settings > Connections gains a row for each optional module: Google Search Console, DataForSEO, Firecrawl, PageSpeed Insights, Notion, Embeddings and Agent access, each with its last failure when a key is set but wrong.
- **Your site before any paid crawl.** Site health's crawl, an AI audit of Your site, and Suggest prompts refuse before spending when Your site is still the address the dashboard was opened on (no domain saved and none in the site's config) or is a preview address, and say where to set it. An audit of a preview address is refused the same way.
- Optional settings: `MONID_API_KEY` turns on every paid feature, with `ANALYTICS_MONID_MONTHLY_CAP`; `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` for Search Console; `NOTION_TOKEN` and `ANALYTICS_MCP_KEY`. Optional overrides that run a feature on the client's own provider account instead of Monid: `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` (with `ANALYTICS_DATAFORSEO_MONTHLY_CALLS`), `FIRECRAWL_API_KEY`, `PAGESPEED_API_KEY`, and `OPENAI_API_KEY` or `GEMINI_API_KEY` (`INSTALL.md` step 7).

- **AI search summary.** One page that rolls up Referrals, Target prompts and the AI audit, with the weekly series and a score ring per topic. Topic and prompt scores count cited as 1, named as 0.5 and not found as 0, leave out no answer, and take the mean of every prompt and engine pair, times 100.
- **Target prompts, rebuilt.** A schedule (weekly by default, daily, or off), **Run all now** with its cost on the button, Run now per prompt, and engine health read from the latest runs. Results group by topic in a sticky table. Run all works through the prompts in batches until every one is checked.
- **Topic map.** A radial map of the prompts by topic: a half ring with the score arc, on a canvas with pan, zoom, pinch, Fit and Reset, and labels laid out so none overlap. **Content > Keyword map** uses the same renderer for Search Console queries, joined to the tracker's visits by landing page and referrer, weighted by position band (1, 0.6, 0.25, 0.05, 0) and with a rule that drops bot noise.
- **How to win.** For each prompt, what the cited sites have that this site lacks. The first read is free, from the stored answers. A side by side compare through Monid runs only on request, at about $0.002 each, inside the monthly limit. New alerts for won and lost citations; the agent's `list_alerts` tool leaves them out.
- **AI audit at the group level.** The audit opens from AI search itself, with Refresh, its cost estimate first, and a sheet per finding.
- **Drop-off graphs** on Traffic for the target card and the leads funnel.
- **Settings group** behind a gear icon: Company, Search Console (the property shown in plain words), AI platforms and Connections.
- **Copy prompt for Claude.** Keywords (Improve) and Site health findings open a sheet with a ready prompt to paste into Claude.
- **Mark as intended** on a Site health finding keeps it out of the counts (stored as `a_site_issues.detail.ignored`).
- Search Console changes read green when up and red when down.

### Changed

- **Perplexity is retired.** Monid's Perplexity source answers `400 MODEL_UNAVAILABLE`, so **Gemini** (cloro `/gemini/ask`, same price) takes its place in the default engines, Suggest prompts and the AI audit. A saved prompt that lists Perplexity is read as Gemini, including when the cron decides what is due.
- **Keyword data costs less.** Volume and difficulty now come from DataForSEO Labs keyword overview, $0.012 a call plus $0.00012 a keyword through Monid, instead of $0.09 a call for Google Ads volume. Rows fetched before the switch are read again once, to fill in difficulty.
- Google AI Mode and tone now call Monid's litescrape endpoints as GET with `q` and `gl`, and read AI Mode's text from its text blocks. Before, those runs came back empty.
- Prompt suggestions are written as natural questions, and near duplicates are dropped.
- Lighthouse through Monid reads the full report from Monid's download link (capped at 12 MB).
- City names in a prompt are picked up, so answers are checked against the right place.
- Settings > AI platforms has one switch per engine, with its health and price, and lists only engines Monid can measure today.

### Fixed

- Site health follows redirects to the page that is served, strips query strings and fragments, respects canonicals, reads noindex only from the meta tag, flags only a missing `alt` (an empty one is a choice), and shows readable URLs.
- Competitors refreshes authority even with no competitor set, and lists the brands named in AI answers.
- Closing a sheet that was opened from inside another sheet now puts keyboard focus back on the control that opened it, inside the sheet still open. Before, focus could land on the first sheet's own opener, under that sheet, where it could not be used.

**Action needed:**

- Run the migration (`INSTALL.md` step 3) for Preview and Production. It also lets the prompt schedule be off (it replaces the `a_prompt_settings` cadence check; safe to run twice). Until a site runs it, choosing Off answers 400 and says so. It adds the tables for target prompts, Search Console, suggestions, keywords, competitors, site health, the AI audit, the score, the content index, agent access and Notion, and three columns (`a_prompt_runs.tone`, `a_google.synced_from` and `synced_to`). It is safe to run again. Until it runs, each new page says so; every other page works.
- Add the catch-all route file `src/pages/admin/api/[...path].ts` exporting `GET`, `POST`, `PUT` and `DELETE` (`INSTALL.md` step 4). It also serves `/admin/api/prompts`, so that path needs no file of its own. Let it run up to 300 seconds.
- Optional tidy: if the build copies all of `analytics/admin/` to `public/admin/`, narrow it to `index.html`, `config.js` and `files/`, so tests and check scripts are not published (`INSTALL.md` step 4). Nothing in those files is secret.
- Move the cron in `vercel.json` from `/admin/api/prompts` to `/admin/api/cron` (`INSTALL.md` step 4). The prompts route no longer runs the sweep. A site without the cron adds it.
- Optional, to turn features on: the Owner creates the client's own accounts and adds their keys for Production and Preview (`INSTALL.md` step 7). Monid first: `MONID_API_KEY` (and optionally `ANALYTICS_MONID_MONTHLY_CAP`) turns on target prompts, keyword data, competitors, site health, the AI audit, the content index and tone. Then `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`, from a Google OAuth app set to "In production" with the redirect URI `https://<domain>/admin/api/google/callback`, with the Google Search Console API turned on in that app's Cloud project; then Connect Search Console on Settings, Connections or on Content, Search Console. `NOTION_TOKEN`, with the integration added to the team's database in Notion, and `ANALYTICS_MCP_KEY` as wanted. Only to use the client's own provider accounts instead of Monid: `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` (the Backlinks API is a separate DataForSEO subscription) and optionally `ANALYTICS_DATAFORSEO_MONTHLY_CALLS`; `FIRECRAWL_API_KEY`; `PAGESPEED_API_KEY`; `OPENAI_API_KEY` or `GEMINI_API_KEY`. Any of them needs `CRON_SECRET` too.
- On a Preview, set Your site (AI search, Target prompts, What the checks look for) to the domain you track before the first crawl, audit or Search Console Connect: until it is set, those use the preview address, and paid crawls now refuse to run.

## [0.7.1] 2026-10-30: check and layout fixes

### Fixed

- All leads could scroll sideways (seen at 721px) when the Removed from leads table was wider than its card. The table's hidden "Restore" column label sat outside the table's own scroll box. Every table now keeps such labels inside it.
- The links in the "not counted as leads" note on Leads (Phone clicks, email clicks) showed in the browser's default blue. Links in notes now use the dashboard's accent ink, like the period link.
- `admin/check.mjs` timed out in the site pages section when `config.js` set a `logoUrl`. The check mocked the site page scripts only after the page loaded, and a logo delays the load event, so the dashboard could ask for a script before the mock was in place. The mocks are now in place first. The dashboard itself is unaffected.

No action needed beyond the usual package update.

## [0.7.0] 2026-10-28: site pages, lead kinds, remove a lead

### Added

- **Site pages.** A site can add its own pages to the dashboard menu, between AI search and Settings, with `pages` in `config.js`: `{ id, label, icon, script, layout }`. The dashboard loads the site's script once, on the first visit to `#/<id>`, and the script calls `Proto.sitePage(id, { mount(el, ctx) })`. `ctx` carries the person signed in, the API base, the theme, the hash query, an `AbortSignal` that is aborted on the way out, `navigate` and `signedOut`. `mount` may return an unmount function. `layout: 'full'` fills everything below the header with no page scroll and no crossfade, for a canvas. A script that fails to load, or a `mount` that throws, shows the error card with Retry. The contract is in `core/admin/README.md`, "Site pages".
- Two icons for site pages: `map` and `page`.
- **Which lead kinds count.** The optional `ANALYTICS_LEAD_KINDS` setting (`form`, `call`, `email`, comma separated; default all three) decides what is a lead. Set to `form`, only form submits count: the Leads number, Highlights, Leads by day, sources, pages, devices, the lead log, the Summary figures, AI search leads and the "Became a lead (any kind)" funnel step. Phone and email taps are still recorded and shown on Calls and Emails as clicks, with a line saying they are not counted as leads. It applies to every period, past rows included. `/admin/api/data` returns `leads.kinds`.
- **Remove a lead.** Each row of All leads has a Remove button: a confirm step with an optional note, then the lead is left out of every lead figure, for everyone. Nothing is deleted. A **Removed from leads** card lists who removed each one and when, with Restore. Everyone who can sign in can remove and restore, as with funnels. New route `PUT /admin/api/leads?id=` (`{ removed, note? }`); `/admin/api/data` returns `leads.log[].id` and `leads.removed`.

### Fixed

- With both Preview data and Internal included showing, the title line now wraps on phones. In 0.6.0 the second chip ran off the screen at 320 to 390px and the page scrolled sideways.
- After Tag this device or Stop tagging this device, keyboard focus stays on the button. In 0.6.0 it was sometimes lost while the page redrew.
- A `mailto:` link with no address, such as a "send this page to a colleague" share button (`mailto:?subject=...`), was counted as an email lead. The tracker no longer records it, and every read leaves out rows stored before this release, so past counts drop too.

**Action needed:**

- Update `/a.js` with the package (the usual copy step) so the tracker fix ships.
- Run the migration (`INSTALL.md` step 3) for Preview and Production. It adds the `a_lead_removals` table and is safe to run again. Until it runs, the dashboard pages cannot load; tracking is not affected.
- Add the route file `src/pages/admin/api/leads.ts` exporting `PUT` (`INSTALL.md` step 4).
- Optional: the Owner adds `ANALYTICS_LEAD_KINDS` for Production and Preview, for example `form`.

## [0.6.0] 2026-10-27: internal traffic

### Added

- **Internal traffic.** The team's and the client's own visits are tagged and left out of every figure, lead count and funnel by default. Nothing is deleted: Settings > Connections has a **Show internal traffic in figures** switch (kept per browser), and the header shows an "Internal included" chip while it is on.
  - **Device tag:** signing in to `/admin` tags that browser. Anyone can tag a device by opening any page with `?internal=1`, and undo it with `?internal=0`. A tagged device also tags its own earlier visits on that deploy.
  - **Addresses:** the optional `ANALYTICS_INTERNAL_IPS` setting takes single addresses and CIDR ranges, IPv4 and IPv6. Matches are tagged as they arrive and never reach back. Entries that cannot be read are ignored and shown as "Check this".
  - Settings > Connections has an **Internal traffic** row: the number of address rules, internal visitors in the last 28 days, this device's tag, and the link for staff who never sign in.
  - `/admin/api/data` takes `?internal=1` and returns `meta.internal: { included, visitors, leads }`. `/admin/api/status` returns `internal: { ok, rules, invalid, visitors28, detail }`.

**Action needed:**

- Run the migration (`INSTALL.md` step 3) for Preview and Production. It adds two columns to `a_events` (`is_internal`, `internal_reason`) and is safe to run again. Until it runs, tracking still stores every event (without the tag), but the dashboard pages cannot load.
- Optional: the Owner adds `ANALYTICS_INTERNAL_IPS` for Production and Preview.
- Privacy policy: the tracker can now store one more item in the browser's localStorage, `_4sa_i`, holding `1` (internal) or `0` (not internal). It is set only when someone signs in to the dashboard or opens a link with `?internal=1` or `?internal=0`. Visitor addresses are still never stored; a match only sets a yes/no tag and the reason (`device` or `ip`) on the event.

## [0.5.1] 2026-10-27: never print DATABASE_URL

### Security

- `migrate.mjs` could print the full `DATABASE_URL`, password included. When the value was not a valid URL (for example with a stray `=` in front), the Neon driver's error quoted it and the script printed that error. The script now accepts only a `postgres://` or `postgresql://` value, strips a stray `DATABASE_URL=`, `=` or quotes first, and redacts any connection string and its password from everything it prints. The server handlers apply the same check, and redact the same way before writing an unexpected error to the server log.

### Fixed

- A `DATABASE_URL` that `vercel env pull` wrote as `[SENSITIVE]` now counts as not set, and the migration says what to do (the Owner runs it, INSTALL.md step 3). INSTALL.md step 3 no longer says the pulled value is always empty.

**Action needed:** if a migration on your site printed a connection string, rotate that database password. Nothing else.

## [0.5.0] 2026-10-27: install fixes, Today, Time zone row, layout fixes

Fixes the install gaps found on the first live install (issue #3).

### Added

- A **Today** period beside 7D, 28D and 90D: today so far, against all of yesterday. Custom still ends yesterday, so its days are complete.
- Settings > Connections has a **Time zone** row. It says "Check this" when `ANALYTICS_TIMEZONE` is missing or is not a real IANA zone, and `/admin/api/status` returns `timezone: { ok, zone, detail }`.
- A Preview deploy shows its own events. `/admin/api/me` now returns `env` (`production`, `preview` or `development`), and the dashboard asks data and status for it. On a Preview or a local run, the chip beside the title says "Preview data" or "Local data" instead of Live.

### Fixed

- Layout fixes from two responsiveness stress tests (2026-10-26):
  - The pinned funnel lays out by its own width, not the page's. Its rows no longer spill and step names are no longer cut to a few letters in narrow cards, for example Traffic at 981 to 1240px wide. Traffic stacks its chart and pinned funnel up to 1240px.
  - A long site name ends in an ellipsis, so it no longer pushes the Collapse button out of the sidebar.
  - Number KPI values size to their tile and never wrap mid-number. Word and path values (Even, Tie, a page path) and captions still wrap. Chart axis labels use compact numbers (40K) and stay on one line. Target ladder counts get a column wide enough for 6 digits.
  - On phones, the page picker's list stays on screen, and Edit, Delete and table sort headers are at least 24px tall and clear of their neighbors (WCAG 2.5.8).
- The dashboard's files load from absolute `/admin/...` paths. Sites that serve `/admin` without a trailing slash no longer get an unstyled page with no scripts.
- `check.mjs` reads the brand (name, logo, accent, monogram) from the folder's own `config.js`, so it passes on a branded install. It now also serves the dashboard at `/admin` with no trailing slash, and checks that every stylesheet and script loads.
- Settings > Connections says "Uses DATABASE_URL" for a connected setting and "Needs ..." only when it is missing.
- INSTALL.md step 8 checks 5 and 6 now match what the Preview shows (the Preview data chip, and Today for today's lead).
- INSTALL.md also covers: checking trailing slashes in step 1; the Owner running the migration when Vercel marks `DATABASE_URL` as Sensitive; keeping `ANALYTICS_TIMEZONE` and `config.js` on the same zone; confirming the Preview's commit before checking; and Today on launch day.
- The package and its tests no longer name the agency.

No action needed for installed sites beyond the usual package update. A site that injects `<base href="/admin/">` into the copied `index.html` to work around the old relative paths can keep it, since it is harmless, or remove it.

## [0.4.0] 2026-10-23: sitemap page picker, funnel editing for everyone

### Added

- Page picker in the funnel editor. A "Viewed a page" step is now a searchable list of the site's own pages, read from its sitemap, so a funnel can follow the real page by page journey. Each section with more than one page (for example `/blog/`) is also offered as "Any page in /blog/", which sets Starts with. A path the sitemap does not list can still be typed. Keyboard: Up and Down move, Enter picks, Escape closes the list without closing the editor.
- `Proto.sitePages()` in `admin-data.js`, and an optional `sitemap` field in `config.js`. By default the sitemap is found through `robots.txt`, then `/sitemap.xml` and `/sitemap-index.xml`.

### Changed

- Everyone who can sign in can now create, edit and delete funnels: the client has the same access as the 4th Street team. `canEditFunnels` in `core/server/permissions.ts` returns true for every signed-in address, and `/admin/api/me` reports it. In 0.3.0 only `@4thstreetagency.com` addresses could.

No action needed for installed sites beyond the usual package update. A site with no sitemap keeps the typed path field.

## [0.3.0] 2026-10-23: funnel editor and navigation polish

### Added

- Funnel editor on Traffic, Funnels: "New funnel" in the Funnels card (also when there are no visits yet), and Edit and Delete under each saved funnel. A funnel has a name, an overall target and 2 to 6 ordered steps, each a page path (is, or starts with) or a lead event, with optional step targets that replace the suggested ones.
- `POST`, `PUT` and `DELETE /admin/api/funnels` (`core/server/funnels.ts`). Signed in, same origin, JSON only, strict validation, parameterized SQL.
- Only the 4th Street team (an `@4thstreetagency.com` address) can change funnels; everyone else sees them read only. The rule is `canEditFunnels` in `core/server/permissions.ts`. `/admin/api/me` now returns `canEditFunnels`.
- `/admin/api/data` returns each funnel's saved definition as `traffic.funnels[].stepDefs`.
- Saved funnels are listed on Traffic, Funnels even before the first visit.

### Changed

- Switching pages crossfades: the outgoing header and page fade out over the incoming one. Off with reduced motion.
- The period control (7D, 28D, 90D, Custom) shows only on the group summaries: Summary, Leads, Traffic and AI search. Sub pages use the period picked there, name it in the line under the title and link back to change it.
- The Live chip sits centered on the page title on every page, and its dot pulses. No pulse with reduced motion.

### Fixed

- The crumb above a sub page title named the page itself ("Funnels" above "Funnels"). It now names the group ("Traffic").

**Action needed (installed sites):** mount the new route. Add `src/pages/admin/api/funnels.ts` exporting `POST`, `PUT` and `DELETE`, each calling `funnels(request, process.env)` from `analytics/server/funnels.ts` (the code is in `analytics/server/README.md`, "Mounting in Astro"). Without it the editor's Save answers "not found". No new settings and no database change.

## [0.2.0] 2026-10-21: the first live dashboard (MVP)


First version that runs on a client site.

- First-party tracking script (`/a.js`): page views, sessions, sources and UTMs, engaged time, and leads from phone clicks, email clicks and confirmed form submits. No cookies, no third parties.
- Collect endpoint with bot filtering, a per-IP rate limit and test events that never count.
- Postgres storage in the client's own Neon database.
- Magic-link sign-in with an allowlist, single-use 15-minute links and 12-hour sessions.
- Dashboard at `/admin`: Summary, Leads, Traffic (Sources, Pages, Audience, Funnels), AI search (AI referrals) and Settings (People, Connections).

**Action needed (new install):** every step in `INSTALL.md`. The Owner installs Neon, sets `ANALYTICS_SECRET`, `ANALYTICS_ALLOWLIST`, `ANALYTICS_TIMEZONE`, `RESEND_API_KEY` and `ADMIN_EMAIL_FROM`, and verifies the email domain.


The `src/` scaffold from 0.1.0 (PostHog checks, theme contract, setup CLI) is superseded by `core/` and kept only until the setup CLI is rebuilt on it.

## [0.1.0]

First scaffold release. Installed as a git dependency pinned to a tag.

### Added

- Package scaffold with a core and theme split.
- `src/core`: layout, components, type scale, motion, semantic colors, HogQL, API routes, auth and funnels modules. Only the allowlist matcher (`allowlist.ts`) is implemented and tested. The other modules are placeholders.
- `src/theme`: `Theme` interface, `defineTheme()`, `validateTheme()` and WCAG contrast helpers. `ThemeInput` rejects layout, size and semantic color keys, and `validateTheme` rejects a brand color below 3:1 contrast against either the light or the dark card surface. Includes a sample placeholder theme, `example.theme.ts`.
- `4sa-analytics setup` CLI, with interactive prompts and a `--non-interactive` mode that reads secrets from environment variables.
  - PostHog and Resend connection checks, skippable with `--skip-checks`.
  - Writes env vars to Vercel with `vercel env add <NAME> <target> --project <name> --yes`, value via stdin only.
  - Optional `~/.secrets/<client>.env` file with mode 600 (`--write-secrets-file`, `--client`).
  - `--dry-run` prints planned actions by env var name, with no network calls or writes.
  - `--vercel-project <name>`: required for any run that writes to Vercel. Not needed for `--dry-run`.
  - `--posthog-host <url>`: required. Only `https://us.i.posthog.com` or `https://eu.i.posthog.com` is accepted. The app host is derived from it.
  - `--overwrite`: replaces an existing secrets file. It was named `--force` during scaffolding, and `--force` is not accepted.
  - Env vars `POSTHOG_HOST` and `POSTHOG_APP_HOST`.
- The package exports only the `./core`, `./theme` and `./cli` subpaths. There is no root import.
- `tsconfig` emits declaration files.
- `npm run test:smoke` consumer smoke test. It packs the package, installs it into a temp project, and checks the subpaths.
- Resend check reports SKIP only when the domain check returns 401 with error name `restricted_api_key` (a sending-only key). Invalid, inactive (403 `restricted_api_key`), and suspended keys, and any other non-2xx response, FAIL. `--skip-resend-check` skips the check on purpose.
- `--replace-vercel`: without it the tool never overwrites an existing Vercel variable. It reports the existing name and asks for the flag. With it, those variables are overwritten.
- `--dry-run` needs none of `POSTHOG_PERSONAL_API_KEY`, `RESEND_API_KEY`, or `--vercel-project`.
- The Vercel step no longer echoes stderr or stdout, so secret values cannot leak through command output.
- `prepare` script so `dist/` is built when the package is installed from git.
- `.env.example` with env var names only.
