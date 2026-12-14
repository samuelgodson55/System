import { Router } from 'express'
import { pool, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin, requireManager, requireStockOperator } from '../middleware/auth.js'
import { uuidParam } from '../middleware/validate.js'
import { HttpError } from '../services/kits.js'
import { recordAudit } from '../services/audit.js'
import { findDuplicateCategories } from '../services/duplicateNames.js'
import {
  syncCategoriesFromItems, listCategories, createCategory, renameCategory, deleteCategory, setCategoryHold, setCategoryTracking, mergeCategories,
} from '../services/categories.js'

const router = Router()
router.use(authenticate)
router.param('id', uuidParam)

function fail(res, e, fallback) {
  if (e instanceof HttpError) return res.status(e.status).json({ error: e.message, ...(e.extra || {}) })
  console.error(e)
  return res.status(500).json({ error: fallback })
}

/** GET /api/categories → [{ id, name, itemCount }] */
router.get('/', async (_req, res) => {
  try {
    await syncCategoriesFromItems()
    res.json(await listCategories(pool))
  } catch (e) {
    fail(res, e, 'Failed to load categories')
  }
})

/** GET /api/categories/duplicates → [{ reason, ids }]  (admin) */
router.get('/duplicates', requireAdmin, async (_req, res) => {
  try {
    await syncCategoriesFromItems()
    const { rows } = await pool.query('SELECT id, name FROM categories')
    res.json(findDuplicateCategories(rows))
  } catch (e) {
    fail(res, e, 'Failed to look for duplicate categories')
  }
})

/** POST /api/categories/merge { intoId, fromIds[] }  (admin) – every item moves to the kept category. */
router.post('/merge', requireAdmin, async (req, res) => {
  try {
    res.json(await withTransaction(async (c) => {
      const out = await mergeCategories(c, req.body || {})
      await recordAudit(c, req, {
        action: 'category.renamed', entityType: 'category', entityId: out.id, entityLabel: out.name,
        summary: `Merged ${out.mergedNames.map((n) => `"${n}"`).join(', ')} into the category "${out.name}" (${out.itemsUpdated} item(s) moved)`,
        details: { merged: true, mergedCategories: out.mergedNames, itemsUpdated: out.itemsUpdated },
      })
      return out
    }))
  } catch (e) {
    fail(res, e, 'Failed to merge categories')
  }
})

/** POST /api/categories { name } – add a category without an item. Re-posting an existing name is harmless. */
router.post('/', requireStockOperator, async (req, res) => {
  try {
    const { created, category } = await withTransaction((c) => createCategory(c, req.body?.name))
    res.status(created ? 201 : 200).json({ ...category, itemCount: 0, created })
  } catch (e) {
    fail(res, e, 'Failed to create category')
  }
})

/** PUT /api/categories/:id { name, merge? } (admin only) – rename (items follow); merge=true to fold into an existing one. */
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    const out = await withTransaction(async (c) => {
      const prev = await c.query('SELECT name FROM categories WHERE id = $1', [req.params.id])
      const result = await renameCategory(c, req.params.id, req.body?.name, { merge: req.body?.merge === true })
      const old = prev.rows[0]?.name
      if (old && (result.merged || old !== result.name || result.itemsUpdated)) {
        await recordAudit(c, req, {
          action: 'category.renamed', entityType: 'category', entityId: result.id, entityLabel: result.name,
          summary: result.merged
            ? `Merged the category "${old}" into "${result.name}" (${result.itemsUpdated} item(s) moved)`
            : `Renamed the category "${old}" to "${result.name}" (${result.itemsUpdated} item(s) follow)`,
          changes: { Name: { from: old, to: result.name } },
          details: { merged: !!result.merged, itemsUpdated: result.itemsUpdated },
        })
      }
      return result
    })
    res.json(out)
  } catch (e) {
    fail(res, e, 'Failed to rename category')
  }
})

/**
 * PUT /api/categories/:id/issue-hold { held: boolean, reason? } (manager or admin)
 * Hold (or release) issuing for EVERY item in the category, including items added to it later.
 */
router.put('/:id/issue-hold', requireManager, async (req, res) => {
  try {
    if (typeof req.body?.held !== 'boolean') return res.status(400).json({ error: 'held must be true or false' })
    const out = await withTransaction(async (c) => {
      const prev = await c.query('SELECT issue_hold, issue_hold_reason FROM categories WHERE id = $1', [req.params.id])
      const result = await setCategoryHold(c, req.params.id, req.body.held, req.body.reason, req.user?.name)
      await recordAudit(c, req, {
        action: 'category.hold_changed', entityType: 'category', entityId: result.id, entityLabel: result.name,
        summary: result.issueHold
          ? `Put the whole category "${result.name}" on issue hold`
          : `Released the issue hold on the category "${result.name}"`,
        changes: {
          'Issue hold': { from: prev.rows[0]?.issue_hold ? 'On hold' : 'Released', to: result.issueHold ? 'On hold' : 'Released' },
          ...(result.issueHoldReason ? { Reason: { from: prev.rows[0]?.issue_hold_reason || null, to: result.issueHoldReason } } : {}),
        },
      })
      return result
    })
    res.json(out)
  } catch (e) {
    fail(res, e, 'Failed to update the issue hold')
  }
})

/**
 * PUT /api/categories/:id/tracking { tracked: boolean } (admin only)
 * Mark the category as recovered parts: its items then appear in the Recovered Parts register (pending by department
 * and age) and can be recorded as disposed of / exchanged. Does not change stock or holds.
 */
router.put('/:id/tracking', requireAdmin, async (req, res) => {
  try {
    if (typeof req.body?.tracked !== 'boolean') return res.status(400).json({ error: 'tracked must be true or false' })
    const out = await withTransaction(async (c) => {
      const result = await setCategoryTracking(c, req.params.id, req.body.tracked)
      await recordAudit(c, req, {
        action: 'category.tracking_changed', entityType: 'category', entityId: result.id, entityLabel: result.name,
        summary: result.trackReturns
          ? `Switched on the recovered-parts register for the category "${result.name}"`
          : `Switched off the recovered-parts register for the category "${result.name}"`,
        changes: { 'Recovered-parts register': { from: result.trackReturns ? 'Off' : 'On', to: result.trackReturns ? 'On' : 'Off' } },
      })
      return result
    })
    res.json(out)
  } catch (e) {
    fail(res, e, 'Failed to update the category')
  }
})

/** DELETE /api/categories/:id (admin only) – only when no item uses it. */
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    await withTransaction(async (c) => {
      const prev = await c.query('SELECT name FROM categories WHERE id = $1', [req.params.id])
      await deleteCategory(c, req.params.id)
      await recordAudit(c, req, {
        action: 'category.deleted', entityType: 'category', entityId: req.params.id, entityLabel: prev.rows[0]?.name,
        summary: `Deleted the category "${prev.rows[0]?.name}"`,
      })
    })
    res.status(204).end()
  } catch (e) {
    fail(res, e, 'Failed to delete category')
  }
})

export default router
