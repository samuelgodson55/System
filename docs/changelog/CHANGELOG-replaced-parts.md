# Replaced Parts register

Parts a department swaps out during a repair come back to the store and wait there until management disposes of them
or exchanges them with the supplier. This update gives that a proper, trackable workflow.

## What is new
- **Receive from a department** – a third source on *Receive Stock* (single and bulk): department (required), equipment,
  work-order reference, handed in by. Stays selected between entries so a repair's parts go in quickly.
- **Stock → Replaced Parts** (new page) – what is waiting, per part: quantity, how long it has waited (colour-coded),
  which departments it came from, and the receipts behind it. Tabs: *Waiting*, *By department*, *Disposed / exchanged*.
  Filter by search, department and age (2+ weeks … 90+ days). Export to Excel / CSV / PDF.
- **Record disposal / exchange** (manager or admin) – select parts, choose *Disposed of* or *Exchanged with supplier*,
  add reference / authorised by. All-or-nothing, safe against double-clicks, bypasses the issue hold (the one legitimate way out).
- **Categories → recycle icon** (admin) – marks a category as replaced parts. Your existing category named
  "Replaced Parts" is switched on automatically the first time this version starts.
- **Complete old receipts** (admin) – parts received before this update show department "Not recorded"; *Add details* fills in
  department / equipment / reference without touching quantities or dates.

## Completing old records (admin)
- **Complete records** button on the Replaced Parts page (shown while any part is "Not recorded"): one screen listing every
  part without a department. Type the department (or apply one department to all blank rows), optionally equipment,
  reference, handed-in-by and the real date received, then save. Rows left blank are skipped, so it can be done in stages.
- It covers both earlier receipts booked without a department AND stock that has no receipt at all ("waiting unknown"):
  for the latter a record is added for the stock already in the store. **No stock figure is ever changed.**
- The real *date received* drives the "waiting N days" figure, so correcting it gives management the true age.
- Single receipts can still be corrected from the expanded row (*Add details* / *Edit details*, now with the date).
- All-or-nothing, double-click safe, audited as `parts.records_completed`. API: `POST /api/replaced-parts/complete` (admin).

## How it fits the existing app (nothing is rewritten)
- No new tables. Three nullable columns on `transactions` (`reference`, `equipment`, `counterparty`) and one on `categories`
  (`track_returns`), all added idempotently – safe on every start and after restoring an older backup.
- Receipts are ordinary `receive` lines (source `department`); disposals are ordinary `issue` lines (source `disposed` /
  `exchanged`, no recipient). Stock still = receipts − issues, Undo / ledger delete work, and disposed parts never appear as
  "out with someone".
- Disposals are left out of *Daily Issues* and *Department History* (they are not hand-outs). They still appear in item history and the ledger export.
- Pending age is worked out FIFO: the stock on the shelf is made of the newest receipts (oldest are assumed disposed first).
  Stock no receipt explains is shown as "not recorded" rather than guessed.
- Receipt history / export now show department, equipment, reference and handed-in-by.
- Audit log: `parts.cleared`, `parts.receipt_updated`, `category.tracking_changed`.

## API
`GET /api/replaced-parts`, `GET /api/replaced-parts/cleared`, `POST /api/replaced-parts/dispose` (manager/admin),
`PUT /api/replaced-parts/receipts/:id` (admin), `PUT /api/categories/:id/tracking` (admin).
`bulk-receive` and `POST /transactions` accept `source: "department"` with `department`, `equipment`, `reference`, `handedBy`.

## Tests
5 new backend tests (FIFO allocation). Backend 136/136 and frontend 35/35 pass; migration verified on a copy of a
database in the previous shape, twice in a row.
