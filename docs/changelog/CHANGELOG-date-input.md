# Update: date boxes always show the month (app wide)

## Why you saw "dd-----yyyy"
Every date box in the app was the browser's own `<input type="date">`. A browser draws that box in the **device's regional
format**. Your device writes dates as day - month-name - year (dd-MMM-yyyy), and when such a box is empty the browser prints
"---" where the month name goes, between two dashes. So `dd` + `-` + `---` + `-` + `yyyy` reads as **dd-----yyyy** and the month
looks missing. It was not a data problem and the month was being stored correctly. The app cannot change how a browser draws its
own date box, so the fix is to stop using it for display.

## What changed
- One shared **DateInput** replaces all 10 browser date boxes (Event Planner: event date and set-up / tear-down start and end;
  Events: start and end; Daily issues; Exports page range; Export dialog range).
- It always shows the month spelled out: the empty box says **dd-mmm-yyyy** and a chosen date reads **06-Dec-2026**. The same on
  every device, whatever its regional setting, and unambiguous (no 06/12 versus 12/06 confusion).
- The **calendar button** still opens the browser's calendar for picking.
- You can also **type** it: 06-Dec-2026, 6 dec 2026, 06/12/2026, 6.12.26 or 06122026 (day first). A two-digit year is completed on
  leaving the box; the text is tidied to 06-Dec-2026.
- A date that is not real (31-Feb-2026) or outside the allowed range (Daily issues cannot be in the future) turns the box red with
  a message, blocks the form from submitting (the Events form still requires its dates), and never leaves an old date behind.
- Nothing else changed: the value passed around the app and stored is still `YYYY-MM-DD`, so the database, API, exports and
  reports are untouched. Dates shown in tables and exports already used month names.

## Not changed
The time boxes (`--:-- --`) are still the browser's own; they show fine. They can get the same treatment if you want.

## Tests
`cd frontend && npm test`: 19 (5 new for the date text: format, the accepted ways of typing, refusing impossible dates and leap
days, 2-digit years, every day of a leap year round-trips). Production build passes. The new box was also driven in a simulated
browser: empty placeholder, typing, tidy-up on leaving, short year, impossible date (red, form blocked, stale date cleared), an
outside change replacing bad text, the calendar picker and its button, required, and a `max` date. The Event Planner screen was
re-run with it (choosing an existing event fills the date as 01-May-2026). **Not run here:** a real Edge / Chrome / phone browser;
please open an event once and try the calendar button and typing a date.

## Deploy / roll back
Front-end only, no migration: `docker compose up -d --build`. Roll back by redeploying the previous zip.
