// ---- optimistic-update helpers (pure) ---------------------------------------------------------------
// "Optimistic" = show the expected result at once, send the change in the background, and put things
// back (with a visible message) if the server refuses. Only changes whose result is certain enough to
// predict are done this way; anything the server computes or numbers (new records, kits, item edits)
// still waits for the server's answer.

const tidy = (n) => Math.round(n * 1e10) / 1e10

/** Stock effect of one ledger line on a plain (non-kit) item; `sign` -1 takes it back out again. */
export function moveStock(item, type, qty, sign = 1) {
  const reusable = item.itemType === 'reusable' // only reusables are "expected back"
  const dq = type === 'issue' ? -qty : qty // receive / return add to the shelf
  const dOut = reusable ? (type === 'issue' ? qty : type === 'return' ? -qty : 0) : 0
  const quantity = tidy(Number(item.quantity) + sign * dq)
  const outstanding = tidy(Math.max(0, Number(item.outstanding || 0) + sign * dOut))
  return { ...item, quantity, outstanding, totalQuantity: tidy(quantity + outstanding) }
}

export const insertAt = (list, record, index) => {
  const next = list.slice()
  next.splice(Math.min(Math.max(index, 0), next.length), 0, record)
  return next
}

/** Merge `patch` into the record with `id`, but only for fields the record already has. */
export function patchRecord(list, id, patch) {
  return list.map((r) => {
    if (r.id !== id) return r
    const next = { ...r }
    for (const k of Object.keys(patch)) if (k in r && patch[k] !== undefined) next[k] = patch[k]
    return next
  })
}

/** Undo patchRecord, field by field, and only where nobody has changed the value since. */
export function unpatchRecord(list, id, before, applied) {
  return list.map((r) => {
    if (r.id !== id) return r
    const next = { ...r }
    for (const k of Object.keys(before)) if (next[k] === applied[k]) next[k] = before[k]
    return next
  })
}

export const pick = (record, keys) => Object.fromEntries(keys.map((k) => [k, record[k]]))
export const changedKeys = (record, patch) => Object.keys(patch).filter((k) => k in record && patch[k] !== undefined)
