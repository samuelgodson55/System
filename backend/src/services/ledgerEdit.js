/**
 * Rules for editing the descriptive fields of ledger lines (PATCH /transactions/:id) and for finding the lines that were saved
 * together with one. Kept out of the route so each rule is small, named and testable.
 *
 * Three things the edit must never do:
 *   - quietly change WHERE an issue / return went (site or an event). That is what "Move" is for: it checks that the returns
 *     still have an issue at the same place to come from. Typing the event into an edit would skip that check.
 *   - change WHO has the stock on one row of a kit entry. A kit issue / return is a set line plus one line per piece, and
 *     who-has-what is worked out per person on both levels, so the whole entry changes hands together or not at all.
 *   - leave a return without the issue it gives back (for the old person or the new one).
 *
 * Everything here expects to run inside withTransaction().
 */
import { HttpError } from './kits.js'
import { expandKitEntry } from './kitEntry.js'
import { linkedToRegister, LINKED_MESSAGE } from './faultStock.js'
import { QTY_EPSILON } from './itemUnits.js'

const PLACE_SOURCES = ['site', 'event']
const same = (a, b) => (a || null) === (b || null)

/** An issue / return that is "for the site" or "for an event": the lines the Move dialog owns. */
export const isPlaceLine = (t) =>
  !!t && (t.type === 'issue' || t.type === 'return') && (!t.source || PLACE_SOURCES.includes(t.source)) && !t.fault_id

/** Refuse an edit that would change the place of a line the Move dialog owns. `next` = the row as it would be saved. */
export function assertPlaceUnchanged(t, next) {
  if (!isPlaceLine(t)) return
  if (!same(t.event_id, next.event_id)) {
    throw new HttpError(400, 'Use “Move” to change whether this was for the site or an event: it checks that the returns still match the issues they came from.')
  }
}

/** issued − returned of one person (department) for the item, or for one kit piece (componentId) / the sets themselves (null). */
async function balance(client, itemId, recipient, department, componentId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN type = 'issue' THEN quantity ELSE -quantity END), 0) AS bal
     FROM transactions
     WHERE item_id = $1 AND recipient = $2 AND COALESCE(department, '') = $3
       AND component_id IS NOT DISTINCT FROM $4::uuid AND type IN ('issue', 'return')`,
    [itemId, recipient, department || '', componentId || null]
  )
  return Number(rows[0].bal)
}

/**
 * Hand an issue / return to another person or department. Call it BEFORE the edited row is saved (the entry is found by the
 * person it still has).
 * A plain line is just that row. A kit line brings the rest of its entry along (the set line, its piece lines, any further
 * set line and the automatic closing line of the same save), so the set and its pieces never end up with different people.
 * Refused, nothing changed, when it would leave a return without its issue for the old or the new person.
 * Returns the number of rows that changed hands (1 for a plain line).
 */
export async function handOver(client, t, next) {
  if (same(t.recipient, next.recipient) && same(t.department, next.department)) return 0
  const kitEntry = t.item_type === 'kit' && (t.type === 'issue' || t.type === 'return')
  const otherIds = kitEntry ? (await expandKitEntry(client, [t.id])).ids.filter((id) => id !== t.id) : []
  let others = []
  if (otherIds.length) {
    ;({ rows: others } = await client.query('SELECT * FROM transactions WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [otherIds]))
    if (await linkedToRegister(client, others.map((r) => r.fault_id))) throw new HttpError(409, LINKED_MESSAGE)
  }
  // the edited row too, so that the whole entry is already consistent when the balances are checked below (and when the
  // caller re-reads the entry to re-date it)
  await client.query('UPDATE transactions SET recipient = $2, department = $3 WHERE id = ANY($1::uuid[])', [[t.id, ...otherIds], next.recipient, next.department])
  const keys = new Map()
  for (const [row, rcp, dept] of [[t, t.recipient, t.department], [t, next.recipient, next.department],
    ...others.flatMap((r) => [[r, r.recipient, r.department], [r, next.recipient, next.department]])]) {
    if (!rcp) continue
    keys.set(`${row.item_id}\u0000${rcp}\u0000${dept || ''}\u0000${row.component_id || ''}`, { itemId: row.item_id, rcp, dept, componentId: row.component_id })
  }
  for (const k of keys.values()) {
    if ((await balance(client, k.itemId, k.rcp, k.dept, k.componentId)) < -QTY_EPSILON) {
      throw new HttpError(409,
        'That change would leave returns without a matching issue for that person. '
        + 'To rename a person or department everywhere, use People / Departments management instead.')
    }
  }
  return 1 + others.length
}

/**
 * The other lines of the same save as `id` (a bulk issue writes all its lines in one database transaction, so they share the
 * moment, the person, the recipient and the place). `db` = anything with query(text, params). Plain lines only; at most 200.
 * "Same moment" is the moment of entry: two back-dated saves can be given the same date, but never the same recorded_at.
 */
export async function sameSaveLines(db, id, siteId) {
  const { rows } = await db.query(
    `SELECT s.id, s.item_id, s.type, s.unit_quantity, s.quantity, s.unit_id, s.event_id, s.source, to_jsonb(s)->>'event_phase' AS event_phase,
            i.name AS item_name, i.sku, u.abbreviation AS unit_abbr,
            (s.id = t.id) AS is_this
     FROM transactions t
     JOIN items ti ON ti.id = t.item_id AND ti.site_id = $2
     JOIN transactions s ON s.type = t.type AND s.created_at = t.created_at AND s.performed_by = t.performed_by
          AND s.recorded_at IS NOT DISTINCT FROM t.recorded_at
          AND s.recipient IS NOT DISTINCT FROM t.recipient AND s.department IS NOT DISTINCT FROM t.department
          AND s.event_id IS NOT DISTINCT FROM t.event_id AND s.source IS NOT DISTINCT FROM t.source
          AND s.component_id IS NULL AND s.parent_txn_id IS NULL AND s.fault_id IS NULL
     JOIN items i ON i.id = s.item_id AND i.site_id = $2
     LEFT JOIN units u ON u.id = s.unit_id
     WHERE t.id = $1 AND t.type IN ('issue', 'return') AND COALESCE(t.source, 'site') IN ('site', 'event')
     ORDER BY i.name, s.id
     LIMIT 200`,
    [id, siteId]
  )
  return rows
}
