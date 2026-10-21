# Tracker

`tracker.js` is the browser script for the analytics dashboard. Plain ES2019, no build step, no dependencies, no cookies, no third parties. About 2.6 KB gzip. Contract: `docs/mvp-contract.md`, "Tracker rules".

The site serves it as `/a.js` (copy or route `core/tracker/tracker.js`).

## 1. Add it to the site layout

Put one tag in the base layout, on every page. In Astro, use `is:inline` so the script is not bundled or re-run on each view transition:

```astro
<script is:inline defer src="/a.js" data-endpoint="/api/a/collect"></script>
```

`data-endpoint` is optional and defaults to `/api/a/collect`. The tracker does nothing under `/admin` and never throws.

## 2. Call the form hook after a confirmed submit

The tracker never guesses a submit. After the server confirms the form was accepted, run this one line (use the form id as the target):

```js
window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'contact' } }));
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
| `lead` | the common keys and `lead_kind` (`call`, `email`, `form`), `lead_target` |
| test | any of the above with `test: true` |

## Behaviour

- Visitor id lives in `localStorage` (`_4sa_v`). With `navigator.globalPrivacyControl === true` nothing is stored and the session id is sent as the visitor, so events still count per session.
- Session id lives in `sessionStorage` (`_4sa_s`) and renews after 30 minutes idle (the next interaction or page change starts a new session with its own pageview). UTMs and the referrer host are captured when a session starts and sent with every event of it.
- Pageviews: on load, on `astro:page-load`, on `pushState`, and on back and forward. One per URL change, so Astro's page-load plus its own `pushState` never double count.
- Engage: focused, visible time is accumulated and sent as one `engage` event each time the tab hides, the page unloads, or the visitor navigates to another page. Each event carries only the time since the last one, so the server sums them. One event is capped at 30 minutes.

## Tests

```
node core/tracker/test.mjs
```

Runs the script in Chromium against a local test page (Playwright from the folder in `ANALYTICS_TEST_MODULES`, else this repo), intercepts the collect requests, and prints the gzip size.
