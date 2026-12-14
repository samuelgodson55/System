# Daily Issues: every Export button sits beside its table and says what it exports

## What was wrong
The one **Export** button in the top-right corner of Daily Issues looked like "export this page", but it wrote the
issues **and** the returns of the day in one file. It also sat apart from the **Columns** button even though the
columns ticked there decide what the file contains.

## What changed
- The top-right Export button is gone. Each table now has its own button **beside its Columns button**:
  - **All issues** -> *Export issues* (issue lines only)
  - **Returned to store** -> *Export returns* (return lines only; rows are green in Excel / PDF)
  - **Totals by item** -> *Export totals*
- Each file holds exactly what its table lists: the page search is applied, **every page** is included (not just the
  15 on screen) and the columns follow the shared "Columns" choice.
- The Export dialog now opens with a **"This file will contain"** panel, e.g.
  `Stock issued on Monday, Dec 14, 2026` / `37 issue entries` / `Every page of the table` /
  `Columns: all` / `Returns are not included`. It also names a search, kit-piece lines and any hidden columns.
- Returns files name their people columns correctly (**Returned by**, **Recorded by**); the old shared
  "Issued / Returned by" header and the "Entry" column are no longer needed. Files are named `daily-issues_…`,
  `daily-returns_…` and `daily-items-used_…`.
- Totals CSV/Excel gained a **Return Entries** column (it only counted issue entries before).
- Pager of "All issues" is clamped like the other two tables.

## Combined issues + returns export (restored)
When a day has both issues and returns, a fourth button, **Export issues + returns**, sits beside Columns in the
"All issues" and "Returned to store" headers. It writes the original combined report: both lists newest first
(kit pieces under their kit), an **Entry** column (Issue / Return), a single "Issued / Returned by" column, and the
return rows in green (Excel / PDF; CSV relies on the Entry column). Its dialog says exactly that.

## Other fixes found in the same review
- **Recovered parts, "date received"** (Complete receipt details, Complete records): used the browser's own date box and the
  **UTC** date for "not after today". In the first hour after midnight at UTC+1 (e.g. Nigeria) today could not be chosen,
  and the server then refused it as "in the future". Both screens now use the app's date box with the person's local
  day; the server accepts any day that is "today" somewhere, and never stamps a receipt later than the current moment.
- **Date ranges use the viewer's day:** the item-history export and the Recovered parts history filtered `from` / `to` on
  UTC days while Daily Issues and Department History use the viewer's day. They now take an optional `tz` (the app
  sends it) so all reports agree. Without `tz` the behaviour is unchanged (UTC).

No database change and no deploy step.
