# Event Planner (beta): predicted consumables and manpower, plus the request email

A new, self-contained screen (**Event Planner**, sidebar, marked *Beta*) that predicts what an event will need and drafts
the request email in the same layout as the usual event emails. Nothing existing was changed in behaviour.

## How the prediction works
`rate = total used at past events / total attendance of those events`, then `prediction = rate x expected attendance`.
- **Consumables**: net used (issued minus returned) per item on past events that have a recorded attendance. Only
  consumable items count; kits and reusables are ignored. Each item is rated over the events it was actually used at.
- **Manpower**: the crew counts recorded for past events, rounded up to whole people. Technical personnel is the sum of
  HVAC + Plumbing + Electrical + Generator (each is recorded separately, the email shows the total).
- **Location / area**: when at least 2 past events were held at the same location (the event's existing *Location*
  field, ignoring case and spacing), only those are used; otherwise all past events are.
- Each line shows a "typically low-high" range (from the best/worst past event), and the screen shows a confidence label
  from the number of past events used (1-2 thin, 3-5 fair, 6+ good). Consumables get an adjustable safety margin (default 10%).
- Only **active or completed** events with a recorded attendance are used. Upcoming events are plans, not facts.
- It is **indicative**: usage is scaled linearly with attendance. Every number can be edited before the email is built.

## Using it
1. Keep issuing stock to events as today.
2. After an event: **Event Planner > Record event numbers**: pick the event, enter attendance and crew counts, Save.
   (Any blank box means "not known"; it is skipped, not counted as 0.)
3. For a new event: **Plan an event**: fill the details (or pick an existing event), enter expected attendance,
   Calculate, adjust, then **Copy for Outlook** (pastes as a formatted table), **Copy plain text**, or **Open in mail app**.
   The app never sends mail; add the recipients yourself. The "activation sheet received from" box (e.g. Q21) is
   optional wording for the intro sentence, and the sign-off uses the logged-in user's name.

## Why it is safe for a live install
- **Database**: two nullable columns on `events` (`attendance INTEGER`, `crew JSONB`), added with `ADD COLUMN IF NOT
  EXISTS` inside a guarded block (a failure there can only disable the planner, never stop startup). No new table and no
  foreign key, so restoring an older backup still works (verified: old dump restored over a database that has the
  columns, then the normal post-restore schema refresh re-adds them). Re-running the migration is a no-op.
- **Existing code**: `routes/events.js`, stock routes, exports and the item/event screens are untouched. Event
  list/detail/edit responses are unchanged (the new columns are not in them); editing an event keeps its recorded numbers.
- **New code only**: `backend/src/routes/planner.js`, `backend/src/services/forecast.js`, `frontend/src/pages/EventPlanner.jsx`,
  `frontend/src/utils/eventPlanner.js`. Small additions to `index.js` (mount one route), `schema.js`, `api.js`,
  `App.jsx`, `Layout.jsx` (one nav entry), `navigation.js`, `CommandPalette.jsx` (search keywords).
- **Light**: the page is lazy-loaded (its own ~7.5 KB gzip chunk; nothing added to the first load, no new packages).
  The forecast is 2 queries over the 40 most recent qualifying events, using existing indexes. It only reads stock data.
- **Site-aware**: everything is scoped to the current site like the rest of the app. Any signed-in user can record
  numbers and use the planner (like creating events); the planner never writes to items or transactions.

