# Activation Sheets

The activation sheet is the form the event team sends Facility Management before an event (dates, spaces, entrances, power, security, call times, tables ...). Until now someone read it and retyped it into the Event Planner. Now it is filled in once, checked, turned into a run sheet and handed to the planner.

Menu: **Events > Activation Sheets** (hidden from the Manager role, like the Event Planner).

## What it does
- **Form that mirrors the sheet**: event, spaces and entrances, call times and power (general times plus per-day, per-space power windows), set-up and tear-down, security, technical services, tables and chairs, contact and sign-off. A half-filled sheet can always be saved.
- **Checks** (live, never block saving; one-click fixes where the answer is unambiguous):
  - "6pm - 12pm": an end of 12:00 that lands before the start is flagged as noon-versus-midnight (also for power times and power windows).
  - Tear-down that starts before the event ends (after a midnight finish, "immediately after" is 00:00 on the NEXT day).
  - Power coming on after the event starts or going off before it ends; staff and security call times after the event starts; security briefing after the call time.
  - Cars expected but no parking attendants; tables but no chairs; round-table seats fewer than the guests; seated event with no tables.
  - Several-day events with one set of times (choose the main day); power windows for spaces that are not ticked, overlapping windows, windows far outside the event dates.
  - Authorised after work was due to start, or with under two days' notice; no sign-off.
  - Third-party technical crew with no company named; security layout diagram required but not sent; no security for 200+ guests; entrances or spaces not in the cleaning plan.
- **Run sheet**: summary plus a time-ordered list per day (set-up, briefing, calls, power on/off per space, event start/end, tear-down), power by space, and the open points. Print / save as PDF, copy for Outlook, copy plain text, or open in the mail app. Times are 24-hour with midnight and noon spelled out.
- **Plan this in the Event Planner**: pre-fills the planner (name, venue text, main day, times, head count at the TOP of the guest range, the matching cleaning-plan locations, set-up and tear-down periods). A banner lists every assumption made. Nothing is calculated or saved until the planner's own Calculate / save.
- Copy a sheet to reuse it for the next event (dates, sign-off and the event link are cleared on purpose).

## Safety for the running app
- **No database change.** Sheets are stored per site as one JSON value in `app_settings` (key `activation_<siteId>`), like the cleaning plan. Nothing new to migrate; a restored backup contains them.
- No existing table, route, screen or calculation was changed. The only edits to existing code: a route + menu entry, four API calls, one audit label, and in `EventPlanner.jsx` a one-time read of the hand-off (it does nothing unless the planner was opened from an activation sheet) and a link next to "Activation sheet received from".
- Saves lock the site's row, so two people saving at once cannot lose a sheet; editing a sheet someone else changed gives a clear "reload" message instead of overwriting. Entries a future version cannot read are carried along untouched, and an unreadable stored value is never overwritten.
- Input is validated on the server (real dates, HH:MM times, whole numbers, bounded text, known spaces/teams only); all user text is escaped in the run sheet.
- Deleting a sheet is recorded in the audit log.

## API (all under /api/planner, any signed-in user of the site)
`GET /activation-sheets` · `POST /activation-sheets` · `PUT /activation-sheets/:sheetId` (`expectedUpdatedAt` for conflicts) · `DELETE /activation-sheets/:sheetId`

## Files
Backend: `services/activationSheet.js`, `routes/planner.js` (appended), `test/activationSheet.test.js`.
Frontend: `utils/activationSheet.js`, `pages/ActivationSheets.jsx`, `components/activation/*`, `test/activationSheet.test.js`, `test/fixtures/wscPlan.js`.

## Not included (on purpose)
Importing the PDF/paper sheet automatically: the tick boxes do not survive as text, so a parser would silently misread them. Use "Copy" on an earlier sheet to avoid retyping.
