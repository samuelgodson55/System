# Recovered Parts: faster and easier to act on

No schema change, no data change, no API removed – safe on the running application.

## Efficiency
- **Reads only the receipts that matter.** The register used to load an item's entire receiving history to work out which
  receipts the stock on the shelf is made of. The database now returns just those (a running total, newest first, stopping
  once the quantity on hand is explained). Tested on a real PostgreSQL: an item received 400 times holding 3 parts reads 3 rows.
  The result is identical (same FIFO rules, same figures).
- **Builds only the page that is shown.** Per-item department and receipt detail is assembled for the requested page, not for
  every item in the register.
- **Receive form no longer computes the whole register** just to suggest department names: new `GET /api/replaced-parts/departments`
  is one small indexed query.
- Category check and register load now run in parallel.

## Effectiveness
- **Menu badge** on *Recovered Parts* shows how many items have had a part waiting 30+ days (amber; red once any wait reaches
  90 days). One light request, at most once a minute, only when the entry is visible, refreshed immediately after a disposal.
  `GET /api/replaced-parts/summary` now also returns `overdueItems`.
- **No stale results.** Typing in the search box could let a slow older answer replace a newer one; only the latest request
  now updates the screen.

## Verified
Backend 136/136, frontend 35/35, production build OK; the new query was checked against PostgreSQL 16 with the schema applied twice.
