# Daily Issues: "Totals by item" shows what went out and what came back

Columns: **Item** (SKU underneath) | **Type** | **Issued** | **Returned**.

- Issued = stock issued on that day; Returned = stock returned to the store on that day (blue).
- There is deliberately **no "Net used" column** (unlike an event): a day is only a slice, so a return
  of stock issued on an earlier day would show a misleading negative figure. Outstanding balances
  live on "Stock currently out" / "Return Stock".
- An item returned today but issued earlier is listed with 0 issued and the note
  "Returned today (issued earlier)".
- Kit pieces issued on their own show as "piece"; units appear beside every figure.
- The table follows the page search, has its own any-order search ("Issued for matches" when the
  matches share a unit), and also appears on days that only had returns.
- Exports (CSV / Excel / PDF): SKU, Item, Type, Issued, Returned, Unit (CSV adds Issue Entries and
  Return count in the summary). Returned quantities are green in Excel / PDF.

Front-end only: no server, database or API change.
