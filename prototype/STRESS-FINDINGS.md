# Stress-test findings, 2026-10-21

Four testers drove the prototype in headless Chromium. Reports and screenshots are in `/private/tmp/claude-501/-Users-isaacwinters/ce78c996-f990-4fd2-9549-db3ef70004b0/scratchpad/stress-{operator,a11y,owner,chaos}/`. Fix status is tracked per item.

## Operator (desktop, Team)
- O1 BLOCKER Tall sheets (New funnel, New test) cannot be scrolled to Save with the mouse at 1440x1000: the sheet is taller than the 860px app frame.
- O2 BLOCKER Tests keyed by name: duplicate names crash Tests ("reading 'rate'") and Stop stops every same-name test. Key by id; reject duplicate names.
- O3 MAJOR Funnel editor: typing in a target field then clicking Pin or Add step loses the click (redraw on blur). Step target edits throw: invalid selector '.fx-step[data-i="1"] .'.
- O4 MAJOR Renaming a sample funnel switches its figures to the estimate (5.6% to 16.9%). Only step changes should do that.
- O5 MAJOR Suggested step targets are not saved; Highlights then says every step is on target while the funnel is under.
- O6 MAJOR Summary and Leads Target cards: headline is the lead rate, not the pinned funnel's rate; no funnel name; a 2-step pinned funnel shows no steps.
- O7 MAJOR New test build prompt omits goal, audience and lift; keyboard split change leaves prompt at 50% and plan stale; double period.
- O8 MAJOR Add person with digest on does not appear on the Email digest page.
- O9 MAJOR Revoke a token then create one with the same name: never shows in the table.
- O10 MINOR Funnel validation silent: overall target 0, negative or blank coerced; step target 0 or blank becomes 1%, no way back to the suggestion; 150 becomes 100; "Visited the site" can move below a later step; duplicate steps allowed.
- O11 MINOR Unpinning the pinned funnel silently pins another.
- O12 MINOR With a sheet open: period change leaves preview stale; Back leaves sheet over another page; switching to Client leaves a team sheet usable.
- O13 MINOR People: googlemail.com and protonmail.com accepted as domains; x"y@ accepted; case not normalised; "Last sign-in Invite sent today"; Add person days Mon to Fri vs Digest Mon to Sun.
- O14 MINOR Token closed with Escape not shown until navigation; "Add a key in Settings" goes to #/settings not Connections; cap shows "$7.5".
- O15 MINOR Pick B text promises a build prompt on finished cards that is not there; Remove waiting test has no confirm; "0 days running".

## Accessibility
- A1 BLOCKER Menu items and chevrons are not focusable; no aria-current or aria-expanded; collapsed children exposed; chevron spans fail aria-prohibited-attr.
- A2 BLOCKER Same as O1.
- A3 BLOCKER Phone drawer: focus stays on the menu button; Escape does not close it.
- A4 MAJOR Sortable headers not keyboard operable; no scope; .tblwrap scrollers not focusable (hidden columns at 320px).
- A5 MAJOR Focus drops to BODY after saving a sheet, after segmented re-renders inside a sheet, after Add step, after every route change.
- A6 MAJOR Charts: no text alternative or hidden table, pointer-only tooltips; stacked series 1 and 2 under 3:1 against the card.
- A7 MAJOR Split slider: arrow keys change value but not aria-valuetext or the plan.
- A8 MAJOR Period buttons and .lseg buttons expose selection only by class: add aria-pressed (or radio semantics) and arrow keys.
- A9 MINOR Sheet errors: no aria-invalid or aria-describedby; focus stays on Save after an invalid email.
- A10 MINOR Contrast: .logo 4.46:1, .pill.bad 4.35:1, heatmap wire button 4.37:1.
- A11 MINOR axe empty-table-header (ai/reads, improve/recordings, settings/agents); heading-order (search/research, ai, improve/ideas); label-content-name-mismatch on recording rows.
- A12 MINOR Menu items 34 to 36px tall (44px touch target).
- A13 MINOR 320px reflow: improve/heatmaps scrolls 78px sideways, leads/emails 24px; traffic/sources segmented control hides 115px.
- A14 POLISH No custom focus ring; card link names read the whole card; nav badges unlabeled; background not inert under sheets.

