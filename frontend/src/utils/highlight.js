/**
 * Highlighting for reports (PDF and Excel; CSV cannot carry colour).
 *
 * Pure helpers: they only read rows that are already built, never touch data, and a rule that
 * throws or finds nothing simply produces no highlighting, so an export can never fail because of them.
 *
 * A "highlights" object, as taken by exportToPDF / exportRowsToXLSX (option `highlights`):
 *   { rows:   [tone | null, ...]            one entry per table row (whole row coloured)
 *     cells:  [{ [columnIndex]: tone }|null] one entry per table row (single cells coloured)
 *     legend: [{ tone, label }] }            what each colour means (only colours actually used)
 *
 * Tones keep one meaning everywhere:  good = green (returned / resolved / fine),
 * warn = amber (needs attention soon), bad = red (needs action now), info = blue (for your information).
 */

export const TONES = {
  good: { name: 'Green', pdfFill: [220, 252, 231], pdfText: [22, 101, 52], screen: 'bg-green-50', screenText: 'text-green-800', screenBar: 'border-l-4 border-l-green-500' },
  warn: { name: 'Amber', pdfFill: [254, 243, 199], pdfText: [146, 64, 14], screen: 'bg-amber-50', screenText: 'text-amber-800', screenBar: 'border-l-4 border-l-amber-500' },
  bad: { name: 'Red', pdfFill: [254, 226, 226], pdfText: [153, 27, 27], screen: 'bg-red-50', screenText: 'text-red-800', screenBar: 'border-l-4 border-l-red-500' },
  info: { name: 'Blue', pdfFill: [219, 234, 254], pdfText: [30, 64, 175], screen: 'bg-blue-50', screenText: 'text-blue-800', screenBar: 'border-l-4 border-l-blue-500' },
}
export const TONE_NAMES = Object.keys(TONES)
export const isTone = (t) => Object.prototype.hasOwnProperty.call(TONES, t)

