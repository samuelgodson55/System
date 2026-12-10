# Recovered Parts – assess, reuse, repair, exchange or dispose

## Why
The register assumed every recovered part was waiting for disposal. Many can be reused or repaired.

## What changed
- **Assess**: each receipt can be marked Reusable / Needs repair / For exchange / For disposal (or split, e.g. 5 reusable + 3 scrap). Existing parts start as "Awaiting assessment" – nothing is assumed.
- **Reissue** (stock operators): only parts assessed as reusable, to a recipient/department. Recorded as a normal issue, so it appears in department history and can be returned with Return Stock. A returned part goes back to "Awaiting assessment" (re-inspect). A hold set on the item itself is respected; a category hold is bypassed for assessed-reusable parts only.
- **Send for repair / Receive back** (new "With repairer" tab): parts leave stock and come back as reusable; beyond-repair parts are recorded as received + disposed in one step.
- **Exchange / Dispose**: as before, but draw on parts assessed for that action (or unassessed); never on parts assessed for something else.
- Actions record exactly which receipt they took from, so department/age are accurate even when the newest parts are reused first. Under a filter, actions apply only to the receipts shown.
- Cards, filters, export ("Recovered parts in store" + Assessment column), History tab (all outcomes), menu badge (ignores parts deliberately kept as reusable).

## Safe upgrade
- Only three nullable columns added to `transactions` (`assessment`, `source_txn_id`, `from_condition`) with `IF NOT EXISTS`; applied automatically at start-up. No data rewritten; older backups restore.
- Existing endpoints and ledger sources unchanged (`/dispose` still takes disposed/exchanged). New: `/assess`, `/reissue`, `/repairs`, `/repairs/:id/return`.
- Deleting a ledger entry that later records were made from (e.g. a receipt whose parts were reissued) is refused with a clear message.
- Verified on a database created by the previous version: register identical after upgrade; full flow, idempotent retries, stock = ledger.

---
# Event reports: quantities as they were issued

Stock is stored in the item's base unit (e.g. packs), so 10 tissues from a 48-piece pack showed as 0.20833333 pk.
- Event page ("Stock Used") and its PDF/Excel/CSV exports now show the units recorded, base unit in brackets:
  `10 pc (0.2083 pk)`, `3 pk`, `2 pk + 10 pc (2.2083 pk)` when both were used. Net used and the period columns read the same way (`2 pk 10 pc (2.2083 pk)`).
- Exports keep two extra columns, "Net used (base qty)" and "Base unit", for anyone who needs the plain number.
- The top cards no longer add packs, pieces and litres into one meaningless "pcs" total; they show Issue entries and Return entries.
- Display only: no stored quantity, API or database change. Items without a smaller unit set up, and kits, look as before.
