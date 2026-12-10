/**
 * Stock counts (physical count, e.g. month end). Rules and states are described in services/stockCounts.js.
 *
 *   GET    /api/stock-counts                       history for the current site
 *   POST   /api/stock-counts                       staff/admin: start one { name?, countDate, blind?, category?, notes? }
 *   GET    /api/stock-counts/item/:itemId          adjustments past counts made to one item
 *   GET    /api/stock-counts/:id                   the count with every line (system quantities hidden while a blind count is open)
 *   PUT    /api/stock-counts/:id/lines/:itemId     count / recount / set reason  { counted?, reason?, note? }
 *                                                   (open count: staff/admin · submitted count in review: manager/admin)
 *   POST   /api/stock-counts/:id/submit            staff/admin: { allowUncounted? }   finish counting; goes to review
 *   POST   /api/stock-counts/:id/reopen            manager/admin: send a submitted count back to counting
 *   POST   /api/stock-counts/:id/close             manager/admin: approve - post the adjustments and lock the record
 *   POST   /api/stock-counts/:id/cancel            manager/admin: abandon it; stock is not changed
 */
import { Router } from 'express'
import { pool, withTransaction } from '../db/pool.js'
import { authenticate, requireManager, requireStockOperator } from '../middleware/auth.js'
import { requireSite } from '../middleware/site.js'
import { uuidParam } from '../middleware/validate.js'
import { HttpError } from '../services/kits.js'
import * as sc from '../services/stockCounts.js'
import { recordAudit, diffFields } from '../services/audit.js'
import { isManagerOrAdmin } from '../services/accounts.js'

const router = Router()
router.use(authenticate, requireSite)
router.param('id', uuidParam)
router.param('itemId', uuidParam)

function fail(res, e, fallback) {
  if (e instanceof HttpError || (Number.isInteger(e.status) && e.status < 500)) {
    return res.status(e.status).json({ error: e.message, ...(e.extra || {}) })
  }
  console.error(e)
  res.status(500).json({ error: fallback })
}

router.get('/', async (req, res) => {
  try {
    res.json({ counts: await sc.listCounts(pool, req.siteId), reasons: sc.REASONS })
  } catch (e) {
    fail(res, e, 'Failed to load stock counts')
  }
})

router.post('/', requireStockOperator, async (req, res) => {
  try {
    const id = await withTransaction((c) =>
      sc.startCount(c, { siteId: req.siteId, ...(req.body || {}), user: req.user?.name })
    )
    res.status(201).json(await sc.getCount(pool, id, req.siteId))
  } catch (e) {
    fail(res, e, 'Failed to start the stock count')
  }
})

router.get('/item/:itemId', async (req, res) => {
  try {
    res.json({ adjustments: await sc.adjustmentsForItem(pool, req.params.itemId, req.siteId) })
  } catch (e) {
    fail(res, e, 'Failed to load stock count adjustments')
  }
})

router.get('/:id', async (req, res) => {
  try {
    res.json({ ...(await sc.getCount(pool, req.params.id, req.siteId)), reasons: sc.REASONS })
  } catch (e) {
    fail(res, e, 'Failed to load the stock count')
  }
})

/** The count's name and state, read inside the transaction (for the audit entry). */
async function countHeader(c, id, siteId, { required = true } = {}) {
  const { rows } = await c.query('SELECT name, status, count_date FROM stock_counts WHERE id = $1 AND site_id = $2', [id, siteId])
  if (!rows[0] && required) throw new HttpError(404, 'Stock count not found')
  return rows[0] || null
}

router.put('/:id/lines/:itemId', async (req, res) => {
  try {
    await withTransaction(async (c) => {
      // Counting itself is everyday work and is not audited. CHANGING a line while the count is in review is a
      // manager / admin decision that moves what gets approved, so that is.
      const head = await countHeader(c, req.params.id, req.siteId, { required: false })
      const reviewing = head?.status === 'submitted' && isManagerOrAdmin(req.user?.role)
      const read = () => c.query(
        'SELECT item_name, sku, counted_qty, reason, note FROM stock_count_lines WHERE count_id = $1 AND item_id = $2',
        [req.params.id, req.params.itemId]
      ).then((r) => r.rows[0])
      const before = reviewing ? await read() : null
      await sc.setLine(c, {
        id: req.params.id, siteId: req.siteId, itemId: req.params.itemId,
        body: req.body || {}, user: req.user?.name, role: req.user?.role,
      })
      if (!before) return
      const after = await read()
      // show the reason the way the screen does ("Lost / missing"), not as its code
      for (const l of [before, after]) if (l.reason) l.reason = sc.REASONS[l.reason]?.label || l.reason
      const changes = diffFields(before, after, ['counted_qty', 'reason', 'note'], {
        counted_qty: 'Counted quantity', reason: 'Reason', note: 'Note',
      })
      if (Object.keys(changes).length) {
        await recordAudit(c, req, {
          action: 'count.line_adjusted', entityType: 'count', entityId: req.params.id, entityLabel: head.name,
          summary: `Changed "${after.item_name}" (${after.sku || 'no SKU'}) while reviewing the stock count "${head.name}"`,
          changes, details: { item: after.item_name, sku: after.sku },
        })
      }
    })
    // only this line comes back (and a blind count never leaks the system quantity: see mapLine)
    res.json(await sc.getLine(pool, req.params.id, req.siteId, req.params.itemId))
  } catch (e) {
    fail(res, e, 'Failed to save the count')
  }
})

