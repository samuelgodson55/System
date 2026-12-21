# Recovered Parts: assess kits and kit pieces

**Kits & pieces** (Recovered Parts → *Kits & pieces*) used to be a read-only trail. Kits and pieces handed back by a department
can now be assessed with the same four decisions as every other recovered part: **Reusable, Needs repair, For exchange,
For disposal** (anything not decided is *Awaiting assessment*).

**No database change, no data change, no API removed or renamed. Safe on the running application.**

## How it works
- A kit is counted in complete sets and loose pieces, not in the stock batches the main register works out, so each **record of
  what came back** is assessed as it was handed in: a whole-set receipt in sets, a piece receipt in pieces
  (e.g. 3 sets back: 2 reusable, 1 for disposal).
- The decision is stored in the existing `transactions.assessment` column of that receipt line. Older records simply read as
  *Awaiting assessment*.
- **Assessing only records a decision.** It never changes the number of sets, loose pieces, the ledger, outstanding quantities or
  any report. The main register, its four header figures and the menu badge are unchanged.
- Managers and administrators assess (same rule as other parts). Staff can see the result.

## On screen (Recovered Parts → Kits & pieces)
- Each record shows its decision as coloured chips, and an **Assess** link (split between the decisions) for managers.
- Tick several records and use **Mark as…** to give them all one decision. If that would replace an earlier, different decision,
  you are asked to confirm first.
- New **Any assessment** filter, a count of records still awaiting assessment, and an **Assessment** column in the export.

## API
- `POST /api/replaced-parts/assess-kits` (manager or admin): `{ requestId, lines: [{ receiptId, split: { reuse, repair, exchange, dispose } } | { receiptId, condition }] }`.
  All-or-nothing, safe to retry (`requestId`), audited as `parts.assessed`. Quantities are whole numbers and cannot exceed what
  came back; only kit receipts of the current site that came from a department are accepted.
- `GET /api/replaced-parts/kit-receipts` gains `?condition=` and returns `conditions` per entry and `summary { entries, awaiting }`.
  Existing fields are unchanged.

## Not changed on purpose
Reissuing, repairing or disposing of a kit still goes through the screens that already handle sets and pieces
(Issue Stock, Faults & Missing). The assessment is the manager's record of what should happen to it. (Reissuing was later added to Recovered Parts itself – see [`CHANGELOG-recovered-kits-reissue.md`](CHANGELOG-recovered-kits-reissue.md).)

## Tests
New unit tests and tests against a real PostgreSQL 16 (assess, whole-set and piece receipts, all-or-nothing, wrong site / wrong
source refused, filter and counts, register figures and stock untouched).
