# Fix: editing a consumable's total quantity saved a different number

No database migration. No stored data is modified on deploy. Backend only; no API shape change.

## Cause
Edit Item sends the typed figure as `totalQuantity`. The server turned it into the in-store
figure by subtracting what is "out" (issued minus returned per recipient). Consumables are used
up, never out (the list and item page already show 0 out for them), but the edit still counted
every past issue as out. Typing 100 for an item with 30 issued saved 70, and the screen showed 70.

## Fix
- routes/items.js (PUT /items/:id): for consumables the outstanding amount is 0, so the
  saved in-store quantity equals the number typed. Reusable items and kits are unchanged.

## Notes
- Existing quantities are not touched; only new edits are affected.
- Deploy: `docker compose up -d --build backend`. Roll back by redeploying the previous backend.
