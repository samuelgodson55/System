# Event "Stock Used" export: quantities per period

**Where:** Events > open an event > *Stock Used for this Event* > **Export** (CSV, Excel and PDF).

## What changed
The export keeps every column it had (Item, SKU, Type, Issued, Returned, Net Used, Unit) and adds the net quantity used in each
period, between *Net Used* and *Unit*:

| Item | SKU | Type | Issued | Returned | Net Used | Set-up | Event day | Tear-down | Not stated | Unit |
|---|---|---|---|---|---|---|---|---|---|---|

- **Set-up / Event day / Tear-down** = net used (issued minus returned) in that period. They add up to *Net Used*.
- The period is the one chosen on **Issue Stock** (*Period*). A return counts against the period of the issue it gave back.
- **Not stated** appears only when some stock was issued without choosing a period (older entries). Those quantities are shown
  there rather than guessed into a period, and the report's notes say so. An event whose stock was all issued with a period
  gets a clean four-column breakdown with no extra column.
- A return that cannot be matched to a period (an older return of period-tagged stock, or a return larger than its period issued)
  is taken proportionally from what is left, so no period ever goes negative and the periods always add up.
- Kits: sets and single pieces are broken down separately, exactly as they are counted on screen.
- Search: the export still covers the rows matching the search box, as before.

## Safe for the live app
- Export only. No database, API or on-screen table change; nothing stored or recalculated. Existing columns and their order are
  unchanged, with the new ones added before *Unit*.
- The split is a small pure function (`frontend/src/utils/eventUsagePeriods.js`) used by `pages/EventDetail.jsx`.
- 6 new tests (`cd frontend && npm test`); the production build passes.
- Roll back by redeploying the previous version; nothing needs undoing.

## Tip
Choose the **Period** on Issue Stock when issuing to an event; that is what makes the breakdown complete (and also feeds the
Event Planner's set-up / tear-down learning).
