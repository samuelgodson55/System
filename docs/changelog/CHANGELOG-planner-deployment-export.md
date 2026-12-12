# Event Planner: download the cleaning deployment (who is stationed where), as Excel, PDF or CSV

## What you get
On **Plan an event > Locations in use**, the cleaning deployment card has a **Download sheet** button. It opens the app's usual Export dialog with all three file types, built from exactly what is on screen (ticked locations, estimates, shared teams, allowance):

| File | What it holds |
|---|---|
| **Excel** (.xlsx) | A workbook. **Deployment**: the printable sheet (a row per duty post, the locations in use it covers, headcount per shift, M / F restroom attendants, zone subtotals, zone managers, totals, and "1. ____" lines to write names). **Roster**: one row per person per shift with an empty **Name** column to type into (frozen header, filters). **Gaps & notes**: only when something was estimated, suggested but not ticked, added from a shared team or allowed for. **Report info**: event, overview figures, how to use the file, colour key. Set to print one page wide on A4 with the header row repeated, a title header and "Page x of y". |
| **PDF** | The printable deployment sheet with the same columns and name lines under each shift, the app's usual branding and overview tiles, header row repeated on every page. Becomes A3 when there are many shifts. |
| **CSV** | The roster: one row per person per shift (Zone, Duty post, Location in use, Role, Shift, Shift hours, Slot, Name), the shape rostering tools and spreadsheets import. |

Names: PDF and the Excel Deployment sheet have **write-in lines** (a post with 4 people shows 1.-4. per shift; more than 12 shows "+N more"). The Excel Roster and the CSV have a **blank Name column** to type into. A shift with nobody (a team that works days only) shows a dash, never an empty cell.

Estimates and allowances are **coloured and labelled** (amber), shared teams blue, with a colour key; suggested-but-not-ticked locations are listed in the notes and never counted. The totals are always added up from the rows and compared with the planner's own figure; if they ever differed the file says so instead of hiding it (tested: 96 / 192 for the full building, 27 / 54 and 34 / 30 for your Main Bowl + Entrance D example with allowance and roving restock).

## Done the careful way
- **One model, three views** (`utils/deploymentSheet.js`, pure): every format carries the same figures. The Excel workbook is assembled in its own pure module (`utils/deploymentWorkbook.js`) so it is testable without a browser.
- **Reuses the app's export code** (branding, file names, the Export dialog, PDF and CSV writers), so these files behave like every other export. Spreadsheet-formula protection holds: CSV prefixes dangerous cells, Excel stores all text as text (no formula cells), markup is escaped (tested with hostile names).
- **Existing exports are untouched.** The Excel writer gained an optional `print` setting that is off by default; the old and new writer were compared on the same workbook and produce identical files (also a test). `ExportDialog` / `ExportButton` gained an optional `hints` prop (per-type descriptions); without it they look as before.
- **No database, server or API change; nothing is saved or sent.** The file is built in the browser from what is on screen.
- **Light.** The writers load only when a file is requested (about 5 KB gzip); the planner's own code grew by about 1 KB.
- Failures never break the planner: an unusable request returns a sentence the dialog shows ("tick at least one location that has duty posts"), a writer failure keeps the dialog open with a message.

## Files
Frontend (new): `utils/deploymentSheet.js`, `utils/deploymentWorkbook.js`, `utils/deploymentExport.js`, `components/planner/DeploymentExport.jsx`, `test/deploymentSheet.test.js`, `test/deploymentWorkbook.test.js`, `test/fixtures/deploymentCalcs.json` (real backend output)
Frontend (edited): `utils/xlsx.js` (optional print setup), `components/ExportDialog.jsx` and `ExportButton.jsx` (optional `hints`), `components/planner/CleaningDeployment.jsx` (the button), `pages/EventPlanner.jsx` (passes the plan and event details)
Backend: none.

## Tests
Frontend 88 (23 new), backend 180 (unchanged), production build passes. Real files were also generated from the backend's own output and opened: the PDF rendered and read back, the workbook loaded with openpyxl (sheets, numeric cells, freeze panes, filters, print titles, fit-to-width) and printed through LibreOffice without repair, plus hostile text, four shifts and a 30-person post.

## Deploy / roll back
Deploy as usual (`docker compose up -d --build`); nothing to set up. Roll back by redeploying the previous zip.

## Notes
- The fixture `test/fixtures/deploymentCalcs.json` is real output of the backend calculation; regenerate it if the calculation changes (see the note inside).
- Totals in the Excel sheets are values, not live formulas, matching the rest of the app's exports.
- Possible later: a supervisor-facing per-zone page (one zone per sheet) and a column for contact numbers.
