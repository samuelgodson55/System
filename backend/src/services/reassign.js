/**
 * Admin: change WHERE stock went – "for the site" or "for an event" (and which period of the event) – on lines that are
 * already in the ledger. This is the clean way to fix "I issued to the site but it was for an event" without deleting
 * and re-booking every line.
 *
 * What changes   only three columns of an issue / return line: source ('site' | 'event'), event_id and (optionally)
 *                event_phase. Quantity, item, unit, recipient, department, date and stock are NEVER touched, so stock can
 *                not go wrong and nothing is deleted.
 * What is kept   every line stays exactly where it was in the history; the change is one audit entry
 *                ('ledger.reassigned') that lists every line with its before and after, and the result carries the
 *                "before" of each line so the screen can offer Undo (the same call, with the old values).
 *
 * Safety rules (all-or-nothing, inside the caller's transaction)
 *   - only plain issue / return lines whose source is site / event (or empty). Receipts, disposals, repairs and lines
 *     made from Faults & Missing are refused – they have their own screens;
 *   - an event must belong to the same site as the item;
 *   - kit lines move together with their set (the set line and its piece lines always share one place);
 *   - stock "out" per event stays honest: moving an issue away from where a return was booked would leave the return
 *     with nothing to come from. That is refused with a clear message (move the matching return as well). Data that
 *     was already inconsistent before is not blamed on this change.
 */
import { HttpError } from './kits.js'
import { isUuid } from '../middleware/validate.js'
import { assertEventInSite } from '../middleware/site.js'
import { linkedToRegister, LINKED_MESSAGE } from './faultStock.js'
import { EVENT_PHASES, hasEventPhaseColumn, readEventPhase } from './eventPhase.js'
import { QTY_EPSILON } from './itemUnits.js'

export const MAX_REASSIGN_LINES = 200
const MOVABLE_TYPES = ['issue', 'return']
const MOVABLE_SOURCES = ['site', 'event']

const sourceOf = (t) => (t.source || 'site')
const placeKey = (t) => (t.event_id ? `event:${t.event_id}` : 'site')

/**
 * Validate one requested destination. `to` = { source: 'site' | 'event', eventId?, eventPhase? }.
 * eventPhase: absent = keep the line's period, null / '' = not stated, 'setup' | 'event' | 'teardown'.
 * Returns { source, eventId, keepPhase, eventPhase }.
 */
export function readDestination(to) {
  const d = to || {}
  if (d.source !== 'site' && d.source !== 'event') throw new HttpError(400, 'Choose where the stock went: the site or an event')
  if (d.source === 'event') {
    if (!isUuid(d.eventId)) throw new HttpError(400, 'Select the event')
  }
  const hasPhase = Object.prototype.hasOwnProperty.call(d, 'eventPhase') && d.eventPhase !== undefined
  const ph = hasPhase ? readEventPhase(d.eventPhase) : { value: null }
  if (ph.error) throw new HttpError(400, ph.error)
  return {
    source: d.source,
    eventId: d.source === 'event' ? d.eventId : null,
    keepPhase: !hasPhase,
    eventPhase: d.source === 'event' ? ph.value : null, // a site issue has no period
  }
}

/**
 * Pure check: would these moves leave a place with more returned than issued?
 * `lines`   every issue / return line of the affected people (rows with type, quantity, event_id, item_id, recipient,
 *           department, component_id, id)
 * `moved`   Map(id -> eventId | null) – the new place of each moved line
 * Returns the groups (item + person + piece) where a place's net went below zero because of the move.
 */
