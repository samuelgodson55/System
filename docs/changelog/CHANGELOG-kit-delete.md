# Administrator can delete kit ledger entries

**What changed**

The trash button on an item's history now works for kits and kit pieces. Deleting an entry puts the sets and pieces back where they
came from, the same way it already did for plain items.

- Deleting any line of a kit entry removes the **whole entry**: the set line, its piece lines, and (for a return) any further set lines
  and the automatic "Auto-closed" line written in the same save. Half an entry is never left behind.
- Stock: each piece line reversed its own movement on the pieces in store (an issue took them out, a return / receipt brought them
  in). Deleting reverses that, then puts pieces together / opens sets exactly as the shelf does (pieces back -> they snap into complete
  sets; not enough loose pieces to take out -> a complete set is opened). A set received as complete sets takes complete sets off the shelf.
- Refused, with nothing changed, when the history or the stock would stop making sense: an issue that was already (partly) returned,
  stock that has since been issued out, pieces returned afterwards that closed the set automatically (delete newest first), parts that
  were reissued / disposed of from a receipt, lines owned by Faults & Missing, and set lines whose stock effect cannot be told.
- Admin only. The 5-minute "Undo" and everyone else still cannot reverse kit lines. Plain items behave exactly as before.
- One audit entry is written for the deletion, saying how many lines went with it.

**Follow-up fix: the "Sets opened & repacked" notes follow the entry**

The first version left the kit page's "Sets opened & repacked" notes behind. Deleting a mistaken piece issue put the set back together
on the shelf but the history still said "1 set opened"; deleting a receipt that had completed a set still said "repacked into 1 set".
That left the record looking *less* clean than before, which is the opposite of what a delete is for.

- Each note now remembers the ledger lines of the save that caused it (`kit_piece_events.txn_ids`, a plain list of ids: no foreign key,
  for the same backup-restore reason as the rest of that table). Deleting the entry takes its notes back.
- It is only done to the extent the shelf really changed. A set that stays open because another line of the same save (or another
  entry) still needs it keeps its note; an entry that closes only some of the sets a note describes shrinks the note; notes of other
  entries and manual repacks are never touched. Deleting a whole-set issue or return removes nothing, because it never wrote a note.
- Notes written before this update have no remembered lines. They are matched on kit, person and the exact moment the lines were saved,
  so they are cleaned up too, as long as the entry has not been re-dated since. Anything else simply stays, as it did before.
- Kit pieces reissued from Recovered Parts remember their lines in the same way.
- A delete of the notes is best effort, like writing them: if it ever fails the stock is still corrected and the failure is logged.

**Re-dating an entry now moves its notes too**

"Change date & time" moved the ledger lines of a kit entry but left its "set opened / repacked" notes on the old date, so the history
card and the ledger disagreed about when it happened. The notes of the entry now move to the same moment (and move back with "put back
the original time"). Notes of other entries are untouched; notes written before lines were remembered are matched on kit, person and the
old moment. Like the other note writes it is best effort and never blocks the re-date.

**Schema:** one nullable column, `kit_piece_events.txn_ids UUID[]`, added with `ADD COLUMN IF NOT EXISTS` by the usual schema step when
the app starts. Nothing existing is altered; running it twice is harmless; a backup taken before this update restores as before.

**API:** `DELETE /transactions/:id` still answers `204` when one line was removed. When a kit entry took other lines with it, it answers
`200 { "deletedIds": [...] }`.

**Tests:** `backend/test/kitDeleteDb.test.js` (including a seeded run that records random kit entries, deletes them newest first and
checks the shelf and the piece history are back to exactly where they started) (needs `TEST_DATABASE_URL`, like the other `*Db.test.js` files).

**Changing the date & time of a kit entry (follow-up)**

"Change date & time" (administrators) used to move only a kit return's set line and its piece lines, leaving any further set line and the
automatic "Auto-closed" line on the old date. It now moves the **whole entry**, the same entry that delete removes
(`backend/src/services/kitEntry.js` is shared by both). Entries the old tool had already left on different dates are still recognised as
one entry (they are matched on when they were really entered), deleting them removes them all, and re-dating them again mends the dates.
Plain items and pieces on their own are unaffected.
