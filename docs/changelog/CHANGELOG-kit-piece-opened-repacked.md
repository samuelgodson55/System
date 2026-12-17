# Kits: "set opened" and "repacked" are now recorded, and removed pieces can be selected

**What changed**

1. **Sets opened & repacked.** Opening a set (its other pieces become loose) and repacking loose pieces into complete
   sets issue, return or receive nothing, so they never had a line in the history. They are now recorded, one note per
   piece, and shown in a new card **"Sets opened & repacked"** under the history on a kit's page.
   - All pieces: one line per operation ("1 set opened · its pieces became loose").
   - One piece selected: that piece's own lines ("1 set opened · 1 became loose", "Repacked into 1 set · 1 no longer loose").
   - Each line says **why** (to issue a piece, after a return, after a replacement was received, from Faults & Missing,
     or with the "Repack into sets" button), **who** and **when**. An administrator's back-dated entry dates the note the
     same way it dates the ledger line.
   - Covers every place stock moves this way: issuing a piece, returns, received replacements, the Repack button, and
     Faults & Missing (taking a piece off stock / adding it back).
2. **Removed pieces can be selected.** A piece removed from the kit's contents that still has history now appears in the
   "Show history for" list as "<name> (removed)". Its history, its faults and its opened / repacked lines can be viewed,
   and `?piece=<id>` links to it work. Exports name it correctly.

**Safety (existing data)**

- Additive only. One new table, `kit_piece_events`, created with `CREATE TABLE IF NOT EXISTS` when the app starts (the
  existing schema step). No existing table, column, row or stock figure is altered, and nothing in stock, outstanding,
  reports or exports reads the new table. Running the migration twice is harmless.
- The ledger (`transactions`) and its rules are untouched; no new transaction types were added.
- Writing a note can never block a stock movement: it runs in a savepoint, so if it ever fails only the note is lost
  (and logged) while the issue / return / repack itself still succeeds. A cancelled operation leaves no notes behind.
- The new table has **no foreign keys on purpose**. With keys, restoring a backup made before this update (from the Backups
  page or with `psql`, as in the README) would fail, because the old backup cannot drop a table it has never heard of.
  Instead the app deletes a piece's / kit's notes itself when the piece / kit is deleted, and every read ignores notes
  whose piece no longer exists. Restoring from the Backups page also clears this table first, so the restored database is
  exactly the backup; an older backup simply has no opened / repacked notes. Restoring a newer backup brings them back.
  Restoring an old backup by hand with `psql` still works, but leaves the notes recorded since then in place.
- New read-only endpoint: `GET /api/items/:id/piece-events` (limited to the user's site like every item route).
- Backups include the new table automatically (they are full database dumps).

**Known limit**

Sets opened or repacked **before** this update were not recorded and cannot be reconstructed; the card starts empty for
them and says so. Only events from the update onward are listed.

**Deploy**

Redeploy as usual (backend restart applies the new table, frontend rebuild). Nothing to run by hand. Take a backup first
as usual.

**Tests**

`backend/test/pieceEvents.test.js` (recording, back-dating, no-op cases, failure isolation) and
`frontend/test/kits.test.js` (removed pieces, event wording). Backend suite: 246 passing. Frontend suite: 160 passing.
Restores were tested in every direction (old backup into new, new into old, from the app and by hand). Also checked end to end on a real PostgreSQL database that had been created by the previous version and filled with
data: after the update every existing item, piece and ledger row was byte-identical.
