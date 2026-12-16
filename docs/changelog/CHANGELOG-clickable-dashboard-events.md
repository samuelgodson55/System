# Dashboard: clickable events + efficiency and logic fixes

## What changed
- **Upcoming & Active Events** cards on the Dashboard are now links. Clicking one opens that event's page already scrolled to **Stock Used for this Event** (`/events/:id#stock-used`). The whole card is the click target, shows a hover/keyboard-focus state, and has a "View stock used →" hint.
- Dashboard event cards are ordered: active first, then upcoming by start date (previously database order). Missing location / end date no longer leave blank lines.

## Logic fixes
- **Stale dashboard numbers**: the refresh trigger was "item count + total quantity", so an issue from one item and a receive into another (same total), or editing a reorder level, left Low Stock and Recent Activity out of date. It now also tracks the sum of squares and reorder levels (`stockStamp`).
- **Event page showed "No stock has been issued" and 0 totals while still loading**, or after a failed load. It now shows a loading skeleton, the error, and "–" in the summary cards.
- **Event pages can no longer show or export incomplete figures (the old 5,000-line cap is gone).** The event page used to download at most the newest 5,000 ledger lines and add them up in the browser, so a very busy event silently lost its oldest lines: net used could read too low or negative, and exports were short. Now:
  - **Stock Used, entry counts and the three summary cards** are summed by PostgreSQL over *every* line (`GET /api/events/:id/usage`). The answer is one small row per item / kit piece / period / unit, so it is exact and fast however large the ledger grows. Per-piece kit lines are still excluded so nothing is counted twice.
  - **Transaction Log** is paged on the server (`GET /api/events/:id/transactions?limit=&offset=` -> `{ transactions, total }`, at most 1,000 per page) and shows the exact total.
  - **Exports** of the log read every page when you confirm the export and are only produced if the number of lines received equals the server's total. If lines change while reading, the read is repeated once; if it still cannot be proven complete, the export stops with a message instead of writing a short file. The "Stock Used" export uses the exact database totals.
  - The old no-parameter call `GET /api/events/:id/transactions` still works for older open browser tabs and API users and now returns **every** line (it used to cut at 5,000).
- Export file names for an event's stock used / log now replace spaces with underscores consistently.

## Efficiency fixes
- Event page: "Stock Used" aggregation and entry counts are memoised (no longer recomputed on every keystroke in the search box); items are looked up from a Map rather than scanned per row.
- Dashboard / Activity / Receive history: item lookups use a Map; the stock fingerprint is computed once per items change instead of every render.
- Event log export no longer filters the ledger by date twice.

## Files
Frontend: `utils/eventLinks.js`, `utils/eventLedger.js` (new, with tests), `utils/api.js`, `pages/Dashboard.jsx`, `pages/EventDetail.jsx`, `pages/ActivityPage.jsx`, `components/ReceiptHistory.jsx`.
Backend: `services/eventUsage.js` (new, with tests), `routes/events.js`.

## Deploy
No database change (the existing `idx_transactions_event_created` index serves the new queries). Redeploy **both** the backend and the frontend: the new event page needs the new `/usage` and paged `/transactions` endpoints. Deploy the backend first; browser tabs left open on the old version keep working because the old call is still supported.
