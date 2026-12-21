# Editing ledger lines: three gaps closed

A review of the administrator's delete / edit tools (consumables, reusables, kits) found no problem in delete itself (checked with
randomised histories: stock always matched the ledger and every refusal changed nothing). It found three gaps in **edit**:

1. **Editing could change where an issue / return went.** The Edit dialog hides the site / event fields for those lines because the
   Move dialog owns them (it checks that returns still match their issues), but the edit endpoint still accepted them. A direct request
   could move one issue to another event and leave its returns stranded on the old one. The endpoint now refuses and points to Move.
2. **"Fix all N lines from this save" could include another save's lines.** Two back-dated saves given the same date by the same person
   for the same recipient and place looked like one. The lookup now also compares when each was really entered (`recorded_at`), as the
   kit code already did.
3. **Editing one row of a kit entry could split it.** Changing the recipient / department on a set line or a piece line changed that
   row only, so a set could belong to Bob while its pieces were still Ann's and outstanding sets and pieces disagreed. A kit entry now
   changes hands as a whole: the set line, every piece line, any further set line and the automatic closing line of the same save.
   It is refused, with nothing changed, when it would leave a return without its issue for the old or the new person. The Edit dialog
   says so, and the audit entry records how many lines changed hands. Plain lines behave exactly as before.

**Where:** `backend/src/services/ledgerEdit.js` (new; the rules live here, the route only calls them), `routes/transactions.js`,
`components/EditTransactionModal.jsx`. No schema change.

**Tests:** `backend/test/ledgerEditDb.test.js` (needs `TEST_DATABASE_URL`, like the other `*Db.test.js` files).
