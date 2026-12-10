# Department history: tidy-up, rename moved here, merge duplicate people

## What's new
- **"Rename departments" moved** from Return Stock to **Department History** as a **Manage departments** button
  (admin only). It works the same as before (rename, or rename to an existing name to merge). If you are filtering by the
  department you just renamed, the filter follows the new name and the report reloads.
- **Manage people** (new, admin only): merge people who were entered more than once by mistake.
  - *Possible duplicates* are suggested automatically: same name in a different case/spacing/punctuation, the same words
    in another order ("Smith John"), or a one-letter typo in a longer name. Names that differ only in a number ("Gate 10" / "Gate 12") are never suggested.
  - Or tick any people in the list, choose who to keep, review and confirm.
  - Every past issue/return record moves to the person you keep, so what they hold adds up under one name. The other names
    leave the pick-list. One person keeps one department (option shown when they differ). Quantities and stock are never touched.
- **Cleaner page**: redundant "Reports & Exports" back link removed (breadcrumbs already show it); filters grouped under one
  heading with a segmented period control and a tidy From → To range; labelled, equal-height fields; "Active in this period"
  chips in their own footer; equal-height summary cards with larger numbers and one footnote each; toolbar that wraps on
  small screens; the table stays on screen (dimmed) while refreshing instead of flashing a skeleton; Refresh no longer
  disappears while loading. The two "Columns" buttons are now **Export columns** and **Table columns**.

## API (new, additive, admin only)
- `GET  /api/recipients/people` → `[{ id, name, department, lines }]`
- `GET  /api/recipients/duplicates` → `[{ reason, people: [...] }]`
- `POST /api/recipients/merge` `{ intoId, fromIds[], applyToHistory? }` → `{ recipient, merged, ledgerLinesUpdated, departmentLinesUpdated }`
  One transaction, same advisory lock as the other recipient writers, one `recipient_audit` row (`merge`) per merged person.

## Safety
- No schema change, no migration. Existing endpoints are unchanged.
- Verified against a real PostgreSQL database (mixed case, double spaces, word order, differing departments, bad/missing ids).

## Files
- backend: `services/duplicateNames.js` (new), `services/recipients.js`, `routes/recipients.js`, `test/duplicateNames.test.js` (new)
- frontend: `pages/DepartmentHistory.jsx`, `components/PeopleManagerModal.jsx` (new), `components/returns/OutstandingOverview.jsx`,
  `components/ColumnPicker.jsx`, `components/ServerExportButtons.jsx`, `utils/api.js`

## Performance (measured: 5,100 people, 400,000 ledger lines, PostgreSQL 16)
| Operation | Time |
|---|---|
| Duplicate suggestions | ~0.15 s (first version compared every pair: ~7 s at this size; now uses a deletion index, and stays under 0.3 s for 6,000 similar names) |
| People list with record counts | ~0.2 s query; 134 KB over the wire (gzip) |
| Merge (one group / ten groups) | 18 ms / 78 ms (uses the existing lower(btrim(recipient)) index) |
| Department History page load | 0.55 s → 0.37 s (the movements view no longer runs a separate count scan) |
| Department History with a text search | ~2.4 s: unchanged; a free-text match across 8 columns of 400k lines. Still fine at today's size; see notes below |

Notes: the suggestion list shows 50 cards at once and the people list 150 rows (search narrows it), so the dialog stays light
however large the list grows. If text search gets slow after several more years of data, the fix is a `pg_trgm` index
or searching a narrower set of columns; it was not added here because it needs a database extension.
