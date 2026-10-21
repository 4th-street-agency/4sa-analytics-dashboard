# Changelog

Each release lists what an installing agent must do. "Action needed" items need a person or a step beyond replacing the `analytics/` folder.

## Unreleased: 0.2.0, the first live dashboard (MVP)

First version that runs on a client site.

- First-party tracking script (`/a.js`): page views, sessions, sources and UTMs, engaged time, and leads from phone clicks, email clicks and confirmed form submits. No cookies, no third parties.
- Collect endpoint with bot filtering, a per-IP rate limit and test events that never count.
- Postgres storage in the client's own Neon database.
- Magic-link sign-in with an allowlist, single-use 15-minute links and 12-hour sessions.
- Dashboard at `/admin`: Summary, Leads, Traffic (Sources, Pages, Audience, Funnels), AI search (AI referrals) and Settings (People, Connections).

**Action needed (new install):** every step in `INSTALL.md`. The Owner installs Neon, sets `ANALYTICS_SECRET`, `ANALYTICS_ALLOWLIST`, `ANALYTICS_TIMEZONE`, `RESEND_API_KEY` and `ADMIN_EMAIL_FROM`, and verifies the email domain.

## 0.1.0

Package scaffold: theme contract, contrast checks and the setup CLI skeleton. Not installable on a site.
