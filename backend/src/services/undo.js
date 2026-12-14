/**
 * Taking ledger lines back out again, and putting their effect on stock right.
 *
 * Used by
 *   - "Undo" on the confirmation notice after an issue / receive / return (POST /transactions/undo), and
 *   - the administrator's "delete this ledger line" (DELETE /transactions/:id).
 * Both go through the same checks, so stock can never end up different from what the history says.
 *
 * What may be taken back:
 *   - plain (non-kit) lines only. Kit lines are made of several rows (the set + one row per piece) plus
 *     the kit's own piece counters; those are corrected with a new transaction instead.
 *   - an issue only while the person has not returned any of it yet (the returns would be left with
 *     nothing they were returned from);
 *   - a receipt / return only while the stock it added is still on the shelf (otherwise stock would go
 *     below zero).
 *   - for "Undo" only: by the person who recorded it (or an administrator) and within UNDO_WINDOW_SECONDS.
 *
 * Everything is all-or-nothing and runs inside withTransaction(). Locks are taken in the same order as
 * everywhere else (items by id, then their ledger lines) so concurrent requests cannot deadlock.
 */
import { HttpError } from './kits.js'
import { applyStockDelta, roundQty, tidyQty, QTY_EPSILON } from './itemUnits.js'
import { returnableBalance } from './returns.js'
import { linkedToRegister, LINKED_MESSAGE } from './faultStock.js'

/** How long after saving a line "Undo" is still accepted (the screen offers it for a few seconds only). */
export const UNDO_WINDOW_SECONDS = 5 * 60
export const MAX_UNDO_LINES = 200

const NOT_FOUND = 'That entry no longer exists – it may already have been undone'

/**
 * @param client   pg client inside a transaction
 * @param ids      ledger line ids (uuids, already validated)
 * @param opts     { siteId, action: 'undo' | 'delete', actor?: { name, role } }
 *                 `actor` is required for 'undo' (ownership + time window are checked)
 * @returns        { count, itemIds }
 */
export async function reverseLedgerLines(client, ids, { siteId, action = 'undo', actor = null }) {
  const unique = [...new Set(ids)]
  if (!unique.length) throw new HttpError(400, 'Nothing to undo')

  // 1) lock the items first (id order), then the ledger lines, then read the lines fresh
  const peek = await client.query('SELECT DISTINCT item_id FROM transactions WHERE id = ANY($1::uuid[])', [unique])
  const itemIds = peek.rows.map((r) => r.item_id).sort()
  if (!itemIds.length) throw new HttpError(404, NOT_FOUND)
  const itemRes = await client.query(
    'SELECT id, quantity, item_type, site_id FROM items WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [itemIds]
  )
  const items = new Map(itemRes.rows.map((r) => [r.id, r]))

  const { rows } = await client.query(
    `SELECT t.*, (COALESCE(t.recorded_at, t.created_at) >= NOW() - ($2::int * INTERVAL '1 second')) AS in_window
     FROM transactions t WHERE t.id = ANY($1::uuid[]) ORDER BY t.id FOR UPDATE`,
    [unique, UNDO_WINDOW_SECONDS]
  )
  if (rows.length !== unique.length) throw new HttpError(404, NOT_FOUND)

  // 2) every line must be allowed
  const isAdmin = actor?.role === 'admin'
  for (const t of rows) {
    const item = items.get(t.item_id)
    // a ledger line belongs to its item's site; one from another site does not exist as far as this request is concerned
    if (!item || item.site_id !== siteId) throw new HttpError(404, NOT_FOUND)
    if (item.item_type === 'kit' || t.component_id || t.parent_txn_id) {
      throw new HttpError(400, 'Kit transactions cannot be deleted – record a correcting transaction instead')
    }
    if (action === 'undo') {
      if (!isAdmin && t.performed_by !== actor?.name) throw new HttpError(403, 'Only the person who recorded this can undo it')
      if (!t.in_window) throw new HttpError(409, 'It is too late to undo this – record a correcting entry instead')
    }
  }

  // lines made from Faults & Missing are corrected there, or the record and the stock number would disagree
  if (await linkedToRegister(client, rows.map((t) => t.fault_id))) throw new HttpError(409, LINKED_MESSAGE)

  // recovered parts: do not remove a line that later records were made from (a repair that has come back, a receipt
  // whose parts were reissued / disposed of), or those records would point at nothing
  const dependents = await client.query(
    'SELECT 1 FROM transactions WHERE source_txn_id = ANY($1::uuid[]) AND NOT (id = ANY($1::uuid[])) LIMIT 1',
    [unique]
  )
  if (dependents.rows.length) {
    throw new HttpError(409, 'Parts from this entry have since been reissued, repaired, exchanged or disposed of. Delete those later entries first.')
  }

  // 3) take the lines out and work out what that does to each item
  await client.query('DELETE FROM transactions WHERE id = ANY($1::uuid[])', [unique])

  const delta = new Map()
  for (const t of rows) {
    const q = Number(t.quantity)
    delta.set(t.item_id, roundQty((delta.get(t.item_id) || 0) + (t.type === 'issue' ? q : -q)))
  }

  // 4) the history that remains must still make sense
  //    a) an issue that was (partly) returned: the returns would have nothing to be returned from
  const people = new Map()
  for (const t of rows) {
    if (t.type === 'issue' && t.recipient) people.set(`${t.item_id}\u0000${t.recipient}\u0000${t.department || ''}`, t)
  }
  for (const t of people.values()) {
    const left = await returnableBalance(client, t.item_id, t.recipient, t.department)
    if (left < -QTY_EPSILON) {
      throw new HttpError(
        409,
        action === 'undo'
          ? `${t.recipient} has already returned some of this, so it can no longer be undone. Undo or delete the matching return first.`
          : `${t.recipient} has already returned some of this issue. Delete the matching return entries first, then this one.`
      )
    }
  }
  //    b) stock that came in must still be there to take out again
  for (const [itemId, d] of delta) {
    if (tidyQty(Number(items.get(itemId).quantity) + d) < -QTY_EPSILON) {
      throw new HttpError(
        409,
        action === 'undo'
          ? 'Some of this stock has already been issued, so it can no longer be undone.'
          : 'Deleting this entry would make the stock negative'
      )
    }
  }

  // 5) put stock right (id order, like every other writer)
  for (const itemId of [...delta.keys()].sort()) {
    await applyStockDelta(client, itemId, delta.get(itemId), { clampAtZero: true })
  }
  return { count: rows.length, itemIds: [...delta.keys()] }
}
