# Item page: paged kit list and paged history

## What changed
- **"What is in the kit"** shows 10 pieces per page (shared Pagination component). Kits with more than 10 lines also get a "Search pieces…" box. Page resets on search / item change.
- **Issuance, Receiving & Returns History** is now paged on the server (10 rows per page). Only the visible page is downloaded, instead of up to 2,000 rows on every stock change. Total count comes from `withTotal=1`.
- The piece filter (All / Whole kit / one piece) is now applied by the server so paging and counts stay correct.
- **CSV / PDF exports** still cover the whole history in the chosen date range (and piece filter): they fetch all rows on demand in chunks of 2,000. The dialog shows "Preparing…" while it loads.

## Changed files
- `backend/src/routes/transactions.js` – new optional `piece` query param (`whole` or a component id, validated). Default behaviour unchanged.
- `frontend/src/pages/ItemDetail.jsx`
- `frontend/src/components/ExportDialog.jsx` – accepts async `onConfirm`, busy state; other callers unaffected.

## Deploy
`docker compose up -d --build` (backend + frontend). No database changes.
