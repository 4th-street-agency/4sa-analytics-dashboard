# For agents

This repo is 4th Street Agency's client analytics dashboard. It is copied into each client's website and runs there, on the client's own accounts.

- **Installing it into a website:** follow `INSTALL.md` from the top. It tells you which steps are yours and which belong to the site's Owner.
- **Updating an installed site:** follow "Updating an installed site" in `INSTALL.md`, reading `CHANGELOG.md` for what changed.
- **Working on the package itself:** the code is in `core/` (`server/`, `db/`, `tracker/`, `admin/`). `docs/mvp-contract.md` is the contract between those parts. Run every check before you push:
  - `cd core && npm install && npm test && npm run typecheck`
  - `node core/tracker/test.mjs`, `node core/admin/smoke.mjs`, `node core/admin/check.mjs` (set `ANALYTICS_TEST_MODULES` to a node_modules folder with playwright and axe-core if this repo has none)

Rules that always hold:
- No client brand data in this repo: no client names, domains, emails, colors or logos. Sites supply them in `analytics/admin/config.js` at install.
- Never print, paste or commit a secret value. Settings are referred to by name.
- Never send a test lead through a client's real form or lead webhook. Use the tracker's test event.
- No em dashes or en dashes in anything written for people.
- Branches and PRs only. Do not merge to `main` or tag a release without Isaac's yes.
