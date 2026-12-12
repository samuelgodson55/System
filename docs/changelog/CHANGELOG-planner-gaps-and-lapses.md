# Event Planner: fills the gaps in a cleaning plan, and learns from where plans fell short

## The problem
The cleaning deployment only counted what was ticked. In practice that left holes:
- **Unaccounted areas.** Main Bowl + Entrance D ticked: the plan staffs "Main Bowl seating - Entrance B to centre parting", yet Entrance B was not ticked, so its lobby, ramp, stairs and lifts (8 people) were silently missing.
- **Blank areas.** A ticked location with no duty post added nobody, and nothing said so.
- **Loose teams.** Roving restock cleaners were "not included, add by hand".
- **No memory.** The planner never learned that its plans had been running short, or which places it kept forgetting.

## What you get (Plan an event > Locations in use > "Gaps in this plan")
1. **Probably also in use, but not ticked.** Each suggestion shows why and what it would add ("Entrance B +8 cleaners: Entrance D is ticked and a staffed post runs from Entrance B"), with *Add* / *Add all*. Three signals, strongest first:
   - *the plan itself*: a staffed post names a place that is not ticked while a sibling of that place is (Entrance D ticked, post names Entrance B). Needing the ticked sibling stops "Main Bowl 6th and 7th Floor seating" being mistaken for the 7th Floor space;
   - *past events*: at least 3 comparable past events (same places, or at least half of them) and the place was used at 60% or more of them;
   - *lapses*: earlier plans left the place out at least twice, then the event used it.
2. **Blank areas are estimated from similar areas.** A ticked place with no duty post is sized from the **median** of its look-alikes (Exhibition Hall 3 from Halls 1 and 2; then, more roughly, same last word such as "Changing Room"), rounded up. Labelled good / fair / rough and shown with its reasons; one tick includes or excludes all estimates. With nothing similar to learn from it says so and does not invent a number.
3. **Teams not tied to a place** (roving restock, movers) can be added with a tick. When a team works days only, the shifts differ: the card gives each shift's number, "per shift" becomes the busiest shift, and "all shifts" is the sum.
4. **Lapses.** *Save this plan to compare later* logs the ticks and the Cleaners number used. After the event, *Record event numbers* supplies the real figure; the planner compares them ("How earlier plans compared ..."). From 3 compared plans that ran 5%+ short it offers "Allow N% extra" (rounded to 5, max 30, never applied by itself). Plans that ran long are reported, never turned into a smaller team.

The plain answer (the zone table, 27 per shift, 54 for two shifts) is **never altered**. The adjusted figure appears beside it ("With the adjustments: 31 on the busiest shift, 58 across all 2 shifts (the plan alone says 27)"), drives the *Use this for Cleaners* buttons, and is spelled out in the e-mail breakdown. With every location ticked nothing is adjusted: the printed 96 / 192 are reproduced exactly (tested).

## Safe for the live app
- **No database change, no new package.** The plan log is one JSON value per site in the existing `app_settings` table (`planner_log_<siteId>`), like the cleaning plan, so backups and restores of older backups behave as before.
- **Additive API.** `GET /planner/cleaning-plan/calc` keeps every field it had; `coverage`, `adjusted`, `lapses` are added, and `estimates`, `teams`, `uplift` are optional (bad values are refused with 400). New endpoints: `GET/POST /planner/cleaning-log`, `DELETE /planner/cleaning-log/:entryId`. Any failure in the extras leaves the plain answer intact.
- **A log that cannot be read is never overwritten** (saving is refused with a clear message; reading reports it and carries on).
- **The card is unchanged unless the new props are passed**, and `cleanersFor` falls back to the old totals for an answer without `adjusted`.
- **Light.** Pure calculation (20 coverage runs against a 60-event history average well under 50 ms, tested). One small query for the last 60 venue texts, remembered for 30 seconds per site and dropped whenever the log changes, so a repeat tick costs no extra query. The log screen loads only when opened.
- Stock, events, exports and the forecast maths are untouched.

## Files
Backend (new): `services/cleaningGaps.js`, `services/plannerLog.js`, `test/cleaningGaps.test.js`
Backend (edited): `routes/planner.js` (calc extended, 3 log endpoints)
Frontend (new): `components/planner/PlanHistory.jsx`
Frontend (edited): `components/planner/CleaningDeployment.jsx`, `pages/EventPlanner.jsx`, `utils/cleaningPlan.js`, `utils/api.js`, `test/cleaningPlan.test.js`

## Tests
Backend 180 (19 new), frontend 65 (3 new), production build passes. Also run against a real PostgreSQL 16 through the API (40 checks): your Main Bowl + Entrance D scenario (27 / 54 unchanged, Entrance B +8, roving restock 31 / 58), history suggestions, saving, replacing and comparing plans, uplift, bad input (400), an unknown event (404), no login (401), a corrupted log (reads as unreadable, saving refused, row untouched, calc still works), an old-style request, and a database with no log row.

## Deploy / roll back
Deploy as usual (`docker compose up -d --build`); no migration, nothing to set up. Roll back by redeploying the previous zip: `planner_log_*` rows are ignored by older code and can stay.

## Notes
- Suggestions only appear when there is something to learn from; a plan that already covers everything shows no "Gaps" box.
- Estimates cover people, not zone managers (a manager is never invented).
- Comparison needs the plan saved against an existing event and that event's Cleaners recorded. The number saved is the one in the Cleaners box (or the plan's number before Calculate), so record the event's Cleaners the same way (per shift or all shifts).
- Possible later: apply the same lapse learning to consumables and the other crew roles; group locations explicitly in the plan editor instead of by name.

## Follow-up fix: car park lost when handing an activation sheet to the planner
"Plan this in the Event Planner" only carried the car park across when **Car park needed** was ticked. A sheet with **Multi-level car park** ticked but **Car park needed** left unticked lost its car park silently, so the planner never counted its cleaners (Zone 5, 6 per shift). Ticking Multi-level car park now counts as asking for it (`mapToPlan` in `utils/activationSheet.js`). A sheet with neither ticked still maps nothing, and "Car park needed" alone behaves as before. Two regression tests added (frontend 90 tests).
Still by design: a sheet entrance the plan does not have (for example **Entrance C**) is reported in the hand-off notes and adds no cleaners until it is added as a location in "Edit event locations".

## Follow-up: areas the activation sheet asks for that the plan lacks are sized from similar areas
Before, an entrance on the sheet that the plan has no location for (Entrance C) only produced a line in the hand-off notes and added nobody. Now the planner gets those areas with the hand-off (`form.requested`), and the Gaps box lists them under **"Asked for on the activation sheet, but not in the plan"**, each with an estimate from the places most like it: the median of its look-alikes, rounded up (Entrance C from Entrances B and D: about 6, "good" estimate because two same-kind places back it). They join the same estimates as a blank ticked place: one tick includes or excludes them in the Cleaners number, they appear amber in the downloads, and **Not needed** removes one that the event will not use. Nothing similar in the plan (a Helipad) gives no invented number, only a clear line saying so.
- API: `GET /planner/cleaning-plan/calc` takes an optional `requested=Entrance C|Entrance A` (up to 8 short plain names; anything else is a 400). Without it the answer is exactly as before.
- Backend 183 tests, frontend 91; checked against a real PostgreSQL (your scenario: Main Bowl + Entrance D + car park = 33 from the plan, +6 for Entrance C, estimates off returns 33).
