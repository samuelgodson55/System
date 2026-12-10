# Stock Count (physical count, e.g. month end)

**Where:** sidebar → *Stock Count* (`/stock-count`).

## How it works
1. **Start a count** (any user): date, optional category, blind on/off (default on – counters don't see the system quantity).
2. **Count**: type the quantity on the shelf per item, Enter moves to the next; saved automatically. Items out on issue are not part of the count.
3. **Submit for review**. Differences appear (system vs counted). Uncounted items are left unchanged.
4. **Administrator reviews**: recount if a figure looks wrong (first count is kept), choose a **reason** for every difference
   (direction is checked: “Lost” can't explain a surplus; “Other” needs a note).
5. **Approve & post** (administrator only): all adjustments are posted in one transaction and the record is locked. Cancel/reopen available to administrators.

## Safeguards
- Adjustment = counted − system quantity *at the time the item was counted*, applied to the live quantity, so receipts/issues made
  during the count are never overwritten. Flagged “Stock moved since it was counted”.
- One active count per site. A closed count is read-only history (name/SKU/unit are copied into it).
- Adjustments never touch the receive/issue/return ledger, outstanding balances or reports; they are stored in `stock_counts` /
  `stock_count_lines` (who, when, why, quantity before and after) and shown on the item page under *Stock count adjustments*.
- CSV and Print of the count; summary by reason.

## Files
Backend: `db/schema.js` (2 tables, created automatically), `services/stockCounts.js`, `routes/stockCounts.js`, `index.js`, `test/stockCounts.test.js`.
Frontend: `pages/StockCountsPage.jsx`, `pages/StockCountDetail.jsx`, `components/ItemCountAdjustments.jsx`, `utils/stockCount.js`, plus nav/route/api wiring.

## Verified
Unit tests (5), a full flow against a real PostgreSQL (blind hiding, uncounted, reasons, movement during count, close, lock, cancel,
idempotent schema), and the screens in a headless browser. Existing databases upgrade automatically on start.

## Review fixes
- Deleting an item no longer removes its line from past counts (the line keeps its copied name and the posted adjustment).
- A count started just after midnight in a time zone ahead of UTC (e.g. Lagos) is no longer rejected as "in the future".
- Count rows use a stable key, and deleted items show as "(deleted)" and cannot be edited.
- Note: a site that has any stock-count history cannot be deleted (deactivate it instead), like sites with items or events.

## Efficiency and robustness pass
- Saving a count sends back only that one line (before: the whole sheet on every Enter). The summary is worked out on screen, so a
  reason change no longer reloads the count.
- Each row keeps its own typing state and is memoised; 200 rows are drawn at a time with "Show more" (search/filters still cover all items).
- Saving a count reads the item quantity without locking it, so counting never blocks issuing.
- "Approve & post" is enabled only when every difference has a valid reason (same rule as the server, including direction).
- Counted quantity accepts plain numbers only (no `true`, `[]`, `0x10`, `1e3`).
- Large differences (≥ 10 units and > half of the system quantity) are flagged for recount.
- Known limits: items added after a count starts are not in it; counts are in the item's base unit; staff can start a count
  but only administrators can approve or cancel it.

## Exports now follow the app's standard
- The count page uses the shared **Export** button and dialog (Excel / CSV / PDF), like Inventory and Item history, with the
  branded header, "Report overview", filters line and colour key (shortage red, surplus blue, no reason yet amber) via
  `highlightsForStockCount` / `stockCountOverview` / `stockCountTable`. Files are named like the other exports.
- A blind count that is still open exports as a blank **count sheet** (no system quantities) for counters to fill in on paper.
- The separate CSV and Print buttons were removed (PDF replaces Print).
