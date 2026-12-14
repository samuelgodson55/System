# Admin: record stock as of an earlier date & time

For the nights when stock goes out but the entry is made the next morning. **Administrators only.**

## What you can do

1. **When recording** (Issue, Bulk issue, Receive, Bulk receive, Return, Return everything, kit issue / return / loose pieces):
   an admin sees a link under the form, **"Entering this late? Set the date & time it happened"**. It opens an amber panel
   with a date, a time and "Today" / "Yesterday" shortcuts. Save as normal: **stock changes immediately**, but every report,
   history, event log and export shows the movement at the date & time you chose.
   - The panel stays on between saves, so a run of late entries from the same night can be entered one after another.
     **Use the current time** switches it off. Staff and managers never see it.
2. **Fixing an entry already saved:** *Item → Change history → Edit details* now has **Date & time it happened**. A kit's lines
   (the set and its pieces) move together. **Restore that time** puts back the moment it was really entered.
3. Lines recorded this way carry a small amber **Back-dated** marker (item history, event log, activity).

## Safety rules (the server enforces them, not just the screen)

- Administrators only: anyone else who sends a time is refused (403).
- Never in the future; never more than **60 days** back (change with `BACKDATE_MAX_DAYS`, 1-365).
- A **return can never be placed before the issue it gives back** (409, nothing is saved). Same check when re-dating a line.
- All-or-nothing: a refused entry leaves stock and history exactly as they were.
- **Audit trail:** every back-dated save writes `ledger.backdated` (who, as of when, when it was really entered, which items);
  every re-dated line writes `ledger.retimed` with the before -> after.
- The real entry time is never lost: it is kept in a new `recorded_at` column. "Undo" counts its 5 minutes from the real entry
  time, so an admin can still undo a back-dated entry they just made.

## How it works (why existing data and screens are safe)

- Additive migration only: one nullable column (`transactions.recorded_at`) and one `BEFORE INSERT` trigger. It runs on
  start-up as before, is safe to re-run, and a restored older backup is brought up to date by the same step.
- Everything already reads `created_at`, so the chosen moment simply *is* `created_at`. No report, export or balance query changed.
- Ordinary entries (everyone, and admins who do not open the panel) are byte-for-byte as before: `recorded_at` stays empty.
- The trigger only acts inside a transaction where the server itself has set the time after checking the role.

## Good to know

- Stock levels are *today's* levels. Back-dating does not recalculate what the shelf held at that past moment, and an item's
  count of what was on the shelf then is not checked. If a stock count was approved **after** the night in question and the
  physical stock it counted already reflected the unrecorded issue, record the issue **before** approving that count.
- Entries made before this update are unchanged. To move one, use Edit details.

## Tests

Backend `npm test`: 192 (new: role, format, future / too-old, schema, wiring). Front end `npm test`: 97 (new: moment parsing,
validation, request fields, back-dated marker). Also run against a real PostgreSQL 16: staff refused; admin issue / receive /
return / bulk / kit with a time; day report shows it on the chosen day; return-before-issue refused with stock rolled back;
re-date, restore, kit lines moving together; Undo of a back-dated line; duplicate bulk request replayed once; audit entries.

## Deploy / roll back

`docker compose up -d --build` (or redeploy on Render). No manual migration. Rolling back to the previous zip is safe: the
extra column is simply ignored.
