// Helpers for kits / tool sets (an item with itemType 'kit' and a list of components).

/** True when the kit lists its contents (so pieces can be issued individually). */
export const hasComponents = (item) =>
  item?.itemType === 'kit' && Array.isArray(item.components) && item.components.length > 0

/** "Flat screwdriver (80-in-1 Tool Kit)" */
export const componentLabel = (component, kit) =>
  `${component.name}${kit ? ` (${kit.name})` : ''}`

/** Name to show for a ledger line: the piece (with its kit) or the plain item. */
export function txnItemLabel(txn, item) {
  const name = item?.name || 'Unknown'
  return txn.componentName ? `${txn.componentName} (${name})` : name
}

/**
 * Parse pasted text into components. Accepts lines such as
 *   "2 x Flat screwdriver" · "Flat screwdriver x2" · "Flat screwdriver, 2" · "Flat screwdriver"
 * Repeated names are merged by adding their quantities.
 */
export function parseComponentList(text) {
  const merged = new Map()
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•]\s+/, '')
    if (!line) continue
    let qty = 1
    let name = line
    let m
    if ((m = line.match(/^(\d+)\s*[x×*]\s*(.+)$/i))) {
      qty = Number(m[1]); name = m[2]
    } else if ((m = line.match(/^(.+?)\s*[x×*]\s*(\d+)$/i))) {
      qty = Number(m[2]); name = m[1]
    } else if ((m = line.match(/^(.+?)\s*[,;\t]\s*(\d+)$/))) {
      qty = Number(m[2]); name = m[1]
    }
    name = name.trim()
    if (!name || qty < 1) continue
    const key = name.toLowerCase()
    const prev = merged.get(key)
    merged.set(key, prev ? { ...prev, quantityPerKit: prev.quantityPerKit + qty } : { name, quantityPerKit: qty })
  }
  return [...merged.values()]
}

// ---------------------------------------------------------------------------------------------
// Per-piece history filter (kit page)
// The kit page can show the history of the whole item, of whole-kit movements only, or of ONE
// piece. The choice lives in the address bar (?piece=…), so these helpers must never trust it.
// ---------------------------------------------------------------------------------------------

export const PIECE_ALL = 'all' // every ledger line of the kit (default)
export const PIECE_WHOLE = 'whole' // only lines for complete sets (no single piece)

/**
 * The filter to actually use: the requested one if it is 'all', 'whole' or the id of a piece that is
 * in this kit - or one that was removed from it but still has history (`removed` = [{ id, name }]);
 * anything else (a hand-edited link, an unknown piece) falls back to 'all'.
 */
export function resolvePieceFilter(value, components, removed = []) {
  if (value === PIECE_WHOLE) return PIECE_WHOLE
  if (!value || value === PIECE_ALL) return PIECE_ALL
  const known = (list) => Array.isArray(list) && list.some((c) => c.id === value)
  return known(components) || known(removed) ? value : PIECE_ALL
}

/** Human text for a filter: "All pieces", "Whole kit only" or the piece's name ("(removed)" when it left the kit). */
export function pieceFilterLabel(filter, components, removed = []) {
  if (filter === PIECE_ALL) return 'All pieces'
  if (filter === PIECE_WHOLE) return 'Whole kit only'
  const live = (components || []).find((c) => c.id === filter)
  if (live) return live.name
  const gone = (removed || []).find((c) => c.id === filter)
  return gone ? removedPieceLabel(gone) : 'All pieces'
}

/** "3 x 75 mm Slotted (removed)": a piece that was taken out of the kit's contents but kept its history. */
export const removedPieceLabel = (piece) => `${piece.name} (removed)`

/** Does a record that may name a piece (`componentId`) belong under this filter? Used for faults. */
export const matchesPieceFilter = (record, filter) => {
  if (filter === PIECE_ALL) return true
  if (filter === PIECE_WHOLE) return !record?.componentId
  return record?.componentId === filter
}

// ---------------------------------------------------------------------------------------------
// "Set opened" / "repacked" events (they have no ledger line, so the server keeps them separately)
// ---------------------------------------------------------------------------------------------

const REASONS = {
  issue: 'to issue a piece',
  fault: 'from Faults & Missing',
  return: 'after a return',
  receive: 'after a replacement was received',
  manual: 'with "Repack into sets"',
}

const setsText = (n) => `${Number(n) || 0} ${Number(n) === 1 ? 'set' : 'sets'}`

/**
 * One line saying what happened. An event with `componentId` is about one piece ("quantity" pieces moved);
 * one without is a whole operation covering every piece of the kit.
 */
export function pieceEventTitle(e) {
  if (e?.kind === 'opened') {
    return e.componentId
      ? `${setsText(e.sets)} opened · ${e.quantity} became loose`
      : `${setsText(e.sets)} opened · its pieces became loose`
  }
  if (e?.kind === 'repacked') {
    return e.componentId
      ? `Repacked into ${setsText(e.sets)} · ${e.quantity} no longer loose`
      : `Loose pieces repacked into ${setsText(e.sets)}`
  }
  return 'Set change'
}

/** Why it happened, in a few words ('' when unknown, e.g. a reason added by a newer version). */
export const pieceEventReason = (e) => REASONS[e?.reason] || ''
