# Tracker

`tracker.js` is the browser script for the analytics dashboard. Plain ES2019, no build step, no dependencies, no third parties. It sets no cookies; it only reads the A/B assignment cookies the edge middleware sets, and in consent mode the site's `_4sa_consent` cookie. About 4.6 KB gzip. Contract: `docs/mvp-contract.md`, "Tracker rules".

The site serves it as `/a.js` (copy or route `core/tracker/tracker.js`).

## 1. Add it to the site layout

Put one tag in the base layout, on every page. In Astro, use `is:inline` so the script is not bundled or re-run on each view transition:

```astro
<script is:inline defer src="/a.js" data-endpoint="/api/a/collect"></script>
```

`data-endpoint` is optional and defaults to `/api/a/collect`. The tracker does nothing under `/admin` and never throws.

### Consent mode

On a site that asks visitors before analytics, add `data-consent="required"` to the tag. Until the first-party cookie `_4sa_consent=1` is set, the tracker stores nothing (not even the internal device tag) and sends nothing, and `window.__4saAnalytics.test()` resolves `{ ok: false, status: 0 }`. The site's banner sets or removes the cookie and then fires `window.dispatchEvent(new Event('4sa:consent'))`: on consent, tracking starts on that page with a pageview; on withdrawal, the tracker removes `_4sa_v` and `_4sa_s` and sends nothing more. The tracker also checks the cookie before every send, so a withdrawal is honoured even if the event is not fired.

## 2. Call the form hook after a confirmed submit

The tracker never guesses a submit. After the server confirms the form was accepted, run this one line (use the form id as the target):

```js
window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'contact' } }));
```

On a site that also keeps form entries (INSTALL.md, "Form entries"), add the submission's ID as `ref`. It is how a person's name finds this lead. Make it with `crypto.randomUUID?.()` when the form is sent (an old browser has none, and the lead then counts without a name), a new one for each person, and send the same ID to the site's own server. Without `ref` the lead is recorded as before:

```js
window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'contact', ref: submissionId } }));
```

Call and email leads need nothing from the site: any click on `a[href^="tel:"]` or `a[href^="mailto:"]` is recorded, with `lead_target` set to the href without the scheme.

## 3. Prove the pipeline

In the browser console on the live site:

```js
await window.__4saAnalytics.test()   // { ok: true, status: 204 }
```

This sends one event with `"test": true`. The collect endpoint stores it and excludes it from every figure, so no fake lead is needed.

## What it sends

A JSON object per request (`text/plain`, under 4 KB) by `navigator.sendBeacon`, falling back to `fetch` with `keepalive`. Empty fields are left out. The server adds the timestamp, env, country, device and browser.

| type | keys |
| --- | --- |
| all | `type`, `visitor`, `session`, `path`, `title`, plus `referrer_host`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content` when the session has them |
| `pageview` | the common keys |
| `engage` | the common keys and `engaged_ms` |
| `lead` | the common keys and `lead_kind` (`call`, `email`, `form`), `lead_target`, and on a form lead `lead_ref` when the site gave a `ref` (a UUID; the server drops anything else and keeps the lead) |
| `heat` | `type`, `visitor`, `session`, `path`, `pv` (an id per pageview), `device` (`mobile` under 768 px wide, `tablet` under 1024, else `desktop`), then `clicks` and or `scroll` (below). Never stored with the other events and never counted as a visit |
| test | any of the above with `test: true` |

Ad clicks: when the landing URL has `gclid`, `gbraid` or `wbraid` and neither `utm_source` nor `utm_medium`, the session gets `utm_source` `google` and `utm_medium` `cpc`; `msclkid` gives `bing` and `cpc`. With no `utm_campaign`, a numeric `campaignid` in the URL is used for it. UTMs in the URL always win. The click id itself is never sent or stored.

Pageviews and leads also carry `ab: { "<test id>": "<variant key>" }` when the visitor has A/B assignment cookies (`_4sa_ab_<id>`, id `[a-z0-9]{6,16}`, key `[a-z0-9-]{1,20}`). Engage and heat never do. In consent mode, the first pageview sent after consent on a page that was served before it carries `ab.consent = "late"`: the edge could not split that page, so the dashboard's split check leaves it out. Test ids are 10 characters, so `consent` is never one.

A click in `clicks` is `{ s, rx, ry, x, y, h }`: `s` a short CSS selector for the clicked element, `rx` and `ry` the place inside it (0 to 1), `x` the page x as a share of the document width, `y` the page y in px, `h` the document height in px. A click in a form field (input, textarea, select, contenteditable, password fields included) is `{ s, f: 1, x, y, h }`, with no place inside the field. `scroll` is the deepest share of the document seen on this pageview, 0 to 100.

## Behaviour

- Visitor id lives in `localStorage` (`_4sa_v`). With `navigator.globalPrivacyControl === true` nothing is stored and the session id is sent as the visitor, so events still count per session.
- Session id lives in `sessionStorage` (`_4sa_s`) and renews after 30 minutes idle (the next interaction or page change starts a new session with its own pageview). UTMs and the referrer host are captured when a session starts and sent with every event of it.
- Pageviews: on load, on `astro:page-load`, on `pushState`, and on back and forward. One per URL change, so Astro's page-load plus its own `pushState` never double count.
- Engage: focused, visible time is accumulated and sent as one `engage` event each time the tab hides, the page unloads, or the visitor navigates to another page. Each event carries only the time since the last one, so the server sums them. One event is capped at 30 minutes.
- Heatmap clicks: every mouse or touch click is recorded on the way down (capture phase), so a page that stops the click still counts it. Keyboard and synthetic clicks have no place on the page and are skipped. Clicks are sent 10 at a time, and the rest at the next flush (tab hidden, page unload, navigation). At most 50 clicks per pageview.
- Selector: the walk up from the clicked element stops at the first usable `id`; above that each level is named by a short `data-*` attribute (name and value letters, digits, `_` and `-`, up to 30 characters) or else `tag:nth-of-type(n)`. At most 6 levels and 200 characters, deepest kept.
- Scroll depth: `(scrollY + innerHeight) / document height`, the most seen per pageview, sent at the flush only when it grew since the last send.
- Heat sampling: `data-heat-sample="0.25"` on the script tag records heat for that share of sessions (0 to 1, default 1). The choice is made once per session and kept in the session object. `data-heat="off"` turns heat off. Pageviews, engage and leads are never sampled.
- No-track flag: with `_4sa_nt=1` in the query, or `window.name` set to `_4sa_nt`, the tracker returns at once. It sends nothing, adds no listeners, stores nothing and defines no `window.__4saAnalytics`. The dashboard's heatmap frame sets both, so a click inside the frame, even after it navigates, is never recorded.

## Privacy

Heat beacons hold no text content, no form field values and no query strings: the selector uses only ids, short `data-*` values and element positions, and the path is sent without its query. A form field click keeps only which field was clicked. The server stores heat with no visitor id and no IP. The internal device tag and the test flag apply to heat exactly as to the other events.

## Tests

```
node core/tracker/test.mjs
```

Runs the script in Chromium against a local test page (Playwright from the folder in `ANALYTICS_TEST_MODULES`, else this repo), intercepts the collect requests, and prints the gzip size.
