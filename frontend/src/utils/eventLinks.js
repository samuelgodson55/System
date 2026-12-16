/**
 * Event links and ordering shared by the screens that list events.
 * Kept free of React so it can be unit-tested on its own.
 */

/** Id of the "Stock Used for this Event" card on the event page (the #fragment target). */
export const EVENT_STOCK_ANCHOR = 'stock-used'

/** Where a click on an event should go: the event page, scrolled to the stock that was used. */
export function eventStockPath(eventId) {
  return `/events/${encodeURIComponent(eventId)}#${EVENT_STOCK_ANCHOR}`
}

const RANK = { active: 0, upcoming: 1 }

/**
 * The events worth showing on the dashboard: active ones first, then upcoming, each group ordered by
 * start date (soonest first, undated last) and then by name. The input list is not changed.
 */
export function dashboardEvents(events) {
  return (events || [])
    .filter((e) => Object.hasOwn(RANK, e.status))
    .sort(
      (a, b) =>
        RANK[a.status] - RANK[b.status] ||
        (a.startDate || '9999-12-31').localeCompare(b.startDate || '9999-12-31') ||
        String(a.name || '').localeCompare(String(b.name || ''))
    )
}

/**
 * A cheap fingerprint of the stock list, used to decide when the dashboard numbers must be re-read.
 * A plain sum of quantities misses changes that cancel out (issue 5 of A, receive 5 of B) and edits to a
 * reorder level, so the count, the sums of quantity and of its square, and the sum of reorder levels are all used.
 */
export function stockStamp(items) {
  let qty = 0
  let sq = 0
  let reorder = 0
  for (const i of items) {
    const q = Number(i.quantity) || 0
    qty += q
    sq += q * q
    reorder += Number(i.reorderLevel) || 0
  }
  return `${items.length}:${qty}:${sq}:${reorder}`
}
