# Kits: see the history of a single piece

**What changed**

On a kit's page, every row of "What is in the kit" now has a **History** button. It filters the
"Issuance, Receiving & Returns History" below to that one piece and scrolls there. The history already
included every issue, return and receipt of the piece, including the lines created when the whole kit
was issued or returned.

- A blue banner shows which piece is selected, how many entries it has, and its current figures
  (per set, in store / loose, issued out), with a **Show all pieces** button.
- In the history table, a piece's name is now clickable (when viewing all pieces) to jump to that piece.
- The selection is kept in the address bar (`?piece=<id>`), so it can be bookmarked, shared, survives a
  refresh and works with the browser Back button. A link with an unknown or removed piece is ignored
  and shows the full history.
- The "Faults, missing & unaccounted" panel follows the selected piece and says how many faults on
  other pieces are hidden. With "All pieces" it is unchanged.
- Exports (CSV, Excel, PDF) of the history cover the selected piece and say so in the title and filters.
- The existing "Show history for" dropdown is still there and stays in sync.

**Safety**

Front end only. No database, API, migration or data changes; the server filter used (`piece`) already
existed and is already limited to the user's site. Nothing is written when using the new buttons.

**Deploy**

Redeploy as usual (frontend rebuild). Nothing to run on the database.

**Tests**

`frontend/test/kits.test.js` (filter validation, labels, fault matching). Full frontend suite: 154 passing.
