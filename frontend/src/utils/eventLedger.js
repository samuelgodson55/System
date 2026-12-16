/**
 * Reading an event's ledger completely and provably.
 *
 * Nothing here ever returns a "probably everything" list: a result is only handed back when the number of distinct lines
 * received equals the total the server reported, before and after reading. Otherwise it fails loudly, so an export can
 * never quietly leave lines out.
 */

/**
 * Collect every line of a paged list.
 *   fetchPage(offset, limit) -> Promise<{ transactions, total }>
 * If lines are added or removed while the pages are being read (the offsets shift), the read is repeated once;
 * if it still cannot be proven complete an error is thrown.
 */
export async function fetchAllPages(fetchPage, { pageSize = 1000, attempts = 2 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const first = await fetchPage(0, pageSize)
    const total = Number(first.total) || 0
    const byId = new Map()
    for (const t of first.transactions || []) byId.set(t.id, t)
    let received = (first.transactions || []).length
    let lastTotal = total
    while (received < total) {
      const page = await fetchPage(received, pageSize)
      const rows = page.transactions || []
      if (!rows.length) break // the list shrank under us: caught by the check below
      for (const t of rows) byId.set(t.id, t)
      received += rows.length
      lastTotal = Number(page.total) || 0
    }
    if (lastTotal === total && byId.size === total) return [...byId.values()]
    if (attempt >= attempts) {
      throw new Error("This event's stock history changed while it was being read, so the file could not be proven complete. Please try again.")
    }
  }
}

/**
 * The server sums an event's usage per item / piece / period / unit ("lines"). The wording and period-split helpers
 * were written for ledger rows, so each grouped line is handed to them as one stand-in row with the same totals.
 */
export function usageLinesAsRows(lines = []) {
  return lines.map((l) => ({
    type: l.type,
    eventPhase: l.eventPhase || null,
    unitId: l.unitId || null,
    quantity: Number(l.quantity) || 0,
    unitQuantity: Number(l.unitQuantity) || 0,
    parentTxnId: null,
  }))
}
