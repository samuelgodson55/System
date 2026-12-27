/**
 * Event stock requests (requested vs issued). Monitoring only: see services/stockRequests.js.
 *
 *   GET  /api/event-requests/alerts     events of this site (not completed) with lines near, at or over the request
 *   GET  /api/event-requests/:eventId   one event's request list compared with what has been issued
 *   PUT  /api/event-requests/:eventId   replace the list (staff / admin). Body: { version, warnAt, lines }
 */
import { Router } from 'express'
import { query, withTransaction } from '../db/pool.js'
import { authenticate, requireStockOperator } from '../middleware/auth.js'
import { requireSite, siteEventParam, assertItemsInSite } from '../middleware/site.js'
import { uuidParam } from '../middleware/validate.js'
import { recordAudit } from '../services/audit.js'
import { HttpError } from '../services/kits.js'
import { readRequestBody, storedList, compareEvents } from '../services/stockRequests.js'

const router = Router()
router.use(authenticate, requireSite)
router.param('eventId', uuidParam)
router.param('eventId', siteEventParam)

const fail = (res, e, message) => {
  if (e?.status) return res.status(e.status).json({ error: e.message })
  console.error(e)
  return res.status(500).json({ error: message })
}

function present({ event, list, rows, extras, summary }) {
  return {
    eventId: event.id,
    eventName: event.name,
    eventStatus: event.status,
    startDate: event.start_date,
    version: list.version,
    warnAt: list.warnAt,
    updatedBy: list.updatedBy,
    updatedAt: list.updatedAt,
    rows,
    extras,
    summary,
  }
}

async function readOne(eventId, siteId) {
  const { rows } = await query('SELECT id, name, status, start_date, stock_requests FROM events WHERE id = $1 AND site_id = $2', [eventId, siteId])
  if (!rows.length) throw new HttpError(404, 'Event not found')
  const [result] = await compareEvents({ query }, siteId, rows)
  return present(result)
}

router.get('/alerts', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, name, status, start_date, stock_requests FROM events
       WHERE site_id = $1 AND status <> 'completed' AND jsonb_array_length(COALESCE(stock_requests->'lines', '[]'::jsonb)) > 0
       ORDER BY start_date NULLS LAST, name`,
      [req.siteId]
    )
    const compared = await compareEvents({ query }, req.siteId, rows)
    const alerts = compared
      .map((c) => ({
        ...present(c),
        rows: c.rows.filter((r) => ['close', 'full', 'over', 'unknown'].includes(r.status)),
      }))
      .filter((e) => e.rows.length || e.extras.length)
    res.json(alerts)
  } catch (e) {
    fail(res, e, 'Failed to check the event requests')
  }
})

router.get('/:eventId', async (req, res) => {
  try {
    res.json(await readOne(req.params.eventId, req.siteId))
  } catch (e) {
    fail(res, e, 'Failed to fetch the request list')
  }
})

router.put('/:eventId', requireStockOperator, async (req, res) => {
  try {
    const { error, value } = readRequestBody(req.body)
    if (error) return res.status(400).json({ error })
    await withTransaction(async (client) => {
      // NO KEY UPDATE on purpose: an issue being booked to this event takes a key-share lock on the event row, which
      // this mode does not block, so editing a request list can never hold up stock going out
      const { rows } = await client.query('SELECT name, stock_requests FROM events WHERE id = $1 AND site_id = $2 FOR NO KEY UPDATE', [
        req.params.eventId,
        req.siteId,
      ])
      if (!rows.length) throw new HttpError(404, 'Event not found')
      const before = storedList(rows[0].stock_requests)
      if (before.version !== value.version) {
        throw new HttpError(409, 'Someone else changed this request list while you were editing. Close this window and open it again to see their changes.')
      }
      const ids = value.lines.map((l) => l.itemId)
      await assertItemsInSite(client, req.siteId, ids, (m) => new HttpError(400, `${m}. Remove the deleted item from the list.`))
      const unitIds = [...new Set(value.lines.map((l) => l.unitId).filter(Boolean))]
      const items = new Map(
        (await client.query('SELECT id, name, sku, base_unit_id, item_type FROM items WHERE id = ANY($1::uuid[])', [ids])).rows.map((r) => [r.id, r])
      )
      const enabled = new Set(
        (await client.query('SELECT item_id, unit_id FROM item_units WHERE item_id = ANY($1::uuid[]) AND unit_id = ANY($2::uuid[])', [ids, unitIds])).rows.map(
          (r) => `${r.item_id}:${r.unit_id}`
        )
      )
      // names are copied in so the list still reads correctly if an item is deleted later
      const lines = value.lines.map((l) => {
        const item = items.get(l.itemId)
        if (item.item_type === 'kit') return { ...l, unitId: null, itemName: item.name, sku: item.sku } // always whole sets
        if (l.unitId && l.unitId !== item.base_unit_id && !enabled.has(`${l.itemId}:${l.unitId}`)) {
          throw new HttpError(400, `That unit of measurement is not enabled for “${item.name}”`)
        }
        return { ...l, itemName: item.name, sku: item.sku }
      })
      const next = { version: before.version + 1, warnAt: value.warnAt, lines, updatedBy: req.user.name, updatedAt: new Date().toISOString() }
      await client.query('UPDATE events SET stock_requests = $1::jsonb WHERE id = $2', [JSON.stringify(next), req.params.eventId])

      // the audit trail says which requested figures moved, so "over issued" cannot be quietly edited away
      const allUnits = [...new Set([...before.lines, ...lines].map((l) => l.unitId).filter(Boolean))]
      const abbr = new Map(
        (await client.query('SELECT id, abbreviation FROM units WHERE id = ANY($1::uuid[])', [allUnits])).rows.map((r) => [r.id, r.abbreviation])
      )
      const label = (l) => `${l.unitQuantity} ${abbr.get(l.unitId) || ''}`.trim()
      const old = new Map(before.lines.map((l) => [l.itemId, l]))
      const changes = {}
      for (const l of lines) {
        const o = old.get(l.itemId)
        if (!o || o.unitQuantity !== l.unitQuantity || o.unitId !== l.unitId) changes[`${l.itemName} (${l.sku})`] = { from: o ? label(o) : null, to: label(l) }
        old.delete(l.itemId)
      }
      for (const o of old.values()) changes[`${o.itemName} (${o.sku})`] = { from: label(o), to: null }
      if (before.warnAt !== next.warnAt) changes['Warning level %'] = { from: before.warnAt, to: next.warnAt }
      if (Object.keys(changes).length) {
        await recordAudit(client, req, {
          action: 'event.requests_updated', entityType: 'event', entityId: req.params.eventId, entityLabel: rows[0].name,
          summary: `Changed the stock request list of event "${rows[0].name}" (${lines.length} ${lines.length === 1 ? 'item' : 'items'})`,
          changes,
        })
      }
    })
    res.json(await readOne(req.params.eventId, req.siteId))
  } catch (e) {
    fail(res, e, 'Failed to save the request list')
  }
})

export default router
