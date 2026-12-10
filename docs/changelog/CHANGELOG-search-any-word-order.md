# Search: words in any order, everywhere

**Rule now used by every search box:** each word typed must appear somewhere in the record, in any
order and in any field. Capitals (and, in the browser, accents) are ignored.
"drill cordless" finds "Cordless Drill"; "ladder 5" finds "5-Step Ladder"; "ali plumbing" finds
Ali in the Plumbing department. A word that appears nowhere hides the row.

## One shared implementation per side
- **Browser** – `frontend/src/utils/search.js`: new `makeMatcher(query)` / `matchesAllWords(query, fields)`.
  `usageSearch.filterBySearch` and the command palette use the same tokenizer.
- **Server** – `backend/src/middleware/validate.js`: new `wordSearchClause(params, term, clauseFor)`
  (SQL, one parameterised `ILIKE` group per word, joined with AND), `matchesAllWords` and `searchWords`
  (in-memory). Max 8 words of 100 characters each per search, so a pasted paragraph cannot build a huge query.
  `%`, `_` and `\` typed by a person match literally. Nothing is ever concatenated into SQL.

## Searches updated
Server-side: Inventory list, Receipt/transaction history, Faults list, Outstanding (per-item balances
for items and kits, and the "everything out" overview incl. kit pieces), Recipients pick-list,
and the matching Reports & Exports filters (inventory, receipts, faults) so a downloaded report
contains exactly what the screen shows.
Browser-side: Recipient combobox, Bulk stock picker, Fault form item picker, Return by item,
Kit return pieces, Dropdown (`Select`) filter, Item detail kit pieces, Receive stock (items + pieces),
Issue stock (items + pieces), Inventory list (kit pieces), Daily Issues (issues and returns),
Events, Stock Used / Totals by item.

## Bug fixed on the way
Report exports did not escape `%` / `_` in the search text (they acted as wildcards); they are now literal,
like the on-screen lists.

No database change, no new dependency, no API shape change.
