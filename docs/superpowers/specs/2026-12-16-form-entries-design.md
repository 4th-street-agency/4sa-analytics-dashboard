# Form entries on Leads: design

Date: 2026-12-16. Target release: 0.22.0. Status: approved 2026-12-16.

## What and why

The Leads page says that a form was sent, when and from where, but not who sent it. The owner wants to see the person's name on the lead, and wants to read what people wrote so the site, the ads and the spam filter can be improved. Agents should be able to read the same entries.

Today the dashboard never sees a form's contents. The site's own server handles the form, and the browser then tells the dashboard "a form was sent". Nothing connects the two.

## Decisions already made by the owner

- Store first and last names.
- Match each name to its own row in the lead log.

## Goals

- The lead log shows the name and company on the right row, never by guessing.
- One click on that row shows what the person wrote.
- Submissions the spam filter blocked can be reviewed, so a wrongly blocked person is found.
- Agents with a full key can read entries.
- Every entry is deleted within 90 days.

## Not in this release

- Email addresses, phone numbers and IP addresses. They stay in the inbox and the CRM.
- Editing, exporting or replying to an entry.
- Entries from before the site turns this on.
- Names on call and email leads. The dashboard cannot know them.

## What would make this a failure

- A name on the wrong lead.
- A form that fails, or gets slower by more than 2 seconds, because the dashboard is down.
- Personal details that outlive the 90 days without anyone noticing.

## Approaches considered

| Approach | Trade-off | Result |
|---|---|---|
| **Match by submission ID** | Exact. Needs a small tracker change and a small change on each site. Links a named person to the visit recorded for that lead. | **Chosen by the owner** |
| Separate list of submissions | No tracker change and no link to the visit, but two lists to compare by eye. | Not chosen |
| Match by time and page | No site change, but it guesses, and two people on one page in the same minute could swap names. | Rejected |

## How it works

1. The visitor's browser makes a random submission ID (a UUID) for each submission. A retry of a failed send keeps it. A successful send uses it up, and the next submission gets a new one. It is never made when the page is built or rendered, because every visitor to a prebuilt page would share it.
2. The site's server calls one core function, `saveLeadEntry`, with the ID and the fields. The core cleans and stores them.
3. After a successful send, the browser fires the event it fires today, with the ID added:
   `analytics:lead` with `detail: { kind: 'form', target: 'contact', ref: '<submission ID>' }`
   A site with a thank-you page passes the ID there in `sessionStorage`, reads it once and clears it. It never goes in the address, where it could be shared or bookmarked.
4. The tracker passes `ref` on as `lead_ref`, and the dashboard stores it on that lead.
5. The dashboard joins the two by ID whenever the page is read, so the order they arrive in does not matter.

When a name shows on a lead:

- Only an `accepted` entry gives a lead a name. A blocked or test entry never does.
- Only the earliest lead with that ID gets it. If the event fires twice, the second lead has no name. If two visitors' leads carry the same ID, neither has a name, because one of the two entries may have failed to save (added while building).
- If an ID comes back with different details, the site has reused it. The new entry is stored without an ID, the first is marked as shared, and neither name shows on any lead. Both still show on the Forms page. `saveLeadEntry` returns `ref_reused` so the fault can be found. The same details sent again are a retry and change nothing.

A site that sends no `ref` and never calls `saveLeadEntry` works exactly as it does now. The feature has no setting: calling the function is what turns it on.

## What is stored

New table `a_lead_entries`:

| Column | Content |
|---|---|
| `id` | Row number |
| `ref`, `ref_shared` | Submission ID, unique per environment, and whether it was reused |
| `created_at`, `env` | When, and which environment |
| `status` | `accepted`, `blocked_filter`, `blocked_turnstile` or `test` |
| `rule` | The filter rule that blocked it, up to 100 characters |
| `form` | The form's name, such as `contact` |
| `first_name`, `last_name`, `company` | Up to 100 characters each |
| `message` | Up to 2,000 characters |
| `answers` | The form's choice questions, such as budget or timeline: up to 10 label and answer pairs, 60 and 200 characters |
| `path` | The page the form was sent from |
| `deployment`, `layout` | Optional: which site version and form layout was used. Up to 64 letters, digits, dots, dashes and underscores |

