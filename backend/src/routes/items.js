import { Router } from 'express'
import { query, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin, requireManager, requireStockOperator } from '../middleware/auth.js'
import { requireSite, siteItemParam } from '../middleware/site.js'
import { uuidParam, isUuid, intParam, wordSearchClause } from '../middleware/validate.js'
import { syncComponents, repackKit, repackableSets, setTotalSets, ownedSetsFrom, HttpError } from '../services/kits.js'
import { syncItemUnits, tidyQty, QTY_EPSILON, roundQty, snapToGrid, stockGrid } from '../services/itemUnits.js'
import { ensureCategory } from '../services/categories.js'
import { HOLD_JOIN, HOLD_COLUMNS, describeHold, readReason } from '../services/issueHold.js'
import { recordAudit, diffFields, listFields } from '../services/audit.js'
import { changeItemBaseUnit, readRatio, DryRun, NeedsRatio } from '../services/baseUnitChange.js'
import { gate } from '../services/unitsEpoch.js'

const ITEM_TYPES = ['consumable', 'reusable', 'kit']

const router = Router()
router.use(authenticate, requireSite)
router.param('id', uuidParam)
// an item of another site answers 404, for every role (see middleware/site.js)
router.param('id', siteItemParam)

function mapComponent(kit, c) {
  const perKit = c.quantity_per_kit
  return {
    id: c.id,
    name: c.name,
    quantityPerKit: perKit,
    notes: c.notes,
    position: c.position,
    // pieces sitting outside a complete set
    loose: c.loose_quantity,
    // everything of this piece that is in store (inside complete sets + loose)
    available: Number(kit.quantity) * perKit + c.loose_quantity,
    // pieces currently out with recipients and not yet returned
    outstanding: Number(c.outstanding || 0),
  }
}

