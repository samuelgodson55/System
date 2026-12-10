# Dropdown scroll fix, clear (×) on every search, leaner loading

## Bug: category (and every other) dropdown could not be scrolled by dragging its scrollbar
Cause: `useAnchoredMenu` re-measured the menu on *every* scroll event, including scrolls inside the
menu itself. `Select` then re-ran "scroll to the highlighted row", snapping the list straight back
(to the selected row, e.g. "All categories") while you dragged.

Fix
- `hooks/useAnchoredMenu.js` – ignores scroll events coming from inside a menu (`data-anchored-menu`),
  batches measuring to one per animation frame, and skips state updates when the position is unchanged.
- `components/Select.jsx` – scrolls to the highlighted row only on opening and keyboard moves
  (never on hover or the person's own scrolling); touch-friendly scrolling; menu marked `data-anchored-menu`.
- `components/RecipientCombobox.jsx` – menu marked the same way.

## Clear (×) button on every search field
- `components/SearchBar.jsx` – × appears as soon as there is text; click empties the field and keeps focus.
  Esc also clears (first press), without closing a surrounding dialog.
- Dropdown search boxes inside `Select` – same ×, and Esc clears before closing.
- Recipient picker – × next to the chevron.
- "Search item…" (fault form) and "Filter pieces…" (kit return) now use `SearchBar`.

## Efficiency
- Pages (except Login/Dashboard) are lazy-loaded: smaller first download.
- Vendor chunks (react, icons) split for better caching (`vite.config.js`).
- Inventory search uses `useDeferredValue`: typing stays instant on large lists.
- `SearchBar` is memoised.

No backend, API or database changes.
