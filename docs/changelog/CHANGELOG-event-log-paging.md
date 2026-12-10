# Event page: paged Transaction Log + small fixes

## What changed
- **Transaction Log is now paged** (15 rows per page) with a "Showing 1–15 of N transactions" line and the shared Pagination control. The page no longer grows endlessly. Changing page scrolls back to the top of the log. The page resets when you open another event and can never point past the last page.
- **CSV / PDF export still covers every transaction** (all pages, within the date range chosen); only the on-screen table is paged. Buttons are disabled when there are no transactions.
- **Loading and error states** for the log (previously a failed fetch left "No transactions" showing, and the previous event's rows could linger while the next loaded).
- **Pagination component**: buttons are `type="button"`, have aria-labels, `aria-current` on the active page, and sit in a `<nav>` (benefits every page that uses it).
- **Backend (events.js)**: `GET /events/:id` and `GET /events/:id/transactions` are now limited to the active site, matching the other event routes (an event id from another site returns 404 / no rows). Transaction ordering also has an `id` tiebreaker so rows with identical timestamps keep a stable order across pages.

## Changed files
- `frontend/src/pages/EventDetail.jsx`
- `frontend/src/components/Pagination.jsx`
- `backend/src/routes/events.js`

## Deploy
`docker compose up -d --build backend frontend`. No database or package changes. Roll back by redeploying the previous zip.
