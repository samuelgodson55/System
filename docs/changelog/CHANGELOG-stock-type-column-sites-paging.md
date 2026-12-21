# Daily Issues "Stock type" column + paginated Sites page

## Daily Issues: Stock type column
- New **Stock type** column (Consumable / Reusable / Kit / Kit piece) in both **All issues** and **Returned to store**.
- Turn it on or off from the existing **Columns** button (one shared choice for both tables, remembered in this browser).
  It is on by default; people who already saved a column choice keep their other choices untouched.
- **Exports follow it**: CSV, Excel and PDF include a "Stock Type" column when it is ticked and leave it out when it is not.
- Frontend only: the server already sent each line's item type. No database or API change.
- Files: `frontend/src/pages/DailyIssues.jsx`.

## Sites page: pagination
- Sites are listed 6 per page (a tidy 2x3 / 3x2 grid) with the standard page controls underneath; hidden while there is only one page.
- The page number is kept in the address (`/sites?page=2`), so refresh, Back and shared links keep the place.
- A page number that no longer exists (e.g. after deleting the last site on the last page, or a hand-edited address) falls back to the nearest valid page.
- Order is unchanged (active sites first, then by name). Create, edit, switch, deactivate and delete work as before.
- Files: `frontend/src/pages/SitesPage.jsx`.
