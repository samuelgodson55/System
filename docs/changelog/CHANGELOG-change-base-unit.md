# Admin: change an item's base unit even though it has stock history

## Problem
Once an item had any ledger line, *Counted in (base unit)* was locked for good. A wrong choice at set-up (tissue counted in
pieces that should have been packs, oil counted in pieces instead of litres) could only be fixed by creating a new item and
losing the history.

## What changed
- **Edit Item (admin, item with history):** a *Change unit…* link opens a dialog. Pick the new unit; if the item's own unit
  conversions already say how the two relate (1 Pack = 48 pieces) nothing more is asked, otherwise type the ratio (either way
  round). A **preview** shows the new stock figure and how many history lines will be converted. *Convert and switch* then does it.
- **What is converted, in one all-or-nothing database transaction under the item's row lock:** stock in store, reorder level,
  the quantity on every ledger line, fault / missing records, and recovered-parts decisions (reuse / repair / exchange / dispose).
  Every unit factor of the item is re-expressed against the new base unit. The old base unit stays available as an ordinary unit
  (1 piece = 1/48 pack, kept as an exact "48 per pack").
- **History keeps reading the way it was typed:** "100 pieces", "2 packs" are untouched (`unit_id` / `unit_quantity`). A line that
  had no unit (it meant "the base unit") is pinned to the old base unit so its meaning cannot shift.
- **Safety checks:** the preview is produced by the very code that converts (then rolled back); a screen that is out of date is
  refused; double-clicks cannot convert twice; the rule *stored quantity = typed quantity x unit factor* is measured on every line
  before and after and the whole change is rolled back if it holds for fewer lines. Results within rounding dust of a whole number
  snap to it (5 packs + 1 piece = 241 pieces, not 240.9999999984).
- **Screens that were open during a conversion cannot write in the old unit.** Each browser remembers a "units version" (read before it
  loads its data) and sends it with every change. A conversion raises the version; a change from an older screen is refused with
  *"An administrator has just changed how an item is counted…"* (409 `UNITS_CHANGED`), the screen reloads itself, and what the person
  typed stays in the form. A conversion first waits for every change already running and holds back new ones until it is done, so a
  change can never be half-way through while the unit changes. Older browsers that send no version are unaffected.
- **A stock count cannot start in the middle of a conversion** (both take the same short per-site lock; whichever comes second sees the
  other's committed result).
- **Refused with a clear message:** kits (counted in whole sets / pieces), an item inside a stock count that is open or in review,
  a ratio that contradicts the item's own conversion, past entries in the new unit that disagree with the ratio, and any result too
  large or too small to store.
- **Audit trail:** new entry type *Item base unit changed (history converted)* with before / after and counts.
- Item page: the faults panel and the count-adjustments panel reload after a unit change, each under its own distinct React key.
- Stock-count adjustments on the Item page now show their own unit (closed counts are never rewritten).
- API: `POST /api/items/:id/change-base-unit` (admin) `{ fromUnitId, toUnitId, oldPerNew? | newPerOld?, dryRun? }`.
  The ordinary `PUT /api/items/:id` still refuses a unit change when there is history, exactly as before.

## Safe to deploy on the live system
- One additive, idempotent schema step: `items.reorder_level` and `item_faults.quantity_affected` are widened from 4 to 10 decimals
  (the same step already taken for stock). Existing values are kept exactly. It runs by itself on start.
- Nothing is converted until an administrator confirms an item; no existing data is rewritten by the update itself.
- Old browser tabs keep working (all additions are new routes / optional fields).

## Deploy
```bash
docker compose up --build -d backend frontend
```
Rollback: redeploy the previous zip (a conversion already made can be reversed by converting back, or by restoring a backup).

## Notes
- Take a backup before converting an important item (Backups page).
- The gate that makes a conversion wait for changes already running lives in the backend process, which is how the app runs (one
  backend). If you ever run several backend copies, the database locks still keep every conversion itself consistent; only the
  "a change is mid-flight at the exact instant" guarantee would then be per copy.
- The Dashboard "Units in Stock" total adds every item's stock number, so it mixes units (unchanged behaviour).
- Tests: `backend/test/baseUnitChange.test.js` (35: real PostgreSQL via `TEST_DATABASE_URL`, including both interleavings of a count
  start and a conversion), `frontend/test/unitsEpoch.test.js`, `frontend/test/siblingKeys.test.js` (fails if two neighbouring React
  elements share a key), `backend/e2e/base-unit-change.e2e.mjs` (51 checks through the real HTTP API, including 50 stale writes racing
  a conversion) and `backend/e2e/browser-base-unit-change.py` (two real Firefox sessions, admin converts while a staff screen is open).
