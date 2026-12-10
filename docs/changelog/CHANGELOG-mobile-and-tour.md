# Mobile layout pass + first-run tour

## First-run tour (staff and admin)
- A short guided tour (8 steps) opens **once** the first time a person signs in. Staff and admins see different
  last steps (what an administrator handles / the admin tools and recovery codes). It never opens on the login page
  or over the forced "change your temporary password" screen; after that password is changed it appears.
- **Replay any time:** menu → *Take the tour* (works on phones too) or *My profile → Replay the tour*. Replaying
  never changes the saved "seen" state. Keyboard: ← → move, Esc closes. Each step has an "Open <screen>" shortcut.
- On a phone it is a bottom sheet with thumb-sized buttons; on larger screens a centred card.
- **Remembered on the server**, per account (`users.tour_completed_at`, added automatically on start), so it does
  not come back on another device or after clearing the browser.
  Existing accounts have no value yet, so everyone sees it **once** after this upgrade.
  To show it again to someone: `PUT /api/auth/tour {"seen": false}` as that user, or
  `UPDATE users SET tour_completed_at = NULL WHERE username = '...';`.
- Wording lives in one file: `frontend/src/utils/tourSteps.js` (plain data; add/remove/reorder steps there).

## Mobile responsiveness
- Page height follows the *visible* screen (`100dvh`), so the bottom of a page is no longer hidden behind the
  browser's address bar; notch / home-indicator safe areas respected (`viewport-fit=cover`).
- Form fields are 16 px on phones: iOS Safari no longer zooms the page when a field is tapped.
- Touch targets are at least ~40 px on touch screens (buttons, inputs, tabs, icon buttons in tables).
- **Inventory list**: on phones each row is a card (name, category, type, quantity, status, location, action
  buttons) instead of a table that scrolled sideways and hid the quantity. Kit pieces stay under their kit.
  Tablets and desktops keep the table. The mechanism is reusable: class `table-stack` + `data-label` /
  `data-primary` / `data-actions` on cells (see `index.css`).
- **Dialogs** open as a bottom sheet on phones (full width, sized to the visible screen, scrolls inside).
- Backups buttons wrap instead of running off the screen; the Units and Backups tables scroll inside their card.
- Checked in a headless browser at 360 px and 320 px wide on every main screen: no sideways page scroll.

## Files
Backend: `db/schema.js` (column), `routes/auth.js` (`tourSeen` on the session user, `PUT /api/auth/tour`).
Frontend: `components/Tour.jsx` (new), `utils/tourSteps.js` (new), `main.jsx`, `components/Layout.jsx`,
`pages/ProfilePage.jsx`, `components/Modal.jsx`, `pages/InventoryList.jsx`, `pages/BackupPage.jsx`,
`pages/UnitsPage.jsx`, `index.css`, `index.html`, `utils/api.js`.

## Verified
Existing tests pass (frontend 29, backend 97). The new endpoint was run against a real PostgreSQL (flag saved,
read back through `/me`, reset, 401 without a token). The tour was driven in a headless phone browser: opens
once, closes on Done/Skip/Esc, is saved on the server, stays closed after reload, replays from the menu and profile.

## Deploy
Rebuild both images (`docker compose up -d --build`). No manual migration: the new nullable column is added on start.
