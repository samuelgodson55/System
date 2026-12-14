# Update: missing & unaccounted stock, merged into the Faults page

## What's new
- **One register, three kinds.** The *Faulty Items* page is now **Faults & Missing** (`/faults`, same address, same menu spot).
  Tabs: **All · Faults · Missing · Unaccounted**. Each kind has its own colour and wording.
  - **Fault**: broken or damaged (exactly as before).
  - **Missing**: an item or kit piece that is gone (lost, not brought back after an event, ...).
  - **Unaccounted**: a gap nobody can explain yet (e.g. a piece short after a count).
- **Return it when it turns up.** A missing / unaccounted record has a **Return** button:
  *Found* or *Replaced* (both mean it is back in the store), *Written off*, or *Recorded in error*.
  It can be returned **in part**: return 2 of 5 and the other 3 stay on the list as still missing; the 2 are kept as a closed
  record (who brought them back, when, notes). Anything closed can be **reopened**.
- **Report a problem** now starts with the kind. Kit pieces can be chosen, and "Last seen with / where" records who had it last.
- **Everywhere else it shows up:** menu badge (red when anything is missing or out of service; hover for the split), dashboard
  banner, item page panel (now "Faults, missing & unaccounted"), per-item pills on the inventory list ("2 missing"),
  and the warning on **Issue Stock** (missing pieces are listed, so nobody counts them as in the set).
- **Reports & Exports:** the register export is now *Faults, missing & unaccounted register*, with a **Type** filter,
  a **Type** column, a **Returned By** column and a "Records / Open - missing / Open - unaccounted" overview.

## Safety (nothing in use changes)
- **No new table.** Two additive columns on the existing `item_faults` table: `kind` (default `'fault'`, so every existing
  record stays a fault exactly as it was) and `returned_by`. The `resolution` CHECK is widened to also allow `found`.
  All of it is idempotent in `db/schema.js`, runs on start-up, and is re-applied automatically after a backup restore
  (an older backup restores cleanly). A failure there raises a warning and never stops the app.
- **Stock and the ledger are never touched.** Like faults, these records are informational. *Returning* an item records
  that it is back; it does not add stock. If the count was lowered when the item went missing, put it back with a stock
  count or *Edit* on the item (the Return dialog says so).
- **Existing numbers keep their meaning.** In `/api/faults/summary`, `usable`, `unusable` and `unusableQty` still describe
  faults only; missing / unaccounted are counted in new fields (`missing`, `unaccounted`, `faults`), and `open` is everything
  that still needs attention. Old links (`/faults?status=resolved`, `#faults` on an item) still work.
- Partial returns run in one database transaction with the row locked, so two people returning the same record at once cannot
  both succeed or double-count.
- Missing / unaccounted records are stored as "unusable" and can never carry a workaround; their kind cannot be changed after
  they are reported; a fault still cannot be partly resolved.

## Deploy
`docker compose up --build -d` (the backend applies the schema on start; data in `pgdata` is kept).
Rollback: redeploy the previous zip. The two extra columns are ignored by the older version; records that were
marked *Found* would then simply show as unrecognised on the old page, so close them on the new version first if you roll back.

## Files
Backend: `db/schema.js`, `routes/faults.js`, `services/faultKinds.js` (new, pure rules), `services/exports.js`.
Frontend: `pages/FaultsPage.jsx`, `components/FaultCard.jsx`, `FaultFormModal.jsx`, `FaultResolveModal.jsx`, `FaultBadge.jsx`,
`IssueFaultWarning.jsx`, `ItemFaultsPanel.jsx`, `utils/faultKinds.js` (new), `utils/faults.js`, plus small wording / wiring edits in
`Layout`, `Dashboard`, `BulkStockForm`, `ExportsPage`, `CommandPalette`, `navigation.js`, `tourSteps.js`, `highlight.js`.
Tests: `backend/test/faultKinds.test.js`, `frontend/test/faultKinds.test.js`.
