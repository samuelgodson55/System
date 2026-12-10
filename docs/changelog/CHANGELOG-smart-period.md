# Smarter "Period" suggestion on Issue Stock

**Where:** Issue Stock and Bulk Issue > Purpose: Event > *Period*.

## What changed
The hint ("Looks like Event day... Use Event day") now works from the *moment* as well as the date, using data the app
already has. **Nothing new to set up or enter.**

Order of precedence (most exact first):
1. **Set-up / tear-down times recorded in the Event Planner** (same rule the planner uses for untagged lines): up to the end of
   set-up = Set-up; from the start of tear-down = Tear-down.
2. **Event dates**: before the first day = Set-up, on its days = Event day, after the last day = Tear-down.
3. **Event-day times from the Planner** (if recorded) refine the edges: before doors open on day 1 = Set-up; after close on the last
   day = Tear-down. A close time at or before the start time means the event runs past midnight and stays "Event day" until it closes.
No dates, or unusable data: no suggestion (never a guess).

## Do I need to create separate "set-up" and "tear-down" days?
No. Create the event with its real start and end dates only. Optionally record set-up/tear-down/event-day times once in the
Event Planner (needed anyway for its forecasts); the suggestion then becomes exact, with no duplicate entry.

## Speed / safety
- Frontend: one pure function, no request, no timer, no new dependency; recomputed only when the selected event changes.
- After the Event Planner saves times, the app re-reads the events list once (`refreshEvents`) so the issue forms see them without a reload.
- Backend: `GET /api/events` adds an optional `times` object (a few short strings) read from the existing `events.phases` column
  already loaded by `SELECT e.*`. No new query, column or migration; events without times are returned exactly as before.
- The suggestion is still only offered with one tap, never applied silently. Existing period tags and exports are untouched.
- 10 new tests (`cd frontend && npm test`: 29 pass). Roll back by redeploying the previous version.
