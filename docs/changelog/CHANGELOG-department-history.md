# Department history report

Before: to answer “what did the Generator department collect last month?” you had to open each item’s history and collate issues and returns by hand.

## What’s new

- **Department History** (`/department-history`) — interactive period report:
  - Filter by date range (presets: today, last 7/30 days, this month, all time), department, stock type (consumable / reusable / kit), and movement (issue / return / both).
  - Summary cards per stock type with issued and returned quantities and line counts; click a card to filter to that type.
  - Paginated ledger of matching issues and returns with item, quantity, recipient, department and source.
  - Export the current page as Excel, CSV or PDF.
  - When no department is selected, chips show departments that were active in the period so you can drill in quickly.
- **Transaction ledger export** (Reports & Exports) now also accepts **department**, **item type** and **search** filters (same meaning as the new report).
- Sidebar entry **Department History**; also linked from Reports & Exports. Legacy paths `/department`, `/dept-history`, `/departments` redirect here.

## Safety

- Additive only: new API route, new page, extra optional filters on an existing export.
- No schema change and no migration. Existing screens and APIs are unchanged.
- Site-scoped like the rest of the ledger (uses the active site).

## API (new, additive)

- `GET /api/transactions/department-history`
  - Query: `from`, `to`, `tz`, `department` (exact, case-insensitive), `itemType`, `type` (`issue`|`return`), `search`, `page`, `limit`
  - Response: `{ summary: { consumable, reusable, kit, total }, departments, entries, total, page, limit, … }`

## Files

- backend: `routes/transactions.js` (new route), `services/exports.js` (ledger filters + dataset metadata)
- frontend: `pages/DepartmentHistory.jsx` (new), `App.jsx`, `components/Layout.jsx`, `utils/navigation.js`, `utils/api.js`, `pages/ExportsPage.jsx`

## Follow-up fixes (bug review)
- **Receipt history search regression:** the new ledger `search` filter was also applied to the Receipt history export, on top of its own search, so searching by vendor or "recorded by" returned nothing. Receipts no longer pick up the ledger-only search / item type / department filters.
- **Kit lines double counted:** a whole-kit issue/return logs a kit line plus one line per piece; the report added sets and pieces together and listed both. The report now counts the kit line once (piece lines of a whole-kit movement are part of it); pieces moved on their own are still listed.
- **"(no department)" chip did nothing** (it cleared the filter). It now filters to lines with no department (API: `department=(no department)`, also accepted by the ledger export).
- **Refresh button did nothing** (it re-set the same URL). It now reloads the report.

## Second review: search, export and missing pieces
Checked against a real PostgreSQL database (issues, returns, whole kits and kit pieces, with every filter combined).

### Bug fixed
- **Ledger export overview was silently empty** whenever *Item type* or *Search* was set (its query lacked the item/piece joins the filters use). Fixed; the overview now shows for every filter.

### Search and filters
- Search now also matches **department, event name and who recorded it** (before: item, SKU, recipient, notes, piece). Every word must match somewhere, in any order. Placeholder says so.
- The department box no longer reloads the report on every keystroke: it follows ~0.4 s after typing stops (picking a suggestion or chip is instant).
- **Clear all filters** button; **Show all N** on the "Active in this period" chips (was capped at 12).
- The report and its export now share one filter (`departmentHistoryFilter`), so screen and file always agree.

### New
- **Export everything that matches** (Excel, CSV, PDF, with the column picker). Before, only the 40 lines on screen were exported. New export `department-history` (also listed in Reports & Exports): date, time, movement, stock type, SKU, item, piece, quantity, unit, recipient, department, source, event, performed by, notes. Returns are highlighted, CSV streams without a row limit.
- **By item view** (toggle next to the line count): one row per item (or kit piece) with issued, returned and **net still out**, line count and last movement. This answers "what does Generator still have?" at a glance. API: `view=items`.
- Summary cards: reusable shows **Still out**; kits show whole **sets** and, separately, pieces moved on their own (they were added into one number). The Total card shows line counts, not quantities of different units added together.

### Tests
- `backend/test/departmentHistory.test.js` (filter placeholders, site scope, kit lines, no-department, search wildcards).

## Choose the columns; shorter pages
- **Columns button** on the Movements table (next to Refresh): tick the columns to show, including two hidden by default: **Notes** and **Performed by**. "Item" is always shown. Reset returns to the default set; the choice is remembered in this browser.
- Page size reduced from 40 to **15** lines, so less scrolling.
- Frontend only: no API or database change. (The Export button's own Columns picker is separate and controls the exported file.)