function mapItem(r, comps = []) {
  const components = comps.map((c) => mapComponent(r, c))
  // Kits: sets owned in total = complete sets on the shelf + sets opened + sets issued out
  // (a set with some pieces issued is neither "on the shelf" nor a whole set "out").
  const totalSets = r.item_type === 'kit'
    ? ownedSetsFrom(r.quantity, r.outstanding || 0,
        components.map((c) => ({ perKit: c.quantityPerKit, inStore: c.available, out: c.outstanding })))
    : null
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    description: r.description,
    category: r.category,
    quantity: tidyQty(r.quantity),
    // Currently out on issue and expected back (reusable / kit only)
    outstanding: tidyQty(r.outstanding || 0),
    // Available (in stock) + outstanding (issued, not yet returned).
    // Kits use the sets-owned figure, which also counts opened sets and pieces that are out.
    totalQuantity: totalSets != null ? totalSets : tidyQty(Number(r.quantity) + Number(r.outstanding || 0)),
    baseUnitId: r.base_unit_id,
    // True once the item has any ledger line; its base unit can no longer be changed then
    hasHistory: !!r.has_history,
    // Units this item can be received / issued / returned in (base unit always first)
    unitIds: [...new Set([r.base_unit_id, ...(r.unit_ids || [])].filter(Boolean))],
    // Base units per ONE of each allowed unit, for this item (base unit = 1)
    // Units that were set as "N per base unit" use the exact inverse (1/48), not a rounded decimal.
    unitFactors: {
      ...Object.fromEntries(Object.entries(r.unit_factors || {}).map(([k, v]) => [k, Number(v)])),
      ...Object.fromEntries(Object.entries(r.units_per_base || {}).map(([k, v]) => [k, 1 / Number(v)])),
      [r.base_unit_id]: 1,
    },
    // How many of a unit make ONE base unit, for units set up that way (e.g. Piece: 48 per pack)
    unitsPerBase: Object.fromEntries(Object.entries(r.units_per_base || {}).map(([k, v]) => [k, Number(v)])),
    reorderLevel: Number(r.reorder_level),
    location: r.location,
    itemType: r.item_type,
    piecesPerSet: r.pieces_per_set != null ? Number(r.pieces_per_set) : null,
    kitNotes: r.kit_notes,
    // Kit contents (empty for non-kits). `quantity` of a kit = complete sets in store.
    components,
    componentPieces: components.reduce((n, c) => n + c.quantityPerKit, 0),
    loosePieces: components.reduce((n, c) => n + c.loose, 0),
    // Individual pieces currently out with recipients (whole sets issued are included, since
    // every set line also logs its pieces). `outstanding` above counts whole sets only.
    piecesOut: components.reduce((n, c) => n + c.outstanding, 0),
    // Sets owned in total = complete sets on the shelf + opened + issued out (kits only).
    // This is the number the Edit Item form shows and asks for.
    totalSets,
    repackableSets: repackableSets(comps),
    // Issue hold: stock that must not be handed out (e.g. recovered parts waiting for a disposal request).
    // `issueHeld` is the effective answer (own setting, else the category's); `issueHold` says why and who.
    issueHeld: !!r.issue_held,
    issueHold: describeHold(r),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

/**
 * Items joined with the quantity currently issued out and not yet returned.
 * Computed per recipient (capped at 0) so it matches the return flow.
 * Consumables are used up rather than expected back, so they always show 0 outstanding
 * (they can still be returned – see services/returns.js).
 */
const ITEM_SELECT = `
  SELECT i.*,
         CASE WHEN i.item_type = 'consumable' THEN 0 ELSE COALESCE((
           SELECT SUM(GREATEST(0, bal)) FROM (
             SELECT SUM(CASE WHEN t.type = 'issue' THEN t.quantity ELSE 0 END)
                  - SUM(CASE WHEN t.type = 'return' THEN t.quantity ELSE 0 END) AS bal
             FROM transactions t
             WHERE t.item_id = i.id
               AND t.recipient IS NOT NULL AND t.recipient <> ''
               AND t.component_id IS NULL
             GROUP BY t.recipient, COALESCE(t.department, '')
           ) per_recipient
         ), 0) END AS outstanding,
         ${HOLD_COLUMNS},
         EXISTS (SELECT 1 FROM transactions h WHERE h.item_id = i.id) AS has_history,
         COALESCE((SELECT array_agg(iu.unit_id::text) FROM item_units iu WHERE iu.item_id = i.id), '{}') AS unit_ids,
         COALESCE((SELECT json_object_agg(iu.unit_id::text, COALESCE(iu.conversion_factor, u.conversion_factor))
                   FROM item_units iu JOIN units u ON u.id = iu.unit_id
                   WHERE iu.item_id = i.id), '{}'::json) AS unit_factors,
         COALESCE((SELECT json_object_agg(iu.unit_id::text, iu.units_per_base)
                   FROM item_units iu
                   WHERE iu.item_id = i.id AND iu.units_per_base IS NOT NULL), '{}'::json) AS units_per_base
  FROM items i ${HOLD_JOIN}
`

/** Active components (with what is out on issue) for a set of kit ids, grouped by kit. */
async function loadComponents(db, kitIds) {
  const byKit = new Map()
  if (!kitIds.length) return byKit
  const { rows } = await db(
    `SELECT c.*, COALESCE(o.outstanding, 0) AS outstanding
     FROM kit_components c
     LEFT JOIN (
       SELECT component_id, SUM(GREATEST(0, bal)) AS outstanding
       FROM (
         SELECT component_id,
                SUM(CASE WHEN type = 'issue' THEN quantity ELSE 0 END)
                  - SUM(CASE WHEN type = 'return' THEN quantity ELSE 0 END) AS bal
         FROM transactions
         WHERE component_id IN (SELECT id FROM kit_components WHERE kit_id = ANY($1))
           AND recipient IS NOT NULL AND recipient <> ''
         GROUP BY component_id, recipient, COALESCE(department, '')
       ) per_recipient
       GROUP BY component_id
     ) o ON o.component_id = c.id
     WHERE c.kit_id = ANY($1) AND c.is_active
     ORDER BY c.position, c.name`,
    [kitIds]
  )
  for (const c of rows) {
    if (!byKit.has(c.kit_id)) byKit.set(c.kit_id, [])
    byKit.get(c.kit_id).push(c)
  }
  return byKit
}

async function mapItems(rows) {
  const kitIds = rows.filter((r) => r.item_type === 'kit').map((r) => r.id)
  const comps = await loadComponents(query, kitIds)
  return rows.map((r) => mapItem(r, comps.get(r.id) || []))
}

async function fetchItem(id) {
  const { rows } = await query(`${ITEM_SELECT} WHERE i.id = $1`, [id])
  return rows[0] ? (await mapItems(rows))[0] : null
}

function sendError(res, e, fallback) {
  if (e instanceof HttpError) return res.status(e.status).json({ error: e.message })
  if (e.code === '23505') return res.status(409).json({ error: 'SKU or component name already exists' })
  // a value that does not fit its column is the caller's mistake, not a server fault
  if (e.code === '22001') return res.status(400).json({ error: 'One of the values is too long' })
  if (e.code === '22003') return res.status(400).json({ error: 'One of the numbers is too large' })
  console.error(e)
  return res.status(500).json({ error: fallback })
}

router.get('/', async (req, res) => {
  try {
    const { search, category, itemType, lowStock } = req.query
    const conditions = ['i.site_id = $1']
    const params = [req.siteId]
    let i = 2
    // Every word typed must match somewhere (name, SKU, category, location or a kit piece), in any
    // order. `%` and `_` typed by a person are matched literally.
    const wordSql = wordSearchClause(
      params,
      search,
      (ph) => `i.name ILIKE ${ph} OR i.sku ILIKE ${ph} OR i.category ILIKE ${ph} OR i.location ILIKE ${ph}
        OR EXISTS (SELECT 1 FROM kit_components kc WHERE kc.kit_id = i.id AND kc.is_active AND kc.name ILIKE ${ph})`
    )
    if (wordSql) {
      conditions.push(wordSql)
      i = params.length + 1
    }
    if (typeof category === 'string' && category) {
      conditions.push(`lower(btrim(i.category)) = lower($${i++})`)
      params.push(category)
    }
    if (typeof itemType === 'string' && itemType) {
      if (!ITEM_TYPES.includes(itemType)) return res.status(400).json({ error: 'Invalid item type' })
      conditions.push(`i.item_type = $${i++}`)
      params.push(itemType)
    }
    // "?lowStock=false" used to count as true (any non-empty text is truthy)
    if (['1', 'true', 'yes'].includes(String(lowStock ?? '').toLowerCase())) conditions.push('i.reorder_level > 0 AND i.quantity <= i.reorder_level')
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const lim = intParam(req.query.limit, { fallback: 50, min: 1, max: 1000 })
    const pageNum = intParam(req.query.page, { fallback: 1, min: 1, max: 1e6 })
    const offset = (pageNum - 1) * lim
    const [countRes, { rows }] = await Promise.all([
      query(`SELECT COUNT(*) FROM items i ${where}`, params),
      query(`${ITEM_SELECT} ${where} ORDER BY i.name ASC, i.id ASC LIMIT $${i} OFFSET $${i + 1}`, [...params, lim, offset]),
    ])
    res.json({
      items: await mapItems(rows),
      total: Number(countRes.rows[0].count),
      page: pageNum,
      limit: lim,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to fetch items' })
  }
})

/** Dashboard numbers, computed in SQL so the browser never needs the whole ledger. */
router.get('/stats', async (req, res) => {
  try {
    const [itemsRes, txnRes] = await Promise.all([
      query(`SELECT COUNT(*) AS total, COALESCE(SUM(quantity), 0) AS stock,
                    COUNT(*) FILTER (WHERE reorder_level > 0 AND quantity <= reorder_level) AS low
             FROM items WHERE site_id = $1`, [req.siteId]),
      query(`SELECT COUNT(*) FILTER (WHERE parent_txn_id IS NULL) AS total,
                    COUNT(*) FILTER (WHERE parent_txn_id IS NULL AND type = 'receive' AND COALESCE(source, '') <> 'restocked') AS receives,
                    COUNT(*) FILTER (WHERE parent_txn_id IS NULL AND type = 'issue' AND COALESCE(source, '') NOT IN ('faulty', 'missing', 'unaccounted')) AS issues
             FROM transactions
             WHERE item_id IN (SELECT id FROM items WHERE site_id = $1)`, [req.siteId]),
    ])
    const i = itemsRes.rows[0]
    const t = txnRes.rows[0]
    res.json({
      totalItems: Number(i.total),
      totalStock: Number(i.stock),
      lowStockCount: Number(i.low),
      transactionCount: Number(t.total),
      receiveCount: Number(t.receives),
      issueCount: Number(t.issues),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load stats' })
  }
})

/**
 * Next free SKU for a category, in the same style as the existing ones (CLN-001, STN-002 ...).
 * Re-uses the prefix already used by that category's items; otherwise the first three
 * letters of the category. Runs inside the create transaction under an advisory lock so
 * two simultaneous creates cannot be handed the same number.
 */
export async function generateSku(db, category, siteId) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('items_sku_generate'))")
  let prefix
  const { rows } = await db.query(
    `SELECT substring(sku from '^(.*)-[0-9]+$') AS p, COUNT(*) AS n
     FROM items WHERE site_id = $2 AND lower(btrim(category)) = lower($1) AND sku ~ '^.+-[0-9]+$'
     GROUP BY p ORDER BY n DESC LIMIT 1`,
    [category, siteId]
  )
  prefix = rows[0]?.p
  if (!prefix) {
    prefix = String(category).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3).padEnd(3, 'X') || 'ITM'
  }
  const like = `${prefix.replace(/[\\%_]/g, (m) => '\\' + m)}-%`
  const { rows: taken } = await db.query('SELECT sku FROM items WHERE site_id = $2 AND sku ILIKE $1', [like, siteId])
  let n = 1
  for (const { sku } of taken) {
    const m = /-(\d+)$/.exec(sku)
    if (m && sku.slice(0, sku.lastIndexOf('-')).toLowerCase() === prefix.toLowerCase()) {
      n = Math.max(n, Number(m[1]) + 1)
    }
  }
  // the number could still collide with a differently-formatted SKU; skip ahead until free
  for (;;) {
    const sku = `${prefix}-${String(n).padStart(3, '0')}`
    const { rowCount } = await db.query('SELECT 1 FROM items WHERE site_id = $2 AND lower(sku) = lower($1)', [sku, siteId])
    if (!rowCount) return sku
    n++
  }
}

/**
 * Kit piece history that has no ledger line: sets being OPENED and loose pieces being REPACKED
 * (kit_piece_events), plus the pieces that were removed from the kit but still have history.
 *   GET /items/:id/piece-events?piece=<component id>&limit=&offset=
 *     - with `piece` (active or removed piece of this kit): one row per event for that piece
 *     - without: one row per operation (all its pieces rolled into one line, `pieceCount` says how many)
 * Read only. The kit is already limited to the user's site (router.param above).
 */
router.get('/:id/piece-events', async (req, res) => {
  try {
    const { piece } = req.query
    if (piece && !isUuid(piece)) return res.status(400).json({ error: 'Invalid piece' })
    const lim = intParam(req.query.limit, { fallback: 10, min: 1, max: 100 })
    const off = intParam(req.query.offset, { fallback: 0, min: 0, max: 1e9 })
    const removed = await query(
      `SELECT c.id, c.name FROM kit_components c
       WHERE c.kit_id = $1 AND NOT c.is_active AND EXISTS (SELECT 1 FROM transactions t WHERE t.component_id = c.id)
       ORDER BY lower(c.name), c.id`,
      [req.params.id]
    )
    const removedPieces = removed.rows.map((c) => ({ id: c.id, name: c.name }))
    let events
    let total
    if (piece) {
      const [list, count] = await Promise.all([
        query(
          `SELECT e.id, e.kind, e.reason, e.sets, e.quantity, e.performed_by, e.created_at, e.component_id, c.name AS component_name
           FROM kit_piece_events e JOIN kit_components c ON c.id = e.component_id
           WHERE e.kit_id = $1 AND e.component_id = $2
           ORDER BY e.created_at DESC, e.id DESC LIMIT $3 OFFSET $4`,
          [req.params.id, piece, lim, off]
        ),
        query(
          `SELECT COUNT(*)::int AS n FROM kit_piece_events e JOIN kit_components c ON c.id = e.component_id
           WHERE e.kit_id = $1 AND e.component_id = $2`,
          [req.params.id, piece]
        ),
      ])
      events = list.rows.map((r) => ({
        id: r.id, kind: r.kind, reason: r.reason, sets: r.sets, quantity: r.quantity, pieceCount: 1,
        componentId: r.component_id, componentName: r.component_name,
        performedBy: r.performed_by, createdAt: r.created_at,
      }))
      total = count.rows[0].n
    } else {
      const [list, count] = await Promise.all([
        query(
          `SELECT batch_id AS id, MIN(kind) AS kind, MIN(reason) AS reason, MIN(sets) AS sets,
                  COUNT(*)::int AS piece_count, MIN(performed_by) AS performed_by, MIN(created_at) AS created_at
           FROM kit_piece_events e
           WHERE e.kit_id = $1 AND EXISTS (SELECT 1 FROM kit_components c WHERE c.id = e.component_id)
           GROUP BY batch_id ORDER BY MIN(created_at) DESC, batch_id DESC LIMIT $2 OFFSET $3`,
          [req.params.id, lim, off]
        ),
        query(
          `SELECT COUNT(DISTINCT e.batch_id)::int AS n FROM kit_piece_events e
           WHERE e.kit_id = $1 AND EXISTS (SELECT 1 FROM kit_components c WHERE c.id = e.component_id)`,
          [req.params.id]
        ),
      ])
      events = list.rows.map((r) => ({
        id: r.id, kind: r.kind, reason: r.reason, sets: r.sets, quantity: null, pieceCount: r.piece_count,
        componentId: null, componentName: null, performedBy: r.performed_by, createdAt: r.created_at,
      }))
      total = count.rows[0].n
    }
    res.json({ events, total, limit: lim, offset: off, removedPieces })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load the piece history' })
  }
})

router.get('/:id', async (req, res) => {
  try {
    const item = await fetchItem(req.params.id)
    if (!item) return res.status(404).json({ error: 'Item not found' })
    res.json(item)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to fetch item' })
  }
})

// items.quantity is NUMERIC(22,10); stay far inside it (the bulk screens use the same ceiling)
const MAX_QTY = 1e9

function validateItemBody(b, { skuOptional = false } = {}) {
  if (!skuOptional && !String(b.sku || '').trim()) return 'SKU is required'
  if (String(b.sku || '').length > 50) return 'SKU must be 50 characters or fewer'
  if (!String(b.name || '').trim()) return 'Name is required'
  if (String(b.name).trim().length > 200) return 'Name must be 200 characters or fewer'
  if (String(b.location || '').length > 100) return 'Location must be 100 characters or fewer'
  if (!String(b.category || '').trim()) return 'Category is required'
  if (String(b.category).trim().length > 100) return 'Category must be 100 characters or fewer'
  if (!isUuid(b.baseUnitId)) return 'A base unit is required'
  const q = Number(b.quantity ?? 0)
  if (!Number.isFinite(q) || q < 0) return 'Quantity must be 0 or more'
  if (q > MAX_QTY) return 'Quantity is too large'
  const r = Number(b.reorderLevel ?? 0)
  if (!Number.isFinite(r) || r < 0) return 'Reorder level must be 0 or more'
  if (r > MAX_QTY) return 'Reorder level is too large'
  if (b.itemType && !ITEM_TYPES.includes(b.itemType)) return 'Invalid item type'
  if (b.piecesPerSet !== undefined && b.piecesPerSet !== null && b.piecesPerSet !== '') {
    const n = Number(b.piecesPerSet)
    if (!Number.isInteger(n) || n < 1 || n > 100000) return 'Pieces per set must be a whole number of 1 or more'
  }
  return null
}

router.post('/', requireStockOperator, async (req, res) => {
  try {
    const invalid = validateItemBody(req.body, { skuOptional: true })
    if (invalid) return res.status(400).json({ error: invalid })
    const {
      sku: skuInput, name, description, category, quantity, baseUnitId,
      reorderLevel, location, itemType, piecesPerSet, kitNotes, components, unitIds, unitFactors, unitsPerBase,
    } = req.body
    const type = itemType || 'consumable'
    const id = await withTransaction(async (client) => {
      const cat = await ensureCategory(client, category)
      const sku = String(skuInput || '').trim() || (await generateSku(client, cat, req.siteId))
      const { rows } = await client.query(
        `INSERT INTO items (sku, name, description, category, quantity, base_unit_id, reorder_level, location, item_type, pieces_per_set, kit_notes, site_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [
          sku, name.trim(), description || '', cat, quantity || 0, baseUnitId,
          reorderLevel || 0, location || '', type,
          piecesPerSet || null, kitNotes || null, req.siteId,
        ]
      )
      await syncItemUnits(client, rows[0].id, baseUnitId, unitIds, unitFactors, unitsPerBase)
      if (type === 'kit' && Array.isArray(components)) {
        await syncComponents(client, rows[0].id, components)
      }
      return rows[0].id
    })
    res.status(201).json(await fetchItem(id))
  } catch (e) {
    if (e.code === '23505' && String(e.constraint || '').includes('sku')) {
      return res.status(409).json({ error: 'SKU already exists' })
    }
    sendError(res, e, 'Failed to create item')
  }
})

/**
 * What an item edit is compared on for the audit trail: the item's own columns plus what hangs off it (the units it is
 * counted in, a kit's pieces). Read inside the edit's transaction, once before and once after the changes.
 */
const AUDIT_ITEM_LABELS = {
  sku: 'SKU', name: 'Name', description: 'Description', category: 'Category', quantity: 'Quantity in store',
  baseUnit: 'Base unit', reorder_level: 'Reorder level', location: 'Location', item_type: 'Type',
  pieces_per_set: 'Pieces per set', kit_notes: 'Kit notes', units: 'Units offered', pieces: 'Kit pieces',
}
async function auditItemSnapshot(client, id) {
  const { rows } = await client.query(
    `SELECT i.sku, i.name, i.description, i.category, i.quantity, i.reorder_level, i.location, i.item_type,
            i.pieces_per_set, i.kit_notes, bu.name AS base_unit
     FROM items i LEFT JOIN units bu ON bu.id = i.base_unit_id WHERE i.id = $1`,
    [id]
  )
  if (!rows[0]) return null
  const units = await client.query(
    `SELECT u.abbreviation FROM item_units iu JOIN units u ON u.id = iu.unit_id WHERE iu.item_id = $1 ORDER BY u.abbreviation`,
    [id]
  )
  const pieces = await client.query(
    `SELECT name, quantity_per_kit FROM kit_components WHERE kit_id = $1 AND is_active ORDER BY position, name`,
    [id]
  )
  return {
    ...rows[0],
    quantity: Number(rows[0].quantity),
    baseUnit: rows[0].base_unit,
    units: units.rows.map((u) => u.abbreviation).join(', '),
    pieces: pieces.rows.map((c) => `${c.name} × ${c.quantity_per_kit}`).join(', '),
  }
}
const AUDIT_ITEM_FIELDS = Object.keys(AUDIT_ITEM_LABELS)

// Editing an item (name, SKU, units, stock figures, kit contents…) is an admin task. Staff keep the
// day-to-day actions: add item, issue, receive, return, repack.
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    const invalid = validateItemBody(req.body)
    if (invalid) return res.status(400).json({ error: invalid })
    const {
      sku, name, description, category, quantity, baseUnitId,
      reorderLevel, location, piecesPerSet, kitNotes, components, unitIds, unitFactors, unitsPerBase, totalSets,
      totalQuantity,
    } = req.body
    const found = await withTransaction(async (client) => {
      const cat = await ensureCategory(client, category)
      const cur = await client.query('SELECT base_unit_id, item_type FROM items WHERE id=$1 FOR UPDATE', [req.params.id])
      if (!cur.rows.length) return false
      const before = await auditItemSnapshot(client, req.params.id)
      // A request that leaves itemType out keeps the item's current type. It used to be treated as
      // "consumable", which silently turned a kit into a consumable and archived its component list.
      const itemType = req.body.itemType || cur.rows[0].item_type
      // Stock is stored in the base unit and every ledger line / conversion factor is relative
      // to it, so it can only be switched while the item has no history.
      if (cur.rows[0].base_unit_id && cur.rows[0].base_unit_id !== baseUnitId) {
        const used = await client.query('SELECT 1 FROM transactions WHERE item_id=$1 LIMIT 1', [req.params.id])
        if (used.rows.length) {
          throw new HttpError(409, "This item already has stock history, so its base unit can't be changed.")
        }
      }
      // Non-kit items: the Edit form works with the TOTAL owned (in store + out with people), the
      // same figure the Inventory list shows. The stock column holds only what is in store, so
      // it is derived here, inside the row lock, from what is out right now. This keeps the edit
      // correct even if items were issued / returned while the form was open.
      let storeQty = quantity === undefined || quantity === null || quantity === '' ? null : Number(quantity)
      if (itemType !== 'kit' && totalQuantity !== undefined && totalQuantity !== null && totalQuantity !== '') {
        const total = Number(totalQuantity)
        if (!Number.isFinite(total) || total < 0) throw new HttpError(400, 'Total quantity must be 0 or more')
        const out = await client.query(
          `SELECT COALESCE(SUM(GREATEST(0, bal)), 0) AS outstanding FROM (
             SELECT SUM(CASE WHEN type = 'issue' THEN quantity ELSE 0 END)
                  - SUM(CASE WHEN type = 'return' THEN quantity ELSE 0 END) AS bal
             FROM transactions
             WHERE item_id = $1 AND recipient IS NOT NULL AND recipient <> '' AND component_id IS NULL
             GROUP BY recipient, COALESCE(department, '')
           ) per_recipient`,
          [req.params.id]
        )
        // Consumables are used up, not expected back, so nothing is ever "out" for them (the same
        // rule ITEM_SELECT uses for display). Their total IS the in-store figure. Subtracting past
        // issues here made the saved quantity differ from the number typed in.
        const outstanding = itemType === 'consumable' ? 0 : tidyQty(out.rows[0].outstanding || 0)
        if (total + QTY_EPSILON < outstanding) {
          throw new HttpError(
            409,
            `${outstanding} of this item ${outstanding === 1 ? 'is' : 'are'} currently issued out, so the total can't be less than ${outstanding}. Return the stock first, or enter ${outstanding} or more.`
          )
        }
        storeQty = Math.max(0, roundQty(total - outstanding))
      }
      // keep the stock exactly on the item's smallest-unit grid (e.g. whole pieces of a pack-counted item)
      if (storeQty !== null && Number.isFinite(storeQty)) {
        storeQty = snapToGrid(storeQty, await stockGrid(client, req.params.id))
      }
      const { rows } = await client.query(
        `UPDATE items SET
           sku=$1, name=$2, description=$3, category=$4, quantity=COALESCE($5, quantity),
           base_unit_id=$6, reorder_level=$7, location=$8, item_type=$9,
           pieces_per_set=$10, kit_notes=$11, updated_at=NOW()
         WHERE id=$12 RETURNING id`,
        [
          sku.trim(), name.trim(), description || '', cat,
          storeQty, baseUnitId,
          reorderLevel ?? 0, location || '', itemType, piecesPerSet || null, kitNotes || null,
          req.params.id,
        ]
      )
      if (!rows.length) return false
      await syncItemUnits(client, rows[0].id, baseUnitId, unitIds, unitFactors, unitsPerBase)
      if (itemType === 'kit') {
        if (Array.isArray(components)) await syncComponents(client, rows[0].id, components)
        // New form: the person enters the TOTAL sets owned; the complete sets on the shelf follow.
        if (totalSets !== undefined && totalSets !== null && totalSets !== '') {
          await setTotalSets(client, rows[0].id, totalSets)
        }
      } else {
        // no longer a kit: drop/archive its components (refused while pieces are out)
        await syncComponents(client, rows[0].id, [])
      }
      const after = await auditItemSnapshot(client, req.params.id)
      const changes = diffFields(before, after, AUDIT_ITEM_FIELDS, AUDIT_ITEM_LABELS)
      // saving without changing anything leaves no entry (nothing happened)
      if (Object.keys(changes).length) {
        await recordAudit(client, req, {
          action: 'item.updated', entityType: 'item', entityId: req.params.id, entityLabel: `${after.sku} · ${after.name}`,
          summary: `Edited item "${after.name}" (${after.sku}): ${listFields(changes).toLowerCase()} changed`,
          changes,
        })
      }
      return true
    })
    if (!found) return res.status(404).json({ error: 'Item not found' })
    res.json(await fetchItem(req.params.id))
  } catch (e) {
    if (e.code === '23505' && String(e.constraint || '').includes('sku')) {
      return res.status(409).json({ error: 'SKU already exists' })
    }
    sendError(res, e, 'Failed to update item')
  }
})

