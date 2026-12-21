# Recovered Parts: review and hardening

A line-by-line review of the Recovered Parts feature, checked against a real PostgreSQL 16 (assess → reissue → return →
repair → dispose → complete records, concurrent requests, retries). The core stock logic was already sound: stock always equalled
receipts − issues, every request is all-or-nothing, and two simultaneous requests cannot take the same parts.
The review found a few gaps at the edges. They are closed below.

**No database change, no data change, no API removed or renamed, no new required field. Safe on the running application.**

## Fixed
- **A receipt added back from Faults & Missing could be relabelled as a recovered-parts receipt** (via *Edit details* / *Complete records*),
  which would have pulled that stock into the register. It is now refused with a clear message. The screen never offered this; only a
  hand-made request could.
- **A receipt could be given a date later than the day parts from it were issued, sent for repair or disposed of.** That made the history
  run backwards. It is now refused (an earlier or same-day correction is still fine).
- **A changed "date received" was not in the audit entry.** It is now recorded as *Date received* (from → to).
- **Kit pieces received from a department could carry a reserved source** (the ones only the Recovered Parts / Faults & Missing screens
  may write). `POST /transactions/kit-receive` now refuses them exactly as `POST /transactions` already did. Vendor, Head Office and
  Department are unaffected.
- **Recovered Parts screen: an empty page after acting on the last row of the last page.** The screen now steps back to the last page that exists.

## Tidied (no behaviour change)
- *History* reads the list of outcomes from the same constant as the rest of the feature instead of a second hand-typed copy.
- The register's header figures load the repairer total in parallel with the register instead of after it.
- Two assessment lines for the same receipt in one request now see each other's result (previously the later one was worked out from the old state).
- Removed an unused variable, a duplicated comment block and a stale route comment (`/summary` also returns `overdueItems`).

## The number beside "Recovered Parts" in the menu
**What it is:** the number of *items* (not parts) that have had a part waiting **30 days or more for a decision**. Parts assessed as
*Reusable* are being kept on purpose and are not counted. Amber normally; red once any wait reaches 90 days. It is refreshed at most
once a minute and straight after any action on the page.

**What was wrong, and is now fixed**
- **A part that came back from service was counted as if it had never left.** A part received 40 days ago, reissued and returned today
  showed as "waiting 40 days" and pushed the badge up the moment it came back. The wait now restarts on the day it came back. Older parts
  of the same receipt keep their own clock. "In store for" on the page still reports the real time since receipt.
- **You could not see which items the number counted.** The Recovered Parts page now shows a banner with the same number and a
  **Show them** button that lists exactly those items (`attention=1` on the register; also applies to the export). The badge, the
  banner and the list use one shared rule in the code, and a test checks that they always agree.

No schema or data change; the new `attention` filter and `overdueItems` in the register summary are additions, so an older open browser
tab keeps working.

## Export and paging on Kits & pieces and History
- **Export** (Excel, CSV or PDF) is now on the **Kits & pieces** tab and on the **History** tab, in the page header beside the other
  buttons. It exports everything the search (and, on History, the outcome filter) matches, not only the page on screen: it reads
  the list 200 rows at a time. Kits file: kit, SKU, complete set / piece, piece, quantity, department, equipment, reference,
  handed in by, received, recorded by, in store now, on hold, notes.
- **Paging**: both lists were already paged on the server, 20 to a page, but the page controls disappear when there is only one page,
  so it looked as if there were none. A line now always says where you are ("Showing 21–40 of 63"). A database test checks 45 kit receipts across
  three pages: nothing skipped, nothing repeated, and the export reads the same order.
- Frontend only, plus tests. No API, schema or data change.

## Tests
- `backend/test/recoveredPartsDb.test.js` (new): 12 checks against a real database, covering the points above plus concurrency, rollback,
  repairs and "complete records". **Skipped unless `TEST_DATABASE_URL` is set**, and it refuses any database whose name does not contain
  "test", so `npm test` still needs no database and can never touch live data. How to run it is in the file header.
- Backend 251 pass + 12 database checks (skipped without a test database; 12/12 pass with one). Frontend 165/165. Production build OK.
