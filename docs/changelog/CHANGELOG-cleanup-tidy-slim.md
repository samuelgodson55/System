# Clean-up, UI tidy and slimmer build

No database, API or behaviour changes: an existing install upgrades by redeploying as usual (no manual step).

## Clean-up
- Removed a stale, partial duplicate of the whole project that was nested inside the project folder (`inventory-system/inventory-system`, 99 files, older than the real code and referenced by nothing).
- The 80+ change notes moved from the project root to `docs/changelog/`, with a table of contents in `docs/CHANGELOG.md`. README links updated.
- Removed dead code: unused `DISPOSAL_SOURCES` and `disposeParts` exports in the backend, the empty `scripts/` folder, the unused `@types/react` and `@types/react-dom` dev packages (the app is plain JavaScript).

## Smaller
- Production build is ~21 % smaller (1.9 MB -> 1.5 MB on disk): jsPDF's three optional libraries (html2canvas, dompurify, canvg) were bundled but only serve `doc.html()` / `doc.svg()`, which the app never calls. They are replaced by a tiny stub (`frontend/src/stubs/unavailable.js`, wired in `vite.config.js`). PDF, Excel and CSV exports were re-tested in a real browser.
- Docker build contexts no longer send tests, docs or `.env.example` into the images (`backend/.dockerignore`, `frontend/.dockerignore`, root `.dockerignore`).

## UI tidy
- Dashboard: export buttons in the Low stock and Recent activity cards are compact (the long explanation moved into a tooltip), "View all" no longer wraps, and on phones the cards no longer overflow the screen.
- Dashboard stat cards: two per row on phones, descriptions wrap instead of being cut off.
- `btn-sm` now really is small (a CSS ordering bug made it full size); the Export / Columns buttons in card headers use it.
- Inventory: SKUs stay on one line, and the "All types" filter uses the same dropdown as "All categories".

## Checked
Frontend tests 47/47, backend tests 154/154, production build, all 21 screens at phone and desktop width (no horizontal overflow, no console errors), CSV / Excel / PDF downloads, and a fresh `npm ci`.
