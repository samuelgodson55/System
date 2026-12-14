# Move issued stock between the site and an event (admin)

**Problem:** a bulk issue saved "to the site" instead of an event could only be fixed by deleting every history line and
issuing again.

## What changed
- **Item history → Move** (admin): one click on a line, or tick several lines and press *Move to event / site*. Choose
  *For an event* (event + optional period) or *For the site*. Nothing is deleted; quantity, stock, date, recipient are untouched.
- **Fix the whole bulk issue at once:** when a line was saved together with others (same time, person, recipient, place),
  the Move dialog lists them, ticked, so every item from that save moves in one go. Untick any that should stay.
- **Undo:** the confirmation notice has *Undo*, which puts every line back exactly as it was.
- **History column "Issued for / source"** now shows a clear *Site* or *event name · period* badge.
- **Edit details** no longer has a free-text "Source code" or an Event box for issue / return lines (easy to leave a line
  saying "site" while carrying an event). It shows *Issued for* with a *Change…* button instead. Receipts are unchanged.
- The older edit call now keeps source and event in step for issues / returns (an event always means source "event").

## Safety
- Only issue / return lines with source site / event; receipts, disposals, repairs and Faults & Missing lines are refused.
- Event must belong to the same site. Kit set + piece lines always move together.
- If the person already returned part of it under the old place, the move is refused with a clear message (select the
  matching return line(s) too) so event totals never go negative. Already-inconsistent old data is not blamed on the move.
- Everything is one database transaction and one audit entry (`ledger.reassigned`, listing each line before/after).
- No database change; existing data, API calls and screens work as before. Admin only (staff get 403).

## API
| Method | Path | Notes |
|---|---|---|
| POST | `/api/transactions/reassign` | `{ ids, to: { source, eventId?, eventPhase? } }` or `{ changes: [{ id, to }] }` |
| GET | `/api/transactions/:id/batch` | other lines saved together with this one |

Tested against a real PostgreSQL (bulk issue → move → undo → return guard → refusals) plus new unit tests (`backend/test/reassign.test.js`).
