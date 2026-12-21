// Readable quantities for reports. Stock is stored in the item's base unit (e.g. packs), so 10 tissues out of a
// 48-piece pack is 0.2083 pk in the ledger. People think in what was handed out, so these helpers show
// "10 pc (0.2083 pk)" instead. Display only: nothing here changes a stored figure.
import { baseAbbr, fmtQty, suggestPerBase, usesSystemBase } from './units.js'

const EPS = 1e-3

/**
 * The smallest unit an item is counted in ({ unit, n: how many make ONE base unit }), or null when it has none.
 * Items set up as "48 pieces = 1 pk" carry `unitsPerBase`. Older items only have a factor (1 piece = 0.0208 pk):
 * when that is really 1/N it is read the same way, so they get the same readable figures.
 */
export function finestUnit(item, units = []) {
  if (!item || item.itemType === 'kit') return null
  let best = null
  for (const [id, n] of Object.entries(item.unitsPerBase || {})) {
    const v = Number(n)
    if (v > 1 && Number.isInteger(v) && (!best || v > best.n)) best = { id, n: v }
  }
  if (!best) {
    for (const [id, factor] of Object.entries(item.unitFactors || {})) {
      if (id === item.baseUnitId) continue
      const v = suggestPerBase(factor)
      if (v && (!best || v > best.n)) best = { id, n: v }
    }
  }
  const unit = best && units.find((u) => u.id === best.id)
  return unit ? { unit, n: best.n } : null
}

/**
 * A base-unit quantity as the countable units someone can actually hold: 19.625 pk -> "19 pk 30 pc", 0.0417 pk -> "2 pc".
 * Empty text when there is nothing to add (whole base units, no smaller unit, kits, zero), so callers can simply
 * skip it. `signed` puts a + or - in front (for differences). Display only: nothing stored changes.
 */
export function countableEquivalent(baseQty, item, units = [], { signed = false } = {}) {
  const q = Number(baseQty)
  const f = finestUnit(item, units)
  if (!f || !Number.isFinite(q) || q === 0) return ''
  const pieces = Math.abs(q) * f.n
  const nearest = Math.round(pieces)
  const whole = Math.abs(pieces - nearest) <= EPS
  const sign = q < 0 ? '-' : signed ? '+' : ''
  const sub = f.unit.abbreviation
  if (!whole) return `${sign}${fmtQty(Math.round(pieces * 100) / 100)} ${sub}` // not a whole number of pieces: still say how many
  const packs = Math.floor(nearest / f.n)
  const rest = nearest - packs * f.n
  if (rest === 0) return '' // whole base units: the figure already says it
  const base = baseAbbr(item, units)
  return `${sign}${packs > 0 ? `${packs.toLocaleString()} ${base} ` : ''}${rest.toLocaleString()} ${sub}`
}

/**
 * A base-unit quantity in words. Whole packs only: "5 pk". Under a pack: "10 pc (0.2083 pk)".
 * Packs and pieces: "2 pk 10 pc (2.2083 pk)". Items with no smaller unit, and kits: plain "5 pk" / "5 sets".
 */
export function describeQty(baseQty, item, units = [], { kit = false, unitLabel } = {}) {
  const q = Number(baseQty) || 0
  const base = unitLabel || (kit || item?.itemType === 'kit' ? 'sets' : baseAbbr(item, units))
  const plain = `${fmtQty(q)} ${base}`
  const f = kit ? null : finestUnit(item, units)
  if (!f) return plain
  const pieces = q * f.n
  if (Math.abs(pieces - Math.round(pieces)) > EPS) return plain // not a whole number of pieces: show it as stored
  const total = Math.round(pieces)
  const whole = Math.floor(total / f.n)
  const rest = total - whole * f.n
  if (rest === 0) return plain
  const sub = f.unit.abbreviation
  return `${whole > 0 ? `${whole.toLocaleString()} ${base} ` : ''}${rest.toLocaleString()} ${sub} (${fmtQty(q)} ${base})`
}

/**
 * What was actually handed out / taken back, in the units it was recorded in: "10 pc (0.2083 pk)", "3 pk",
 * "2 pk + 10 pc (2.2083 pk)" when both were used. `txns` are ledger lines of one type for one item.
 */
export function describeEntered(txns, item, units = [], { kit = false, unitLabel } = {}) {
  const base = unitLabel || (kit || item?.itemType === 'kit' ? 'sets' : baseAbbr(item, units))
  const lines = (txns || []).filter((t) => !t.parentTxnId)
  const baseTotal = lines.reduce((s, t) => s + (Number(t.quantity) || 0), 0)
  if (!lines.length || baseTotal === 0) return `0 ${base}`
  if (kit) return `${fmtQty(baseTotal)} ${base}`
  const by = new Map() // unit label -> quantity as entered
  for (const t of lines) {
    const u = t.unitId ? units.find((x) => x.id === t.unitId) : null
    // the item's own base unit always reads as the base label ("pcs"), whatever that unit's abbreviation is
    const isBase = !u || u.id === item?.baseUnitId || (!!u.isBase && usesSystemBase(item, units))
    const label = isBase ? base : u.abbreviation
    by.set(label, (by.get(label) || 0) + (Number(t.unitQuantity ?? t.quantity) || 0))
  }
  const parts = [...by].map(([label, n]) => `${fmtQty(n)} ${label}`)
  const onlyBase = by.size === 1 && by.has(base)
  return onlyBase ? parts[0] : `${parts.join(' + ')} (${fmtQty(baseTotal)} ${base})`
}
