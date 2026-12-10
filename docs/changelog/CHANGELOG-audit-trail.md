# Audit trail for admin / manager operations

**Admin → Setup → Audit Log** now answers "who changed what, and when" for every privileged change.

## What is recorded
Every entry holds: when, who (name, username, role), what was done, the record it was done to, the site, a plain sentence
(`summary`), a **before → after** table for edits, extra details, and the IP address / browser.

| Area | Recorded |
|---|---|
| Users & access | account created / role, name or site changed / password reset / removed; wrong admin password when confirming; recovery codes generated or used; admin/manager changing their own username or password |
| Sites | created, renamed / deactivated, deleted |
| Items | edited (field-by-field, incl. units and kit pieces), deleted (and how many ledger lines went with it), issue hold set/released (manager or admin) |
| Categories & units | renamed / merged, deleted, issue hold changed; units created / changed / deleted |
| Events, faults | event edited / deleted; fault record deleted |
| Stock records | ledger line deleted (what it said, and that stock was corrected) |
| Stock counts | line changed during review, sent back, **approved (with every stock adjustment)**, cancelled |
| Recipients | edited, merged, department renamed / merged |
| Settings, backups, exports | branding changed; backup created / uploaded / downloaded / restored (incl. failed) / deleted; users export, audit export and the full-database export downloaded |

Saving without changing anything writes nothing. Passwords, hashes, tokens and recovery codes are never stored (fields are
whitelisted, and anything secret-looking is also stripped automatically).

## Design
* **Append-only.** One `audit_log` table; a database trigger refuses UPDATE, DELETE and TRUNCATE, even for the app itself.
* **Atomic.** The entry is written in the same transaction as the change: no change without a record, no record of a change
  that did not happen. If the audit write fails, the change is rolled back. Things that cannot share a transaction
  (files on disk, failed password checks) are written best-effort and any failure is logged loudly.
* **Self-contained.** No foreign keys; names are copied in, so entries still read correctly after the user, item or site is
  renamed or deleted.
* **Survives a restore.** Restoring a backup would normally rewind the trail. The restore now sets the audit entries aside and
  puts back every entry the backup did not have, then records the restore itself.
* **Admins only.** Only administrators can open it (managers perform audited actions themselves). To open it to managers change
  `canViewAudit` in `backend/src/services/audit.js` and `frontend/src/utils/permissions.js`. The API is read-only; there is
  no route to add, edit or delete entries.
* **Hard to forget.** `backend/test/audit.test.js` fails if any admin/manager route that changes data does not write an audit
  entry, or if an action is used but not declared.

## Using it
Filters: period, area, action, person, outcome (e.g. "Failed attempts only"), free-text search. Click an entry for the
before/after table and details. "All changes to this record" shows one record's full history; admins also get a **Change
history** button on every item. Export CSV / Excel / PDF with the same filters (Reports & Exports → Audit log). The full-database
JSON export includes the table.

Retention: entries are kept indefinitely (about 1 KB each; thousands a year is negligible).

## Also in this change
* **Managers no longer see Units or Event Planner** (menu, search and direct addresses). Staff and admins are unchanged.

## Files
Backend: `db/schema.js`, `services/audit.js` (new), `routes/auditLog.js` (new), all privileged routes, `routes/backup.js`,
`services/exports.js`, `routes/exports.js`, `middleware/auth.js`, `index.js`, `test/audit.test.js` (new).
Frontend: `pages/AuditLogPage.jsx` (new), `App.jsx`, `components/Layout.jsx`, `components/CommandPalette.jsx`,
`utils/{api,navigation,permissions,tourSteps}.js`, `pages/ItemDetail.jsx`, `test/permissions.test.js`.
