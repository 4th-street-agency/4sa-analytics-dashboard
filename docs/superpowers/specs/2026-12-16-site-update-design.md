# One-click updates from the dashboard: design

Date: 2026-12-16. Target release: 0.23.0, after 0.22.0. Status: draft, waiting for approval.

## What and why

Every site holds its own copy of the dashboard. Updating one means an agent copies the new version in, runs the database update, opens a pull request and merges it. Sites fall behind: on the day this was written the four installed sites were on 0.12.1, 0.17.0 and 0.19.2 while the newest was 0.20.1. The owner wants a prompt in the dashboard that updates the site to the newest version.

## Decisions already made by the owner

- One click. The update goes live by itself once its build succeeds. Nobody approves it in between.

## Goals

- Settings says which version the site runs and whether a newer one exists.
- One click takes the site to the newest version, database update included.
- If anything looks wrong before the last step, visitors see no change. The database may have gained columns that nothing uses yet.
- It is always clear what happened, and how to go back.

## Not in this release

- Updating several sites at once, or updating on a schedule with no click.
- Changes outside the `analytics/` folder, such as new settings, routes, form code or privacy wording.
- Sites with their own changes inside `analytics/`. The button refuses them, because it would erase those changes. One of the four installed sites is in this group until its changes move out of that folder, which is separate work.
- Sites where the client's own person merges every change, or where the main branch is protected. One installed site is in this group. They are updated by pull request, as now.
- Updating a site that is on a version without this button. Each site needs one last manual update to get it.

## What would make this a failure

- A client's site going down because someone pressed Update.
- A client pressing it.
- A hand-made change on a site being overwritten without warning.

## Approaches considered

| Approach | Trade-off | Result |
|---|---|---|
| **The dashboard writes the new version to the site's repo, waits for the build, then puts it live** | No agent and no person in the middle. The site needs a token that can change its live code. | **Chosen by the owner** |
| The same, with a second click to go live | Someone can look first. Slower. | Not chosen |
| A button that copies instructions for a coding agent | No new permissions, but it is not automatic. | Not chosen |

## What people see

Settings, Connections, Dashboard section, a new first row:

```
Dashboard version   [Update available]
You have 0.22.0. The newest is 0.23.1.
Also updates the database.    What's new                    [ Update ]
```

Pressing Update opens a small confirmation that says it will change the live site, lists the versions in between with their notes, and has one button, **Update now**. After that the row shows the step it is on: Checking, Copying, Building, Updating the database, Going live, Done. Closing the page does not stop it. A run that is not live within 60 minutes is cancelled, so nothing goes live hours later with nobody watching.

When it cannot go on, the row says why in one sentence and what to do.

Only people named in the new setting `ANALYTICS_UPDATERS` see the row's button. Everyone else sees the version only. The setting takes full addresses only, and each must also be on the hosting sign-in list. An `@domain` is refused, because anyone signed in could add an address at that domain on the People page. Unset means nobody. The button is off on previews and on the review site.

## What one click does

Each step must pass before the next begins. **Until step 6, visitors see no change.**

1. **Check the release.** Read the newest published release and the notes since the site's version. Fix the exact commit now, so a tag moved later changes nothing.
2. **Check that it can finish alone.** Each release carries a small file, `core/release.json`, that lists what it needs: nothing, the database update, or a person. If any version in between needs a person, stop and list those steps. A release without the file counts as needing a person.
3. **Check the site.**
   - Main must be exactly the commit that is live now. If main holds work that failed to build, was rolled back or is still building, stop, because an update would publish that work too.
   - Every file in `analytics/` must match the release it says it is. If one was changed by hand, stop and name it. `VERSION`, `admin/config.js` and `review-pages.json` belong to the site.
4. **Copy and build.** Write the new version as one commit on a new branch, named for this run, on top of main. Wait for the hosting to report a successful build of that branch and that commit. A skipped build, or no build after 15 minutes, counts as a failure.
5. **Update the database** with the new release's schema. Each statement may run twice and has a 5 second limit, so it cannot block visits and leads for long. If one fails, stop. Running it again later is safe.
6. **Go live.** Move main forward to that commit, never by force. Just before, check again that main has not moved and that the commit changes nothing outside `analytics/`. If main has moved, go back to step 3, twice at most.
7. **Check it is live.** Wait until the live dashboard reports the new version, serves the new page files, and the home page answers normally. If that takes more than 10 minutes, the row and an email say so, with the steps to go back.

The run carries itself forward with the same self-calling method the daily jobs use, so it needs `CRON_SECRET`.

