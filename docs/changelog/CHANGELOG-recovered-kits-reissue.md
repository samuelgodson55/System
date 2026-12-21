# Recovered Parts: reissue kits and kit pieces (same rules as other recovered parts)

Kits and kit pieces handed back by a department could be assessed but not reissued from Recovered Parts: they went out through
Issue Stock, which never looked at the assessment. They now have the **same reissue** as every other recovered part: only what a
manager assessed as **Reusable** can go out, oldest first, tied to the record it came from.

**No database change, no data change, no existing API removed or renamed. Safe on the running application.**
Existing assessments, records, counts and exports read exactly as before until the first kit is reissued.

## How it works
- On **Recovered Parts → Kits & pieces**, a record with reusable sets or pieces shows **Reissue** (staff and administrators, the same
  people who can reissue other recovered parts). Tick several records and use **Reissue** in the bar to do them together.
- The dialog asks for a recipient (required), department, job / work-order number and notes.
- **Complete sets** are drawn from the set records and logged like a whole-kit issue (the kit line plus one line per piece).
  **Loose pieces** are drawn from that piece's records and logged like a piece issue: loose pieces go first, and a complete set is
  opened only when they run out (and noted in the piece history, as always).
- It is all-or-nothing and safe to retry: one bad line saves nothing, and a double-click or a repeat after a dropped connection is not
  booked twice. It is audited as *Recovered parts reissued*.
- A hold set on the **kit itself** stops a reissue; a category hold does not (a manager has assessed the parts as reusable) – the same as
  other recovered parts. Quantities are whole numbers and cannot exceed what is assessed as reusable or what is in store.
- Each reissue line records the record it took from and the decision it used, so *"what came back, what was decided, what went out"* is
  exact. The reissue is an ordinary issue to the recipient: it appears in Outstanding, Return Stock and the reports, and is returned the
  usual way (Return Stock → kit checklist).
- A record shows **Reissued · N**; its decisions then describe only what is still here. A later assessment changes only what is left:
  what already went out keeps the decision it left under. Filters and the "awaiting assessment" count follow what the rows show.
- **History** lists reissued kits (in sets) and pieces (in pcs) next to other reissues, once each.

## Not changed on purpose
- Issue Stock still issues kits exactly as before (new stock, ad-hoc loans, events). Like ordinary recovered stock, it does not check the
  assessment; the enforced path is Recovered Parts → Reissue. Issue Stock can no longer be used to write the reserved *Reissued* source.
- Kits and pieces that are **returned** after a reissue go back into ordinary kit stock; they are not listed again as awaiting
  assessment (a kit record is the receipt from a department, which is fixed). They can be issued again through Issue Stock.
- Repair, exchange and disposal of kits still go through Faults & Missing, as before.

## API
- `POST /api/replaced-parts/reissue-kits` (staff or admin): `{ requestId, lines: [{ itemId, quantity, componentId?, receiptIds? }], recipient, department, reference, notes }`.
  No `componentId` = complete sets; with `componentId` = loose pieces of that piece. Errors come back as `422 { error, lineErrors }`.
- `GET /api/replaced-parts/kit-receipts` entries gain `componentId`, `reissued`, `remaining` and `itemHold`; `conditions` now describe what is
  left of the record. Nothing was removed. `GET /api/replaced-parts/cleared` also lists reissued kits and pieces.
- `POST /api/replaced-parts/assess-kits` applies a decision to what is left of a record (identical to before when nothing was reissued).
- `POST /api/transactions/kit-issue` refuses the reserved recovered-parts sources, as the other issue routes already do.
- The Kits & pieces export gains a last column, **Reissued** (existing columns are unchanged).

## Tests
Nine new tests against a real PostgreSQL 16 (oldest-first drawing, set and piece reissue, opening a set, all-or-nothing, holds, other
sites, assessing after a reissue, returns, history, the stock register untouched, simultaneous requests) plus a frontend helper test.
The whole existing suite still passes.
