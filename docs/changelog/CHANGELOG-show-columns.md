# "Show columns" on the wide tables

Tables with many columns now have the same **Columns** button the Inventory list already had: tick the columns you
want, untick the ones you don't. The choice is remembered per table in the browser.

| Screen | Table(s) |
|---|---|
| Item page | Issuance, Receiving & Returns History |
| Daily Issues | All issues + Returned to store (one shared choice) |
| Event page | Stock Used for this Event, Transaction Log |
| Users | Accounts list |
| Stock Count | Counts list |
| Dashboard (admin) | All sites |

(Inventory list and Department history already had it.)

- Nothing changes until someone hides a column: every table starts exactly as before.
- Key columns (item / name / date / quantity / actions) are locked on so a row is never left meaningless.
- "Reset to default" and "Select all" in every picker.
- **Exports follow the columns you chose.** CSV, Excel and PDF from the item history, Daily Issues (issues and returns) and the
  event page (Stock Used and Transaction Log) leave out the columns switched off. Extra export-only columns (SKU, Unit,
  Entry …) are always included, and with nothing hidden an export is exactly what it was before. The picker says so.
  (`utils/tableColumns.js`, with tests.)
- Browser-only (no database or server change). Shared pieces: `components/ColumnPicker.jsx`, `hooks/useColumnChoice.js`
  (checks a saved choice against the current columns, so a renamed or new column can never break a table).
