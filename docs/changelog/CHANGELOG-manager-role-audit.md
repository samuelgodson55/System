# Manager role: audit and fixes

A review of the manager role found one release-blocking bug and several gaps between what the screens showed and what the API allowed. All are fixed; nothing else changed for admins or staff.

## Bugs fixed

1. **Managers could not use the app at all (blocker).** Only admins were allowed to choose a site (`X-Site-Id`); a manager has no site of their own, so every stock route answered `403 NO_SITE_ASSIGNED`. Managers now choose their site like admins do (`requireSite`). `GET /api/sites` also returned an empty list for them, so the site switcher never appeared; managers now get every site.
2. **Issue-hold buttons were admin-only on the Inventory page**, although the API (and the changelog) give them to managers. Managers now see the padlock on each row, and a *Categories* button that opens a **hold-only** view (no rename, merge, add or remove, which stay admin tasks).
3. **Managers were shown actions that always failed with 403:** Receive / Issue links on the Dashboard, the Issue link on every inventory row, item page and kit piece, *Repack into sets*, *Add Item*, *Start a count*, *Submit for review*, and counting an open count. These are now hidden for managers.
4. **Managers could still write through the API** where the screens said otherwise: create item, create category, repack a kit, start a stock count, submit a count, edit lines of an open count. These now require staff or admin (`requireStockOperator`).
5. **Welcome tour taught managers things they cannot do** (Issue Stock, "Add Item") and told staff that only administrators approve counts. Managers now get their own tour step; the issue step is limited to staff and admins.
6. **Users export** labelled managers with a site name or blank instead of "All sites", and counted managers as "Other roles". It now shows Admins / Managers / Staff.
7. **Types and wording:** the `User.role` type listed only admin and staff; "until an administrator releases it" now says manager or administrator.

## Design decision: who counts stock

Staff and admins **take** a count (start, count, submit). Managers and admins **review** it (adjust lines in review, send back, approve, cancel). A manager can therefore never approve a count they took themselves. Staff cannot touch a count once it is in review.

## Code quality

- One source of truth for role rules: `services/accounts.js` (`isAdmin`, `isManagerOrAdmin`, `canOperateStock`, `canSwitchSites`), used by the auth middleware, site middleware, sites route, exports and stock counts. The frontend mirrors it in `utils/permissions.js` and `hooks/usePermissions.js`; pages no longer compare `user?.role === '…'` by hand.
- Tests: `backend/test/roles.test.js` (role matrix, middleware answers, count-line rules) and `frontend/test/permissions.test.js` (helpers, visible screens per role, tour steps per role).

## Safe to deploy

No schema change, no new dependency, no API shape change. Admin and staff behaviour is identical, except staff and admins keep counting rights and managers lose the ability to count. Rebuild both images (`docker compose up -d --build`).
