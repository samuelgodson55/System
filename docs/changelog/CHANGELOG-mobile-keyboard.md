# Fix: the phone keyboard no longer covers screens pinned to the bottom

## What was wrong
On phones the on-screen keyboard slides over the page without resizing it. Dialogs that rise from the bottom (every
form pop-up, the tour, the export dialog), the confirm box, notices and the quick-links bar stayed where they were,
so the field being typed in was hidden behind the keyboard.

## What changed (front end only)
- `utils/keyboardInset.js` measures how much of the screen the keyboard covers (`visualViewport`) and publishes it as the
  CSS variable `--kb` and the class `kb-open` on the page. Without a keyboard `--kb` is 0, so desktop and normal use are unchanged.
- Dialogs (`Modal`), the tour, the confirm box and notices lift by `--kb`; a dialog is never taller than the visible area and scrolls inside.
- The app shell shrinks to the visible area, so the last field of a long page can be scrolled above the keyboard; the
  quick-links bar steps aside while typing.
- The field you tap is scrolled to the middle of the visible area once the keyboard has opened.
- `index.html`: viewport `interactive-widget=resizes-content`, so Android Chrome resizes the page itself (iOS uses the measurement above).

No server, database or API change; no deploy step beyond the new front-end build.
