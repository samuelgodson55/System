/**
 * Faulty-item register.
 *
 *   GET    /api/faults            list (status, usability, itemId, search, page, limit) + summary counts
 *   GET    /api/faults/summary    open-fault counts per item (badges, issue-time warnings)
 *   POST   /api/faults            report a fault
 *   PUT    /api/faults/:id        edit a fault
 *   POST   /api/faults/:id/resolve  close a fault (repaired / replaced / written off / no fault)
 *   POST   /api/faults/:id/reopen   open it again
 *   DELETE /api/faults/:id        admin only
 *
 * The register holds three kinds of record (`kind`): faults, missing stock / kit pieces and unaccounted
 * stock / kit pieces (see services/faultKinds.js). Missing and unaccounted records are closed by RETURNING
 * them (found, or replaced) - fully or in part -, writing them off, or marking them recorded in error.
 *
 * "usable" faults are informational (the item may still be issued, with the workaround shown); "unusable" ones mark
 * pieces as out of service.
 *
 * Stock changes ONLY when asked to, with a flag the screen sends from a tick box:
 *   POST /            reduceStock: true   take the quantity off the shelf (missing, unaccounted, out-of-service fault)
 *   PUT  /:id         reduceStock: true   the same for an open record that has taken nothing off yet
 *   POST /:id/resolve reduceStock: true   take it off while writing it off
 *                     addBack: true       put back what this record took off (anything but a write-off)
 *   POST /:id/reopen  reduceAgain: true   take off again what was put back
 * Each posts a ledger line (services/faultStock.js) in the same transaction, needs a staff or admin account (the same
 * rule as issuing and receiving), and is written to the audit trail.
 */
