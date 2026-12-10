# Efficiency pass and bug clean-up

## Faster
- **API responses are gzip-compressed** (item list is ~10x smaller). Streamed exports and backups are excluded.
- **Fewer queries per request:** the site lookup done on every stock request is cached for 5 s
  (cleared immediately when a site is created/edited/deleted or a backup is restored).
- **Item list and transaction list** run their COUNT and page query in parallel instead of one after the other.
- **Bulk issue / receive** writes all ledger lines in one INSERT (was one query per line).
- **Category dropdowns:** `GET /items/categories` no longer opens a write transaction + advisory lock on every
  call; it only does so when a category is actually missing.
- **Indexes:** dropped seven redundant ones (idx_transactions_item, idx_transactions_created, idx_items_sku,
  idx_items_name, idx_items_site, idx_items_category, idx_transactions_event) which only slowed down every
  stock booking; added lower(btrim(category)), (item_id, created_at DESC) and (event_id, created_at DESC).
  Applied automatically by the idempotent migration on next start.
- **Frontend:** the app loaded items/units/events/categories **twice** on every page load (the background
  `/auth/me` refresh swapped the user object and re-triggered the load). Now keyed on the user id.
- Auth, Branding and Inventory context values are memoised, so unrelated state changes no longer re-render every
  consumer; unit lookups are O(1).

## Fixed
- Transaction list `to=` date filter dropped entries in the last second of the day; it now includes the whole day.
- Kit outstanding view: component ordering was O(n^2) (indexOf inside a loop).
