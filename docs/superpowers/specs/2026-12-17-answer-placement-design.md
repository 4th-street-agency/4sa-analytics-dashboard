# AI answers: real formatting and placement scoring

Date: 2026-12-17. Target release: 0.23.0. Status: approved by the owner 2026-12-17. Corrected the same day from real answers: 3 paid samples and 38 past Google runs (see "What the samples showed").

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

Google AI Overviews also send a `link` on list items and `reference_indexes` on paragraphs and items. Each becomes a citation link after the text, once per address. AI Mode sends neither, so its sources stay in the sources line only.

**Cleaning Google's extras.** These apply to the formatted version only:

- A first heading that is exactly "Shared" is dropped.
- A last list is the source cards, and is dropped, only when no item has a title and every item's text contains the start of a reference's title (its first 24 letters and digits, case and spaces ignored).
- A phrase of 12 or more characters repeated back to back is kept once, and the space before a comma or period is removed. Both come from links in Google's page.
- **Missing company names.** Google's feed leaves the name out of some business entries. When a paragraph starts with a street address, and exactly one reference's snippet starts with or contains the same number and street, that reference's title goes before the paragraph in bold. In any other case nothing is added, because it would be a guess. A name added this way counts as named, so a site recommended in such an entry can get its place.

**Tables count as text.** Today a table's words are lost from the plain text too, so a business named only in a table reads "Not found". The plain text now has one line per row, with cells separated by " | ".

**Storing it.** A new column, `answer_md`, up to 40,000 characters, cut at a line end. Apart from tables, the plain `answer` and `excerpt` stay as they are, because brand matching, competitors and tone read them.

**Showing it.** A small renderer in the dashboard reads a fixed subset: headings, paragraphs, bold, italic, ordered and unordered lists (two levels), tables, links, inline and block code, quotes and rules.

- Everything is escaped first. HTML in an answer shows as text.
- Links are kept only for `http` and `https`. They open in a new tab with `rel="noopener noreferrer nofollow"`. Any other link shows as its text.
- Images show as their alt text and are never fetched.
- Headings start one level below the engine's own heading, so the page outline stays correct.
- **Citations show as small chips.** Engines write a citation as the page's whole title, often several in a row. A link whose text is the title of one of the answer's sources shows as a chip with the domain, and the title on hover and for screen readers. Any other link shows its own text.
- An ordered list keeps its starting number, because ChatGPT puts details between numbered businesses. An item is nested only when it is indented at least two spaces more than its parent, because Bing's indents are uneven.
- Link text may hold brackets, and an address may hold parentheses.
- A wide table scrolls inside its own box.
- An answer with no `answer_md` shows as it does today.

The sheet shows the first part of the formatted answer, at a fixed height, with "Show the full answer" beneath it.

## Placement

**What it is.** The businesses an answer recommends, in the order it gives them, and the place of this site's brand in that list.

**How it is read.** The tone call already sends each answer to an AI reader for about $0.00015. That call now asks for both, as `{"tone": "...", "picks": ["...", "..."]}`, and is given the whole answer (up to 12,000 characters) in place of the first 600. It gets the formatted version when there is one, without the link addresses, because the structure shows the order.

- Picks are businesses the answer suggests choosing or calling. A business that is only a source, a product brand, or one the answer warns against is not a pick.
- **The order is where each business is first recommended, reading from top to bottom.** The opening sentence counts, so a business named there is first even when a later list starts with another.
- A business given only as the source of a price or a fact is not a pick.
- When an answer is about one business and speaks well of it, that business is the only pick.
- An answer that recommends nobody, such as one about price, has an empty list.
- **A business described without its name is still counted.** Google's feed leaves some names out, so the reader gives `null` in that place. Without it, a business listed fourth would read "1st".
- At most 10 picks are kept, in order, without repeats. `null` entries may repeat.