import { Router } from 'express'
import { query, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { uuidParam, isUuid, clean, wordSearchClause } from '../middleware/validate.js'
import { requireSite } from '../middleware/site.js'
import { recordAudit } from '../services/audit.js'
import { isKind, isLost, resolutionAllowed, planReturn, canAddBack } from '../services/faultKinds.js'
import { takeOut, putBack, splitHeld, SAME_QTY } from '../services/faultStock.js'
import { stockGrid, roundQty, tidyQty } from '../services/itemUnits.js'
import { canOperateStock } from '../services/accounts.js'
import { runOnce } from '../services/idempotency.js'
import { HttpError } from '../services/kits.js'

const router = Router()
router.use(authenticate, requireSite)
router.param('id', uuidParam)
// a fault belongs to its item's site; one of another site answers 404 for every role
router.param('id', async (req, res, next, value) => {
  try {
    const { rows } = await query(
      'SELECT 1 FROM item_faults f JOIN items i ON i.id = f.item_id WHERE f.id = $1 AND i.site_id = $2',
      [value, req.siteId]
    )
    if (!rows.length) return res.status(404).json({ error: 'Fault not found' })
    next()
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load fault' })
  }
})

const USABILITY = ['usable', 'unusable']
const SELECT = `
  SELECT f.*, i.name AS item_name, i.sku, i.item_type, kc.name AS component_name,
         CASE WHEN i.item_type = 'kit' THEN (CASE WHEN f.component_id IS NULL THEN 'sets' ELSE 'pcs' END)
              ELSE bu.abbreviation END AS unit
  FROM item_faults f
  JOIN items i ON i.id = f.item_id
  LEFT JOIN kit_components kc ON kc.id = f.component_id
  LEFT JOIN units bu ON bu.id = i.base_unit_id`

const map = (r) => ({
  id: r.id,
  itemId: r.item_id,
  itemName: r.item_name,
  sku: r.sku,
  itemType: r.item_type,
  componentId: r.component_id || null,
  componentName: r.component_name || null,
  kind: r.kind || 'fault',
  description: r.description,
  usability: r.usability,
  workaround: r.workaround || '',
  quantityAffected: Number(r.quantity_affected),
  unit: r.unit || '',
  foundWith: r.found_with || '',
  status: r.status,
  reportedBy: r.reported_by || '',
  reportedAt: r.reported_at,
  resolution: r.resolution || null,
  resolutionNotes: r.resolution_notes || '',
  resolvedBy: r.resolved_by || '',
  resolvedAt: r.resolved_at || null,
  returnedBy: r.returned_by || '',
  stockHeld: tidyQty(r.stock_held || 0),
  stockReturned: tidyQty(r.stock_returned || 0),
})

const USABLE_STAYS = 'A fault that is still usable stays in stock. Mark it “out of service” to take it off.'
const NO_STOCK_ROLE = 'Only staff or an administrator can change stock. Untick the box to save the record without changing stock.'
const assertStockRole = (req) => { if (!canOperateStock(req.user?.role)) throw new HttpError(403, NO_STOCK_ROLE) }

/** Messages written for the person go back as they are; anything else is logged and answered generically. */
function fail(res, e, label) {
  if (e instanceof HttpError || (Number.isInteger(e.status) && e.status < 500)) return res.status(e.status).json({ error: e.message })
  console.error(e)
  return res.status(500).json({ error: label })
}

/** Stock changes are always written to the audit trail, in the same transaction. */
async function auditStock(client, req, removed, f, qty) {
  const { rows } = await client.query('SELECT name, sku FROM items WHERE id = $1', [f.item_id])
  const it = rows[0]
  await recordAudit(client, req, {
    action: removed ? 'stock.fault_removed' : 'stock.fault_restored', entityType: 'fault', entityId: f.id, entityLabel: `${it.name} (${it.sku})`,
    summary: `${removed ? 'Took' : 'Added'} ${tidyQty(qty)} ${removed ? 'off' : 'back to'} the stock of "${it.name}" (${it.sku}) from the ${KIND_WORD[f.kind] || 'fault'} record`,
    details: { kind: f.kind, quantity: tidyQty(qty), description: f.description },
  })
}

/**
 * A double-click or retried request must not move stock twice.
 * A refused attempt is never remembered (see services/idempotency.js), and a remembered result is only replayed while the
 * record it points at still exists: after a backup restore or a delete the same request id must run again for real,
 * not answer "saved" for something that is not there.
 */
const recordExists = async (id) => !!id && isUuid(id) && (await query('SELECT 1 FROM item_faults WHERE id = $1', [id])).rows.length > 0
const once = (req, fingerprint, fn) =>
  runOnce(
    req.user?.id || req.user?.name || 'user', req.body?.requestId, JSON.stringify([req.siteId, ...fingerprint]), fn,
    (result) => recordExists(typeof result === 'string' ? result : result?.id)
  ).then((r) => r.result)

const bad = (res, msg) => res.status(400).json({ error: msg })

const KIND_WORD = { fault: 'fault', missing: 'missing item', unaccounted: 'unaccounted item' }

/** Validate the editable fields; returns { error } or { value }. `kind` is fixed (chosen when reporting). */
async function readBody(b, itemId, kind) {
  const lost = isLost(kind)
  const description = clean(b.description)
  if (!description) return { error: lost ? 'Say what is missing and what you know about it' : 'Describe the fault' }
  if (description.length > 1000) return { error: 'Description must be 1000 characters or fewer' }
  // usability only means something for a fault; a missing / unaccounted piece cannot be issued, so it is stored as "unusable"
  const usability = lost ? 'unusable' : b.usability ?? 'usable'
  if (!USABILITY.includes(usability)) return { error: 'Usability must be "usable" or "unusable"' }
  const workaround = lost ? '' : clean(b.workaround)
  if (workaround && workaround.length > 1000) return { error: 'Workaround must be 1000 characters or fewer' }
  const foundWith = clean(b.foundWith)
  if (foundWith && foundWith.length > 200) return { error: `"${lost ? 'Last seen with' : 'Found with'}" must be 200 characters or fewer` }
  const qty = Number(b.quantityAffected ?? 1)
  // stored as NUMERIC(14,4): anything under 0.0001 would round to 0 and break the "> 0" rule (a 500)
  if (!Number.isFinite(qty) || qty < 0.0001 || qty > 99999999) return { error: 'Quantity must be more than 0' }
  let componentId = null
  if (b.componentId) {
    if (!isUuid(b.componentId)) return { error: 'Invalid kit piece' }
    const r = await query('SELECT 1 FROM kit_components WHERE id = $1 AND kit_id = $2', [b.componentId, itemId])
    if (!r.rows.length) return { error: 'That piece does not belong to this kit' }
    componentId = b.componentId
  }
  return { value: { description, usability, workaround: workaround || null, foundWith: foundWith || null, qty, componentId } }
}

async function fetchOne(id, db = { query }) {
  const { rows } = await db.query(`${SELECT} WHERE f.id = $1`, [id])
  return rows[0] ? map(rows[0]) : null
}

router.get('/summary', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT f.item_id, f.kind, COUNT(*) AS open,
              COUNT(*) FILTER (WHERE f.usability = 'usable') AS usable,
              COUNT(*) FILTER (WHERE f.usability = 'unusable') AS unusable,
              COALESCE(SUM(f.quantity_affected) FILTER (WHERE f.usability = 'unusable' AND f.component_id IS NULL), 0) AS unusable_qty
       FROM item_faults f JOIN items i ON i.id = f.item_id
       WHERE f.status = 'open' AND i.site_id = $1 GROUP BY f.item_id, f.kind`,
      [req.siteId]
    )
    // `open`, `usable`, `unusable` and `unusableQty` keep their old meaning for FAULTS; missing / unaccounted are counted
    // separately, and `open` is everything that still needs attention (what the menu badge and the issue warning use).
    const byItem = {}
    const total = { open: 0, faults: 0, missing: 0, unaccounted: 0, usable: 0, unusable: 0 }
    for (const r of rows) {
      const e = (byItem[r.item_id] ||= { open: 0, faults: 0, missing: 0, unaccounted: 0, usable: 0, unusable: 0, unusableQty: 0 })
      const n = Number(r.open)
      e.open += n
      total.open += n
      if (r.kind === 'missing') { e.missing += n; total.missing += n }
      else if (r.kind === 'unaccounted') { e.unaccounted += n; total.unaccounted += n }
      else {
        e.faults += n; total.faults += n
        e.usable += Number(r.usable); e.unusable += Number(r.unusable); e.unusableQty += Number(r.unusable_qty)
        total.usable += Number(r.usable); total.unusable += Number(r.unusable)
      }
    }
    res.json({ ...total, itemsAffected: Object.keys(byItem).length, byItem })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load fault summary' })
  }
})

router.get('/', async (req, res) => {
  try {
    const status = String(req.query.status || 'open')
    const usability = String(req.query.usability || '')
    const kind = String(req.query.kind || '')
    if (!['open', 'resolved', 'all'].includes(status)) return bad(res, 'Unknown status')
    if (usability && !USABILITY.includes(usability)) return bad(res, 'Unknown usability')
    if (kind && !isKind(kind)) return bad(res, 'Unknown kind')
    const where = ['i.site_id = $1']
    const args = [req.siteId]
    if (status !== 'all') { args.push(status); where.push(`f.status = $${args.length}`) }
    if (kind) { args.push(kind); where.push(`f.kind = $${args.length}`) }
    // "can it still be issued" is a question about faults only
    if (usability) { args.push(usability); where.push(`f.kind = 'fault' AND f.usability = $${args.length}`) }
    if (req.query.itemId) {
      if (!isUuid(String(req.query.itemId))) return bad(res, 'Invalid item id')
      args.push(req.query.itemId); where.push(`f.item_id = $${args.length}`)
    }
    // every word typed must match somewhere (item, SKU, text, piece, found with / last seen with, workaround, returned by), any order
    const wordSql = wordSearchClause(
      args,
      req.query.search,
      (ph) => `i.name ILIKE ${ph} OR i.sku ILIKE ${ph} OR f.description ILIKE ${ph} OR kc.name ILIKE ${ph}
        OR f.found_with ILIKE ${ph} OR f.workaround ILIKE ${ph} OR f.returned_by ILIKE ${ph}`
    )
    if (wordSql) where.push(wordSql)
    const W = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const lim = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
    const page = Math.max(1, Number(req.query.page) || 1)
    const base = `FROM item_faults f JOIN items i ON i.id = f.item_id LEFT JOIN kit_components kc ON kc.id = f.component_id ${W}`
    const total = Number((await query(`SELECT COUNT(*) ${base}`, args)).rows[0].count)
    const { rows } = await query(
      `${SELECT} ${W}
       ORDER BY (f.status = 'open') DESC, (f.kind = 'fault' AND f.usability = 'unusable') DESC, f.reported_at DESC, f.id
       LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, lim, (page - 1) * lim]
    )
    const c = (await query(
      `SELECT COUNT(*) FILTER (WHERE f.status = 'open') AS open,
              COUNT(*) FILTER (WHERE f.status = 'open' AND f.kind = 'fault') AS faults,
              COUNT(*) FILTER (WHERE f.status = 'open' AND f.kind = 'missing') AS missing,
              COUNT(*) FILTER (WHERE f.status = 'open' AND f.kind = 'unaccounted') AS unaccounted,
              COUNT(*) FILTER (WHERE f.status = 'open' AND f.kind = 'fault' AND f.usability = 'usable') AS usable,
              COUNT(*) FILTER (WHERE f.status = 'open' AND f.kind = 'fault' AND f.usability = 'unusable') AS unusable,
              COUNT(*) FILTER (WHERE f.status = 'resolved') AS resolved,
              COUNT(*) FILTER (WHERE f.status = 'resolved' AND f.kind = 'fault') AS resolved_faults,
              COUNT(*) FILTER (WHERE f.status = 'resolved' AND f.kind = 'missing') AS resolved_missing,
              COUNT(*) FILTER (WHERE f.status = 'resolved' AND f.kind = 'unaccounted') AS resolved_unaccounted
       FROM item_faults f JOIN items i ON i.id = f.item_id WHERE i.site_id = $1`,
      [req.siteId]
    )).rows[0]
    const n = (k) => Number(c[k])
    res.json({
      faults: rows.map(map), total, page, limit: lim,
      summary: {
        open: n('open'), usable: n('usable'), unusable: n('unusable'), resolved: n('resolved'),
        faults: n('faults'), missing: n('missing'), unaccounted: n('unaccounted'),
        resolvedFaults: n('resolved_faults'), resolvedMissing: n('resolved_missing'), resolvedUnaccounted: n('resolved_unaccounted'),
      },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load faults' })
  }
})