## Owner (phone, Client)
- W1 MAJOR Lead log disagrees with breakdowns (sources, email pages, call hours and dates) and a lead changes date across periods; "newest 25 of 42" with no Show more.
- W2 MAJOR Small-sample rule applied on some pages but not others (Summary tiles vs group pages); "24%" hardcoded.
- W3 MAJOR Target card 2.4% vs pinned funnel 2.1% (same as O6).
- W4 MAJOR Paid keyword visitors (445) exceed Paid Search visitors (341).
- W5 MAJOR Wide tables cut off columns on phones with no scroll cue (Google search, Page speed, Sources, lead log). Spec: tables become two-line rows below about 640px.
- W6 MAJOR Digest setting does not persist across navigation; no Saved feedback.
- W7 MAJOR Team-only Settings sub pages listed to the client.
- W8 MINOR Period not in the URL (#/leads?p=7 ignored).
- W9 MINOR Parts do not sum to totals by one in several places (pages vs leads, deltas vs headline, sources vs leads at custom lengths).
- W10 MINOR Calls and Emails claims not supported by ties (busiest hour or day), share stated on 3 taps.
- W11 MINOR AI index crawls 758 on Pages AI reads vs 377 on AI crawlers.
- W12 MINOR Tap targets under 44px (menu button, period buttons, chevrons, segmented, crumb, text links); 11px axis labels.
- W13 MINOR Custom range: one day rejected; chosen dates shown nowhere; 2-day axis "Oct 19, Oct 19, Oct 20".
- W14 POLISH Jargon for owners (utm_term, Medium, Referrer, Variants, site-change workflow, Later phase); research card tells the client it "bills the client"; gray small-sample delta shows the flat glyph beside "Up 6"; 90D charts say by day but plot weeks; translucent drawer; "See the idea" lands at the top of Ideas; Isaac's digest row shown to Grant; organic leads showing a search keyword.

## Chaos
- C1 MAJOR Custom ranges: lead parts and channel totals off by one (lane B).
- C2 MAJOR Target card 2.4% vs funnel 2.1% vs its own steps 5.0% (lane B, with O6).
- C3 MAJOR "24%" lead change fixed; per-type changes do not sum to the total change (lane B, with W2).
- C4 MAJOR Double click on Save test creates duplicates; removal and stop act on every same-name test (lanes A and D).
- C5 MAJOR Double click on Create token skips the one-time view; re-created token never listed (lanes A and E).
- C6 MINOR Sheets stay open after navigation and role change (lane A, with O12).
- C7 MINOR AI totals drift by one between tiles, platforms, crawler table and chart (lane B).
- C8 MINOR Odd deep links: #/leads/constructor, #/traffic/hasOwnProperty crash, unknown routes inconsistent (lane A).
- C9 MINOR Funnel editor step row wraps its remove button (lane C).
- C10 MINOR Long unbroken names and long deltas or pills overflow cards (lanes A, C, D, E).
- C11 MINOR Save off screen on short viewports; sheets sized to the frame, not the viewport (lane A).
- C12 POLISH Weekly charts titled "by day"; 2-day axis repeats a date (lane A).
- C13 POLISH Menu badges static (lane A).
- C14 POLISH Stacked sheet Escapes; focus lands on BODY after a delete (lane A).
- C15 POLISH Idea copy fixed to 28 days (lane B).
- C16 POLISH Email check accepts quotes and angle brackets (lane E).
- Held up: no injection anywhere, no NaN or dashes on 31 routes in 7 periods, Custom range validation, rapid period and width switching, back and forward.
