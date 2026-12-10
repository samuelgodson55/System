# Rename a department for everyone in it

Before: a department could only be corrected one person at a time (Edit recipient).

## What's new (admin only)
- **(Moved to Department History → "Manage departments", see CHANGELOG-department-history-tidy.md.)** It opens *Manage departments*: every department with its
  number of people and records, and a pencil to rename it.
- Renaming updates every saved person in that department **and** all their past issue/return records (all sites),
  in one all-or-nothing transaction. Untick "Also rename it on past records" to change only what is offered from now on.
- Renaming to a name that already exists asks for confirmation, then **merges** the two (the existing spelling wins).
- Changing only capitalisation/spacing ("plumbing " → "Plumbing") is a plain rename, no merge prompt.
- Each affected person gets a `recipient_audit` row (action `department_rename`), like the other recipient fixes.

## Safety
- No schema change and no migration: existing data and running instances are unaffected; deploy as usual.
- Only department text changes. Quantities, items, dates and stock levels are never touched.
- Same advisory lock as the other recipient writers, so a rename can't interleave with an in-flight issue.

## API (new, additive)
- `GET  /api/recipients/departments` → `[{ name, people, ledgerLines }]` (admin)
- `POST /api/recipients/departments/rename` `{ from, to, merge?, applyToHistory? }` (admin) →
  `409 { code: 'DEPARTMENT_EXISTS' }` when `to` exists and `merge` isn't set.

## Files
- backend: `services/recipients.js` (`listDepartments`, `renameDepartment`), `routes/recipients.js`
- frontend: `components/DepartmentManagerModal.jsx` (new), `components/returns/OutstandingOverview.jsx`, `utils/api.js`

## Follow-up fixes
- Removed the redundant "See stock held by each department" link (the "By department" tab does this).
- Renaming a department whose stored name has double inner spaces (e.g. "Audio  Visual") returned "Department not found"; the name is now matched exactly as stored.
- Pressing Enter twice quickly in the rename box could send the request twice (second one showed a false error); now guarded.
