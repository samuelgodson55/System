# Issue hold – stop selected stock being issued by mistake

**Problem:** some stock must not be handed out – e.g. *Replaced Parts* (the old parts taken off equipment) that
must sit in store until someone requests them for disposal. Nothing stopped them being issued like normal stock.

## What’s new

- **Hold a whole category** – *Inventory → Categories →* padlock beside a category (e.g. *Replaced Parts*).
  Every item in it, **including items added later**, can’t be issued until the hold is released.
- **Hold or release a single item** – padlock button on the Inventory row and on the item page (**Hold issuing /
  Release hold**), with an optional note (e.g. “Disposal requested by Procurement, ref 1042”).
  An item can be **released on its own** while its category stays on hold – this is the “disposal has been
  requested” step. *Follow category* puts it back under the category’s rule.
- **Clear on screen** – an **On hold** badge (Inventory list, item page, Issue pickers); the Issue button is
  greyed out; held items can’t be picked on *Issue Stock* or added to a *Bulk issue* (typed/scanned/pasted SKUs
  are refused with the reason). Optional **Issue Hold** column in the Inventory column picker/exports.
- **Enforced on the server** – single issue, bulk issue, whole-kit and kit-piece issue all refuse a held item
  (HTTP 409 with the reason). A stale browser tab or a direct API call can’t get round it. A bulk issue that
  contains a held line saves **nothing** and names the line.

## What is *not* affected

- Receiving, returning (stock already out can always come back), editing, deleting, exports, reports, history,
  undo, events and the Event Planner.
- Stock numbers and the ledger are never changed by a hold.
- Only **administrators** can hold or release (staff can’t lift a hold). Staff still see why an item is held.

## Safe for the running app

- **No data is changed.** Eight nullable/defaulted columns are added (`categories.issue_hold*`, `items.issue_hold*`)
  with `ADD COLUMN IF NOT EXISTS`; every existing item and category starts as “not on hold”, so behaviour today is
  identical until you put something on hold.
- The migration runs automatically at container start and is safe to run repeatedly. No new table, so restoring an
  older backup still works (the columns are re-added after a restore, like other additive columns).
- Existing API responses only gain two fields (`issueHeld`, `issueHold`); nothing was removed or renamed.
- Merging a category that is on hold into one that isn’t **carries the hold over**, so items never become
  issuable by accident.

## API (new, additive)

- `PUT /api/categories/:id/issue-hold` `{ held: boolean, reason? }` – admin
- `PUT /api/items/:id/issue-hold` `{ mode: 'hold' | 'release' | 'inherit', reason? }` – admin
- Items: `issueHeld` (effective), `issueHold { held, source: 'item'|'category'|null, reason, mode, categoryHeld, note, setBy, setAt }`
- Categories: `issueHold`, `issueHoldReason`, `issueHoldBy`, `issueHoldAt`

## How to use it for Replaced Parts

1. *Inventory → Categories →* click the padlock next to **Replaced Parts** → add a reason → **Put on hold**.
2. When disposal is requested for a part: open it (or use the padlock on its row) → note the request → **Release for issue**,
   then issue it to whoever is disposing of it as usual.

## Files

- backend: `db/schema.js`, `services/issueHold.js` (new), `services/categories.js`, `services/bulk.js`, `services/kits.js`,
  `routes/items.js`, `routes/categories.js`, `routes/transactions.js`, `test/issueHold.test.js` (new)
- frontend: `components/IssueHoldBadge.jsx` + `IssueHoldModal.jsx` (new), `CategoryManagerModal.jsx`,
  `pages/InventoryList.jsx`, `pages/ItemDetail.jsx`, `pages/IssueStock.jsx`, `components/bulk/BulkStockForm.jsx`,
  `context/InventoryContext.jsx`, `utils/api.js`, `utils/bulk.js`

## Deploying

Docker Compose: `docker compose up -d --build` (the database is kept; the migration adds the columns on start).
Render: redeploy as usual.
