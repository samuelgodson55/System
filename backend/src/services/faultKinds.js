/**
 * Rules for the three kinds of record in the fault register (pure functions, no database).
 *
 *   fault        something is broken; may stay issuable ("usable") or be out of service ("unusable")
 *   missing      known to be gone (lost, not brought back, borrowed and never returned)
 *   unaccounted  a gap nobody can explain yet (e.g. a kit set with a piece short after a count)
 *
 * Stock is only changed when the person ticks the box for it (services/faultStock.js).
 * Missing / unaccounted records end by being RETURNED (found or replaced and back in the store),
 * written off, or closed as "recorded in error". A return may cover only part of the quantity.
 */
export const KINDS = ['fault', 'missing', 'unaccounted']

const FAULT_RESOLUTIONS = ['repaired', 'replaced', 'written_off', 'no_fault']
const LOST_RESOLUTIONS = ['found', 'replaced', 'written_off', 'no_fault']

export const RESOLUTIONS_BY_KIND = {
  fault: FAULT_RESOLUTIONS,
  missing: LOST_RESOLUTIONS,
  unaccounted: LOST_RESOLUTIONS,
}

/** Every resolution value the database accepts (the column CHECK is the union). */
export const ALL_RESOLUTIONS = ['repaired', 'replaced', 'written_off', 'no_fault', 'found']

export const isKind = (v) => KINDS.includes(v)
export const isLost = (kind) => kind === 'missing' || kind === 'unaccounted'
export const resolutionAllowed = (kind, resolution) => (RESOLUTIONS_BY_KIND[kind] || []).includes(resolution)

/** Resolutions that mean the pieces are physically back in the store. */
export const isReturn = (resolution) => resolution === 'found' || resolution === 'replaced'

/** May "add back to stock" be ticked? Only for stock this record itself took off, and never for a write-off. */
export const canAddBack = (kind, resolution, held) =>
  Number(held) > 0 && resolution !== 'written_off' && resolutionAllowed(kind, resolution)

/** Stored quantities have 4 decimals; compare at that precision so 0.1 + 0.2 style dust never matters. */
const round4 = (n) => Math.round(Number(n) * 10000) / 10000

/**
 * How much of an open record a resolution covers.
 * `requested` may be omitted / blank (= everything). Returns { error } or { returned, remaining, partial }.
 * Only missing / unaccounted records can be closed in part; a fault is always closed whole.
 */
export function planReturn(kind, affected, requested) {
  const total = round4(affected)
  const blank = requested === undefined || requested === null || requested === ''
  if (blank) return { returned: total, remaining: 0, partial: false }
  const q = round4(requested)
  if (!Number.isFinite(q) || q < 0.0001) return { error: 'Quantity must be more than 0' }
  if (q > total) return { error: `Quantity cannot be more than the ${total} recorded` }
  if (q === total) return { returned: total, remaining: 0, partial: false }
  if (!isLost(kind)) return { error: 'A fault is closed as a whole; it cannot be partly resolved' }
  return { returned: q, remaining: round4(total - q), partial: true }
}
