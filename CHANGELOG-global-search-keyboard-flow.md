# Global search & keyboard flow

Frontend only. No API, database or deployment changes: it is safe to deploy over the live app and
there is nothing to migrate. Search runs on the items and events the app already loads for the
current site, so it can never show another site's records.

## Global search (quick jump)
- Press `/` (when not typing in a field) or `Ctrl+K` / `⌘K` (works everywhere) on any screen, or use the
  new **Search** button in the header (the only way on a phone or tablet without a keyboard).
- Finds **items** (name, SKU, category, location), **events** and **screens** (admin-only screens are
  only offered to admins). Several words must all match; accents and capitals are ignored; names that
  start with what you typed rank first, then SKU / word-start / partial matches.
- With nothing typed it shows your last 5 opened items / events and a "Go to" list of screens.
- `↑` `↓` move, `Enter` opens, `Ctrl/⌘+Enter` opens in a new tab, `Esc` clears then closes.
  Results are real links (middle-click / right-click work). Focus returns to where you were on close.
- Accessible: dialog + combobox + listbox roles, `aria-activedescendant`, screen-reader announcement of "Nothing found".
- "Recent" is remembered per browser in `localStorage` and is optional: if storage is blocked, search still works.

## Keyboard flow
- **Enter moves to the next field and, in the last field, submits** (Receive, Issue, Return forms, Return-all,
  Bulk receive/issue review, Item, Event, Fault and Recipient dialogs). Previously Enter in the first field
  submitted the whole form half-filled.
- `Ctrl/⌘+Enter` submits from anywhere, including Notes boxes (where plain Enter still types a new line).
- Safe by design: dropdowns / comboboxes keep Enter for picking an option; an empty *required* field shows
  the browser's message instead of being skipped; no action while a save is in progress (no double booking);
  never fires during IME text composition; buttons, checkboxes and radios keep their normal behaviour.
- **Pick an item with the keyboard**: on Receive, Issue and Return, type in the search box and press Enter to
  choose the top match (Issue also matches kit pieces, as the list does).
- **Sensible focus after each save**: after a successful Receive / Issue (and after "Change") the item search box is
  focused, so the next item can be typed straight away. The quantity field is still focused when an item is picked.

Files: `utils/search.js`, `components/CommandPalette.jsx`, `hooks/useEnterFlow.js`, `components/SearchBar.jsx`
(new optional `onEnter`), `components/Layout.jsx`, and one-line `onKeyDown={enterFlow}` on the forms listed above.
