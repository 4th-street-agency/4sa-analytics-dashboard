# One-click updates from the dashboard: design

Date: 2026-12-16. Target release: 0.23.0, after 0.22.0. Status: draft, waiting for approval.

## What and why

Every site holds its own copy of the dashboard. Updating one means an agent copies the new version in, runs the database update, opens a pull request and merges it. Sites fall behind: on the day this was written the four installed sites were on 0.12.1, 0.17.0 and 0.19.2 while the newest was 0.20.1. The owner wants a prompt in the dashboard that updates the site to the newest version.

## Decisions already made by the owner

- One click. The update goes live by itself once its build succeeds. Nobody approves it in between.

## Goals

- Settings says which version the site runs and whether a newer one exists.
- One click takes the site to the newest version, database update included.
- If anything looks wrong before the last step, the live site is left exactly as it was.
- It is always clear what happened, and how to go back.

## Not in this release

- Updating several sites at once, or updating on a schedule with no click.
- Changes outside the `analytics/` folder, such as new settings, routes, form code or privacy wording.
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

Pressing Update opens a small confirmation that says it will change the live site, lists the versions in between with their notes, and has one button, **Update now**. After that the row shows the step it is on: Checking, Copying, Building, Updating the database, Going live, Done. Closing the page does not cancel it.

When it cannot go on, the row says why in one sentence and what to do.

Only people named in the new setting `ANALYTICS_UPDATERS` see the row's button. Everyone else sees the version only. The setting takes addresses or an `@domain`, like the sign-in list. Unset means nobody. Someone added on the People page cannot get in this way, because the setting lives in hosting.

## What one click does

Each step must pass before the next begins. **Until step 6, the live site has not changed.**

1. **Check the release.** Read the newest release tag and the notes since the site's version. Fix the exact commit now, so a tag moved later changes nothing.
2. **Check that it can finish alone.** Each release carries a small file, `core/release.json`, that lists what it needs: nothing, the database update, or a person. If any version in between needs a person, stop and list those steps. An older release without the file counts as needing a person.
3. **Check the site's copy.** Compare every file in `analytics/` with the release it says it is. If one was changed by hand, stop and name it. `admin/config.js` and `review-pages.json` belong to the site and are always kept.
4. **Copy and build.** Write the new version as one commit on a branch, `analytics-update`, on top of the site's current live code. The hosting builds it as a preview. If the build fails, stop and link to it.
5. **Update the database** with the new release's schema. Every schema change in this package only adds, so the version still running keeps working. If it fails, stop.
6. **Go live.** Move the site's main branch forward to that commit. This is allowed only when main has not moved since step 4. If it has, go back to step 3, twice at most, then stop.
7. **Check it is live.** Wait until the live dashboard reports the new version and the site's home page answers normally. If that takes more than 10 minutes, or the home page fails, show it plainly with the undo steps and email the person who clicked.

## Going back

**Undo update** appears on the row for 7 days. It puts the previous version of `analytics/` back as a new commit and goes live the same way. The database keeps its new columns, which the older version ignores.

If the dashboard itself does not load after an update, Undo cannot be reached. The email then says how to roll back in the hosting's own page, which takes effect at once and needs no build. The email is sent before step 6, so it arrives even if the update breaks sending.

## Access and secrets

- **The site's repo:** the existing `GITHUB_REPO` and `GITHUB_TOKEN` (Contents: read and write). The review board's promise that the dashboard writes only to the `review` branches changes. Main may be moved by this feature alone, through one function that only moves it forward, only to a commit whose sole changes are inside `analytics/`.
- **The dashboard's own repo is private,** so reading releases needs a second token, `ANALYTICS_RELEASE_TOKEN`, with read access to that one repo. It sits in each client's hosting, so anyone with access there could read this code. They already have a copy of it in their site.
- A site whose main branch is protected refuses step 6. The row says so, and the commit waits on its branch for a person to merge.
- Tokens never reach the browser, a log or an error message.
- Update and Undo need a signed-in updater, the same-origin check every other change uses, and a lease so two clicks cannot run two updates. Each run is recorded: who, when, from, to and how it ended.
- Agents get no tool for this.

## What one click does not check

This is the price of no second look, and the confirmation says it in one line:

- The site's own test scripts run on a developer's machine, not in the hosting. An update made here skips them. The build must pass, and the release passed this package's own checks.
- A build can pass and a page can still misbehave. Step 7 looks at the home page and the dashboard only.

## Failure cases

| Case | What happens |
|---|---|
| A token is missing, expired or lacks access | The row says which setting to fix. Nothing changes. |
| GitHub or the hosting is slow | The run picks up where it stopped when the page is opened again, or at the daily run. A run older than 24 hours that has not gone live is cancelled. |
| The database update succeeds and going live fails | The site keeps running the old version, which works with the new columns. |
| Someone merges other work at the same moment | Main has moved, so the run starts again from the new code. |
| The site has unfinished work on other branches | Not touched. |

## Limits to respect

- No change on any site that has not set `ANALYTICS_UPDATERS`.
- The dashboard reads the newest version at most once an hour, and a failed read never slows Settings.
- `core/release.json` is written by hand for each release, and the test suite fails when its version is not the package's, or when the schema changed since the last tag and it does not list the database update.
- No client names in this repository.

## How it will be proven

- A fake GitHub runs every step, then each step failing in turn. After every failure before step 6, main is unchanged.
- A commit that touches a file outside `analytics/` is refused by the function that moves main, even when called directly.
- A hand-edited file, a moved tag, a moved main, two clicks at once, a closed page, and a person who is not an updater.
- The new schema under the old version's code, for every release since the one that introduced the button.
- Undo after an update restores the same files, byte for byte, with the site's config kept.
- Once, for real, on a throwaway repo and hosting project that belongs to the agency. No client site is the first to try it.

## Rollout

1. The core release, 0.23.0.
2. The throwaway project, both Update and Undo.
3. Per site, each with the owner's yes: one last manual update, the two tokens and `ANALYTICS_UPDATERS`.

## Left to the builder

Table layout, how the run is split across requests, how file contents are sent to GitHub, and the arrangement of the row within the existing components.