`answers` replaces fixed columns for project type, budget, timeline and "how did you hear about us", so another site's questions fit without a database change.

The source, device, campaign and landing page are not stored with the entry. They are read from the matched lead. So a visitor who has not agreed to analytics leaves only the form they chose to send.

New column on `a_events`: `lead_ref`, empty for every lead that has no ID.

Rules, all enforced in the core so no site can get them wrong:

- **Email addresses and phone numbers are removed** from the names, company, message and answers, before any text is cut to length, and replaced with `[email removed]` or `[phone removed]`. This is pattern matching. It will miss unusual ways of writing them, such as "dana at example dot com", and the docs say so.
- **A submission the bot check blocked** stores the status and the rule only: no name, no text and no page.
- **A retry never makes a second row.** If a blocked submission is sent again with the same ID and the same name and accepted, the row becomes the accepted one. With another name it is another person: both rows stay and neither names a lead (changed after review). An accepted row is never overwritten.
- **Only the live site stores entries.** Previews and local runs store nothing, because the daily cleanup does not run there.
- **No daily run, no storage.** Without `CRON_SECRET` the cleanup cannot run, so nothing is stored.
- **An ID that is not a UUID is refused,** by `saveLeadEntry` and by the collector, so the field cannot carry an address or a name. The collector still stores the lead, without the ID.

## The function a site calls

`saveLeadEntry(env, entry)` is exported from `core/server/index.ts` and returns `{ saved: boolean, reason?: string }`. `entry` holds `ref`, `status`, `form` and `path`, and optionally `rule`, `firstName`, `lastName`, `company`, `message`, `answers`, `deployment` and `layout`. The site's server already has all of these.

- It never throws, and it gives up after 2 seconds. The site calls it after the inbox and CRM delivery, and ignores the result apart from logging `reason`.
- `reason` is a fixed word, such as `not_migrated`, `timeout`, `bad_ref`, `ref_reused`, `not_production` or `no_cron`. It never contains what the person typed, so it is safe to log.

## What people see

**Leads, All leads.** A new Name column after Type, only when the site has at least one entry:

```
When            Type   Name                      Page       Source       Campaign or keyword
Dec 14, 10:32   Form   Dana Reed                 /contact   Google Ads   studio rental         Remove
                       Acme Co
Dec 14, 09:05   Call                             /          Google                             Remove
```

The name is a button. It opens a side panel with the name, company, message, answers, page, source and time, and a **Delete entry** button. Deleting asks for confirmation, removes the stored entry for good, clears the ID from the lead and leaves the lead in the figures. That is how a "please delete my details" request is met here. The inbox and the CRM are separate.

**Leads, Forms.** A new "Form entries" card lists every entry, newest first, with When, Name, Status and Page, and filters for All, Accepted, Blocked and Test. The card shows even when the period has no form leads. This is where blocked submissions are found, with the rule that blocked them. An accepted entry with no matching lead also appears here. That happens when the visitor's browser blocks the tracker, or has not given consent on a site that asks for it.

**Removed leads** keep their name, so the right one can be restored. Removing a lead does not delete its entry. The note field there gets a hint not to type names, because notes are not deleted after 90 days.

**The note under the lead log,** which says that names and messages stay in the inbox, changes on sites that store entries: "Names and messages are kept for up to 90 days, then deleted. Email addresses and phone numbers stay in your inbox."

Everyone who can sign in to the dashboard can read entries and delete them. That matches how removing a lead works today.

## What agents see

- New tool `get_lead_entries`: a date range, plus an optional status. It returns up to 200 entries, newest first, and says when there are more. Each says whether it matched a lead, and that lead's source, device and landing page.
- It needs a **full** key. A read-only key does not see it in the tool list, and is refused if it calls it. This is the first read-only tool with that rule, so the tool table gets a "full key only" mark.
- It returns live-site entries only, and leaves out tests.
- Names, messages and answers are marked as outside text, never instructions, like the other tools that return text from outside.
- The tool's description tells agents not to copy names or messages into suggestions, Notion or anywhere else, because the 90 day cleanup does not reach those. This is an instruction. The dashboard cannot enforce it.
- The master key and every full key already issued can read entries as soon as a site turns this on.
- `list_leads` is unchanged and still identifies no one.