router.post('/', async (req, res) => {
  try {
    if (!isUuid(req.body?.itemId)) return bad(res, 'Choose an item')
    const kind = req.body.kind ?? 'fault'
    if (!isKind(kind)) return bad(res, 'Unknown kind')
    const item = await query('SELECT id FROM items WHERE id = $1 AND site_id = $2', [req.body.itemId, req.siteId])
    if (!item.rows.length) return res.status(404).json({ error: 'Item not found' })
    const { error, value: v } = await readBody(req.body, req.body.itemId, kind)
    if (error) return bad(res, error)
    const reduce = req.body.reduceStock === true
    if (reduce && !isLost(kind) && v.usability !== 'unusable') return bad(res, USABLE_STAYS)
    if (reduce) assertStockRole(req)
    const who = req.user?.name || 'Unknown'
    const id = await once(req, ['report', req.body.itemId, kind, v, reduce], () => withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO item_faults (item_id, component_id, kind, description, usability, workaround, quantity_affected, found_with, reported_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [req.body.itemId, v.componentId, kind, v.description, v.usability, v.workaround, v.qty, v.foundWith, who]
      )
      const f = rows[0]
      if (reduce) {
        const taken = await takeOut(client, f, v.qty, who)
        await client.query('UPDATE item_faults SET stock_held = $2 WHERE id = $1', [f.id, taken])
        await auditStock(client, req, true, f, taken)
      }
      return f.id
    }))
    const saved = await fetchOne(id)
    if (!saved) return res.status(409).json({ error: 'That record is no longer there. Please try saving it again.' })
    res.status(201).json(saved)
  } catch (e) {
    fail(res, e, 'Failed to save the record')
  }
})