export function negativePlaces(lines, moved) {
  const groups = new Map()
  for (const t of lines) {
    const g = `${t.item_id}\u0000${t.recipient || ''}\u0000${t.department || ''}\u0000${t.component_id || ''}`
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g).push(t)
  }
  const bad = []
  for (const [g, rows] of groups) {
    if (!rows.some((t) => moved.has(t.id))) continue
    const net = (after) => {
      const m = new Map()
      for (const t of rows) {
        const ev = after && moved.has(t.id) ? moved.get(t.id) : t.event_id || null
        const k = ev ? `event:${ev}` : 'site'
        m.set(k, (m.get(k) || 0) + (t.type === 'issue' ? 1 : -1) * Number(t.quantity))
      }
      return m
    }
    const before = net(false)
    const after = net(true)
    for (const [k, v] of after) {
      if (v < -QTY_EPSILON && v < (before.get(k) || 0) - QTY_EPSILON) {
        bad.push({ group: g, place: k, itemId: rows[0].item_id, recipient: rows[0].recipient })
        break
      }
    }
  }
  return bad
}

/**
 * Move ledger lines to the site / an event.
 * @param client   pg client inside withTransaction()
 * @param p        { siteId, changes: [{ id, to: { source, eventId?, eventPhase? } }] }
 * @returns        { count, lines: [{ id, itemId, itemName, sku, type, before, after }] }  before/after = { source, eventId, eventPhase }
 */