## Tests
`cd backend && npm test` runs 8 tests of the forecast maths (Node's built-in runner, no packages).
Also verified against a real PostgreSQL: old schema -> new schema (twice), API end to end, validation errors, 401/404 cases,
staff accounts, site isolation (another site's events answer 404; a deactivated site is read-only), injection-style input,
and the screen itself in a simulated browser (calculate, edit, email preview, record/clear, and failure paths).
The forecast API rejects a bad attendance (0, 1.5, text, over 1,000,000) instead of silently adjusting it.

## Deploy / roll back
- Docker Compose: `docker compose up -d --build` (the migration runs automatically on start).
- Render: redeploy as usual.
- Roll back: redeploy the previous zip. The two extra columns are ignored by older code and can stay.

## Next steps (when you are ready)
- Show/record attendance and crew directly on the Event page and in the Add/Edit Event form.
- Add event hours or area size as extra factors, and let admins exclude an unusual past event from the trend.

---

# Update: pre-event set-up and post-event tear-down phases

The planner now treats an event as up to three work periods, matching your Friday/Saturday example email:
**pre-event set-up** (e.g. Fri 7:00 AM - 7:00 PM, 12 hrs), the **event day**, and **post-event tear-down & clean-up**
(e.g. Sat 7:00 PM - 7:00 AM, 12 hrs, running overnight). Nothing about the event-day behaviour changed.

## What you get
- **Plan an event**: under *Before and after the event*, switch on **Pre-event set-up** and/or **Post-event tear-down**.
  Each has its own start and end (date + time), its own crew (same roles as the event day) and shows its length
  ("12 hrs", "runs into the next day"). Switching one on pre-fills the usual pattern from the event so nothing is typed
  from scratch (all editable; *Use suggested times* resets it):
  - set-up = the day before, 07:00 - 19:00
  - tear-down = starts when the event ends (or 19:00) and lasts 12 hours. If the event itself runs past midnight, the
    tear-down starts on the next day.
- **Overnight tear-downs are first-class**: a phase has an explicit end *date*, so 7:00 PM to 7:00 AM next morning is
  valid and counted as 12 hours (also across month/year ends). An end that is not after the start is refused with a message.
- **Predictions per phase**: crew for set-up and tear-down is learned only from past events that recorded that phase
  (same rate-per-guest method, same-location preference, low-high range and "learned from N past events" note).
  A phase nobody recorded simply has nothing to predict, and you type the numbers.
- **The email** has one table per period in time order (set-up, event day, tear-down), titled like your example, e.g.
  `... (Saturday, December 5, 2026) POST-EVENT TEARDOWN & CLEAN-UP (MAIN BOWL) 7:00 PM - 7:00 AM (12 HRS)`. Phase
  tables have an orange title bar. The intro sentence mentions the extra periods. Consumables can now be on any of the
  three tables (see the next section). A phase that is off, has unfinished times, or has nothing to ask for (no crew and
  no consumables) is left out. With no phases switched on the email
  is exactly what it was before.
- **Record event numbers**: each event can now also record its set-up and tear-down times and crew, so future
  predictions improve. The "Recorded so far" list shows which phases were recorded. Planning from an existing event
  that has recorded phases loads them.

## Why it is safe for the live app
- **Database**: one more nullable column, `events.phases` (JSONB), added with `ADD COLUMN IF NOT EXISTS` in its **own**
  guarded block, separate from the earlier two columns. Re-running is a no-op. Existing events keep `NULL`, so nothing
  is migrated or rewritten. No new table or foreign key, so restoring older backups still works (the normal post-restore
  schema refresh re-adds the column).
- **Event-day data is untouched**: the existing `attendance` and `crew` columns and their meaning are unchanged.
- **Backward compatible API**: the new data is additive (`phases` in actuals, `crew.phases` in the forecast). Saving
  numbers without a `phases` field (an older open browser tab) leaves recorded phases alone; only `phases: null` clears
  them. If the column is ever missing the planner falls back to the previous behaviour instead of erroring (verified).
- **Validated input**: phases accept only real dates, `HH:MM` times, an end after the start, at most 14 days, and the
  same whole-number crew limits as before. Unknown keys are ignored.
- **Unchanged**: stock routes, `routes/events.js`, exports, and the Events screens. Files touched: `db/schema.js`,
  `services/forecast.js`, `routes/planner.js`, `pages/EventPlanner.jsx`, `utils/eventPlanner.js`, plus tests.
- **Light**: still one lazy-loaded planner chunk (about 10.6 KB gzip, was about 7.5 KB); no new packages; the forecast
  reuses the same single events query.

## Tests
`cd backend && npm test` now runs 14 tests (6 new: phase-specific learning, unrecorded phases, hours incl. overnight and
year-end, and validation of the exact Friday/Saturday example). Also verified on a real PostgreSQL: migration twice,
save/read/clear phases, older-client save keeping phases, bad input (400), forecast per phase, the simulated
"column missing" fallback, and re-migration restoring the column. The frontend production build passes.

## Deploy / roll back
- Deploy as usual (Compose: `docker compose up -d --build`; Render: redeploy). The migration runs automatically on start.
- Roll back: redeploy the previous zip. The extra column is ignored by older code and can stay.

## Notes / next steps
- Phase crews and consumables scale with attendance only. Hours are shown and recorded but not yet a factor in the maths.
- Possible later: scale by phase hours, record phases from the Event page itself, and add a per-phase shift/overtime summary.

---

# Update: consumables for all three periods (set-up, event day, tear-down)

Each period now has its own consumables list, predicted, editable, and shown in that period's email table.

- **Plan an event**: *Consumables on the event day*, plus a *Consumables for set-up / tear-down* list inside each
  switched-on phase. Same editing as before (quantity, description, add/remove lines) and the same safety margin.
- **How it is predicted**: stock issued to a past event is attributed to a period by **when it was issued**, using that
  event's recorded set-up / tear-down times (Record event numbers). Issued up to the end of set-up counts for set-up;
  issued from the start of tear-down counts for tear-down; everything else is the event day. Times are compared on your
  local clock (the browser's time zone is sent with the request). Returns have no period of their own, so they are taken
  off each period in proportion to what it issued: the total per item is still exactly issued minus returned.
  Each period's rate is then per guest, the same method as before.
- **Past events without recorded phase times behave exactly as before** (all their stock is event-day). So set-up /
  tear-down consumable predictions appear only after you record those times for events that had stock issued in them.
  Recording the times also makes the event-day prediction more accurate, since set-up stock no longer inflates it.
- **Safety**: no schema change (uses the `events.phases` column from the previous update). The forecast API takes an
  optional `tz` (invalid zone = clean 400; omitted = UTC). If the phases column is missing, the forecast silently uses
  the previous all-event-day totals (verified).
- **Tests**: backend suite is now 19 tests (5 new: split by period, proportional returns, no-phase events unchanged,
  over-returned items dropped, per-period forecast). Verified on a real PostgreSQL with issues inside each period:
  10 issued in set-up, 20 on the day, 10 in tear-down, 8 returned gives 8 / 16 / 8, identical for Africa/Lagos and UTC
  windows, plus the bad-time-zone and missing-column cases.

---

# Review pass (phases + per-phase consumables)

A full re-check found no functional bugs. One usability gap was closed:
- A switched-on set-up / tear-down with no crew and no consumables is (correctly) left out of the email; the screen now
  says so ("Tear-down has no crew or consumables yet ...") instead of leaving it silent.
- *Consumables on the event day* now sits directly after the event-day manpower, before the set-up / tear-down block.

Checked: backend suite (19), lint-free production build, the planner screen rendered in a simulated browser (pick event,
calculate, switch phases on/off, overnight hours, bad times, record/save/clear payloads, no console warnings), email
edge cases (HTML escaping, ordering, year-end overnight, consumables-only phase, no phases = original wording), existing
event list/edit unchanged and keeping recorded phases, malformed/unknown/unauthenticated requests, a pg_dump/restore round
trip, and an older database without the column being repaired by the normal schema refresh.

---

# Update: choose the period (Set-up / Event day / Tear-down) when issuing stock to an event

**The limit this fixes:** the planner used to decide which period an issue belonged to by guessing from the *time* it was
issued, compared with the event's recorded set-up / tear-down times. Stock issued late, early, or before the times were
recorded landed in the wrong period. Now the person issuing can simply say which period the stock is for.

## What you get
- **Issue Stock** (single item and the multi-item list): when *Purpose* is **Event** and an event is chosen, a new optional
  **Period** box appears: *Not specified* (default) / *Set-up (before the event)* / *Event day* / *Tear-down & clean-up
  (after the event)*. It is not required and never blocks saving; leaving it alone behaves exactly as before.
- **A suggestion, not a guess that gets saved:** from the event's own dates and today's date the box offers a hint such as
  "Looks like Set-up from the event dates. *Use Set-up*" (before the start = set-up, during = event day, after the end =
  tear-down). It is applied only if the person taps it. Nothing is stored from a guess, so a blank stays blank and the
  planner can still work it out from the real recorded times later, which is more accurate than a clock guess made at issue time.
- **Planner:** a line with a period counts for exactly that period. A line without one keeps the previous time-based rule,
  so every old line, and every issue made by someone who skips the box, is handled as before. Returns still carry no period
  of their own at the time of this update and are taken off each period in proportion to what it issued (the follow-up
  below replaces that: a return now takes the period of the issue it gives back).
- **Event page:** the stock log shows a small *Set-up / Event day / Tear-down* tag beside lines that have one.
- Kits are not tagged (the planner only learns from consumables), so the box is hidden when a kit is selected.

## Why it is safe for the live app
- **Database:** one more nullable column, `transactions.event_phase` (`'setup' | 'event' | 'teardown'`, with a CHECK), added
  with `ADD COLUMN IF NOT EXISTS` in its **own** guarded block (a failure there can only disable the tag, never stop startup).
  Existing lines stay `NULL`: nothing is migrated or rewritten, no new table, no foreign key, so restoring older backups still
  works (the normal post-restore schema refresh re-adds the column). Re-running the migration is a no-op (verified: one constraint, no duplicates).
- **The existing issue SQL is untouched.** The normal `INSERT` is byte-for-byte what it was; when a period is chosen, one
  small `UPDATE` tags the new line(s) inside the same database transaction (all-or-nothing with the issue). With no period
  chosen, nothing extra runs at all.
- **The tag can never block an issue:** the tag update runs in a savepoint. If it ever fails (for example the column is
  missing during a restore) only the tag is skipped and the issue is still saved; if the column is missing the planner just
  uses the time-based rule (both verified by dropping the column on a running server).
- **Backward compatible API:** `eventPhase` is optional on `POST /transactions` and `POST /transactions/bulk-issue`. Older
  open browser tabs do not send it and keep working. A value other than the three periods is refused with a clear 400
  *before* stock moves (verified: stock unchanged). A period sent with a site-use issue is ignored. Responses gain one
  additive field (`eventPhase`, null when not stated). Retry protection (the request id) treats a different period as a different request.
- **Unchanged:** stock balances, returns, kits, undo (verified for tagged lines), exports, the Events screens' data.
- **Files touched:** new `services/eventPhase.js`, `components/EventPeriodField.jsx`, `utils/eventPeriod.js`; small edits to
  `db/schema.js`, `routes/transactions.js`, `services/bulk.js`, `services/mappers.js`, `routes/planner.js`,
  `pages/IssueStock.jsx`, `components/bulk/BulkStockForm.jsx`, `pages/EventDetail.jsx`. No new packages; the production build passes.

## Tests
`cd backend && npm test` now runs 23 tests (4 new: period validation and the split totals). Also verified on a real
PostgreSQL: old-schema database upgraded twice, single and bulk issue with and without a period, invalid periods (400, stock
unmoved), site-use ignoring the tag, replay-safe bulk requests, undo of a tagged line, the event log, the planner counting
tagged lines for the chosen period (a tag beats the clock; untagged lines still follow it), and the "column disappears while
running" case. The new field was also render-checked, including each suggestion case.

## Deploy / roll back
- Deploy as usual (Compose: `docker compose up -d --build`; Render: redeploy). The migration runs automatically on start.
- Roll back: redeploy the previous zip. The extra column is ignored by older code and can stay.

## Notes / next steps
- Lines issued before this update have no period, so the planner keeps using the recorded set-up / tear-down times for them.
- Not done on purpose: a per-event "issued the evening before counts as set-up" cut-off. It is still a guess and the
  explicit period (with the time-based fallback) covers the same need more accurately.
- (Done in the follow-up below: returns inherit the period, and the period is in the exports.)

---

# Update: returns keep the period, and the period is in the exports

Closes the two limits left by the previous update.

## What you get
- **Returns take the period of the stock they give back.** When someone returns stock, the app already works out which
  issue(s) it came from (oldest first). It now also reads each of those issues' period, so a return of stock issued for set-up
  is booked as a set-up return. A return that covers stock issued under different periods is split over several lines, one per
  period (for example, 15 returned from 10 set-up + 10 event day + 10 tear-down becomes 10 set-up + 5 event day). Nobody
  chooses anything; the Return Stock screen is unchanged and the totals per event, item and person are exactly the same as
  before (only the number of ledger lines can grow when a return spans periods, as it already did for several events).
- **Planner:** a return that carries a period comes off exactly that period, so a set-up return no longer lowers the event-day
  or tear-down prediction. Returns without a period (everything recorded before this update, or against stock issued without a
  period) keep the previous behaviour: shared out in proportion. If a period ever received more returns than it issued, the excess
  is shared out in proportion, so the item total is always issued minus returned.
- **Exports:** the **Transaction ledger** export has a new **Event Period** column (Set-up / Event day / Tear-down, blank when not
  stated), in CSV and JSON and in the column picker; it is not in the PDF's default column set, so existing PDF layouts do not
  change. The **Event page** exports (CSV/Excel table and the PDF/Excel report) now include a **Period** column. The full backup
  export already contained the new field.

## Why it is safe for the live app
- **No new database change.** It reuses the optional `transactions.event_phase` column from the previous update.
- **Returns can never be blocked or altered by it.** Stock, quantities, the over-return check and the existing attribution run
  first and unchanged. The period step runs afterwards inside a savepoint: if the open issues do not line up, the return is larger
  than expected, or the column is missing, it hands back the original slices and the return is booked exactly as before.
  Returns for site use, kits and "return all" are not touched (consumables cannot go through "return all" anyway).
- **Undo** works on a return that was split over several period lines (verified); over-returns are still refused.
- **Self-healing:** the "does the column exist" answer is re-checked every 30 seconds, so if the column were ever missing under
  a running server, the planner, exports and issue/return all return to the old behaviour on their own (verified, including a
  server started without the column).

## Tests
`cd backend && npm test`: 27 tests (4 new on the period split of returns: a tagged return comes off only its period, mixed tagged
and untagged returns keep the exact total, an oversized tagged return neither loses nor invents stock, and rows without the new fields
behave exactly as before). Also verified on a real PostgreSQL: a 15-unit return across set-up / event day / tear-down stock split
10 + 5 and tagged correctly, the planner then showing set-up 0, event day 5, tear-down 10, undo of the split return, unchanged
untagged and site-use returns, the over-return refusal, the ledger export column (CSV and JSON), and the Event page build.

## Deploy / roll back
Deploy as usual; no migration beyond the previous update's column. Roll back by redeploying the previous zip.

---

# Review pass (period tag and returns)

A full re-read of every change found one real problem, now fixed; nothing else.
- **Fixed: possible database-connection pile-up under heavy load.** The "does the period column exist" check asked the connection
  pool for a second connection while the issue/return request already held one. If many tagged issues or returns ran at the
  exact moment the (30-second) check expired, they could all wait on each other until a timeout. The check now runs on the
  request's own connection (in a savepoint). Verified with the pool limited to 3 connections and 30 simultaneous tagged
  issues and 30 simultaneous returns: all 60 succeeded in about 0.3 s, and every return carried the right period.
- Re-checked and fine: the issue and return SQL, stock balances, undo, retry protection, kits and site-use paths, older open
  browser tabs, both exports with and without the column, the Issue Stock screens (the period resets when the event changes
  and is never sent for site use or kits), and a clean run of the whole flow on a freshly upgraded old-schema database
  (no server errors logged). Backend suite: 27 tests passing; the frontend production build passes.

---

# Update: smarter, faster location matching

**The limit:** past events only counted as "the same location" when the Location text was identical (ignoring case and
spacing). Real entries are written many ways ("Main Bowl", "Mainbowl Hall", "Mainbowl, WSC"), and one event can span several
areas, so the planner usually found too few matches and fell back to using every event, location-blind.

## What you get
- A location is now read as a set of **areas**: it is split on commas, `;`, `/`, `&`, `+`, "and" and spaced dashes, then each
  area is made spelling-insensitive: case, punctuation, spacing, plurals, filler words (*hall, room, area, venue, the, of ...*)
  and a leading count ("2 Offices") are ignored. So "Main Bowl", "Mainbowl", "Main-Bowl" and "Mainbowl Hall" are the same area.
- Two locations count as **alike** when their areas overlap by at least half (Jaccard overlap 0.5):
  - "Mainbowl, WSC" and "Mainbowl Hall" -> alike (this is your case);
  - "Mainbowl" and "Mainbowl, Exhibition Hall 2, Banquet Hall, 2 Offices, VIP Lounge" -> **not** alike (a one-area event and a
    five-area event do not consume the same), so a large multi-area event is not mixed into a Mainbowl-only estimate.
- The rule is otherwise unchanged: with at least 2 matching past events only those are used, else every event. Word-for-word
  identical locations always match, so nothing that matched before stops matching.
- The confidence badge says **"similar location"** when some of the events used are alike rather than identical, and
  **"same location"** when they are identical.

## Efficiency
- Each location text is analysed once and remembered (bounded to 1,000 entries), so the six predictions in one forecast (crew
  and consumables for each period) share the work instead of re-parsing every event each time. 2,000 forecasts over 40 events
  run in well under half a second (tested).
- Pure calculation only: no extra database query, no schema change, no change to the API shape except one additive field,
  `basis.similar`.

## Tests and safety
`cd backend && npm test`: 34 tests (7 new: spelling/plural/filler/count handling, similarity values, your Mainbowl cases,
multi-area events not being mistaken for single-area ones, identical text unchanged, empty/punctuation-only locations, and speed). All
earlier tests pass unchanged. Verified through the live API on a real PostgreSQL ("Mainbowl" matched events saved as
"Mainbowl, WSC" and "Main Bowl Hall" and reported `similar: true`; an unrelated location still fell back to all events). Frontend
production build passes. Roll back by redeploying the previous zip; nothing is stored.

## Tip
You do not need to retype old locations. For events you want treated as one place, keep the main area name in the Location
field (for example "Mainbowl, WSC" and "Mainbowl Hall" already match each other).

---

# Update: optional "Adjust crew for shift length"

**The limit:** crew was predicted per guest only. Hours were recorded for set-up and tear-down but never used, so a 6-hour
tear-down was asked to staff like a 12-hour one.

## What you get
- **Plan an event > The event**: a new switch, **Adjust crew for shift length**, **off by default**. With it off, every
  number is exactly what it was before this update.
- **How it works:** each past event's crew is scaled to the planned hours before the per-guest average is taken
  (`planned hours / that event's hours`), so a past 12-hour tear-down used to plan a 6-hour one gives about half the crew.
  The scale is **capped at 0.5x to 2x per past event**, so one odd event cannot distort the result, and the result is still
  rounded up to whole people. The "typically low-high" range is scaled the same way.
- **Which hours are used:** the event day uses the *From / To* boxes of the event; set-up and tear-down use their own start
  and end (or, before you switch them on, the usual pattern they would be pre-filled with).
- **Past events with no recorded hours are still used, unscaled**, not dropped, so switching the switch on never shrinks the
  history. The hint under each crew box says what happened, e.g. *"scaled x0.5 for 6 hrs"*, *"limited to 0.5x-2x"* or *"hours
  not recorded for past events, so not scaled"*, and a line above the numbers says how many past events had hours.
- **Record event numbers**: new optional **Event day: crew worked from / to** times (an end before the start means the next
  day). Set-up and tear-down hours were already recorded. Without event-day times, the event-day crew is simply not scaled
  (the hint says so); recorded set-up / tear-down hours are enough for those two.
- **Planning from an existing event** now also fills *From / To* from its recorded event-day times.
- **If you change the switch or the hours after calculating**, a notice says the prediction is out of date and to press
  *Recalculate*. Numbers you edited are never changed silently.
- **Consumables are unchanged** and stay per guest: tissue and chemicals follow head-count more than hours.

## Why it is safe for the live app
- **No database change.** The event-day times are stored inside the existing `events.phases` JSON (key `event`), so there is
  no migration and no new column; old backups restore as before. Older code ignores the extra key.
- **Backward compatible API.** `eventTimes` is optional on the save call, and `adjustHours`, `hours`, `setupHours` and
  `teardownHours` are optional on the forecast call; without them nothing changes. A save from an older open browser tab
  (no `eventTimes`, with or without `phases`) keeps recorded event-day times, and saving set-up / tear-down never wipes them.
  `phases: null` clears only set-up / tear-down; `eventTimes: null` clears only the event-day times; Clear on the screen clears all.
- **Validated:** times must be `HH:MM`, start and end cannot be equal, and planned hours must be a number above 0 and up to 336.
  A bad value is refused with a clear message instead of being guessed. Hours without the switch on are ignored.
- **Files touched:** `services/forecast.js`, `routes/planner.js`, `pages/EventPlanner.jsx`, `utils/eventPlanner.js`, tests.
  Stock, events, exports and every other screen are untouched. No new packages; the production build passes.

## Tests
`cd backend && npm test`: 42 tests (8 new: hour calculation incl. overnight, the 0.5x-2x cap, off-by-default equals old results,
6 h vs 12 h gives half, capping, events without hours kept unscaled, event-day times used, validation). Also verified on a real
PostgreSQL through the API: save/read/clear of event-day times, older-client saves keeping them, adjusted vs unadjusted forecasts
(event day and tear-down), caps, and refusal of bad hours or times (0 server errors).

## Deploy / roll back
Deploy as usual (Compose: `docker compose up -d --build`; Render: redeploy). No migration step. Roll back by redeploying the
previous zip; the extra `event` key in `phases` is ignored by older code and can stay.

## Notes
- It only helps once past events have hours recorded. Existing set-up / tear-down hours already count; add event-day times
  under *Record event numbers* for the event-day crew.
- Staffing does not scale perfectly with hours (shifts, minimum crews), which is why it is a switch and why it is capped.

---

# Fix: numbered places in a location ("Cinema 1,2&3", "Cinema 1-3")

**The bug:** a location such as `Cinema 1,2&3, VIP Lounge, Banquet Hall, Rooftop, Mainbowl` was read as the areas `cinema1`,
`2`, `3`, ... : the "2" and "3" lost their "Cinema", so they could never match an event typed as `Cinema 1, Cinema 2, Cinema 3`
(or `Cinema 2`). A range such as `Cinema 1-3` or `Cinemas 1 to 3` collapsed into one wrong area (`cinema13`).

**The fix (location matching only, nothing stored):**
- A bare number in a list now takes the name of the numbered place before it: `Cinema 1,2&3`, `Cinema 1 and 2 and 3` and
  `Cinema 1, 2, 3` all mean cinema 1, 2 and 3, the same as `Cinema 1, Cinema 2, Cinema 3`.
- Small ranges are expanded (`Cinema 1-3`, `Cinemas 1 to 3`, up to 20 places); a huge range is left alone.
- Unchanged: `Exhibition Hall 2` (the number is part of the name), `2 Offices` (a count, ignored), a number after an unnumbered
  place (`Rooftop, 2`), and every location that worked before.
- Safe: pure calculation in `services/forecast.js`, no database or API change; existing events need no editing. 45 backend tests
  pass (3 new).

**How to type locations (best practice):** separate areas with commas, give each a stable name (`Mainbowl`, `VIP Lounge`,
`Banquet Hall`), write numbered places as `Cinema 1, Cinema 2, Cinema 3` (or `Cinema 1-3` / `Cinema 1,2&3`), and use the same
names every time. Spelling, case, "Hall/Room/Area" and plurals do not matter. Put the main area first. Two events count as the
same kind of event when at least half of their areas overlap.

---

# Update: closing statement in the request email

The email now ends like the usual event emails (plain text, Outlook copy and mail-app link all use it):

> Kindly note that the figures at this time are indicative only and may scale upwards based on event requirements.
>
> Thank you for your attention, and we await your approval.
>
> Best Regards,
> *(logged-in user's name)*

It replaces the previous one-line "Kindly acknowledge and confirm availability." and the "Regards," sign-off. Only the wording at the
end of `buildEmail` in `frontend/src/utils/eventPlanner.js` changed: no database, API or table-layout change, and the production
build passes. The company line (e.g. "International Facilities Services Limited") is not added automatically; type it under your
name after pasting, or ask for it to be added.

---

# Update: planner accuracy and efficiency pass

Goal: make the predictions measurably more accurate, say how accurate they are, and trim wasted work. All changes are pure
calculation plus one small route edit: **no database change, no new package, no API breakage** (new fields are additive).

## Accuracy
1. **Fixed-size lines no longer scale with the crowd.** Before, every line (FM, HSE, technical crews, fixed cleaning
   supplies) was multiplied per guest, so a crew of 2 FM at 1,000 guests became 10 at 5,000. With 4+ past events each line
   now tries both models on its own history and uses **flat** (same amount whatever the attendance) only when it is clearly
   better (error under 85% of per-guest, leave-one-out). Security, cleaners, tissue etc. stay per guest. Under 4 events
   nothing changes. Each row carries `model: 'per-guest' | 'flat'`, and the screen's hint says which.
2. **Occasional items are no longer over-asked.** An item used at fewer than half of the comparable events used to be rated
   over only the events it appeared in, so it was requested at full quantity every time. It is now scaled by how often it was
   used and flagged "occasional, remove it if not needed". Regular items (half or more) are unchanged.
3. **Recent events count more** (half-life about 18 months, never below 25%). Events without a usable date count fully.
4. **Outlier events are pulled back** (5+ events, Tukey 1.5 x IQR fence) instead of dragging the average. They still count,
   and the observed low-high range still shows them. The hint says how many were down-weighted.
5. **Honest accuracy figure (backtest).** Each past event is predicted from all the *other* events with the same method and
   compared with what it really used. The screen shows, for manpower and consumables, the share of past predictions within
   20% and the typical miss, plus a **suggested safety margin** (the amount that would have covered 80% of past shortfalls,
   rounded up to 5%, capped at 50%) with a one-click "Use N% and recalculate". Nothing is claimed with fewer than 8
   comparisons. Your own margin setting is never changed silently.

## Efficiency
- The time-zone check no longer queries PostgreSQL on every forecast (valid zones are remembered, bounded; invalid ones are
  still refused every time).
- The backtest reuses the data the forecast already loaded: no extra query. A 40-event, 60-item history backtests in well
  under a second (tested). If it ever failed, the forecast is still returned without the accuracy figure.
- Already efficient and left alone: lazy-loaded page, one events query plus one grouped usage query capped at 40 events,
  memoised location parsing, existing indexes.

## Tests
`cd backend && npm test`: 67 tests (22 new: recency, outliers, occasional items, model choice, backtest incl. speed and
"never predicted from itself", crew/consumable flat cases). `cd frontend && npm test`: 9 (3 new: hint and accuracy wording).
The frontend production build passes.
**Not run here:** the live-PostgreSQL checks used in earlier updates (no database was available in this session). The SQL
was not touched, only the time-zone cache and the extra response field, but please do a quick smoke test (Calculate with a
past event's location) after deploying.

## Deploy / roll back
Deploy as usual; no migration. Roll back by redeploying the previous zip.

## Notes
- Accuracy depends on recorded attendance and crew. The figures appear only once enough past events are recorded.
- Possible later: regression with a fixed + per-guest part, event type as a factor, and unit pack-size rounding.

---

# Update: full scan and optimisation pass

Method: dependency audit, ESLint (hooks, unused code), bundle review, and a **real run**: the API against PostgreSQL 16 with
4,000 items, 321 events and 60,000 transactions, driven by an end-to-end script (login, items, receive/issue/return with
event periods, planner, exports, backup, restore, error cases). Result: 0 failures, no functional bugs found.

## Changed
- **Outstanding screen about 4x faster** (about 1.1 s to 0.3 s at 23,000 lines): the time was not SQL (0.13 s) but sorting
  with `localeCompare(..., options)`, which builds a new collator on every comparison. One shared `Intl.Collator`, same order.
- **Restore now runs `ANALYZE`** (best effort). A restored database has no planner statistics, and until autovacuum caught
  up the same screen took about 2 s. Measured right after a restore: about 0.35 s.
- **PDF libraries upgraded** (jspdf 2.5 to 4.2, jspdf-autotable 3.8 to 5.0): clears the critical advisory. The PDF code was
  checked with the new versions (table, repeating header, row styling, multi-page). `npm audit` (backend): 0 issues.
- **Planner: "occasional" is judged since an item's first use**, so an item introduced recently is no longer scaled down
  because older events happened before it existed. Events without dates always count.
- Removed dead code found by the scan (unused imports, an unused helper).

## Found and deliberately NOT changed
- `react-router-dom` advisories (2 moderate) need a jump to v7. The app depends on `useBlocker` with a data router and v7
  changes how updates are scheduled, which needs a browser test I could not run here. The advisories concern server-side
  rendering, `redirect()` in data loaders and a pattern-matching slowdown, none of which the app uses. Plan it as its own change.
- `vite` / `esbuild` advisories affect the development server only, not the production build.
- Remaining ESLint "errors" are intentional (control-character filters, a filename pattern, a custom `pinned` option prop).
- Everything else measured fast on the large data set: item list 40-70 ms, search 30 ms, planner forecast 60-90 ms,
  transactions 6 ms, event detail 5 ms. The first-load bundle is about 50 kB gzip app code plus React; PDF and screenshot
  libraries load only when an export is used.

## Tests
Backend 69 (all pass), frontend 9 (all pass), production build passes.

---

# Update: faster accuracy figure, stock check, and "based on which events"

Goal: make the planner cheaper to run and more useful to the person who has to act on it. No database change, no new package,
no API breakage (new response fields are additive). Every existing prediction is **byte-for-byte unchanged**: the maths was
recorded on a seeded 36-event / 120-item history before the change and compared after (identical).

## Efficiency (measured)
- **The accuracy figure is remembered.** The leave-one-out backtest only looks at past events, yet every *Calculate* (new
  attendance, new margin, "Use N% and recalculate") redid it: about 0.3 s of blocked server time with 300 items and about 1 s
  with 1,000. It is now keyed by a hash of exactly the data it reads (attendance, location, date and crew of each past event, plus
  the consumable usage) and of the calendar day, so it can never be stale: edit any of that and it is recomputed. Against a real
  PostgreSQL, a repeat forecast went from the cold 34 ms to 9 ms, and the figure changed at once after a past event was edited.
- The backtest only builds rows for the items the held-out event really used (the same rows as before, fewer of them), and each
  robust statistic is computed once per row instead of up to three times.
- Left alone on purpose: the SQL (60-90 ms on 60,000 transactions, measured earlier), the model choice, and every constant.

## More useful
1. **Stock check.** The plan now says whether the store can cover it. Quantities are added up per item across the event day and
   every period that goes into the email (tissue for set-up and for the event day is one need), then compared with what is on hand.
   Shortages show on the line itself ("Short: 100 in stock, 132 needed in total, so 32 more to order"), in a table, and as a
   **Copy shortage list** for a purchase request. It updates live as quantities are edited or a period is switched on or off. It
   compares with stock on hand now: it does not reserve stock or look at other events, and hand-typed lines are not checked.
2. **"Which past events is this based on?"** A collapsible list under the confidence chips (name, date, venue, guests, and whether
   it fed consumables, manpower or both). A mistyped attendance or crew number is now easy to spot instead of silently skewing every
   prediction. The API adds `basis.eventIds` to the consumable and crew forecasts to feed it (the `history` it was already sending,
   but the screen never showed).
3. **A nudge for unused data.** Past events (not upcoming) with no recorded attendance cannot be learned from. The Plan tab now says
   how many there are and links to *Record event numbers*.

## Tests
`cd backend && npm test`: 74 (5 new: memo returns the same figure for the same data, recomputes for every kind of change and on a new
day, `only` rows equal full-run rows, basis ids). `cd frontend && npm test`: 14 (5 new: stock check sums periods, decimals, unknown
items, shortage text, missing numbers). Production build passes.
Also run: the real screen in a simulated browser (nudge counts only past events without attendance; stock check passes with the
set-up off, turns short when it is switched on and the totals add up, clears when a quantity is lowered; basis list names the event),
and the API against PostgreSQL 16 end to end (12 events, 4 consumables: forecast, `basis.eventIds`, accuracy identical across
attendances, accuracy changes after an edit, a bad attendance still refused).

## Found and deliberately NOT changed
- **Plan versus actual tracking** (saving each plan and comparing it with what was really used) is the best long-term accuracy check,
  but needs a new column; the backtest remains the honest proxy until you want it.
- The suggested safety margin counts only items that were used at the held-out event, so "occasional" items (which are scaled down on
  purpose) can nudge it up. Changing a statistic without real data to validate it against would be a guess; revisit with a year of events.
- Rounding requests up to whole packs, and other upcoming events' claims on the same stock, are possible later steps.

## Deploy / roll back
Deploy as usual (`docker compose up -d --build`); no migration. Roll back by redeploying the previous zip.
