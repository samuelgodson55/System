/**
 * THE low-stock rule: an item is low when it has a reorder level set (above 0) and the stock in
 * store is at or below it. A reorder level of 0 means "none set", so such items are never flagged
 * (before, 0 in store against level 0 showed "Below Reorder Level").
 * The server uses the same rule (reorder_level > 0 AND quantity <= reorder_level).
 */
export const isLowStock = (item) => {
  const level = Number(item?.reorderLevel)
  return Number.isFinite(level) && level > 0 && Number(item.quantity) <= level
}
