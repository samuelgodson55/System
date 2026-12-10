/**
 * Splits what an event used (issued - returned) by the period the stock was issued for: set-up, event day or tear-down.
 *
 * The period is the optional tag chosen on Issue Stock (txn.eventPhase); a return carries the period of the issue it
 * gave back. Lines without a tag (older entries, or issued without choosing one) are reported as "none" rather than
 * guessed, so the report never claims more than was recorded.
 *
 * Returns come off their own period first. Anything that cannot be matched (an untagged return of tagged stock, a
 * return larger than its period issued) is taken proportionally from what is left, so the periods always add up to
 * the item's net used and nothing goes negative.
 */
export const USAGE_PERIOD_KEYS = ['setup', 'event', 'teardown']
const BUCKETS = [...USAGE_PERIOD_KEYS, 'none']
const round = (n) => Math.round(n * 10000) / 10000

/** txns: the ledger lines of ONE item (or kit piece) for the event. Returns { setup, event, teardown, none } net quantities. */
export function splitUsageByPeriod(txns = []) {
  const issued = { setup: 0, event: 0, teardown: 0, none: 0 }
  const returned = { setup: 0, event: 0, teardown: 0, none: 0 }
  for (const t of txns) {
    if (t.parentTxnId) continue // the per-piece lines of a whole-kit issue are not counted twice
    const q = Number(t.quantity) || 0
    const k = USAGE_PERIOD_KEYS.includes(t.eventPhase) ? t.eventPhase : 'none'
    if (t.type === 'issue') issued[k] += q
    else if (t.type === 'return') returned[k] += q
  }
  const net = { setup: 0, event: 0, teardown: 0, none: 0 }
  let pool = 0
  for (const k of BUCKETS) {
    const left = issued[k] - returned[k]
    if (left >= 0) net[k] = left
    else pool += -left
  }
  const remaining = BUCKETS.reduce((s, k) => s + net[k], 0)
  if (pool > 0 && remaining > 0) {
    const kept = Math.max(0, 1 - Math.min(pool, remaining) / remaining)
    for (const k of BUCKETS) net[k] *= kept
  }
  return Object.fromEntries(BUCKETS.map((k) => [k, round(net[k])]))
}
