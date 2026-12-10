# Events page: search, status filter and paging

## What changed
- **Search bar** (name, location, description, status; several words in any order).
- **Status filter** chips: All / Upcoming / Active / Completed, each with a count.
- **Paging**: 12 events per page with the shared Pagination control; changing page scrolls back to the top of the list.
- While searching/filtering: "N of M events", and a "No events match" message with a "Clear search and filter" link.
- Search, filter and page are kept in the address bar (shareable link, Back button, refresh keeps your place). The page
  can never point past the last page (e.g. after deleting the last event on a page).
- The Events export button now follows the chosen status filter (it has its own date range as before).
  With "All" selected nothing changes.

## Changed files
- `frontend/src/pages/EventsPage.jsx` only. No backend, database or package changes; the full list still loads in one call as before.

## Deploy
`docker compose up -d --build frontend`. Roll back by redeploying the previous zip.
