# Highlighted reports

## What changed for people using the app
- **Daily Issues now shows what was returned that day**, highlighted in green: a green "Returned" tile in the
  summary, a green "Returned to store" table under "All issues" (kit returns expand to their pieces, same as issues),
  and in the exports (PDF / Excel) the returned lines are green rows with a short colour key under the title.
  Search covers returns too. "Totals by item" is unchanged (issues only).
- **Other reports now colour what needs attention** (PDF and Excel; CSV cannot hold colour):
  - Inventory / Reports page "Inventory": out of stock = red, low stock = amber, quantity issued out = blue.
  - Low stock list: red (nothing left) / amber (at or below reorder level).
  - Stock currently out: last issued over 14 days ago = amber, over 30 days = red.
  - Transaction ledger, Item history, Event stock: the Type cell is coloured (return = green, issue = amber,
    receive = blue); returns in item history / event stock / daily issues also tint the whole row.
  - Faults register: open = red, "usable with a workaround" = amber, resolved = green, open 30+ days = red.
  - Stock used per event: returned quantities green. Events: active = blue, completed = green.
  - Kit contents: none in store = red, pieces out = blue.
- Every coloured report lists its colour key (PDF: under the title; Excel: on the "Report info" sheet).

## Changes to know about
- Daily Issues **CSV / Excel table** has one new LAST column, `Entry` (Issue / Return), and now includes the day's return
  lines. The PDF/Excel report layout has a new last column "Entry" and its "Issued By" heading reads
  "Issued / Returned By". Existing column positions are unchanged.
- PDF: the kit-piece arrow now prints as "-" (it was printing as "?").

## Changed files
- Backend: `routes/transactions.js` (`GET /api/transactions/daily`: same query now reads issues and returns;
  `entries` is exactly what it was, a new `returns` array is added. Old browser tabs ignore it).
- Frontend: new `utils/highlight.js`; `utils/export.js` and `utils/xlsx.js` (optional `highlights` option, new
  colour styles appended after the existing ones); `utils/exportSummary.js` (optional extra figures);
  pages `DailyIssues`, `InventoryList`, `ItemDetail`, `EventDetail`; `components/ServerExportButtons.jsx`.

## Safety
- No database change, no migration, no new packages, no change to stock logic or to any write endpoint.
- Highlighting is optional everywhere: a report with no rule, a rule that fails, or a column left out in the Columns
  picker is simply exported plain, exactly as before.
- Deploy: `docker compose up -d --build backend frontend`. Roll back by redeploying the previous zip.
