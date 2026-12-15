# Heatmap update: design

Status: Phase 1 approved by Isaac on 2026-12-15, with names read from the live page. Phase 2 is NOT approved. Core release 0.21.0. It merges two requests from a client site's session: a heatmap spec Isaac asked for, and an addendum of proposals. Written against 0.20.0.

## Why

The heatmap is used to decide what to change on a page. Today it is hard to read and easy to misread, for people and for agents calling `get_heatmap`:

1. Elements are CSS paths. The admin page turns them into "Link 1, in list item 2", which does not say which link.
2. One control is split across rows, because a click on a button's inner span is stored as the span. In one site's data a menu button with 32 clicks showed as 23, 6 and 3.
3. A third-party widget that writes a new id into an attribute on each load shows as a new element each time.
4. The page list counts clicks on all devices, next to a total for one device, and nothing says so.
5. Scroll figures say "visits", but there is one row per pageview.
6. Nothing shows frustration, traffic source, or whether a change helped.

## Goals

- Every row names the element as a visitor would, and one control is one row.
- Every figure comes with its sample size, per device.
- Two date ranges can be compared in one read.
- Later, with approval: rage clicks, dead clicks, impressions, sections and traffic source.

## Non-goals

Session recordings, mouse movement, and any change to lead, visit or A/B figures.

## Anti-goals

- A wrong name shown as certain. A missing figure shown as 0. Either is worse than the CSS path.
- Merging two different elements into one row.

## What the code says (checked 2026-12-15)

These change the requests as written:

