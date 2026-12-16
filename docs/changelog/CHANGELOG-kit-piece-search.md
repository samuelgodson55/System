# Kit piece search + kit stock efficiency

No database migration. Rebuild backend and frontend (`docker compose up -d --build`).

## New
- **Inventory page: "Search pieces inside kits and tool sets" box** (shown when any kit has a piece list).
  Lists only the kits holding a matching piece and opens them showing just those pieces, with
  *what is left in store* (`x in sets + y loose`) and, if ticked, Issued Out. Every word must match, any order,
  capitals/accents ignored. It combines (AND) with the normal search, category, type and low-stock filters,
  is kept in the address bar (`?piece=`), and the Excel / CSV / PDF export lists only the pieces found.
  The normal search behaves as before (a kit that matches by its own name stays collapsed).
- **Kit page ("What is in the kit"): the search box is always there.** It used to appear only for kits of
  more than 10 lines, so a 10-line kit (e.g. the 10-piece screwdriver set) had none. It now uses the standard
  search box with a clear (x) button and says "N of M pieces match".

## Faster
- **Inventory search no longer re-reads every item on each keystroke / render.** Text is normalised once per item list
  (`utils/kitSearch.js`); before, every row and every kit piece was tokenised and lower-cased several times per render
  (`ownMatch` / `matchingPieces` / `hasAll` were called per row, per piece, per render).
- Exports built the row list 2-3 times (once for the count, again for the data); now once.
- **Kit stock writes: one statement instead of two per piece.** Returning, receiving, issuing pieces, repacking and
  fault take-outs wrote each piece's loose count and then touched the kit again, per piece (a 10-piece kit = 20 queries).
  `setLooseMany()` writes all pieces in one UPDATE and touches the kit once. Same results, fewer round trips inside the
  row-locking transaction, so kits are locked for less time.

## Files
backend: services/kits.js, services/faultStock.js, test/kitLoose.test.js
frontend: utils/kitSearch.js (new), utils/search.js, utils/exportSummary.js, pages/InventoryList.jsx, pages/ItemDetail.jsx, test/kitSearch.test.js
