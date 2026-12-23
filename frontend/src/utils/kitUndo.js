const MAX_UNDO_LINES = 200 // keep in step with the server (services/undo.js)

/**
 * The ledger ids to send to "Undo" after a kit save, or null when it can't be offered.
 *   whole kit issued / sets returned  { parent, children }  -> the set line (the server takes the rest of the entry)
 *   pieces returned                   { parent: null, children }
 *   pieces issued / received          { transactions }
 * Sets "returned" with no piece physically back moved no stock that can be reversed, so no Undo is offered.
 */
export function kitUndoIds(res) {
  if (res?.parent) return res.children?.length ? [res.parent.id] : null
  const ids = (res?.transactions || res?.children || []).map((t) => t.id).filter(Boolean)
  return ids.length && ids.length <= MAX_UNDO_LINES ? ids : null
}
