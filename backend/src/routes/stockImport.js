import { Router } from 'express'
import { withTransaction } from '../db/pool.js'
import { authenticate, requireStockOperator } from '../middleware/auth.js'
import { requireSite } from '../middleware/site.js'
import { HttpError } from '../services/kits.js'
import { runOnce } from '../services/idempotency.js'
import { importStock, MAX_IMPORT_ROWS, IMPORT_MODES } from '../services/stockImport.js'
import { generateSku } from './items.js'

/**
 * Bulk stock import from a spreadsheet / CSV (the browser reads the file and sends its rows as JSON).
 *
 *  POST /api/stock-import
 *    { rows: [{ row, sku, name, category, unit, quantity, reorderLevel, location, description, type }],
 *      mode: 'skip' | 'receive',   // what to do with a SKU that already exists (default 'skip'; never overwrites)
 *      dryRun: true,               // preview only: nothing is saved, same checks and same answer as a real run
 *      requestId, fileName }
 *
 *  dryRun  -> 200 { dryRun, mode, summary, rows, newCategories, canImport }
 *  real    -> 201 { ...same..., replayed }, or 422 { error, rowErrors: [{ row, message }], summary, rows } with NOTHING saved
 *
 * Same access rule as adding an item / receiving stock: staff or admin, inside the site the request works in.
 */
const router = Router()
router.use(authenticate, requireSite)

router.post('/', requireStockOperator, async (req, res) => {
  try {
    const b = req.body || {}
    if (!Array.isArray(b.rows) || b.rows.length === 0) throw new HttpError(400, 'The file has no rows to import')
    if (b.rows.length > MAX_IMPORT_ROWS) {
      throw new HttpError(400, `Too many rows in one file (max ${MAX_IMPORT_ROWS}) – split it into smaller files`)
    }
    if (b.rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) throw new HttpError(400, 'Every row must be an object')
    const mode = b.mode === undefined ? 'skip' : b.mode
    if (!IMPORT_MODES.includes(mode)) throw new HttpError(400, 'Invalid import mode')
    const dryRun = b.dryRun === true
    const fileName = typeof b.fileName === 'string' ? b.fileName.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120) : ''
    const performedBy = req.user?.name || 'Unknown'

    const run = () =>
      withTransaction((client) =>
        importStock(client, { siteId: req.siteId, rows: b.rows, mode, dryRun, fileName, req, performedBy, generateSku })
      )

    if (dryRun) return res.json(await run())

    const { result, replayed } = await runOnce(
      req.user?.id || req.user?.username || 'user',
      b.requestId,
      JSON.stringify([req.siteId, mode, b.rows]),
      run
    )
    res.status(replayed ? 200 : 201).json({ ...result, replayed })
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'A SKU in the file was added by someone else while importing. Nothing was saved – please try again.' })
    if (e.code === '22001') return res.status(400).json({ error: 'One of the values is too long' })
    if (e.code === '22003') return res.status(400).json({ error: 'One of the numbers is too large' })
    const known = e instanceof HttpError || e.status
    if (!known) console.error(e)
    res.status(e.status || 500).json({ error: known ? e.message : 'Failed to import stock', ...(e.extra || {}) })
  }
})

export default router
