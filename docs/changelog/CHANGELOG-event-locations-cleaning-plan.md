# Event Planner: event locations and the cleaning plan

## What changed
- **Locations in use** on *Plan an event*: tick the spaces an event will use (Main Bowl, Banquet Hall, Cinemas, Entrance B ...). The planner then works out the cleaning team from the site's cleaning plan: cleaners and restroom attendants per zone, zone managers, per shift and across all shifts, with the duty posts behind each number.
- **Use it for "Cleaners"**: one button for the per-shift number, one for all shifts together. The Cleaners box and the e-mail follow it (optional zone-by-zone breakdown under CLEANERS on the event-day table). Typing in the Cleaners box yourself switches it off. Past-event numbers are still shown for comparison.
- **Venue text and ticks stay in step**: ticking fills an empty Venue / area (or one that was filled that way); typing in it takes control back. Choosing an existing event pre-ticks the locations its venue names (shown as a suggestion to check), and "Tick from the venue text" does the same on demand. The venue text still feeds the existing past-event matching.
- **Event locations & cleaning plan editor** (administrators): shifts, locations, zones, duty posts (area cleaners or restroom attendants M/F), which locations switch each post on, a "shared team" option (Cinema Halls 1-3: size follows halls used) and shared teams shown beside the result (movers, roving restock). Saved per site, with a "changed by someone else" check.
- **Built-in WSC plan** (IFS/WSCCCA/CP/002 v1.0): loaded from "Set up event locations", reviewed, then saved. With every location ticked it reproduces the printed figures exactly (15/34/16/18/13 = 96 per shift, 24 attendants 12M/12F, 5 managers, 192 over two shifts).

## Safety (the app is in use)
- **No database change.** No new table or column. The plan is one JSON value per site in the existing `app_settings` table (`cleaning_plan_<siteId>`), so backups and restores of older backups keep working.
- **Nothing happens until an admin saves a plan.** Until then the planner looks and behaves exactly as before; staff see no new controls. If the plan cannot be read, the planner carries on without it.
- Stock, events, recorded numbers, the forecast maths and its endpoints are untouched. `buildEmail` output is identical unless the breakdown is switched on (tested).
- Saving / removing a plan is admin-only on the server and written to the audit log (`settings.cleaning_plan_saved` / `_removed`).

## Files
Backend (new): `services/cleaningPlan.js`, `services/cleaningPlanTemplate.js`, `test/cleaningPlan.test.js`
Backend (edited): `routes/planner.js` (5 added endpoints under `/api/planner/cleaning-plan`), `services/audit.js` (2 action labels)
Frontend (new): `components/planner/{EventLocations,CleaningDeployment,CleaningPlanEditor}.jsx`, `utils/cleaningPlan.js`, `test/cleaningPlan.test.js`
Frontend (edited): `pages/EventPlanner.jsx`, `utils/api.js`, `utils/eventPlanner.js` (optional `cleanersDetail`)

## Deploy / roll back
Deploy: rebuild backend and frontend as usual (`docker compose up -d --build`). Then, as admin, open Event Planner > "Set up event locations", check the plan, Save.
Roll back: redeploy the previous zip. A saved plan is just an ignored settings row; "Remove plan" deletes it.

## Check against how the building is really used
The plan lists duty posts but not which location switches each one on. The mapping in `cleaningPlanTemplate.js` is a first reading (for example VIP lifts follow any VIP / upper-floor location; Entrance B / D posts follow those entrances, so tick them with the event). Review it once in the editor.
