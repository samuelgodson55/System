# Update: one "Export" button + Excel (.xlsx) everywhere

## What changed for users
- Every pair of **CSV** / **PDF** buttons is now a single **Export** button.
- Clicking it opens a dialog: pick **Excel (.xlsx)**, **CSV** or **PDF**. Where the report has dates
  (Inventory, Item history, Event transactions, Transaction ledger, Events, Faults, Receipts…) the
  same dialog also has the date range. The last file type used is remembered on that device.
- Applies app-wide: Inventory, Item detail history, Event detail (stock used + transaction log),
  Daily Issues (day list + totals by item), Dashboard, Events, Units, Activity, Faulty Items,
  Receipt history, Stock currently out, and Reports & Exports.
- The **Columns** picker on server reports still works and now applies to Excel too.

## Excel files
- Sheet 1 holds only the table (frozen header row, filter buttons, sensible column widths, numbers kept
  as numbers) so it can be sorted / pivoted straight away. Kits are bold with their pieces underneath,
  as in the PDF.
- Sheet 2, "Report info", holds company, site, filters, date range and the report overview.
- Text is always stored as text: SKUs like `0012` keep their zeros and values beginning with `=`, `+`,
  `-` or `@` are never run as formulas.

## Files
- NEW `frontend/src/utils/xlsx.js` – small built-in Excel writer. **No new npm packages**; `package.json`
  and `package-lock.json` are unchanged.
- NEW `frontend/src/components/ExportButton.jsx` – the single button (+ dialog).
- CHANGED `frontend/src/components/ExportDialog.jsx` – now chooses the file type (and date range if asked).
- CHANGED `frontend/src/components/ServerExportButtons.jsx` – one button; adds Excel.
- CHANGED `frontend/src/utils/export.js` – adds `exportToXLSX`, `exportRowsToXLSX`, `tableWriters`.
- CHANGED pages: InventoryList, ItemDetail, EventDetail, DailyIssues (+ wording on ExportsPage, SettingsPage).
- CHANGED `backend/src/routes/exports.js` – optional `?limit=N` on the JSON rows endpoint (default
  unchanged at 5,000; Excel asks for up to 100,000, hard maximum 100,000). CSV is still unlimited.

## Notes
- Excel files are built in the browser. If a report has more than 100,000 rows the Excel file holds the
  first 100,000 and says so; use CSV for everything.
- Compression uses the browser's built-in `CompressionStream` (all current Chrome / Edge / Firefox /
  Safari); older browsers get a larger but still valid file.

## Migration
None. No schema change, no data change, no new packages. Rebuild as usual
(`docker compose up --build -d`); the `pgdata` volume is not touched. The old
`/api/exports/...` calls behave exactly as before. Roll back by redeploying the previous zip.
