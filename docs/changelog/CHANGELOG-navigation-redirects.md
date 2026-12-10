# Navigation, redirects & friendlier links

## Sign-in redirects
- Opening a link while signed out (`/inventory/123`, `/faults?status=resolved`) now goes to `/login?next=…` and, after sign-in, lands on exactly that page.
- `next` is validated (`safeInternalPath`): only paths inside the app are accepted, so `/login?next=https://evil.example`, `//evil.example`, `/\evil.example`, `javascript:` etc. fall back to the dashboard (no open redirect). Login and `/api` are never valid targets.
- An expired / rejected session no longer hard-reloads the page: the app signs out in place, shows "Your session ended" and returns the person to where they were after signing in.
- Deliberate sign-out goes to a plain login page (does not remember the page just left).
- Visiting `/login` while already signed in forwards to the destination.
- A forced password change (temporary password) keeps the original destination and continues to it afterwards.

## Shareable, Back-button-friendly URLs
Search, filters, page, tab and date are kept in the address bar (defaults are omitted to keep URLs short; hand-edited values are validated):
`/inventory?q=drill&category=Tools&type=kit&lowStock=1&page=2`, `/faults?status=resolved&usability=unusable&q=…`, `/activity?type=issue&page=3`, `/daily-issues?date=2026-03-14`, `/return?tab=…`, `/exports?tab=…`, `/issue?mode=bulk`.
Typing uses `replace` (no history spam); page / tab / filter changes create history entries so Back steps through them.

## Real links, canonical addresses
- Old / guessable addresses redirect in-app (`/items/:id`, `/dashboard`, `/reports`, `/faulty-items`, …) keeping `?query` and `#hash`.
- Unknown addresses show a helpful 404 inside the app shell; admin-only screens show a clear "administrators only" page instead of a blank/silent redirect.
- Missing item / event shows "not found" (not during loading) with a way back; deleting an item uses `replace` so Back doesn't return to it.
- Trailing slashes (`/inventory/`) and `/index.html` get a permanent 301 to the canonical address (nginx and the Express single-container mode).
- A missing hashed asset is a real 404, not the HTML shell. A tab left open across a release reloads once automatically when a page chunk has vanished.
- Event names, the sidebar brand, the Dashboard button are real `<a>` links (open in new tab, copy link).

## Usability & accessibility
- Breadcrumbs on detail screens; Back falls back to the parent screen when there is no in-app history (link opened in a new tab).
- Browser tab titles per screen ("Cordless Drill · Company").
- New screen opens at the top; Back/Forward restores scroll position; `#fragment` links scroll to their target.
- Focus moves to the new screen and its title is announced to screen readers; "Skip to main content" link; labelled menu buttons; login fields have labels + autocomplete for password managers.
- A crash on one page no longer blanks the app: the error box is inside the layout, the menu keeps working, and navigating elsewhere clears it.
- `robots.txt` / `noindex` (private tool), `theme-color`, `<noscript>` message.

Files: `frontend/src/utils/navigation.js`, `hooks/useUrlParams.js`, `hooks/usePageTitle.js`, `components/{Breadcrumbs,RouteEffects,Redirect,StatusPage}.jsx`, `App.jsx`, `Layout.jsx`, `pages/Login.jsx`, `frontend/nginx.conf`, `backend/src/index.js`.
