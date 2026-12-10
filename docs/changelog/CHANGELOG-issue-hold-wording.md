# Issue hold – wording, colour and a server fix

- **Wording:** the hold message no longer says an item is held "for disposal". It now says the hold can be
  released once the reason no longer applies (for example, the repair is done or disposal has been requested).
  Hints and placeholders in the hold dialogs and the category padlock give both examples (repair / disposal).
- **Colour:** "On hold" banner, badges (item page, list, Issue pickers, categories) and the Issue-page alert changed
  from dark slate to a mild amber (`amber-50` / `amber-200` / `amber-900`) so they no longer dominate the page.
- **Bug fix (server):** `PUT /api/items/:id/issue-hold` did not check the item belonged to the current site, so an
  admin on one site could hold/release an item on another. It is now limited to the current site (404 otherwise).
- **Reviewed, no change needed:** all issue paths (single, bulk, whole kit, kit piece) still refuse held items;
  receiving/returning unaffected; list/count SQL has no ambiguous columns from the category join; backups unaffected.
- **Note:** categories are shared by all sites, so holding a category holds it for every site.

Files: `backend/src/routes/items.js`, `backend/src/services/issueHold.js`, `frontend/src/pages/ItemDetail.jsx`,
`pages/IssueStock.jsx`, `components/IssueHoldBadge.jsx`, `IssueHoldModal.jsx`, `CategoryManagerModal.jsx`.
