# Faults & Missing: optional stock deduction and add-back

Every stock change is a tick box, unticked by default. Without a tick, everything behaves as before.

| When | Tick | Offered for |
|---|---|---|
| Report or Edit | Also reduce stock by N | missing, unaccounted, out-of-service faults (not faults still usable) |
| Resolve / Return as written off | Also reduce stock by N | records that have not taken stock off yet |
| Resolve / Return any other way | Also add N back to stock | only what that record took off |
| Reopen | Also take N off stock again | records that added stock back |

## Rules
- Each movement is a ledger line (`faulty`, `missing`, `unaccounted`, `restocked`) with no recipient, so nobody shows as
  holding it. These lines are left out of Daily Issues and Department History.
- Those lines are corrected from Faults & Missing only (their notes can still be edited).
- Staff and admins can tick; managers can still record problems, without changing stock.
- Stock taken off: the quantity cannot be edited below it, and an open record cannot be deleted.
- Kit pieces come from loose stock first, then a set is opened; adding back re-forms sets.
- Every movement is in the audit log. The register export has a new **Stock** column.
- Old records are untouched (nothing taken off). Do not tick for pieces that are issued out, or already counted off.

## Deploy
Back up first (Backups page), then `docker compose up --build -d`. The database change is additive and runs on start:
`item_faults.stock_held`, `item_faults.stock_returned`, `transactions.fault_id`.

Rolling back: the previous version runs on the upgraded database. It shows the new lines as ordinary issues / receipts
and does not protect them, so avoid editing or deleting them there.
