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

## Fix: "Show columns" menu no longer clipped / running off the page

- **Cause:** the menu was positioned inside the table's card, which uses `overflow-hidden`, so the bottom of the list
  (and the Reset / Select all buttons) was cut off, especially on the "Returned to store" table at the bottom of the page.
- **Fix:** `components/ColumnPicker.jsx` now draws the menu in a portal (like `Select`), anchored with
  `hooks/useAnchoredMenu.js`. It stays inside the screen, flips upwards when there is more room above, scrolls inside
  itself, and keeps the Reset / Select all footer visible. Esc / click-outside close it and return focus to the button;
  the button reports `aria-expanded`. Props are unchanged, so every table that uses it is fixed at once.
- **Daily Issues:** the "Returned to store" header no longer puts buttons inside the `<h2>` and wraps cleanly on narrow
  screens; on-screen quantities such as `16 pc (= 0.33333333 pk)` are rounded to the 4 stored decimals and may wrap
  instead of being cut off. Exports still carry the exact figures.
- Browser-only change: no database, API or saved-column-choice changes. Build and all 172 tests pass.