/**
 * Change the unit an item is counted in although it already has stock history (admin).
 *  POST /api/items/:id/change-base-unit
 *    { fromUnitId, toUnitId, oldPerNew? | newPerOld?, dryRun? }
 *    fromUnitId  the unit the person saw it counted in (a stale screen is refused, never half-applied)
 *    oldPerNew   how many of the CURRENT unit make ONE of the new unit   (1 Pack = 48 Piece -> 48)
 *    newPerOld   ...or how many of the NEW unit make ONE of the current one (1 Pack = 48 Piece, new = Piece -> 48)
 *                (both left out when the item's own unit conversions already say how the two relate)
 *    dryRun      true = do everything, report it, and roll it back: the preview is produced by the very code that converts
 * Converts stock, reorder level, every ledger line, fault records and recovered-parts decisions in ONE transaction
 * (services/baseUnitChange.js). Answers { dryRun, summary, item? } or { error, needsRatio? }.
 */
router.post('/:id/change-base-unit', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {}
    if (!isUuid(b.fromUnitId) || !isUuid(b.toUnitId)) return res.status(400).json({ error: 'Choose the unit to count this item in' })
    const { oldPerNew, newPerOld } = readRatio(b)
    const dryRun = b.dryRun === true
    // a real conversion first waits for every change already running to finish and holds back new ones (services/unitsEpoch.js);
    // a preview changes nothing, so it does not.
    const exclusively = dryRun ? (fn) => fn() : (fn) => gate.runExclusively(fn)
    const summary = await exclusively(() => withTransaction(async (client) => {
      const s = await changeItemBaseUnit(client, {
        itemId: req.params.id, siteId: req.siteId, fromUnitId: b.fromUnitId, toUnitId: b.toUnitId, oldPerNew, newPerOld,
      })
      if (dryRun) throw new DryRun(s) // nothing is kept: the transaction is rolled back
      await recordAudit(client, req, {
        action: 'item.base_unit_changed', entityType: 'item', entityId: req.params.id, entityLabel: `${s.item.sku} · ${s.item.name}`,
        summary: `Changed what "${s.item.name}" (${s.item.sku}) is counted in from ${s.from.name} (${s.from.abbreviation}) to ${s.to.name} (${s.to.abbreviation}), ${s.sentence}; ` +
          `stock ${s.quantity.before} → ${s.quantity.after}, ${s.ledgerLines} ledger line(s) converted`,
        changes: {
          'Base unit': { from: `${s.from.name} (${s.from.abbreviation})`, to: `${s.to.name} (${s.to.abbreviation})` },
          'Quantity in store': { from: s.quantity.before, to: s.quantity.after },
          'Reorder level': { from: s.reorderLevel.before, to: s.reorderLevel.after },
        },
        details: { conversion: s.sentence, ledgerLinesConverted: s.ledgerLines, faultRecordsConverted: s.faultRecords, recoveredPartsDecisionsConverted: s.assessments },
      })
      return s
    }))
    res.json({ dryRun: false, summary, item: await fetchItem(req.params.id) })
  } catch (e) {
    if (e instanceof DryRun) return res.json({ dryRun: true, summary: e.summary })
    if (e instanceof NeedsRatio) return res.status(e.status).json({ error: e.message, needsRatio: true })
    sendError(res, e, 'Failed to change the unit')
  }
})

