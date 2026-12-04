# Feedback and safety

## What changed for people using the app
- **Toast notices with Undo.** Issuing, receiving, returning (single item) and bulk issue/receive now confirm with a
  notice such as "Issued 5 × Drill to Sam" and an **Undo** button for 8 seconds. The timer pauses while the pointer
  or keyboard focus is on the notice. Undo restores stock immediately; if it is no longer allowed (already
  returned, stock already used, too late, not your entry) the reason is shown. Bulk "Clear list" is undoable too.
  Kit issues/returns are confirmed with a notice but have no Undo (correct them with a new entry, as before).
- **No more browser pop-ups.** Every `alert()` / `confirm()` is replaced by an in-page dialog (clear button names,
  Esc cancels, destructive questions start on the safe button) or a toast.
- **Inline validation.** Errors appear beside the field (red, `aria-invalid`, focus jumps to the first one) on the
  Issue, Receive, Return, bulk and Add/Edit Item forms. The browser's pop-up bubbles are switched off there.
- **Stock-on-hand warnings.** While typing a quantity to issue, the field warns at once if it exceeds stock
  ("Only 240 pcs in store – you are trying to issue 9999 pcs", with a "Use 240" shortcut), and warns (without
  blocking) when the issue empties the stock or leaves it at/below the reorder level. Kit sets and kit pieces too.
- **Skeleton loaders** replace spinners and "Loading…" text: app start, page loads, inventory table, dashboard
  tiles, item/event detail, history lists, backups, activity, exports. Still shapes under "reduce motion".
- **Unsaved-changes protection.** Leaving a half-filled form (menu link, Back, reload, closing the tab) asks first.
  Dialogs (item, event, unit, fault, recipient, user, site, return) ask "Discard your changes?" when closed with
  Esc / X / click-outside / Cancel. Switching tabs within a page, signing out and expired sessions are not blocked.
- Dialogs are now accessible: `role="dialog"`, labelled, focus moves in / stays in / returns, Esc closes.

## Backend
- New `POST /api/transactions/undo { ids: [...] }` (`services/undo.js`). All-or-nothing, only for the person who
  recorded the lines (or an admin), within 5 minutes, plain items only, and only while history stays consistent
  (an issue that has since been returned, or a receipt whose stock was already used, is refused with a reason).
- `POST /api/transactions` responses now include `ids` (every ledger line written; a return can span several).
- Admin `DELETE /api/transactions/:id` now shares the same reversal code (same rules and messages as before).

## Technical notes
- `main.jsx` uses a data router (`createBrowserRouter`) — required by React Router for navigation blocking. The route
  table in `App.jsx` is unchanged.
- New: `utils/toast.js` (actions/durations), `components/{Toaster,ConfirmProvider,UnsavedChanges,Skeleton,Field}.jsx`,
  `hooks/{useUndoToast,useUnsavedChanges,useFormErrors,useCloseGuard}.js`.

## Review fixes
- The "Leave without saving?" dialog could ignore the answer after a re-render (and ask twice under React StrictMode in
  development). It now asks once per blocked navigation.
- Return form: the over-quantity message no longer repeats itself when the unit is the base unit.
