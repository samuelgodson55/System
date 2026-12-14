/**
 * What the three kinds of record are called and how each one can end (pure helpers; no network).
 * Mirrors backend/src/services/faultKinds.js: a fault is repaired / replaced / written off / no fault, while a
 * missing or unaccounted record is RETURNED (found, or replaced) / written off / recorded in error.
 */
export const KINDS = [
  { value: 'fault', label: 'Fault', plural: 'Faults', blurb: 'Something is broken or damaged' },
  { value: 'missing', label: 'Missing', plural: 'Missing', blurb: 'An item or kit piece is gone: lost, or not brought back' },
  { value: 'unaccounted', label: 'Unaccounted', plural: 'Unaccounted', blurb: 'A gap nobody can explain yet, e.g. a piece short after a count' },
]

export const isLost = (kind) => kind === 'missing' || kind === 'unaccounted'
export const kindLabel = (kind) => KINDS.find((k) => k.value === kind)?.label || 'Fault'

const FAULT_RESOLUTIONS = [
  ['repaired', 'Repaired'],
  ['replaced', 'Replaced'],
  ['written_off', 'Written off / discarded'],
  ['no_fault', 'No fault found'],
]
const LOST_RESOLUTIONS = [
  ['found', 'Found: back in the store'],
  ['replaced', 'Replaced: a new one is in the store'],
  ['written_off', 'Written off: lost for good'],
  ['no_fault', 'Recorded in error: nothing was missing'],
]

/** The ways a record of this kind can be closed, as [value, label] pairs. */
export const resolutionsFor = (kind) => (isLost(kind) ? LOST_RESOLUTIONS : FAULT_RESOLUTIONS)

/** Short label for a closed record's badge. */
export function resolutionLabel(value, kind = 'fault') {
  if (!value) return ''
  if (isLost(kind)) {
    return { found: 'Found and returned', replaced: 'Replaced and returned', written_off: 'Written off', no_fault: 'Recorded in error' }[value] || value
  }
  return FAULT_RESOLUTIONS.find(([k]) => k === value)?.[1] || value
}

/** Do these pieces count as physically back? (found or replaced) */
export const isReturned = (value) => value === 'found' || value === 'replaced'

/** Name of what is faulty / missing, e.g. "80-in-1 Tool Kit › Ratchet". */
export const faultTarget = (f) => (f.componentName ? `${f.itemName} › ${f.componentName}` : f.itemName)

/** "2 missing, 1 fault" style summary of one item's open records; '' when there are none. */
export function openSummaryText(s) {
  if (!s) return ''
  const parts = []
  if (s.faults) parts.push(`${s.faults} ${s.faults === 1 ? 'fault' : 'faults'}`)
  if (s.missing) parts.push(`${s.missing} missing`)
  if (s.unaccounted) parts.push(`${s.unaccounted} unaccounted`)
  return parts.join(', ')
}

/** The fault resolutions as [value, label] pairs (kept for older imports). */
export const RESOLUTIONS_LEGACY = FAULT_RESOLUTIONS

// ---- optional stock movements (the tick boxes) -----------------------------------------------------------------

/** Ledger lines made from this register are not issues or receipts, and are named after what happened. */
export const REGISTER_LINE_SOURCES = ['faulty', 'missing', 'unaccounted', 'restocked']
export const ledgerWord = (txn) => (REGISTER_LINE_SOURCES.includes(txn?.source) ? txn.source : txn?.type)

/** A still-usable fault stays in stock; everything else can be taken off. */
export const canDeduct = (kind, usability) => isLost(kind) || usability === 'unusable'

/** How many of the item (or kit piece) are on the shelf right now; null when it cannot be told. */
export function storeCount(item, componentId = '') {
  if (!item) return null
  if (componentId) return item.components?.find((c) => c.id === componentId)?.available ?? null
  return Number.isFinite(Number(item.quantity)) ? Number(item.quantity) : null
}

/** "Add back to stock" is only offered for stock this record itself took off, and never for a write-off. */
export const canOfferAddBack = (fault, resolution) => Number(fault?.stockHeld) > 0 && resolution !== 'written_off'

/** How many would go back when closing `quantity` of the record (mirrors the server's splitHeld). */
export function addBackAmount(fault, quantity) {
  const held = Number(fault?.stockHeld || 0)
  const total = Number(fault?.quantityAffected || 0)
  const q = Number(quantity)
  if (!(q > 0) || q >= total || q >= held - 1e-4) return held
  return q
}
