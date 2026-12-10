# Manager role: view, reports and approve

## New role: **manager**

Managers sit between staff and admin. They oversee the operation without performing day-to-day stock movements.

### What managers can do
- View inventory, events, faults, activity, dashboard and all reports / exports
- Switch between sites (same as admins)
- Approve stock counts (close submitted counts, reopen, cancel)
- Put items or categories on issue hold / release holds
- Record faults and add events (same as staff)
- Use the rest of the app in a read-oriented way (profile, units list, etc.)

### What managers cannot do
- Issue, receive or return stock; add items; start, count or submit a stock count (menu items hidden; API returns 403)
- Edit or delete items, events, categories, recipients
- Manage users, sites, settings or **database backups** (still admin-only)

### Staff and admin behaviour
Unchanged. Existing accounts keep working. Admins remain the only ones who can create or promote managers.

## How it is enforced
- **Server:** new `requireManager` and `requireStockOperator` middleware. Stock mutation routes (issue / receive / return / bulk / kit / undo) use `requireStockOperator`. Stock-count close / reopen / cancel and issue-hold routes use `requireManager`. Backups, users, settings and sites stay `requireAdmin`.
- **Database:** the `users.role` CHECK is widened to `('admin', 'manager', 'staff')` by an idempotent migration on startup. No data rewrite.
- **Screens:** Receive / Issue / Return are hidden from the menu and command palette for managers; direct URLs show Access Denied. Stock-count and issue-hold buttons appear for managers. Users page offers the new role when creating or editing accounts.

## Safe to deploy
- Additive only. Existing admin and staff sessions and tokens continue to work.
- No new dependencies. Rebuild frontend and backend images (`docker compose up -d --build` or your usual Render deploy). The schema migration runs on container start.
- After deploy, create a manager account from **Users** (admin only) and assign the role.