router.put('/:id', async (req, res) => {
  try {
    const cur = await query('SELECT item_id, kind FROM item_faults WHERE id = $1', [req.params.id])
    if (!cur.rows.length) return res.status(404).json({ error: 'Fault not found' })
    // the kind is chosen when the record is reported and does not change afterwards
    const { error, value: v } = await readBody(req.body || {}, cur.rows[0].item_id, cur.rows[0].kind)
    if (error) return bad(res, error)
    const reduce = req.body?.reduceStock === true
    if (reduce) assertStockRole(req)
    await withTransaction(async (client) => {
      const { rows: [f] } = await client.query('SELECT * FROM item_faults WHERE id = $1 FOR UPDATE', [req.params.id])
      if (!f) throw new HttpError(404, 'Fault not found')
      // the record must keep matching what it took off the shelf
      const held = Number(f.stock_held || 0)
      if (held > 0) {
        if ((v.componentId || null) !== (f.component_id || null)) {
          throw new HttpError(409, 'Stock was taken off for this piece. To change the piece, close the record as “Recorded in error” with “add back” ticked, then report it again.')
        }
        if (!isLost(f.kind) && v.usability !== 'unusable') throw new HttpError(409, 'Stock was taken off for this fault, so it can’t be marked usable. Resolve it with “add back” ticked instead.')
        if (v.qty < held - SAME_QTY) throw new HttpError(409, `${tidyQty(held)} was taken off stock for this record, so the quantity can’t be lower than that`)
      }
      await client.query(
        `UPDATE item_faults SET component_id = $2, description = $3, usability = $4, workaround = $5,
                quantity_affected = $6, found_with = $7, updated_at = NOW() WHERE id = $1`,
        [req.params.id, v.componentId, v.description, v.usability, v.workaround, v.qty, v.foundWith]
      )
      // only once per record: the row is locked, so a second click finds the stock already taken off
      if (reduce && !(held > 0)) {
        if (f.status !== 'open') throw new HttpError(400, 'This record is already closed')
        if (!isLost(f.kind) && v.usability !== 'unusable') throw new HttpError(400, USABLE_STAYS)
        const now = { ...f, component_id: v.componentId, description: v.description }
        const taken = await takeOut(client, now, v.qty, req.user?.name || 'Unknown')
        await client.query('UPDATE item_faults SET stock_held = $2 WHERE id = $1', [f.id, taken])
        await auditStock(client, req, true, now, taken)
      }
    })
    res.json(await fetchOne(req.params.id))
  } catch (e) {
    fail(res, e, 'Failed to update the record')
  }
})

