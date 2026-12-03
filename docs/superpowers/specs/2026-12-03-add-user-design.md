# Add user on Settings, People (design)

Date: 2026-12-03. Approved by Isaac on 2026-12-03 (feature on 3 Dec; this design and the separate table the same day).
Release: 0.19.0.

## Why

Giving someone access today means editing `ANALYTICS_ALLOWLIST` in the hosting settings and redeploying. That needs the
owner, a hosting login and a deploy, for what is often one address (for example a client's own gmail.com address that no
`@domain` rule covers). A signed-in person should be able to add one address from the dashboard and have it work at that
person's next sign-in, with no redeploy, no new secret and no Vercel token.

## Goals

- An **Add person** form on Settings, People that adds one exact email address, from any domain.
- Access takes effect at once: the person can ask for a sign-in link right away.
- **Remove** for people added this way. Removal ends their access on their next request, sessions included.
- The People list shows, for each entry, where the access comes from, and for added people who added them and when.

## Non-goals

- No `@domain` entries from the dashboard. Domain rules stay owner-only, in the hosting settings.
- No email to the person added. The page says they get access at their next sign-in.
- No roles. Everyone who can sign in can add and remove, the same as every other permission in `permissions.ts`.
- No agent tool in this release (see Calls made).
- No change to the hosting allowlist and no Vercel API call of any kind.

## Anti-goals (would be a failure even if it works)

- The sign-in page answering differently for an allowed and an unknown address, in text or in timing.
- Someone removed from `ANALYTICS_ALLOWLIST` keeping access because they once signed in.
- A site that deploys 0.19.0 before running the migration locking anyone out.
- Another site being able to add a person (cross-site POST).

## Constraints found in the code

- `a_people` (`core/db/schema.sql:48`) already has `added_at` and `added_by`, and `startSession`
  (`core/server/auth.ts`) writes a row with `added_by = 'allowlist'` for every sign-in. So a row in `a_people` means
  "has signed in", not "was granted access". Using it for access would let anyone ever removed from the env list back in.
- `allowed(env, email)` (`core/server/shared.ts:321`) is synchronous and env-only. Its callers: `login`
  (`auth.ts:201`), `useToken` (`auth.ts:246`, sign-in links and review handoffs), `people()` (`auth.ts:301`) and
  `sessionEmail` (`shared.ts:340`), which runs on every signed-in request.
- `/admin/api/*` is one catch-all (`core/server/router.ts`, `handle`), so a new path in `ROUTES` needs no route file on
  client sites.
- `sameOrigin(request)` (`shared.ts:262`) is the existing cross-site check for writes.
- The review site deploy uses the same `DATABASE_URL`, so people added here can sign in there too. That matches how the
  env allowlist already works (INSTALL step 13 copies it to the review branch).

## Approaches

1. **A separate `a_access` table (chosen).** One row per address granted from the dashboard: who added it, when, and
   when and by whom it was removed. `a_people` stays the sign-in record. Clear meaning, no change to the sign-in upsert,
   and a missing table is easy to detect and fall back from.
2. Columns on `a_people` (`granted_by`, `granted_at`, `removed_at`). Fewer tables, but the sign-in upsert and the grant
   would share a row whose `added_by` already means something else, which is easy to get wrong and hard to test for.
3. Writing the hosting allowlist through the Vercel API. Rejected by Isaac: needs a Vercel token and a redeploy.

## Design

### Data (migration, safe to run twice)

```sql
CREATE TABLE IF NOT EXISTS a_access (
  email text PRIMARY KEY CHECK (email = lower(email)),
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_by text,
  removed_at timestamptz
);
```

Added to `core/db/schema.sql`. An address is granted while its row has `removed_at IS NULL`. Adding a removed address
again updates the row: new `added_by` and `added_at`, `removed_by` and `removed_at` cleared. Rows are never deleted, so
the history stays.

### Who is allowed

- `allowed(env, email)` becomes async: true when the env allowlist allows the address (as today), else true when
  `a_access` has a row for it with `removed_at IS NULL`. Env is checked first, so env-allowed people cost no query.
- When the table does not exist (Postgres `42P01`), the database part is false and nothing throws: the env allowlist works
  exactly as in 0.18.1 until the migration runs.
- `sessionEmail` reads the session and the grant in its one existing query (an `EXISTS` on `a_access`), so a signed-in
  request still makes one database call. It falls back to the session-only query on `42P01`.
