/**
 * The audit trail (administrators only; see services/audit.js for what is recorded and why).
 *
 *   GET /api/audit-log/meta     { categories, actions, entityTypes, actors } – what the filters offer
 *   GET /api/audit-log          ?from&to&tz&category&action&actor&entityType&entityId&outcome&search&page&limit
 *                               → { entries, total, page, limit }, newest first
 *
 * Read-only on purpose: there is no route to create, change or delete an entry. Entries are written by the
 * operations themselves, inside their own transaction. Downloads go through /api/exports/audit-log.
 */
import { Router } from 'express'
import { authenticate, requireAuditViewer } from '../middleware/auth.js'
import {
  ACTION_LIST, CATEGORY_LIST, ENTITY_TYPES, listAudit, listAuditActors, readAuditQuery,
} from '../services/audit.js'
import { query } from '../db/pool.js'

const router = Router()
router.use(authenticate, requireAuditViewer)

const badRequest = (message) => Object.assign(new Error(message), { status: 400 })

function fail(res, e, fallback) {
  if (e?.status === 400) return res.status(400).json({ error: e.message })
  console.error(e)
  return res.status(500).json({ error: fallback })
}

router.get('/meta', async (_req, res) => {
  try {
    res.json({
      categories: CATEGORY_LIST,
      actions: ACTION_LIST,
      entityTypes: ENTITY_TYPES,
      actors: await listAuditActors(),
    })
  } catch (e) {
    fail(res, e, 'Failed to load the audit log filters')
  }
})

router.get('/', async (req, res) => {
  try {
    const filter = readAuditQuery(req.query, badRequest)
    if (filter.tz !== 'UTC') {
      const known = await query('SELECT 1 FROM pg_timezone_names WHERE name = $1', [filter.tz])
      if (!known.rows.length) throw badRequest('Unknown time zone')
    }
    res.setHeader('Cache-Control', 'no-store')
    res.json(await listAudit(filter, { page: req.query.page, limit: req.query.limit }))
  } catch (e) {
    fail(res, e, 'Failed to load the audit log')
  }
})

export default router