**What is trusted.** The reader's reply is checked before it is stored. A pick that does not appear in the answer's own text is never kept, but it holds its place as `null`. Leaving it out would move every business after it up, so a site could read "1st" when it is second. This way a wrong name can only make a place read too low. The site's place is the first pick that matches a brand name with the same rule as `named`. If `named` is false, there is no place. An answer may contain text that tries to steer the reader; the worst it can do is change the order of names that are already in it, or push one down.

**Storing it.** Two columns on `a_prompt_runs`: `picks jsonb` (null is not read yet, `[]` is nobody recommended, a `null` entry is a business the answer did not name) and `place int` (null when the site is not among them).

**What is not read.** An answer stored without its whole text (from before 0.12.0) gets a tone as today and no placement, because 600 characters can cut a list short. Before the migration nothing extra is read, so no call is paid for that cannot be stored.

**When the read fails**, the row stays null and the answer shows and scores as it does today. The next sweep tries again, within the same 8 day window as tone. Failed reads are common (see below) and are not billed, so the daily job runs again the same day while answers are left unread and the last run read at least one, up to the existing limit of 12 runs a day.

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
- **Past days keep their stored scores.** A note under the visibility chart gives the first day scored the new way: "From Dec 18, AI answers count recommendations as well as links." Without it, the rise would look like a win. The note shows only while the chart still has a day scored the old way.

## What the pages say

**The prompt sheet**, for each engine:

- A placement tag: "Recommended 1st of 3", "Mentioned", or "Not mentioned". Before the read: "Named".
- A website tag: "Website cited" or "Website not cited". The approved mockup said "linked". This uses "cited" because every other page, tile and agent tool already uses that word for the same fact.
- One line with the picks in order. A `null` pick reads "a business the answer did not name".
- "Your site is source 4 of 9" stays, in the line about sources.

**Lists, maps and history** have room for one tag: "1st", "2nd" and so on when there is a place, else Cited, Named, Not found or No answer. A placed answer that also cites the website carries a small link icon with the words "website cited" for screen readers.

**Target prompts** gains one tile, "Recommended first", as a share of the answers that recommend anyone. Answers that recommend nobody are left out of it. Cited and Named stay.

**Agent tools.** `get_prompt_detail` gives `place`, `picks` and, with `includeAnswers`, `answerMarkdown`. `list_ai_citations` gives the recommended first share in its summary. Its names for existing fields do not change.

## Rollout

- One migration: three nullable columns on `a_prompt_runs`. The code works before it runs, as it does today for `answer` and `tone`.
- A site that updates sees placement after the next daily job, and formatting as each prompt is checked again (weekly by default).

## What the samples showed

- **ChatGPT, Gemini and Bing** send `result.markdown` beside `result.text`, with headings, lists, tables and inline citations. The reported cost was $0.0028, $0.0024 and $0.0024, no more than the price on file.
- **Bing** writes phone numbers as `tel:` links. These show as text.
- **Google AI Mode** starts every answer with "Shared" and ends with source cards. Some business entries have no name in the blocks; the published feed does not carry it there.
- **Google often gives no answer.** Of 96 Google runs on Dec 16 and 17, 38 had one. Empty runs are free, and a check already tries three times.

## How well the reader does

Measured on 2026-12-17 with the shipped instruction and code, on 37 cases marked by hand before the reader was written: 35 places in real answers from ChatGPT, Gemini, Bing and Google, and 2 answers that recommend nobody.

- **36 of 37 right.** The pass mark was 90%. The last case got no reply in 8 tries, so no answer that was read was placed wrongly.
- **The provider fails often.** The first try got a reply for 14 of 34 answers. Since Dec 11, 141 of 392 calls to it succeeded. The failures are its own ("Gemini refused to respond", or 503) and cost nothing. Tone has had the same gaps since it shipped.
- A site with its own `OPENAI_API_KEY` or `GEMINI_API_KEY` reads through that key instead. That route was not measured.
