# Instant screen updates (optimistic updates)

Frontend only: no API, database or deployment changes, nothing to migrate. Safe to deploy over the live app.

A change now shows on screen immediately and is sent to the server in the background. If the server
refuses it, the screen goes back to how it was and the reason is shown. A **Saving…** indicator appears in
the header while anything is still being sent, and the browser warns before the tab is closed during that time.

## What is instant
| Action | Behaviour |
| --- | --- |
| Receive / Issue (single item, non-kit) | Stock figure changes and the form clears at once ("Saving…" → "Received/Issued"). On refusal the entry is put back and a message says nothing was saved. |
| Return (single item, non-kit) | Stock and outstanding figures update immediately; the dialog still waits for the server's yes/no (a return is capped against what the person really holds). |
| Delete event / unit / item (list screens) | Row disappears at once; restored in its place if refused (e.g. item still issued out). |
| Edit event / unit | Dialog closes and the list shows the new values at once; on refusal the old values return and the dialog reopens with what was typed. |
| Item screen "Delete" | Still waits for the server, so the page never flashes "not found" for an item that is refused. |

## What deliberately still waits for the server
- **Creating** items, events and units (the server issues the id), **editing items** (the server works out totals, kits and pieces),
  **everything about kits**, bulk issue / receive, and deleting ledger lines. Predicting those could show wrong numbers.

## Safety
- The server stays the source of truth: after each save the item is re-read once, after the last running save, so a late
  answer can never overwrite a newer prediction (no flicker when saving quickly one after another).
- Refused → exact rollback (stock is taken back out, not restored from an old copy, so other changes made meanwhile survive;
  edits are undone field by field and only if nobody changed that field since).
- A request that got no answer (network / time-out) might still have been saved: the prediction is removed and the real
  figure re-read, and the error says so. Nothing is retried automatically (single-item saves have no replay protection).
- Switching site while a save runs never touches the other site's lists.
- Failures after the person moved on are shown in a notice at the bottom of the screen (errors stay until dismissed).

Files: `utils/optimistic.js`, `utils/toast.js`, `components/Toaster.jsx`, `context/InventoryContext.jsx`
(`pendingWrites`, optimistic `addTransaction`, `deleteItem` (new `{ optimistic: false }` option), `updateEvent`, `deleteEvent`,
`updateUnit`, `deleteUnit`), `components/Layout.jsx`, `pages/{ReceiveStock,IssueStock,EventsPage,UnitsPage,ItemDetail}.jsx`.