router.post('/:id/submit', requireStockOperator, async (req, res) => {
  try {
    await withTransaction((c) =>
      sc.submitCount(c, { id: req.params.id, siteId: req.siteId, user: req.user?.name, allowUncounted: req.body?.allowUncounted === true })
    )
    res.json(await sc.getCount(pool, req.params.id, req.siteId))
  } catch (e) {
    fail(res, e, 'Failed to submit the stock count')
  }
})

router.post('/:id/reopen', requireManager, async (req, res) => {
  try {
    await withTransaction(async (c) => {
      const head = await countHeader(c, req.params.id, req.siteId)
      await sc.reopenCount(c, { id: req.params.id, siteId: req.siteId })
      await recordAudit(c, req, {
        action: 'count.reopened', entityType: 'count', entityId: req.params.id, entityLabel: head.name,
        summary: `Sent the stock count "${head.name}" back to counting`,
        changes: { Status: { from: 'In review', to: 'Counting' } },
      })
    })
    res.json(await sc.getCount(pool, req.params.id, req.siteId))
  } catch (e) {
    fail(res, e, 'Failed to reopen the stock count')
  }
})

router.post('/:id/close', requireManager, async (req, res) => {
  try {
    const out = await withTransaction(async (c) => {
      const head = await countHeader(c, req.params.id, req.siteId)
      const result = await sc.closeCount(c, { id: req.params.id, siteId: req.siteId, user: req.user?.name })
      // what the approval did to stock, item by item (largest first; the list is capped when stored)
      const applied = await c.query(
        `SELECT item_name, sku, qty_before, qty_after, adjustment, reason FROM stock_count_lines
         WHERE count_id = $1 AND applied_at IS NOT NULL ORDER BY abs(adjustment) DESC, item_name LIMIT 25`,
        [req.params.id]
      )
      await recordAudit(c, req, {
        action: 'count.closed', entityType: 'count', entityId: req.params.id, entityLabel: head.name,
        summary: result.adjusted
          ? `Approved the stock count "${head.name}": stock adjusted on ${result.adjusted} item(s)`
          : `Approved the stock count "${head.name}": no differences, stock unchanged`,
        changes: { Status: { from: 'In review', to: 'Approved' } },
        details: {
          countDate: head.count_date, itemsAdjusted: result.adjusted,
          adjustments: applied.rows.map((l) => ({
            item: l.item_name, sku: l.sku, before: Number(l.qty_before), after: Number(l.qty_after),
            adjustment: Number(l.adjustment), reason: sc.REASONS[l.reason]?.label || l.reason,
          })),
        },
      })
      return result
    })
    res.json({ ...out, ...(await sc.getCount(pool, req.params.id, req.siteId)), reasons: sc.REASONS })
  } catch (e) {
    fail(res, e, 'Failed to close the stock count')
  }
})

router.post('/:id/cancel', requireManager, async (req, res) => {
  try {
    await withTransaction(async (c) => {
      const head = await countHeader(c, req.params.id, req.siteId)
      await sc.cancelCount(c, { id: req.params.id, siteId: req.siteId, user: req.user?.name })
      await recordAudit(c, req, {
        action: 'count.cancelled', entityType: 'count', entityId: req.params.id, entityLabel: head.name,
        summary: `Cancelled the stock count "${head.name}" (stock not changed)`,
        changes: { Status: { from: head.status === 'submitted' ? 'In review' : 'Counting', to: 'Cancelled' } },
      })
    })
    res.json(await sc.getCount(pool, req.params.id, req.siteId))
  } catch (e) {
    fail(res, e, 'Failed to cancel the stock count')
  }
})

export default router
