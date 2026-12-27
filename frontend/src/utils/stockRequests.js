// Requested vs issued: the rules and wording shared by the event page, the dashboard and the issue forms.
import { fmtQty, baseAbbr } from './units.js'

/** Keep in step with requestStatus() in backend/src/services/stockRequests.js. */
export function requestStatus(requested, net, warnAt = 80) {
  const eps = Math.max(1e-6, requested * 1e-9)
  if (net <= eps) return 'pending'
  if (net > requested + eps) return 'over'
  if (net >= requested - eps) return 'full'
  return net * 100 >= requested * warnAt - eps ? 'close' : 'ok'
}

// colour is never the only signal: every status also has its own words
export const REQUEST_STATUS = {
  over: { label: 'Over request', badge: 'bg-red-100 text-red-800', bar: 'bg-red-600', box: 'border-red-300 bg-red-50 text-red-900', rank: 0 },
  unknown: { label: 'Check unit / item', badge: 'bg-violet-100 text-violet-800', bar: 'bg-violet-500', box: 'border-violet-300 bg-violet-50 text-violet-900', rank: 1 },
  full: { label: 'Fully issued', badge: 'bg-orange-100 text-orange-800', bar: 'bg-orange-500', box: 'border-orange-300 bg-orange-50 text-orange-900', rank: 2 },
  close: { label: 'Nearly reached', badge: 'bg-amber-100 text-amber-800', bar: 'bg-amber-500', box: 'border-amber-300 bg-amber-50 text-amber-900', rank: 3 },
  ok: { label: 'Within request', badge: 'bg-emerald-100 text-emerald-800', bar: 'bg-emerald-500', box: 'border-slate-200 bg-slate-50 text-slate-700', rank: 4 },
  pending: { label: 'Not issued yet', badge: 'bg-slate-100 text-slate-600', bar: 'bg-slate-300', box: 'border-slate-200 bg-slate-50 text-slate-700', rank: 5 },
}

export const statusMeta = (status) => REQUEST_STATUS[status] || REQUEST_STATUS.unknown

/** Most urgent first, then by name. */
export const sortByUrgency = (rows) =>
  [...rows].sort((a, b) => statusMeta(a.status).rank - statusMeta(b.status).rank || String(a.name).localeCompare(String(b.name)))

/** A stored (base unit) amount worded in the unit the request was made in. */
export function inRequestUnit(base, row, item, units) {
  const unit = units.find((u) => u.id === row.unitId)
  const kit = item?.itemType === 'kit'
  const abbr = kit ? 'sets' : unit?.abbreviation || (item ? baseAbbr(item, units) : '')
  const value = row.factor > 0 ? base / row.factor : base
  return `${fmtQty(value)} ${abbr}`.trim()
}

/**
 * What issuing `addBase` more (base units / sets) would do to a row. addBase 0 or blank = where it stands now.
 * Returns { status, after, over } where over is how far past the request it would be (0 when not).
 */
export function projectIssue(row, addBase, warnAt) {
  if (!row || !(row.requested > 0)) return { status: 'unknown', after: null, over: 0 }
  const add = Number(addBase) > 0 ? Number(addBase) : 0
  const after = Math.round((row.net + add) * 1e8) / 1e8
  const status = requestStatus(row.requested, after, warnAt)
  return { status, after, over: status === 'over' ? Math.round((after - row.requested) * 1e8) / 1e8 : 0 }
}

/** Add up a batch's lines per item: [{ itemId, base }] -> Map itemId -> base. */
export function batchTotals(lines) {
  const out = new Map()
  for (const l of lines) {
    if (!l.itemId) continue
    out.set(l.itemId, (out.get(l.itemId) || 0) + (Number(l.base) > 0 ? Number(l.base) : 0))
  }
  return out
}