## Going back

**Undo update** appears on the row for 7 days. It puts the previous `analytics/` folder back, byte for byte, as a new commit, and goes live with the same checks. If anyone has changed that folder since the update, Undo refuses and names the files. The database keeps its new columns.

If the dashboard itself does not load, Undo cannot be reached. So an email goes to the person who clicked **just before step 6**, with the steps to roll back in the hosting's own page. That takes effect at once and needs no build. It has one catch, which the email explains: after a hosting rollback, main still holds the update, and new work does not go live until a person puts main right and turns the rollback off. Update and Undo both refuse to run in that state, because main is no longer what is live.

## Access and secrets

- **The site's repo** gets its own token, `ANALYTICS_UPDATE_TOKEN` (one repo, Contents: read and write, Deployments: read). The review board's `GITHUB_TOKEN` is not reused, because setting it on a site without the board would start the board's builder there. The board's promise to write only to its own branches stays true.
- **Releases come from a separate, private repository** that holds only published `core/` folders. The dashboard's own repository stays out of reach: its history, plans and unfinished work are not something a token in a client's hosting should open. A version appears there only after the owner's yes and a clean run of every check, and only the owner's account can publish. Anyone who can publish there can put code on every site, so this is the lock that matters most.
- **Each site has its own read token** for that repository, `ANALYTICS_RELEASE_TOKEN`, so one client's access can be ended without touching the others. Updates then stop for that client, and their dashboard keeps running.
- Tokens never reach the browser, a log or an error message.
- Update and Undo need a signed-in updater, the same-origin check every other change uses, and a lease so two clicks cannot run two updates. Each run is recorded: who, when, from, to and how it ended.
- Agents get no tool for this.

## What one click does not check

This is the price of no second look, and the confirmation says it in one line:

- The site's own test scripts run on a developer's machine, not in the hosting. An update made here skips them. The build must pass, and the release passed this package's own checks.
- The live build is separate from the preview build and uses the live settings. If it fails, the old version stays up, main is ahead of it, and step 7 says so.
- A build can pass and a page can still misbehave. Step 7 looks at the home page and the dashboard only.

## Failure cases

| Case | What happens |
|---|---|
| A token is missing, expired or lacks access | The row says which setting to fix. Nothing changes. |
| GitHub or the hosting is slow | The run keeps trying, then cancels itself at 60 minutes. |
| The database update succeeds and going live fails | The site keeps running the old version, which works with the new columns. |
| Someone merges other work at the same moment | Main has moved, so the run goes back to step 3 and starts from the new code. |
| The site has unfinished work on other branches | Not touched. Each run uses a new branch name, so an earlier one is never overwritten. |

## Limits to respect

- No change on any site that has not set `ANALYTICS_UPDATERS`.
- The dashboard reads the newest version at most once an hour, and a failed read never slows Settings.
- `core/release.json` is written by hand for each release. The test suite fails when its version is not the root package's, when the schema changed since the last tag and it does not say so, when `core/package.json` gained or changed a dependency and it does not ask for a person, or when it disagrees with the changelog's "Action needed" line.
- **The schema has not always been safe for the version before it.** One past release dropped an index that the older code wrote through. From 0.23.0, a release that drops or tightens anything must say it needs a person. The suite runs the last release's writes, not only its reads, against the new schema.
- The running version applies the next version's schema, so the way `schema.sql` is split into statements is frozen and tested.
- No client names in this repository.

## How it will be proven

- A fake GitHub runs every step, then each step failing in turn. After every failure before step 6, main is unchanged.
- A commit that touches a file outside `analytics/` is refused by the function that moves main, even when called directly.
- Main that is not the live commit, a skipped build, a failed live build, and a hosting rollback followed by Update and by Undo.
- A hand-edited file, a moved tag, a moved main, two clicks at once, a closed page, and a person who is not an updater.
- The new schema under the old version's code, for every release since the one that introduced the button.
- Undo after an update restores the same files, byte for byte, with the site's config kept.
- Once, for real, on a throwaway repo and hosting project that belongs to the agency. No client site is the first to try it.

## Rollout

1. The core release, 0.23.0.
2. The private releases repository, with the owner's yes to create it.
3. The throwaway project, both Update and Undo.
4. Per site, each with the owner's yes: one last manual update, the two tokens and `ANALYTICS_UPDATERS`. Today that fits two of the four installed sites. The other two are explained under Not in this release.

## Left to the builder

Table layout, how the run is split across requests, how file contents are sent to GitHub, and the arrangement of the row within the existing components.
