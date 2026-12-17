# AI answers: real formatting and placement scoring

Date: 2026-12-17. Target release: 0.23.0. Status: direction approved by the owner 2026-12-17; this written version is awaiting review.

## What and why

Two faults on Target prompts:

1. **Answers are hard to read.** The engines send headings, lists, tables and links. `readAnswer` in `core/server/monid.ts` joins Google's blocks into plain lines, and never asks ChatGPT, Gemini or Bing for the formatted version they offer.
2. **Being recommended first earns nothing extra.** A check records only whether the website is among the sources (cited) and whether a brand name appears in the text (named). An answer that recommends the business first, but links it through a Google business card, reads "Named" and scores 50. An answer that lists the business as number 1 can read "source 4", which is its place in the list of links.

## Goals

- An answer shows with the headings, bold, lists, tables and links the engine sent.
- Each answer says where the business was placed among the businesses recommended, separately from whether its website was linked.
- First place scores as high as a linked website.
- The prompt score, topic score and visibility score use the same points.

## Not in this release

- A pixel copy of an engine's page: no maps, business cards, images or colors.
- Formatting for answers already stored. Only their plain text was kept.
- New paid checks. The order is read in the call that already reads tone.
- Any change to what "cited" means, or to alerts, suggestions and the losing list, which are about links.

## Formatting

**Asking for it.** ChatGPT, Gemini and Bing requests gain `include: { markdown: true }`. Monid lists the option for all three, and the provider's documentation says it costs nothing extra. Google AI Mode and AI Overviews have no such option, so their blocks are turned into markdown:

| Block | Becomes |
|---|---|
| `heading` | `### text` |
| `paragraph` | a paragraph |
| `list` | `- **title** text` per item, with the colon added after a title that ends in punctuation removed |
| `table` | a markdown table, first row as the header |
| `code` | a fenced block with its language |
| any other type | its text as a paragraph, so nothing is lost |

**Cleaning Google's extras.** Two things in Google's blocks are page furniture: a first heading that is exactly "Shared", and the source cards at the end. A block is a source card only when its text starts with a reference's source and title run together. Both are dropped from the formatted version only.

**Storing it.** A new column, `answer_md`, up to 40,000 characters, cut at a line end. The plain `answer` and `excerpt` stay exactly as they are, because brand matching, competitors and tone read them.

**Showing it.** A small renderer in the dashboard reads a fixed subset: headings, paragraphs, bold, italic, ordered and unordered lists (two levels), tables, links, inline and block code, quotes and rules.

- Everything is escaped first. HTML in an answer shows as text.
- Links are kept only for `http` and `https`. They open in a new tab with `rel="noopener noreferrer nofollow"`. Any other link shows as its text.
- Images show as their alt text and are never fetched.
- Headings start one level below the engine's own heading, so the page outline stays correct.
- A wide table scrolls inside its own box.
- An answer with no `answer_md` shows as it does today.

The sheet shows the first part of the formatted answer, at a fixed height, with "Show the full answer" beneath it.

## Placement

**What it is.** The businesses an answer recommends, in the order it gives them, and the place of this site's brand in that list.

**How it is read.** The tone call already sends each answer to an AI reader for about $0.00015. That call now asks for both, as `{"tone": "...", "picks": ["...", "..."]}`, and is given the whole answer (up to 12,000 characters) in place of the first 600.

- Picks are businesses the answer suggests choosing or calling. A business that is only a source, a product brand, or one the answer warns against is not a pick.
- An answer that recommends nobody, such as one about price, has an empty list.
- At most 10 picks are kept, in order, without repeats.

**What is trusted.** The reader's reply is checked before it is stored. A pick that does not appear in the answer's own text is dropped. The site's place is the first pick that matches a brand name with the same rule as `named`. If `named` is false, there is no place. An answer may contain text that tries to steer the reader; the worst it can do is change the order of names that are already in it.

**Storing it.** Two columns on `a_prompt_runs`: `picks jsonb` (null is not read yet, `[]` is nobody recommended) and `place int` (null when the site is not among them).

**What is not read.** An answer stored without its whole text (from before 0.12.0) gets a tone as today and no placement, because 600 characters can cut a list short. Before the migration nothing extra is read, so no call is paid for that cannot be stored.

**When the read fails**, the row stays null and the answer shows and scores as it does today. The next sweep tries again, within the same 8 day window as tone.

**Answers already stored.** The newest answer of each prompt and engine from the last 8 days is read once, so placement appears without waiting for a new check. A tone that is already stored is kept.

## Scoring

One function gives the points for one answer, and every score uses it:

| The answer | Points |
|---|---|
| Recommends the business first | 100 |
| Links the website | 100 |
| Recommends it second or third | 75 |
| Names it in any other way | 50 |
| Does neither | 0 |
| No answer, or not checked | left out |

An answer gets the highest row that applies, so no prompt or topic score falls because of this change.

- **Prompt and topic scores:** the mean of the points, as now.
- **Visibility score:** its AI part is now the mean of the points. Before, it was the cited share alone, so a mention counted as nothing. The part keeps its 0.35 weight.
- **Past days keep their stored scores.** A note under the visibility chart gives the first day scored the new way: "From Dec 18, AI answers count recommendations as well as links." Without it, the rise would look like a win.

## What the pages say

**The prompt sheet**, for each engine:

- A placement tag: "Recommended 1st of 3", "Mentioned", or "Not mentioned". Before the read: "Named".
- A website tag: "Website cited" or "Website not cited". The approved mockup said "linked". This uses "cited" because every other page, tile and agent tool already uses that word for the same fact.
- One line with the picks in order.
- "Your site is source 4 of 9" stays, in the line about sources.

**Lists, maps and history** have room for one tag: "1st", "2nd" and so on when there is a place, else Cited, Named, Not found or No answer. A placed answer that also cites the website carries a small link icon with the words "website cited" for screen readers.

**Target prompts** gains one tile, "Recommended first", as a share of the answers that recommend anyone. Answers that recommend nobody are left out of it. Cited and Named stay.

**Agent tools.** `get_prompt_detail` gives `place`, `picks` and, with `includeAnswers`, `answerMarkdown`. `list_ai_citations` gives the recommended first share in its summary. Its names for existing fields do not change.

## Rollout

- One migration: three nullable columns on `a_prompt_runs`. The code works before it runs, as it does today for `answer` and `tone`.
- A site that updates sees placement after the next daily job, and formatting as each prompt is checked again (weekly by default).

## What is not known yet

- **The exact shape of each engine's formatted answer.** The documentation was read; no real formatted answer has been seen. The plan's first task captures one per engine, about $0.02 in total, and needs the owner's yes. If a sample disagrees with this design, the design is corrected before the build goes on.
- **Company names missing from Google's lists.** In a stored answer, "Local Options" items have no company names. The published schema gives an item only `title` and `snippet`. The sample shows whether we drop the names or Google's data lacks them. If it lacks them, the list shows without them and nothing is guessed.
- **How well the reader orders businesses.** It is measured on at least 20 stored answers, marked by hand, before release. It must get the site's own place right in at least 18. If it does not, placement does not ship.
