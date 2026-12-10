/**
 * Search helpers for the "Stock Used" / "Totals by item" tables.
 * Pure functions: they only read rows already on screen, so they cannot affect stored data.
 */

import { makeMatcher } from './search'

/** Lower-cased, trimmed search text ("" when nothing useful was typed). */
export const normaliseQuery = (q) => String(q || '').trim().toLowerCase()

/**
 * Keep rows where EVERY word typed appears in the row's searchable text (any order),
 * so "ladder 5" finds "5-Step Ladder". `fields(row)` returns the strings to look in.
 */
export function filterBySearch(rows, query, fields) {
  const match = makeMatcher(query)
  return match ? rows.filter((row) => match(fields(row))) : rows
}

/**
 * Sum a numeric field over rows, but only when every row uses the same unit
 * (adding "3 pk" to "4 pcs" would be meaningless). Returns { total, unit } or null.
 */
export function sumIfSameUnit(rows, valueOf, unitOf) {
  if (rows.length === 0) return null
  const unit = unitOf(rows[0]) || ''
  if (!rows.every((r) => (unitOf(r) || '') === unit)) return null
  const total = rows.reduce((s, r) => s + (Number(valueOf(r)) || 0), 0)
  return { total: Math.round(total * 1000) / 1000, unit }
}