const num = (v) => {
  if (v == null || String(v).trim() === '') return NaN // blank is "no value", not zero
  const n = Number(String(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : NaN
}

/**
 * Run `rule(row, index)` over every row. The rule returns null or { row?: tone, cells?: { [colIndex]: tone } }.
 * `legendText` maps a tone to its meaning, e.g. { good: 'Returned to store' }.
 * Returns null when nothing ended up highlighted (so callers keep the plain look).
 */
export function buildHighlights(rows, rule, legendText = {}) {
  if (!Array.isArray(rows) || typeof rule !== 'function') return null
  const out = { rows: [], cells: [], legend: [] }
  const used = new Set()
  let any = false
  rows.forEach((row, i) => {
    let r = null
    try {
      r = rule(row, i)
    } catch {
      r = null // a faulty rule must never break an export
    }
    const rowTone = r && isTone(r.row) ? r.row : null
    let cells = null
    if (r?.cells) {
      for (const [col, tone] of Object.entries(r.cells)) {
        if (!isTone(tone)) continue
        cells = cells || {}
        cells[col] = tone
        used.add(tone)
      }
    }
    if (rowTone) used.add(rowTone)
    if (rowTone || cells) any = true
    out.rows.push(rowTone)
    out.cells.push(cells)
  })
  if (!any) return null
  out.legend = TONE_NAMES.filter((t) => used.has(t) && legendText[t]).map((t) => ({ tone: t, label: legendText[t] }))
  return out
}

/** Index of a column by its label (case-insensitive); -1 when absent. */
export const colIndex = (headers, label) =>
  headers.findIndex((h) => String(h ?? '').trim().toLowerCase() === String(label).toLowerCase())

// ---------------------------------------------------------------------------------------
// Reports built by the server (Reports & Exports page and the "Export" buttons next to tables).
// `keys` are the column keys in the order they appear in the file.
// ---------------------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000
const STALE_DAYS = 30 // same "30 days" the Stock currently out page already uses

const SERVER_RULES = {
  inventory: {
    legend: { bad: 'Out of stock', warn: 'Low stock (at or below reorder level)', info: 'Quantity currently issued out' },
    rule: (c) => (row) => {
      const available = num(row[c.available])
      const low = String(row[c.status] ?? '').toLowerCase() === 'low'
      const cells = {}
      if (available <= 0) {
        cells[c.available] = 'bad'
        cells[c.status] = 'bad'
      } else if (low) {
        cells[c.available] = 'warn'
        cells[c.status] = 'warn'
      }
      if (num(row[c.outstanding]) > 0) cells[c.outstanding] = 'info'
      return { cells }
    },
  },
  'low-stock': {
    legend: { bad: 'Out of stock', warn: 'Low stock (at or below reorder level)' },
    rule: (c) => (row) => ({ cells: { [c.available]: num(row[c.available]) <= 0 ? 'bad' : 'warn' } }),
  },
  'kit-contents': {
    legend: { bad: 'None of this piece in store', info: 'Pieces currently out' },
    rule: (c) => (row) => {
      const cells = {}
      if (row[c.inStore] !== '' && row[c.inStore] != null && num(row[c.inStore]) <= 0) cells[c.inStore] = 'bad'
      if (num(row[c.out]) > 0) cells[c.out] = 'info'
      return { cells }
    },
  },
  outstanding: {
    legend: { warn: `Out for more than 14 days`, bad: `Out for more than ${STALE_DAYS} days` },
    rule: (c) => (row) => {
      const t = Date.parse(String(row[c.lastIssued] ?? '').replace(' ', 'T'))
      if (!Number.isFinite(t)) return null
      const days = (Date.now() - t) / DAY
      if (days > STALE_DAYS) return { cells: { [c.lastIssued]: 'bad', [c.outstanding]: 'bad' } }
      if (days > 14) return { cells: { [c.lastIssued]: 'warn', [c.outstanding]: 'warn' } }
      return null
    },
  },
  transactions: {
    legend: { good: 'Returned to store', warn: 'Issued out', info: 'Received into store' },
    rule: (c) => (row) => {
      const t = String(row[c.type] ?? '').toLowerCase()
      const tone = t === 'return' ? 'good' : t === 'issue' ? 'warn' : t === 'receive' ? 'info' : null
      return tone ? { row: t === 'return' ? 'good' : null, cells: { [c.type]: tone } } : null
    },
  },
  'department-history': {
    legend: { good: 'Returned to store', warn: 'Issued out' },
    rule: (c) => (row) => {
      const t = String(row[c.type] ?? '').toLowerCase()
      const tone = t === 'return' ? 'good' : t === 'issue' ? 'warn' : null
      return tone ? { row: t === 'return' ? 'good' : null, cells: { [c.type]: tone } } : null
    },
  },
  'event-usage': {
    legend: { good: 'Stock returned from the event' },
    rule: (c) => (row) => (num(row[c.returned]) > 0 ? { cells: { [c.returned]: 'good' } } : null),
  },
  events: {
    legend: { info: 'Event in progress', good: 'Completed' },
    rule: (c) => (row) => {
      const s = String(row[c.status] ?? '').toLowerCase()
      return s === 'active' ? { cells: { [c.status]: 'info' } } : s === 'completed' ? { cells: { [c.status]: 'good' } } : null
    },
  },
  faults: {
    legend: { bad: 'Open fault / out of service / missing', warn: 'Open, usable with a workaround', good: 'Resolved / returned' },
    rule: (c) => (row) => {
      const open = String(row[c.status] ?? '').toLowerCase() === 'open'
      const cells = {}
      if (open) {
        const outOfService = String(row[c.canIssue] ?? '').toLowerCase().startsWith('no')
        cells[c.status] = 'bad'
        cells[c.canIssue] = outOfService ? 'bad' : 'warn'
        if (num(row[c.daysOpen]) >= STALE_DAYS) cells[c.daysOpen] = 'bad'
      } else if (String(row[c.status] ?? '').toLowerCase() === 'resolved') {
        cells[c.status] = 'good'
      }
      return { cells }
    },
  },
}

/** Highlights for a server-built report, or null when the report has none / a needed column was not chosen. */
export function highlightsForServerReport(dataset, keys, rows) {
  const def = SERVER_RULES[dataset]
  if (!def || !Array.isArray(keys)) return null
  const idx = new Proxy({}, { get: (_, k) => keys.indexOf(k) })
  // a column the person left out of the report simply gets no colour
  const guarded = def.rule(idx)
  const rule = (row, i) => {
    const r = guarded(row, i)
    if (!r?.cells) return r
    const cells = Object.fromEntries(Object.entries(r.cells).filter(([col]) => Number(col) >= 0))
    return { ...r, cells }
  }
  return buildHighlights(rows, rule, def.legend)
}

// ---------------------------------------------------------------------------------------
// Reports built on a page
// ---------------------------------------------------------------------------------------

/** Item history / event stock lists: the Type column is coloured, returns also tint the whole row. */
export function highlightsForTransactionRows(headers, rows) {
  const t = colIndex(headers, 'Type')
  if (t < 0) return null
  return buildHighlights(
    rows,
    (row) => {
      const type = String(row[t] ?? '').toLowerCase()
      if (type === 'return') return { row: 'good', cells: { [t]: 'good' } }
      if (type === 'issue') return { cells: { [t]: 'warn' } }
      if (type === 'receive') return { cells: { [t]: 'info' } }
      return null
    },
    { good: 'Returned to store', warn: 'Issued out', info: 'Received into store' }
  )
}

/** Inventory page: low / out of stock and what is out on issue. `labels` are the column titles as shown. */
export function highlightsForInventory(headers, rows, kinds) {
  const c = {
    available: colIndex(headers, 'Available Qty'),
    outstanding: colIndex(headers, 'Issued Out'),
    status: colIndex(headers, 'Status'),
  }
  if (c.available < 0 && c.status < 0 && c.outstanding < 0) return null
  const def = SERVER_RULES.inventory
  const rule = def.rule(c)
  return buildHighlights(
    rows,
    (row, i) => {
      if (kinds?.[i] === 'child') return null // kit pieces are not coloured, only the items themselves
      const r = rule(row, i)
      if (!r?.cells) return r
      return { ...r, cells: Object.fromEntries(Object.entries(r.cells).filter(([col]) => Number(col) >= 0)) }
    },
    def.legend
  )
}

/** Stock used per event: quantities that came back are green. */
export function highlightsForUsage(headers, rows) {
  const r = colIndex(headers, 'Returned')
  if (r < 0) return null
  return buildHighlights(rows, (row) => (num(row[r]) > 0 || /^[1-9]|^0[.,]\d*[1-9]/.test(String(row[r] ?? '').trim()) ? { cells: { [r]: 'good' } } : null), {
    good: 'Stock returned from the event',
  })
}

/** Stock count: shortages red, surpluses blue, and a difference that still has no reason amber. */
export function highlightsForStockCount(headers, rows) {
  const d = colIndex(headers, 'Difference')
  const r = colIndex(headers, 'Reason')
  if (d < 0) return null
  return buildHighlights(
    rows,
    (row) => {
      const v = num(row[d])
      if (!Number.isFinite(v) || v === 0) return null
      const cells = { [d]: v < 0 ? 'bad' : 'info' }
      if (r >= 0 && String(row[r] ?? '').trim() === '') cells[r] = 'warn'
      return { cells }
    },
    { bad: 'Shortage (counted less than the system)', info: 'Surplus (counted more than the system)', warn: 'Difference without a reason yet' }
  )
}