/**
 * Put one item on hold, release it, or make it follow its category again (manager or admin).
 *  PUT /api/items/:id/issue-hold  { mode: 'hold' | 'release' | 'inherit', reason? }
 * Only the hold fields change: stock, ledger and updated_at are left alone. Returns the refreshed item.
 */
router.put('/:id/issue-hold', requireManager, async (req, res) => {
  try {
    const mode = req.body?.mode
    if (!['hold', 'release', 'inherit'].includes(mode)) {
      return res.status(400).json({ error: "mode must be 'hold', 'release' or 'inherit'" })
    }
    const reason = mode === 'inherit' ? null : readReason(req.body?.reason)
    const rowCount = await withTransaction(async (client) => {
      const prev = await client.query(
        'SELECT sku, name, issue_hold, issue_hold_reason FROM items WHERE id = $1 AND site_id = $2 FOR UPDATE',
        [req.params.id, req.siteId]
      )
      if (!prev.rows[0]) return 0
      const r = await client.query(
        `UPDATE items SET issue_hold = $2, issue_hold_reason = $3, issue_hold_by = $4, issue_hold_at = NOW()
         WHERE id = $1 AND site_id = $5`,
        [req.params.id, mode === 'hold' ? true : mode === 'release' ? false : null, reason, mode === 'inherit' ? null : req.user?.name || 'Unknown', req.siteId]
      )
      const word = (v) => (v === true ? 'On hold' : v === false ? 'Released' : 'Follows its category')
      const next = mode === 'hold' ? true : mode === 'release' ? false : null
      const it = prev.rows[0]
      await recordAudit(client, req, {
        action: 'item.hold_changed', entityType: 'item', entityId: req.params.id, entityLabel: `${it.sku} · ${it.name}`,
        summary: mode === 'hold' ? `Put "${it.name}" (${it.sku}) on issue hold`
          : mode === 'release' ? `Released the issue hold on "${it.name}" (${it.sku})`
          : `Made "${it.name}" (${it.sku}) follow its category's issue hold again`,
        changes: { 'Issue hold': { from: word(it.issue_hold), to: word(next) }, ...(reason ? { Reason: { from: it.issue_hold_reason || null, to: reason } } : {}) },
      })
      return r.rowCount
    })
    if (!rowCount) return res.status(404).json({ error: 'Item not found' })
    res.json(await fetchItem(req.params.id))
  } catch (e) {
    sendError(res, e, 'Failed to update the issue hold')
  }
})

