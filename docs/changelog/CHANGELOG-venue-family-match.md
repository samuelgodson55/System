# Event Planner: "Cinemas" and "Exhibition Halls" now tick their locations

## Problem
"Tick from the venue text" (and the pre-ticks when choosing an existing event) matched only places written with their
number. A venue typed as "Cinemas" or "Main Bowl, Exhibition Halls" suggested nothing for the cinemas / halls, so the
cleaning team was under-counted unless the planner noticed and ticked them by hand.

## What changed
- A family name written without a number now stands for every numbered place of that name, but only when the family has
  more than one member: "Cinemas" -> Cinema 1, 2 and 3; "Exhibition Halls" -> Exhibition Hall 1 and 2.
- Numbered wording is not widened ("Exhibition Hall 1" is still only Hall 1; "Cinema 1 & 2" is still 1 and 2), and a
  single place is never widened ("Banquet Hall" is only the Banquet Hall).
- Still a suggestion only: nothing is ticked silently.

## Files
`backend/src/services/cleaningPlan.js` (matchVenue), `backend/test/cleaningPlan.test.js` (4 new assertions).
No database, API shape or stored plan change.

## Left as it was (ambiguous on purpose)
"Car Park" and "VIP" on their own still suggest nothing: each could mean more than one location (Multi-level / VIP car
park; VIP floors / lounge), so the planner should tick them.
