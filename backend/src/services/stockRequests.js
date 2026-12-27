/**
 * Event stock requests: what was ASKED for an event, compared with what has been ISSUED to it.
 *
 * Monitoring only. Nothing here is called by issue / receive / return, nothing writes to the ledger or to stock, and no
 * result of this module can refuse or change a stock movement. The request list lives in one nullable column,
 * events.stock_requests; "issued" is worked out from the ledger every time it is asked for, so undone, deleted, edited
 * and reassigned entries are reflected without anything having to be kept in step.
 *
 * Counting rules
 *  - counted = issued minus returned (what is actually out on the event)
 *  - whole-kit issues count in sets; the per-piece lines they write are ignored, and loose pieces issued on their own are
 *    reported beside the row instead of being mixed into a count of sets
 *  - a requested quantity is kept in the unit it was asked in (9 cartons stays 9 cartons) and converted with the item's
 *    CURRENT factor, so changing an item's base unit later does not silently corrupt a request
 */
import { isUuid, clean, cleanLine } from '../middleware/validate.js'

export const DEFAULT_WARN_AT = 80
export const MAX_LINES = 200
const MAX_QTY = 1e9

const round8 = (n) => Math.round(Number(n) * 1e8) / 1e8

/**
 * Where a line stands. Keep in step with requestStatus() in frontend/src/utils/stockRequests.js.
 *   pending  nothing out yet      ok     below the warning level     close  at or past the warning level
 *   full     the whole request    over   more than was requested
 */
export function requestStatus(requested, net, warnAt = DEFAULT_WARN_AT) {
  const eps = Math.max(1e-6, requested * 1e-9) // fractions such as 48 x 1/48 pack never add up to exactly 1
  if (net <= eps) return 'pending'
  if (net > requested + eps) return 'over'
  if (net >= requested - eps) return 'full'
  return net * 100 >= requested * warnAt - eps ? 'close' : 'ok'
}

/** Validate the body of a save. Returns { error } or { value: { version, warnAt, lines } }. */
export function readRequestBody(body = {}) {
  const version = Number(body.version ?? 0)
  if (!Number.isInteger(version) || version < 0) return { error: 'Invalid version' }
  const warnAt = body.warnAt === undefined || body.warnAt === '' ? DEFAULT_WARN_AT : Number(body.warnAt)
  if (!Number.isInteger(warnAt) || warnAt < 1 || warnAt > 100) return { error: 'The warning level must be a whole number from 1 to 100' }
  if (!Array.isArray(body.lines)) return { error: 'The request list is missing' }
  if (body.lines.length > MAX_LINES) return { error: `A request list can hold up to ${MAX_LINES} items` }
  const seen = new Set()
  const lines = []
  for (const [i, l] of body.lines.entries()) {
    const at = `Line ${i + 1}`
    if (!l || !isUuid(l.itemId)) return { error: `${at}: choose an item` }
    if (seen.has(l.itemId.toLowerCase())) return { error: `${at}: this item is already on the list (add the quantities together)` }
    seen.add(l.itemId.toLowerCase())
    if (l.unitId && !isUuid(l.unitId)) return { error: `${at}: invalid unit` }
    const qty = Math.round(Number(l.unitQuantity) * 10000) / 10000 // round first: 0.00001 must not be saved as 0
    if (!Number.isFinite(qty) || qty <= 0 || qty > MAX_QTY) return { error: `${at}: enter a quantity greater than 0` }
    const note = cleanLine(clean(l.note)) || ''
    if (note.length > 200) return { error: `${at}: the note must be 200 characters or fewer` }
    lines.push({ itemId: l.itemId.toLowerCase(), unitId: l.unitId || null, unitQuantity: qty, note })
  }
  return { value: { version, warnAt, lines } }
}

/** The stored column, whatever is (or is not) in it, as a complete list object. */
export function storedList(raw) {
  return {
    version: Number(raw?.version) || 0,
    warnAt: Number(raw?.warnAt) || DEFAULT_WARN_AT,
    lines: Array.isArray(raw?.lines) ? raw.lines : [],
    updatedBy: raw?.updatedBy || null,
    updatedAt: raw?.updatedAt || null,
  }
}

/**
 * Compare one event's list with its ledger totals. Pure: no database.
 *   items    Map itemId -> { name, sku }                        (missing = the item was deleted)
 *   factors  Map "itemId:unitId" -> base units in one unit      (missing = unit no longer enabled for the item)
 *   usage    Map itemId -> { issued, returned, pieces }         (base units / sets; pieces = loose kit pieces out)
 */