/** Turn loose pieces back into complete sets. Body: { sets? } (default: as many as possible). */
router.post('/:id/repack', requireStockOperator, async (req, res) => {
  try {
    const n = await withTransaction((client) => repackKit(client, req.params.id, req.body?.sets, req.user?.name))
    const item = await fetchItem(req.params.id)
    res.json({ repacked: n, item })
  } catch (e) {
    sendError(res, e, 'Failed to repack kit')
  }
})

router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const result = await withTransaction(async (client) => {
      const cur = await client.query(
        'SELECT item_type, sku, name, category, quantity FROM items WHERE id = $1 FOR UPDATE',
        [req.params.id]
      )
      if (!cur.rows.length) return { status: 404, error: 'Item not found' }
      // Deleting an item also deletes its whole ledger. If some of it is still out with people,
      // that would erase the only record of who has it, so it has to come back first.
      // (Consumables are used up, not expected back, so they are never "out".)
      if (cur.rows[0].item_type !== 'consumable') {
        const out = await client.query(
          `SELECT COALESCE(SUM(GREATEST(0, bal)), 0) AS out FROM (
             SELECT SUM(CASE WHEN type = 'issue' THEN quantity ELSE 0 END)
                  - SUM(CASE WHEN type = 'return' THEN quantity ELSE 0 END) AS bal
             FROM transactions
             WHERE item_id = $1 AND recipient IS NOT NULL AND recipient <> ''
             GROUP BY component_id, recipient, COALESCE(department, '')
           ) x`,
          [req.params.id]
        )
        if (Number(out.rows[0].out) > QTY_EPSILON) {
          return {
            status: 409,
            error: 'This item is still issued out to people. Return it first – deleting it would erase the record of who has it.',
          }
        }
      }
      // deleting an item takes its whole ledger with it, so say how much history went
      const history = await client.query('SELECT COUNT(*)::int AS n FROM transactions WHERE item_id = $1', [req.params.id])
      await client.query('DELETE FROM kit_piece_events WHERE kit_id = $1', [req.params.id]) // no foreign key (see db/schema.js)
      await client.query('DELETE FROM items WHERE id = $1', [req.params.id])
      const it = cur.rows[0]
      await recordAudit(client, req, {
        action: 'item.deleted', entityType: 'item', entityId: req.params.id, entityLabel: `${it.sku} · ${it.name}`,
        summary: `Deleted item "${it.name}" (${it.sku}) and its ${history.rows[0].n} ledger line(s)`,
        details: { sku: it.sku, name: it.name, category: it.category, type: it.item_type, quantityInStore: Number(it.quantity), ledgerLinesDeleted: history.rows[0].n },
      })
      return { status: 204 }
    })
    if (result.error) return res.status(result.status).json({ error: result.error })
    res.status(204).end()
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to delete item' })
  }
})

export default router