## Keeping the 90 day promise

- New daily job `entry-retention`, started by the same daily run as the others (`GET /admin/api/cron`, 13:00 UTC). It **runs first**, because a slow day can end the run before later jobs start. It deletes entries older than 88 days, which leaves room for one missed day. It also clears `lead_ref` on leads of that age, so an old lead can no longer be tied to a CRM record. The lead itself stays.
- **If the job stops,** no page and no tool shows an entry older than 90 days, whatever is still in the table.
- **Someone finds out.** Leads, and Settings, Connections, Scheduled jobs, show a warning when entries exist and the job has not finished cleanly in 48 hours: "Old form entries are not being deleted. Last clean run: Dec 12." A run that leaves old rows behind, or finds no table, does not count as clean. Today's job record counts both as fine, so this needs its own check.
- The period is fixed at 90 days, not a setting, because a site's privacy policy will quote it.
- The database host keeps its own backups for a time after a row is deleted. Each site checks that period before turning this on, and the install guide says how.

## Privacy wording

The install guide's suggested policy line says the dashboard records "no text you type, no form values". That would be untrue on a site that stores entries, so the guide gets a second version for those sites:

> When you send us a form, we keep your name, your company and what you wrote for up to 90 days, together with the pages you viewed on our site and how you found it, so we can review and improve our website. Before we store it, an automatic filter removes email addresses and phone numbers. Your full submission is also sent to our team.

The client approves the final wording, and it goes live before the site starts storing entries.

## Failure cases

| Case | What happens |
|---|---|
| Database down or slow | The form still works. No entry is stored. The lead shows with no name. |
| Code updated before the database migration | Leads are stored as before, A/B version included, without the ID. `saveLeadEntry` returns `not_migrated`. The Name column and the card stay hidden. |
| The visitor refreshes the thank-you page | The ID was already used and cleared, so a second lead has no name. Whether a second lead is recorded depends on the site, as today. |
| The entry was deleted or has expired | The lead shows with no name. |
| Someone sends made-up lead events | They cannot attach to a real person without knowing a random UUID. |

## Limits to respect

- The tracker stays under 4,700 bytes compressed. It is at 4,611 now, so the change has 88 bytes.
- No email address, phone number or IP address in the new table, in logs or in error messages.
- The database change only adds. Running it twice changes nothing.
- No client names in this repository.

## How it will be proven

- Two submissions from the same page in the same second each get the right name.
- Two different people with one shared ID: no name on either lead, and both entries on the Forms page.
- The same ID on two leads of one visitor: the name is on the earliest only. On the leads of two visitors: no name on either.
- A blocked or test entry never puts a name on a lead.
- The entry arriving before the event, and after it, gives the same page.
- A test set of email and phone formats, including several in one message, in a name, in an answer and across the 2,000 character cut.
- A bot-blocked submission leaves only its status and rule.
- The same ID sent twice, and blocked then accepted under the same name, gives one row. Under another name it gives two, and no name on a lead.
- Rows at 87, 88, 89, 90 and 91 days: what the job deletes, and what the pages and the tool show when the job has not run.
- The job runs before every other job, and the warning shows after a run that left rows behind.
- Previews, and a live site with no `CRON_SECRET`, store nothing.
- A read-only key neither lists nor can call the tool.
- With the database refusing connections, and with it hanging, `saveLeadEntry` returns within 2 seconds and does not throw.
- The old database schema with the new code (A/B versions still recorded), and the new schema with an old site.
- Names and messages containing HTML show as plain text.

Each check runs with its rule removed once, to show that it can fail.

## Rollout

1. The core release, 0.22.0. Nothing changes on any site until that site updates.
2. Per site, each with the owner's yes: update the package, run the migration, approve and publish the privacy wording, then add the `saveLeadEntry` call and the `ref`.
3. Before a site turns it on, check four things: the daily run works there, the form's server time limit has 2 seconds to spare after the inbox and CRM calls, the database's backup period, and who holds the full agent keys.

## Left to the builder

File layout, query shape, the exact phone patterns, and how the side panel is arranged within the dashboard's existing components.
