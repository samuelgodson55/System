# Rename: "Replaced Parts" → "Recovered Parts"

## Why
The feature keeps a record of parts that departments return to the store but that were **not originally issued from it**.
"Replaced" described only one cause (a repair) and read like a fault resolution; "Returned" would be confused with
*Return Stock* (items that were issued and come back). **Recovered Parts** says what the store did – took the part back on record.

## What changed (wording only – no data or behaviour)
- Sidebar entry, page title, breadcrumbs, empty states, category badge / tooltips, receive-form hints, export titles and file names
  (`recovered-parts-….xlsx/csv/pdf`), audit-log labels and server messages now say Recovered Parts.
- New address `/recovered-parts`. The old `/replaced-parts` (and `/replaced`, `/replaced-part`) **redirect** to it, keeping any
  query string, so bookmarks and shared links keep working.
- A new category called "Recovered Parts" is also switched on automatically on a brand-new database (the old names still are).
- README gained a short section.

## Deliberately NOT changed (so nothing already in use can break)
- Database: no migration. `categories.track_returns`, `transactions.source` values (`department`, `disposed`, `exchanged`) untouched.
- API: `/api/replaced-parts/*` endpoints unchanged (a browser still running the old page keeps working during a deploy).
- Audit action keys (`parts.cleared`, …) and old audit entries unchanged; their stored text keeps the old wording as history.
- Your existing category named "Replaced Parts" keeps its name and tracking; rename it under Inventory → Categories if you wish.
- Source file names (`ReplacedParts.jsx`, `replacedParts.js`) – see the note at the top of `frontend/src/utils/replacedParts.js`.

## Verified
Backend 136/136 and frontend 35/35 tests pass; production frontend build succeeds.
