# Added: export button on Receive Stock → Receipt history

Additive only. No database migration, no change to existing reports, endpoints or stored data.

## What users get
Receipt history now has **CSV**, **PDF** and **Columns** buttons (same as the other reports).
- It exports exactly what the list shows: the current search, or the single item when the list
  is filtered to one item.
- CSV / PDF first ask for an optional date range ("Received between"); "All time" is the default.
- CSV is complete (streamed, no row limit); PDF is capped at 5,000 rows with a notice, like other reports.
- The file starts with a short overview (receipts, items, head office vs vendor, vendors, first/latest
  receipt) and the filters used. Times are shown in the viewer's time zone.
- Columns: Date, Time, SKU, Item, Line, Kit Piece, Quantity, Unit, Received From, Vendor,
  Recorded By, Notes, Transaction ID.
- Also appears on Reports & Exports (Movements tab) as "Receipt history".

## Why a new dataset instead of reusing the ledger export
The transaction ledger export ignores the search box, so a filtered screen would have exported
everything. `receipts` applies the same search as the on-screen list (item name/SKU, kit piece, vendor,
recipient, notes, recorded by) with `%`, `_` and `\` matched literally.

## Safety
- Read-only SELECTs, scoped to the request's site (another site's receipts can never appear).
- Only top-level receipts, like the screen (a kit's piece lines are not double counted).
- Same authentication and validation as other exports (bad dates, ids, time zones, columns -> 400).
- Large exports are read in keyset-paginated batches of 1,000 (no memory spike, no duplicates).

## Files changed
- backend/src/services/exports.js (new `receipts` dataset, filter, overview)
- frontend/src/components/ReceiptHistory.jsx (export buttons)

## Deploy
`docker compose up -d --build backend frontend`. Roll back by redeploying the previous images.