export async function reassignLedgerLines(client, { siteId, changes }) {
  if (!Array.isArray(changes) || !changes.length) throw new HttpError(400, 'Select at least one entry')
  if (changes.length > MAX_REASSIGN_LINES) throw new HttpError(400, `Too many entries at once (max ${MAX_REASSIGN_LINES})`)

  const wanted = new Map() // id -> destination
  for (const c of changes) {
    if (!c || !isUuid(c.id)) throw new HttpError(400, 'Invalid entry id')
    if (!wanted.has(c.id)) wanted.set(c.id, readDestination(c.to))
  }
  const ids = [...wanted.keys()]

  // 1) lock: items first (id order), then the lines – the same order every other writer uses
  const peek = await client.query('SELECT DISTINCT item_id FROM transactions WHERE id = ANY($1::uuid[])', [ids])
  const itemIds = peek.rows.map((r) => r.item_id).sort()
  if (!itemIds.length) throw new HttpError(404, 'Those entries no longer exist')
  const itemRes = await client.query(
    'SELECT id, site_id, name, sku FROM items WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [itemIds]
  )
  const items = new Map(itemRes.rows.map((r) => [r.id, r]))

  // a kit set and its piece lines are one booking: pull the whole family in (they get the destination of the line asked for)
  const fam = await client.query(
    `SELECT t.id, t.parent_txn_id FROM transactions t
     WHERE t.id = ANY($1::uuid[])
        OR t.parent_txn_id = ANY($1::uuid[])
        OR t.id IN (SELECT parent_txn_id FROM transactions WHERE id = ANY($1::uuid[]) AND parent_txn_id IS NOT NULL)
        OR t.parent_txn_id IN (SELECT parent_txn_id FROM transactions WHERE id = ANY($1::uuid[]) AND parent_txn_id IS NOT NULL)`,
    [ids]
  )
  const famIds = [...new Set(fam.rows.map((r) => r.id))]
  const { rows } = await client.query(
    `SELECT t.* FROM transactions t WHERE t.id = ANY($1::uuid[]) ORDER BY t.id FOR UPDATE`,
    [famIds]
  )
  if (!ids.every((id) => rows.some((r) => r.id === id))) throw new HttpError(404, 'Some of those entries no longer exist')
  const byId = new Map(rows.map((r) => [r.id, r]))
  const rootOf = (id) => byId.get(id)?.parent_txn_id || id
  for (const r of rows) {
    if (wanted.has(r.id)) continue
    // an unlisted family member takes the destination of the listed line it belongs to
    const lead = ids.find((id) => rootOf(id) === rootOf(r.id))
    if (lead) wanted.set(r.id, wanted.get(lead))
  }

  // 2) every line must be allowed to move
  const eventsChecked = new Set()
  for (const t of rows) {
    const item = items.get(t.item_id) || (await client.query('SELECT id, site_id, name, sku FROM items WHERE id = $1', [t.item_id])).rows[0]
    if (item && !items.has(item.id)) items.set(item.id, item)
    if (!item || item.site_id !== siteId) throw new HttpError(404, 'Those entries no longer exist')
    if (!MOVABLE_TYPES.includes(t.type) || (t.source && !MOVABLE_SOURCES.includes(t.source))) {
      throw new HttpError(400, `${item.name}: only stock that was issued or returned can be moved between the site and an event`)
    }
    const to = wanted.get(t.id)
    if (to.eventId && !eventsChecked.has(to.eventId)) {
      await assertEventInSite(client, siteId, to.eventId, (m) => new HttpError(400, m))
      eventsChecked.add(to.eventId)
    }
  }
  if (await linkedToRegister(client, rows.map((t) => t.fault_id))) throw new HttpError(409, LINKED_MESSAGE)

  // 3) the stock "out" per place must still add up for the people involved
  const moved = new Map(rows.map((t) => [t.id, wanted.get(t.id).eventId]))
  const people = rows.filter((t) => t.recipient)
  if (people.length) {
    const { rows: related } = await client.query(
      `SELECT id, item_id, type, quantity, event_id, recipient, department, component_id
       FROM transactions
       WHERE type IN ('issue', 'return') AND item_id = ANY($1::uuid[]) AND recipient = ANY($2::text[])`,
      [[...new Set(people.map((t) => t.item_id))], [...new Set(people.map((t) => t.recipient))]]
    )
    const problems = negativePlaces(related, moved)
    if (problems.length) {
      const p = problems[0]
      const name = items.get(p.itemId)?.name || 'this item'
      throw new HttpError(
        409,
        `${p.recipient || 'This person'} has already returned some of ${name} under the old place. `
        + 'Select the matching return line(s) as well so they move together.'
      )
    }
  }

  // 4) write – one statement for the place, one for the period (best effort, like the original tagging)
  const phaseColumn = await hasEventPhaseColumn(client)
  const out = []
  const idList = []
  const sources = []
  const eventList = []
  for (const t of rows) {
    const to = wanted.get(t.id)
    const beforePhase = t.event_phase || null
    const afterPhase = to.source === 'site' ? null : to.keepPhase ? beforePhase : to.eventPhase
    out.push({
      id: t.id,
      itemId: t.item_id,
      itemName: items.get(t.item_id)?.name || '',
      sku: items.get(t.item_id)?.sku || '',
      type: t.type,
      quantity: Number(t.quantity),
      before: { source: sourceOf(t), eventId: t.event_id || null, eventPhase: beforePhase },
      after: { source: to.source, eventId: to.eventId, eventPhase: phaseColumn ? afterPhase : beforePhase },
    })
    idList.push(t.id)
    sources.push(to.source)
    eventList.push(to.eventId)
  }
  const changed = out.filter((l) => l.before.source !== l.after.source
    || l.before.eventId !== l.after.eventId || l.before.eventPhase !== l.after.eventPhase)
  if (!changed.length) return { count: 0, lines: out, changed: [] }

  await client.query(
    `UPDATE transactions t SET source = x.source, event_id = x.event_id
     FROM unnest($1::uuid[], $2::text[], $3::uuid[]) AS x(id, source, event_id)
     WHERE t.id = x.id`,
    [idList, sources, eventList]
  )
  if (phaseColumn) {
    const withPhase = out.filter((l) => l.before.eventPhase !== l.after.eventPhase)
    if (withPhase.length) {
      await client.query('SAVEPOINT reassign_phase')
      try {
        await client.query(
          `UPDATE transactions t SET event_phase = x.phase
           FROM unnest($1::uuid[], $2::text[]) AS x(id, phase) WHERE t.id = x.id`,
          [withPhase.map((l) => l.id), withPhase.map((l) => l.after.eventPhase)]
        )
        await client.query('RELEASE SAVEPOINT reassign_phase')
      } catch (e) {
        // only the period tag is lost (e.g. column vanished during a restore); the move itself stands
        await client.query('ROLLBACK TO SAVEPOINT reassign_phase')
        console.error('Could not change the period on the moved lines:', e.message)
        for (const l of withPhase) l.after.eventPhase = l.before.eventPhase
      }
    }
  }
  return { count: changed.length, lines: out, changed }
}

export { EVENT_PHASES }
