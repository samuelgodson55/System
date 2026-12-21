/** Helpers for the Stock Count screens (kept apart from the pages so they are easy to test). */

export const STATUS_LABEL = { open: 'Counting', submitted: 'In review', closed: 'Closed', cancelled: 'Cancelled' }
export const STATUS_STYLE = {
  open: 'bg-blue-100 text-blue-700',
  submitted: 'bg-amber-100 text-amber-800',
  closed: 'bg-emerald-100 text-emerald-700',
  cancelled: 'bg-slate-100 text-slate-600',
}

/** A calendar day written YYYY-MM-DD, shown without any time-zone shift. */
export function dayLabel(s) {
  if (!s) return ''
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Today as YYYY-MM-DD in the person's own time zone (what a date input expects). */
export function todayLocal() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Last day of the previous month if today is early in a month, else of this month – a sensible default for "month end". */
export function defaultCountDate() {
  const d = new Date()
  if (d.getDate() <= 7) d.setDate(0) // 0th = last day of previous month
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const fmtVar = (v) => (v === null || v === undefined ? '' : v > 0 ? `+${round(v)}` : String(round(v)))
export const round = (n) => Math.round(Number(n) * 10000) / 10000

/**
 * The table of a count as it is exported: column titles, row objects (Excel / CSV) and row arrays (PDF / Excel report).
 * A blind count that is still open exports as a blank count sheet: no system quantities or differences.
 */
export function stockCountTable(count, lines, reasons, equivalent) {
  const sheet = count.blind && count.status === 'open'
  const done = count.status === 'closed'
  // Packs-and-pieces text for an item counted in packs ("19 pk 30 pc"), so the file can be checked against the shelf.
  // `equivalent(line, qty, { signed })` is optional; a column is only added when at least one line has something to show.
  const eq = (l, qty, opts) => (equivalent && qty !== null && qty !== undefined ? equivalent(l, qty, opts) || '' : '')
  const withSystem = !sheet && lines.some((l) => eq(l, l.systemQty))
  const withCounted = lines.some((l) => eq(l, l.counted))
  const withDiff = !sheet && lines.some((l) => eq(l, l.variance, { signed: true }))
  const objects = lines.map((l) => ({
    SKU: l.sku || '',
    Item: l.name,
    Category: l.category || '',
    Unit: l.unit || '',
    ...(sheet ? {} : { 'System Qty': l.systemQty }),
    ...(withSystem ? { 'System (packs & pieces)': eq(l, l.systemQty) } : {}),
    'Counted Qty': l.counted ?? (sheet ? '' : 'Not counted'),
    ...(withCounted ? { 'Counted (packs & pieces)': eq(l, l.counted) } : {}),
    ...(sheet ? {} : { Difference: l.variance ?? '' }),
    ...(withDiff ? { 'Difference (packs & pieces)': eq(l, l.variance, { signed: true }) } : {}),
    ...(sheet ? {} : { Reason: l.reason ? reasons?.[l.reason]?.label || l.reason : '' }),
    Notes: l.note || '',
    'Counted By': l.countedBy || '',
    ...(done ? { 'Stock Before': l.qtyBefore ?? '', 'Stock After': l.qtyAfter ?? '' } : {}),
  }))
  const headers = Object.keys(objects[0] || {})
  return { headers, objects, rows: objects.map((o) => Object.values(o)), sheet }
}

/** Same rule as the server (services/stockCounts.js reasonProblem), so the Approve button is only enabled when it will work. */
export function reasonProblem(variance, reason, note, reasons) {
  if (!variance) return ''
  if (!reason) return 'choose a reason'
  const r = reasons?.[reason]
  if (!r) return 'unknown reason'
  if (r.sign > 0 && variance < 0) return 'wrong direction'
  if (r.sign < 0 && variance > 0) return 'wrong direction'
  if (reason === 'other' && !String(note || '').trim()) return 'explain Other'
  return ''
}

/** The summary cards and the by-reason table, worked out from the lines already on screen (no extra request per save). */
export function summariseLines(lines) {
  const byReason = new Map()
  let matched = 0
  let shortageLines = 0
  let surplusLines = 0
  for (const l of lines) {
    if (l.variance === null || l.variance === undefined) continue
    if (l.variance === 0) { matched++; continue }
    if (l.variance < 0) shortageLines++
    else surplusLines++
    const key = l.reason || 'none'
    const e = byReason.get(key) || { reason: key, lines: 0, net: 0 }
    e.lines += 1
    e.net = round(e.net + l.variance)
    byReason.set(key, e)
  }
  return { matched, shortageLines, surplusLines, byReason: [...byReason.values()] }
}
