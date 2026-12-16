# Fix: items with no reorder level are no longer flagged low

A reorder level of 0 means "none set". Such items (0 in store against level 0) were shown as
"Below Reorder Level" / Low. Now an item is low only when its reorder level is above 0 and stock is at or below it.

Applied everywhere the rule is used, so screens and numbers agree: Inventory list (Status column, "Low stock only",
exports and their overview), item page badge, Issue Stock list, global search, Dashboard low-stock count, sites overview,
the server's item list filter and the Low stock / reorder list export.
No database change. Items genuinely out of stock are still counted as "Out of stock" in export overviews.

Files: frontend utils/lowStock.js (new), utils/exportSummary.js, pages/InventoryList.jsx, pages/ItemDetail.jsx,
pages/IssueStock.jsx, components/CommandPalette.jsx; backend routes/items.js, routes/sites.js, services/exports.js