export function compareRequests(list, items, factors, usage) {
  const listed = new Set()
  const rows = list.lines.map((l) => {
    listed.add(l.itemId)
    const item = items.get(l.itemId)
    const used = usage.get(l.itemId) || { issued: 0, returned: 0, pieces: 0 }
    const factor = l.unitId ? factors.get(`${l.itemId}:${l.unitId}`) : 1
    const net = round8(used.issued - used.returned)
    const base = {
      itemId: l.itemId,
      name: item?.name || l.itemName || 'Deleted item',
      sku: item?.sku || l.sku || '',
      unitId: l.unitId,
      unitQuantity: l.unitQuantity,
      note: l.note || '',
      issued: round8(used.issued),
      returned: round8(used.returned),
      net,
      loosePieces: used.pieces || 0,
    }
    // never guess: if the requested amount cannot be converted, say so rather than show a wrong "all fine"
    if (!item || !(factor > 0)) return { ...base, factor: null, requested: null, percent: null, status: 'unknown', problem: item ? 'unit' : 'item' }
    const requested = round8(l.unitQuantity * factor)
    return {
      ...base,
      factor,
      requested,
      percent: Math.round((Math.max(0, net) / requested) * 1000) / 10,
      status: requestStatus(requested, net, list.warnAt),
    }
  })

  // things that went to the event although nobody asked for them (only meaningful once a list exists)
  const extras = []
  if (list.lines.length) {
    for (const [itemId, used] of usage) {
      const net = round8(used.issued - used.returned)
      if (listed.has(itemId) || (net <= 1e-6 && !(used.pieces > 0))) continue
      const item = items.get(itemId)
      extras.push({ itemId, name: item?.name || 'Deleted item', sku: item?.sku || '', net: Math.max(0, net), loosePieces: used.pieces || 0 })
    }
    extras.sort((a, b) => a.name.localeCompare(b.name))
  }

  const summary = { lines: rows.length, pending: 0, ok: 0, close: 0, full: 0, over: 0, unknown: 0, unrequested: extras.length }
  for (const r of rows) summary[r.status] += 1
  return { rows, extras, summary }
}

// ---- database reads (read-only) ---------------------------------------------------------------------------------------

/** Ledger totals for several events in one query: Map eventId -> Map itemId -> { issued, returned, pieces }. */
export async function loadUsage(db, eventIds) {
  const out = new Map(eventIds.map((id) => [id, new Map()]))
  if (!eventIds.length) return out
  // whole items / whole sets: parent_txn_id lines (the pieces of a whole-kit issue) are left out, as on the event page
  const { rows } = await db.query(
    `SELECT event_id, item_id,
            COALESCE(SUM(quantity) FILTER (WHERE type = 'issue'  AND component_id IS NULL), 0) AS issued,
            COALESCE(SUM(quantity) FILTER (WHERE type = 'return' AND component_id IS NULL), 0) AS returned,
            COALESCE(SUM(CASE WHEN component_id IS NULL THEN 0 WHEN type = 'issue' THEN quantity ELSE -quantity END), 0) AS pieces
     FROM transactions
     WHERE event_id = ANY($1::uuid[]) AND parent_txn_id IS NULL AND type IN ('issue', 'return')
     GROUP BY event_id, item_id`,
    [eventIds]
  )
  for (const r of rows) {
    out.get(r.event_id)?.set(r.item_id, {
      issued: Number(r.issued),
      returned: Number(r.returned),
      pieces: Math.max(0, round8(r.pieces)),
    })
  }
  return out
}

/** Names and unit factors for the items involved. The factor rule is the same as resolveUnitFactor (itemUnits.js). */
export async function loadItemFacts(db, siteId, itemIds, unitIds) {
  const items = new Map()
  const factors = new Map()
  if (!itemIds.length) return { items, factors }
  const found = await db.query('SELECT id, name, sku FROM items WHERE id = ANY($1::uuid[]) AND site_id = $2', [itemIds, siteId])
  for (const r of found.rows) items.set(r.id, { name: r.name, sku: r.sku })
  if (unitIds.length && items.size) {
    const { rows } = await db.query(
      `SELECT i.id AS item_id, u.id AS unit_id, (i.base_unit_id = u.id) AS is_base,
              iu.units_per_base, COALESCE(iu.conversion_factor, u.conversion_factor) AS factor
       FROM items i
       JOIN units u ON u.id = ANY($2::uuid[])
       LEFT JOIN item_units iu ON iu.item_id = i.id AND iu.unit_id = u.id
       WHERE i.id = ANY($1::uuid[]) AND (i.base_unit_id = u.id OR iu.unit_id IS NOT NULL)`,
      [[...items.keys()], unitIds]
    )
    for (const r of rows) {
      const factor = r.is_base ? 1 : Number(r.units_per_base) > 0 ? 1 / Number(r.units_per_base) : Number(r.factor)
      factors.set(`${r.item_id}:${r.unit_id}`, factor)
    }
  }
  return { items, factors }
}

/** Compare several events at once (three or four queries in total, however many events). */
export async function compareEvents(db, siteId, events) {
  const lists = events.map((e) => ({ event: e, list: storedList(e.stock_requests) }))
  const usage = await loadUsage(db, events.map((e) => e.id))
  const itemIds = new Set()
  const unitIds = new Set()
  for (const { event, list } of lists) {
    for (const l of list.lines) {
      itemIds.add(l.itemId)
      if (l.unitId) unitIds.add(l.unitId)
    }
    for (const id of usage.get(event.id).keys()) itemIds.add(id)
  }
  const { items, factors } = await loadItemFacts(db, siteId, [...itemIds], [...unitIds])
  return lists.map(({ event, list }) => ({ event, list, ...compareRequests(list, items, factors, usage.get(event.id)) }))
}
