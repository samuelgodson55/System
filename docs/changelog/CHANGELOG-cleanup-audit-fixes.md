# Audit fixes and dead-code cleanup

## Fixed
- Saving a recipient to correct their history (name and department unchanged) now writes an audit entry.
- Audit log and Users exports are labelled "All sites", not the site you happen to be in.
- A restore no longer discards audit entries left aside by an earlier, interrupted restore.
- Audit Log page text now says it records privileged changes (not every change).

## Removed
- Table `recipient_audit`: on first start its rows are copied into the audit log, then it is dropped.
- Unused files `frontend/src/data/mockData.js`, `frontend/src/types/index.js`; unused functions; the `uuid` package.
- Old `GET /api/items/categories` route (the app uses `/api/categories`).

## Deploying
Create and download a backup first (Backups screen), then deploy as usual. No manual database step.