- Every caller is updated to await it.

### Routes

`/admin/api/people`, added to `ROUTES`:

- `POST` `{ email }`: signed in (401 otherwise), `sameOrigin` (403 otherwise), `application/json` (415), body at most
  1 KB (413). The address goes through `normalEmail`. Answers:
  - not a valid address, or anything starting with `@`: 400 "Add one full email address. Domain rules are set in
    hosting."
  - already allowed by the env allowlist (exact entry or a domain rule): 400 "That address can already sign in. It is
    set in hosting."
  - already granted and not removed: 200, the same answer as a new add (no-op).
  - 200 granted rows already active: 409 "The list is full (200 people). Remove someone first."
  - table missing: 503 "Run the database update first (INSTALL step 3)."
  - success: 200 `{ ok: true, message: 'Added. They can sign in now with that address.', people }`.
- `DELETE ?email=`: the same sign-in, origin and migration checks. Removes only a granted, not-removed row: sets
  `removed_by` and `removed_at`. 404 "That person was not added here." for env entries and unknown addresses; 400 "You
  cannot remove yourself." for the signed-in person's own address. Success returns `{ ok: true, people }`.
- Neither route sends email.

### People list

`people()` returns, in this order:

1. Each env allowlist entry: `{ email, source: 'hosting', lastSignIn }` (domain entries as today).
2. Each granted row: `{ email, source: 'added', addedBy, addedAt, lastSignIn }`, newest first.
3. People who signed in through a domain rule, as today: `{ email, source: 'domain', lastSignIn }`.

`me` and `status` carry this list as today. The existing `{ email, lastSignIn }` fields stay, so older pages still render.

### Settings, People (`core/admin/files/page-settings.js`)

```
People
  owner@client.com                    Set in hosting. Last sign-in Dec 2
  Anyone with an @agency.com address  Domain rule. Each person signs in on their own.
  someone@gmail.com                   Added by owner@client.com, Dec 3. Last sign-in Dec 3   [Remove]

  Add person  [ name@example.com          ]  [Add]
  They can sign in at their next visit with a link sent to this address. No email is sent now.
```

- Hosting entries say "Set in hosting" and have no Remove.
- Remove asks once ("Remove someone@gmail.com? They are signed out on their next visit.") then calls `DELETE`.
- Errors show under the form in the existing `pgs-msg` status line. The form is hidden on the review site (the list is
  still shown), since people are managed on the live dashboard.
- The empty-list fallback text (`page-settings.js:144`) gains a line about Add person.

### The sign-in page

Unchanged. `login` already answers the same text for every well-formed address and waits `loginMinMs`; the extra grant
lookup happens inside that window.

### Docs and release

- `CHANGELOG.md` 0.19.0 with **Action needed:** run the migration (INSTALL step 3, safe to run twice) before or with the
  update. Until it runs, Add person says the database update is needed and everyone in the hosting allowlist signs in as
  before.
- `INSTALL.md` section 7: one short paragraph on Add person and Remove, and that `@domain` rules stay in hosting.
- `core/server/README.md`: the `people` route. `docs/mvp-contract.md`: `a_access`, the route, and the new `people` fields.
- `package.json` version 0.19.0.

## Tests (what done looks like)

- `allowed`: env exact, env domain, granted, granted then removed, re-added, missing table falls back to env, uppercase
  input.
- `sessionEmail`: a granted person's session works; removing them ends it on the next call; an env person removed from
  the env list loses access even with an `a_people` row (the anti-goal).
- Routes: 401 signed out, 403 cross-site Origin, 415, 413, `@domain` refused, env-covered refused, duplicate add is a
  no-op, cap 409, remove of env entry 404, self-remove 400, missing table 503, success bodies.
- `login`: same answer and body for granted, env-allowed and unknown addresses.
- Admin check (`core/admin/check.mjs`) and smoke: the form renders, Add and Remove call the routes, hosting entries have
  no Remove, the review site hides the form.

## Calls made (Isaac can overrule)

- No agent tool this release: SDGDS will use the button, and a tool that changes access needs the ask-first marking.
  Easy to add later as a destructive tool.
- Nobody can remove themselves, so a person cannot lock themselves out by mistake.
- Cap of 200 active added people.
- The form is hidden on the review site.
- Version 0.19.0, since it adds a table and a route.

## Left to the builder

Exact copy within the lines above, CSS within the existing `pgs-` styles, and test file layout.