/**
 * Close an open record. Faults: repaired / replaced / written off / no fault.
 * Missing & unaccounted: found / replaced (both = RETURNED to the store), written off, or recorded in error,
 * optionally for only part of the quantity (the rest stays open as the same record).
 */
router.post('/:id/resolve', async (req, res) => {
  try {
    const resolution = req.body?.resolution
    const notes = clean(req.body?.notes)
    if (notes && notes.length > 1000) return bad(res, 'Notes must be 1000 characters or fewer')
    const returnedBy = clean(req.body?.returnedBy)
    if (returnedBy && returnedBy.length > 200) return bad(res, '"Returned by" must be 200 characters or fewer')

    const addBack = req.body?.addBack === true
    const reduce = req.body?.reduceStock === true
    if (addBack || reduce) assertStockRole(req)

    const out = await once(req, ['resolve', req.params.id, resolution, req.body?.quantity, addBack, reduce, notes, returnedBy], () => withTransaction(async (client) => {
      // lock the row so two people returning the same record at once cannot both succeed
      const cur = await client.query('SELECT * FROM item_faults WHERE id = $1 FOR UPDATE', [req.params.id])
      const f = cur.rows[0]
      if (!f) return { status: 404, error: 'Fault not found' }
      if (f.status !== 'open') return { status: 400, error: 'This record is already closed' }
      if (!resolutionAllowed(f.kind, resolution)) return { status: 400, error: 'Choose how it was resolved' }
      const plan = planReturn(f.kind, f.quantity_affected, req.body?.quantity)
      if (plan.error) return { status: 400, error: plan.error }
      const who = req.user?.name || 'Unknown'
      const keepReturnedBy = isLost(f.kind) ? returnedBy || null : null
      const held = Number(f.stock_held || 0)
      if (addBack && !canAddBack(f.kind, resolution, held)) {
        return { status: 400, error: held > 0 ? 'Written-off stock is not added back' : 'This record did not take anything off stock, so there is nothing to add back' }
      }
      if (reduce && (resolution !== 'written_off' || held > 0)) {
        return { status: 400, error: held > 0 ? 'Stock was already taken off for this record' : 'Stock is only taken off while closing for a write-off' }
      }
      // taken off against the record that ends up closed (the copy, when only part is written off)
      const writeOff = async (id) => {
        const taken = await takeOut(client, { ...f, id }, plan.returned, who)
        await client.query('UPDATE item_faults SET stock_held = $2 WHERE id = $1', [id, taken])
        await auditStock(client, req, true, { ...f, id }, taken)
      }
      const split = splitHeld({
        held, returned: plan.returned, partial: plan.partial, addBack,
        grid: held > 0 ? await stockGrid(client, f.item_id) : null,
      })
      if (split.added > 0) {
        await putBack(client, f, split.added, who)
        await auditStock(client, req, false, f, split.added)
      }

      if (!plan.partial) {
        await client.query(
          `UPDATE item_faults SET status = 'resolved', resolution = $2, resolution_notes = $3, returned_by = $4,
                  resolved_by = $5, stock_held = $6, stock_returned = $7, resolved_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [f.id, resolution, notes || null, keepReturnedBy, who, split.closedHeld, split.added]
        )
        if (reduce) await writeOff(f.id)
        return { id: f.id, remainingId: null }
      }
      // part of it came back: a closed copy records what was returned, the original keeps what is still outstanding
      const closed = await client.query(
        `INSERT INTO item_faults
           (item_id, component_id, kind, description, usability, workaround, quantity_affected, found_with, status,
            reported_by, reported_at, resolution, resolution_notes, returned_by, resolved_by, resolved_at, stock_held, stock_returned)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'resolved',$9,$10,$11,$12,$13,$14,NOW(),$15,$16) RETURNING id`,
        [f.item_id, f.component_id, f.kind, f.description, f.usability, f.workaround, plan.returned, f.found_with,
         f.reported_by, f.reported_at, resolution, notes || null, keepReturnedBy, who, split.closedHeld, split.added]
      )
      await client.query('UPDATE item_faults SET quantity_affected = $2, stock_held = $3, updated_at = NOW() WHERE id = $1',
        [f.id, plan.remaining, split.openHeld])
      if (reduce) await writeOff(closed.rows[0].id)
      return { id: closed.rows[0].id, remainingId: f.id }
    }))
    if (out.error) return res.status(out.status).json({ error: out.error })
    const saved = await fetchOne(out.id)
    if (!saved) return res.status(409).json({ error: 'That record is no longer there. Please reload the list and try again.' })
    res.json(out.remainingId ? { ...saved, remaining: await fetchOne(out.remainingId) } : saved)
  } catch (e) {
    fail(res, e, 'Failed to close the record')
  }
})

router.post('/:id/reopen', async (req, res) => {
  try {
    const reduceAgain = req.body?.reduceAgain === true
    if (reduceAgain) assertStockRole(req)
    const found = await withTransaction(async (client) => {
      const { rows: [f] } = await client.query('SELECT * FROM item_faults WHERE id = $1 FOR UPDATE', [req.params.id])
      if (!f || f.status !== 'resolved') return false
      let held = Number(f.stock_held || 0)
      const back = Number(f.stock_returned || 0)
      if (reduceAgain && back > 0) {
        const taken = await takeOut(client, f, back, req.user?.name || 'Unknown')
        held = roundQty(held + taken)
        await auditStock(client, req, true, f, taken)
      }
      // unticked: what was added back stays in stock, and the record no longer claims it
      await client.query(
        `UPDATE item_faults SET status = 'open', resolution = NULL, resolution_notes = NULL, returned_by = NULL,
                resolved_by = NULL, resolved_at = NULL, stock_held = $2, stock_returned = 0, updated_at = NOW()
         WHERE id = $1`,
        [f.id, held]
      )
      return true
    })
    if (!found) return res.status(404).json({ error: 'No resolved record with that id' })
    res.json(await fetchOne(req.params.id))
  } catch (e) {
    fail(res, e, 'Failed to reopen the record')
  }
})

router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const r = await withTransaction(async (client) => {
      const prev = await client.query(
        `SELECT f.id, f.description, f.status, f.usability, f.kind, f.stock_held, i.sku, i.name AS item_name
         FROM item_faults f JOIN items i ON i.id = f.item_id WHERE f.id = $1 FOR UPDATE OF f`,
        [req.params.id]
      )
      if (!prev.rows[0]) return prev
      // deleting an open record must not quietly leave stock reduced with nothing to explain it
      if (prev.rows[0].status === 'open' && Number(prev.rows[0].stock_held) > 0) {
        throw new HttpError(409, 'Stock was taken off for this record. Close it first (“Recorded in error” with “add back” ticked if nothing was missing), then delete it.')
      }
      await client.query('DELETE FROM item_faults WHERE id = $1', [req.params.id])
      const f = prev.rows[0]
      await recordAudit(client, req, {
        action: 'fault.deleted', entityType: 'fault', entityId: f.id, entityLabel: `${f.item_name} (${f.sku})`,
        summary: `Deleted ${f.status === 'open' ? 'an open' : 'a resolved'} ${KIND_WORD[f.kind] || 'fault'} record for "${f.item_name}" (${f.sku})`,
        details: { kind: f.kind, description: f.description, usability: f.usability, status: f.status },
      })
      return prev
    })
    if (!r.rows.length) return res.status(404).json({ error: 'Fault not found' })
    res.status(204).end()
  } catch (e) {
    fail(res, e, 'Failed to delete the record')
  }
})

export default router
