# Remove keywords from the Keyword map and Keywords

Status: design approved by Isaac, 2026-11-25. Size: a small change. Branch: `feat/keyword-removal`. Release: v0.15.0.

## Why

Isaac asked to be able to "remove kws from the keyword map/keywords page", because one site is shown for searches that "aren't relevant at all". On that site 13 of the 31 queries on the map are searches like `site:another-domain.example`, which look automated. With them the map says 16 of 31 in the top 10. Without them it would say 3 of 18. One of them is also one of the three phrases the paid refresh would expand.

Keywords already has Reject. It does not reach the map, and it only works on a stored target, so it cannot touch 12 of the 13.

## Goals

1. **Remove one keyword or a whole topic on the Keyword map, and one keyword on Keywords.** Remove replaces Reject. Both pages show the same Removed list, with Put back. A removed keyword stays out after a sync or a refresh.
2. **Search operator queries are left out automatically** (`site:`, `inurl:`, `filetype:` and similar). The pages say how many.
3. **Removed keywords also leave** new suggestions, prompt ideas and the paid refresh (its seeds, its volume lookups and its ideas). Existing suggestions stay.
4. **Search Console totals and the visibility score do not change.** The Search Console page keeps matching Google, and the score cannot be raised by removing weak keywords.
5. **No database migration.**

## Not goals

- Deleting Search Console rows.
- Rules such as "remove every query that contains a word". A new search on a removed topic can still appear, and the Remove topic confirm says so.
- Removing from the canvas view of the map. The table under the ring is where removing happens.
- Changing the per page queries on the Page map, the Search Console page, the agent's `search_queries`, or competitor gaps.

## Approaches

| Approach | Trade-off |
|---|---|
| **Extend the stored rejected list (picked)** | One list for both pages, no migration, works with what Reject already stored. A removed query that was never a target needs a row of its own, told apart by its empty numbers. |
| A separate table for hidden keywords | A migration on every site, and two lists for a person to manage. |
| Delete the search data | The next sync brings it back, and Search Console totals stop matching Google. |

Isaac picked the first.

## How it behaves

```
Queries
 (44) Installation      9 queries   74   710   3.1   [Remove topic]
      display wall installation     14   410   4.2   [Remove]

Removed (2)
 wall panel recipes                                  [Put back]
 screen saver                                        [Put back]
 13 search operator queries are left out automatically.
```

- **Remove** acts at once and says so ("Removed ... It stays out, even after a refresh."). Put back undoes it, so there is no confirm.
- **Remove topic** asks first, says how many keywords, and says new searches on the topic can still appear. The Other group has no Remove topic, because it is not a topic.
- **Put back** returns a target to the list as it was. A removed query that was never a target simply shows on the map again.
- When every query is removed, the map says so and still shows the Removed list.
- Anyone who can sign in can remove, the same rule as Reject today.
- The agent tool `reject_keyword_target` keeps its name and does the same for any stored Search Console query. The tool count does not change.

## Storage

`a_keyword_targets`, status `rejected`, as today. A keyword that is not a target is stored as `action = 'improve'`, `position NULL`. A real improve target always has a position, so this marks a row made by removing. Put back deletes a marked row and reopens any other.

A keyword is compared lowercased, trimmed, with runs of white space as one space, and is never cut. (`cleanKeyword` cuts at 120 characters, which is why long targets cannot be rejected today.)

## Calls left to the builder

- The low click rate detector keeps its baseline over every query, so removing one keyword never changes what is suggested for another. Only the findings leave out removed keywords.
- A brief built for a page skips removed and operator queries when it lists that page's searches.
- The Removed list shows 12 and opens the rest on request.