- **An id hides the kind of element.** The tracker stops at the first id, so a button with an id is stored as `#hero-cta`, with no tag. The path alone cannot say it is a button. A "no link or button in the path" rule would flag it as non-interactive, which is false. The path is also cut at 6 levels and 200 characters, so a link further up can be missing.
- **A path can match more than one element,** because a cut path has no fixed start. The admin page takes the first match.
- **Heat beacons already carry the UTM values and the referrer host** (the tracker's `send` adds them to every beacon). The collector drops them. So the source split needs a collector and database change, but no change to `tracker.js`, except for the ad click id below.
- **Nothing in the core reads Google's ad click ids (`gclid`, `gbraid`, `wbraid`).** A Google Ads click with auto-tagging and no UTM values arrives with a google referrer and is classed Organic Search, in Traffic and Leads as well as in any heatmap split. With `utm_medium=cpc` it is classed Paid Search.
- **`data-ux` is captured today only when it is the first short `data-` attribute on the element** and no id sits at or below it. That is too fragile to rely on.
- **Variants of a running A/B test share the original page's path,** so their clicks are mixed in one heatmap. The rows hold no variant.
- **The tracker is 4,611 bytes gzipped and its test fails at 4,700.** Anything added to it means raising that limit on purpose.
- `get_heatmap` takes only `days`, so a compare also needs real start and end dates.

## Phase 1: reading only

No change to the tracker, the beacon, the collector or the database. It improves clicks already stored.

| Item | What it does |
|---|---|
| Names | Each row gets `label`, such as "Portfolio (top menu)", and `labelExact`. Exact only when the path matches one element on the page. Several matches, or none, is approximate, and none falls back to today's words. Text comes from the published page or its `aria-label`, cut to 80 characters, escaped on the page and marked as data for agents. |
| One control, one row | Clicks on children count for the nearest `a`, `button`, `summary` or `label`, from the page when the path matches, else from the path. Form fields stay separate. Grouping happens before the top 20 is cut, so shares are right. |
| Generated attributes | A short fixed list of attribute names whose value is ignored, starting with `data-loader-instance-id`. No guessing at what looks generated: `data-id="12"` may be a real, different card. |
| Not interactive | `interactive` is yes, no or unknown. "No" needs the live element, or a path that shows every level. Shown as "clicks on non-interactive elements", never "dead clicks". |
| Sample sizes | Per page: clicks and pageviews with scroll data, for desktop, tablet and mobile. A "small sample" note under 100 pageviews or 50 clicks for the page and device. |
| Compare | `from`, `to`, `compareFrom`, `compareTo`, the names the traffic tools use. Both ranges use one read of the page, so rows line up. Changes are in shares and clicks per 100 pageviews, with both sample sizes. Days older than the retention setting are refused with a plain reason, never shown as 0. |
| Scroll reach | Reach at every 10%, added as `reach`. The 25, 50, 75 and 100 bands stay as they are. |
| Click positions | `get_heatmap` can return grouped positions for the device when asked. Off by default, to keep the answer short. |
| Words | "Pageviews", not "visits", on the page, in the tool and in the docs. |
| Running tests | A note when a test is running on the page, saying the variants' clicks are mixed. |

Existing fields keep their names and meaning, except that `elements` now holds grouped rows. The tool description and the changelog say so.

### Where names come from

1. **The server reads the live page, with a short cache. Recommended.** The core already has a guarded page fetch with time, size and redirect limits (`review-changes.ts`). It works on every site with no work in the site. It costs one page read when the cache is cold, and cannot see elements added by scripts, such as a chat widget. Those stay approximate. The admin page can name them, because it has the page open in a real browser.
2. **Names saved at build time.** Fast to read, but every site has to add a build step, and it cannot see scripted elements either.
3. **The tracker sends the name.** The only one that is right for the moment of the click. It is a tracking change and stores page text with each click.

The core has no HTML parser beyond `review-blocks.ts`, which lists blocks and not a tree. Phase 1 adds a small reader that handles only the path forms the tracker writes. No new package.

## Phase 2: tracking changes

Needs Isaac's yes before it is built, and again before it goes to each site. Each site's own contact hears first.

**2a, collector and database only. `tracker.js` is unchanged.**
- Traffic source: store the channel name on each heat row, worked out as Traffic does. Never the click id or the UTM values.

**2b, tracker.**
- Ad click id: UTM values decide first. Without them, the tracker sends a yes or no for `gclid`, `gbraid` or `wbraid`, never the value, and the channel becomes Paid Search. This also changes Traffic and Leads from that day on, so it needs its own decision. A `/lp/` path is never the test: ads also land on ordinary pages.
- `data-ux` as the element's key, from the element or its nearest ancestor. It takes priority over grouping and generated attributes. Each site adds the attributes.
- Impressions for `data-ux` elements, once per pageview: at least 50% of the element visible for 1 second in a row. For an element taller than the screen: it fills at least 50% of the screen for 1 second.
- Reach per `data-ux` section, from the same impressions.
- Rage clicks: 3 or more on the same control within 1 second.
- Dead clicks: a click outside form fields with no navigation, page change, scroll or focus change within about 1 second. Selecting text does not count.
- Width groups finer than device.

Rules for all of Phase 2: new columns may be empty, old trackers keep working, and old rows read "not measured", never 0. No text or typed values. No visitor or session id on heat rows. Same retention, consent and Global Privacy Control behaviour. `/a.js`, `/api/a/collect`, event names and `/lp/` addresses keep their names. All of it adds less than 3 KB gzipped.

## Approaches to the order

1. **Phase 1 alone, then decide Phase 2 with it in use. Recommended.** It helps on the clicks already stored and touches no tracking.
2. **Phase 1 with 2a.** One more small migration, and source data starts to build up sooner.
3. **Everything at once.** One rollout per site, but the readable part waits for the tracking decision.

## Calls made here

- Production stays the default. `env: preview` stays, only when asked for, because testing a site before launch uses it.
- The cache lives in the server's memory, so Phase 1 has no migration.
- Retention stays 90 days. Two ranges of two weeks fit.
- Found while planning: a button 6 or more levels deep and its inner parts are stored under paths that do not line up. They become one row when the live page can be read, and stay apart when it cannot, because merging on the path alone could join two different cards.
- Compare is in the agent tool only for now. The admin page gets no compare control in this release.

## Acceptance checks for Phase 1

- A button with 23 clicks and its spans with 6 and 3 return one row with 32.
- Three generated widget ids with 8, 6 and 4 return one row with 18.
- `data-id="1"` and `data-id="2"` stay two rows.
- `#hero-cta` is never "not interactive" when the page cannot be read.
- Grouping never changes a page's total, and form field clicks stay separate.
- Device clicks add up to the all-device figure.
- A path that matches two elements is approximate.
- With the page unreachable, the tool still answers, with approximate names.
- A name holding HTML shows as text.
- A compare range past retention is refused with a reason.
- The existing heat, agent tool, tracker and admin checks pass.

## For Isaac to decide

1. Approve Phase 1 as above, with names read from the live page?
2. Phase 2: not needed for Phase 1. Decide when Phase 1 is in use.
3. The ad click id gap affects today's Traffic and Leads for any site or campaign whose ads rely on auto-tagging alone. One site was checked on 2026-12-15 and is not affected: its one campaign with clicks in the last 30 days adds `utm_medium=cpc`. It can be fixed on its own, ahead of Phase 2b.
