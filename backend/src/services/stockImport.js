/**
 * Bulk stock import (spreadsheet / CSV) – ADD-ONLY.
 *
 * One request carries every row of the file. The server checks ALL of them first and either saves the whole file or
 * saves nothing (the same all-or-nothing rule as the bulk issue / bulk receive screens), answering with every problem
 * and its spreadsheet row number so they can be fixed in one go.
 *
 * What a row does:
 *  - SKU not in this site yet (or no SKU given)  -> a NEW item is created with the quantity as its stock, exactly like
 *    Inventory -> Add item does (no ledger line is written for the opening stock; the import itself is audited).
 *  - SKU already exists, mode 'skip' (default)    -> left completely alone, reported as "skipped".
 *  - SKU already exists, mode 'receive'           -> the quantity is RECEIVED onto the existing item through the same
 *    engine as Receive Stock -> Bulk receive (a normal ledger line, source "vendor"). Existing items are never
 *    overwritten or edited by an import: no name, category, unit, reorder level or stock figure is replaced.
 *
 * Safe next to the rest of the app:
 *  - no schema change; only INSERTs new items (+ their base-unit row in item_units) and, in 'receive' mode, ledger
 *    lines written by the existing bulk-receive code;
 *  - everything is scoped to the request's site and runs in ONE transaction;
 *  - lock order is the usual one: categories (advisory lock) first, item rows afterwards;
 *  - the preview ("dry run") runs the very same code and rolls the transaction back, so what it promises is what
 *    the real run does.
 *
 * Every function that takes `client` expects to run inside withTransaction().
 */
import { HttpError } from './kits.js'
import { BulkValidationError, bulkReceive, MAX_BULK_LINES } from './bulk.js'
import { ensureCategory, normCategory } from './categories.js'
import { recordAudit } from './audit.js'

export const MAX_IMPORT_ROWS = 1000
export const IMPORT_MODES = ['skip', 'receive']
/** Types an import may create. Kits need their list of pieces, so they are added on the Inventory page. */
export const IMPORT_ITEM_TYPES = ['consumable', 'reusable']

// items.quantity is NUMERIC(22,10); stay far inside it (same ceiling as the item form and the bulk screens)
const MAX_QTY = 1e9
const LIMITS = { sku: 50, name: 200, category: 100, location: 100, description: 1000 }

const round4 = (n) => Math.round(n * 10000) / 10000

/** Thrown when the file has problems; carries the per-row report (the HTTP layer answers 422). */
export class ImportValidationError extends HttpError {
  constructor(report) {
    const n = report.summary.errors
    super(422, n === 1 ? 'One row needs attention – nothing was saved' : `${n} rows need attention – nothing was saved`)
    this.extra = { rowErrors: report.rows.filter((r) => r.status === 'error').map((r) => ({ row: r.row, message: r.message })), ...report }
  }
}

// ---- reading cells ------------------------------------------------------------------------------------------------------

const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')

/** Free text from a cell: trimmed, inner runs of whitespace collapsed only for single-line fields. */
function text(v, { multiline = false } = {}) {
  if (v === undefined || v === null) return ''
  let s = String(v)
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  s = multiline ? s.replace(/\r\n?/g, '\n').trim() : s.replace(/\s+/g, ' ').trim()
  return s
}

/**
 * A quantity-like number from a cell. Accepts 12, "12", "12.5", "1,200" and "1,200.5" (thousands separators);
 * anything else ("12 boxes", "1e3", "1,5") is refused rather than guessed. Returns { value } or { error }.
 */
export function readNumber(v, label) {
  if (isBlank(v)) return { value: null }
  let n
  if (typeof v === 'number') n = v
  else {
    let s = String(v).replace(/[\s ]/g, '')
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '')
    if (/^-\d+(\.\d+)?$|^-\.\d+$/.test(s)) return { error: `${label} cannot be negative` }
    if (!/^(\d+(\.\d+)?|\.\d+)$/.test(s)) return { error: `${label} must be a number (digits only, e.g. 12 or 12.5)` }
    n = Number(s)
  }
  if (!Number.isFinite(n)) return { error: `${label} must be a number` }
  if (n < 0) return { error: `${label} cannot be negative` }
  if (n > MAX_QTY) return { error: `${label} is too large` }
  return { value: round4(n) }
}

// ---- planning (read-only) -----------------------------------------------------------------------------------------------

const key = (s) => String(s).toLowerCase()

/**
 * Turn the raw rows into a plan WITHOUT writing anything.
 *   rows   [{ row, sku, name, category, unit, quantity, reorderLevel, location, description, type }]
 *   ctx    { units: [{id,name,abbreviation,is_base}], existingBySku: Map(lowerSku -> [items]),
 *            existingNames: Map(lowerName -> sku), mode }
 * Pure (no database): this is what the unit tests exercise.
 */
export function planRows(rows, ctx) {
  const { units, existingBySku, existingNames, mode } = ctx
  const unitByText = new Map()
  for (const u of units) {
    // a name wins over somebody else's abbreviation
    unitByText.set(key(u.abbreviation.trim()), unitByText.get(key(u.abbreviation.trim())) || u)
  }
  for (const u of units) unitByText.set(key(u.name.trim()), u)
  const baseUnit = units.find((u) => u.is_base) || null
  const unitList = units.map((u) => u.name).join(', ')

  const seenSku = new Map() // lower sku -> row number
  const seenBlankName = new Map() // lower name -> row number (rows without a SKU)

  return rows.map((raw, index) => {
    const row = Number.isInteger(raw?.row) && raw.row > 0 ? raw.row : index + 2 // row 1 is the header line
    const out = {
      row, status: 'create', sku: text(raw?.sku), name: text(raw?.name), category: normCategory(raw?.category),
      unit: text(raw?.unit), quantity: 0, reorderLevel: 0, location: '', description: '', type: 'consumable',
      message: '', warnings: [], itemId: null, unitId: null, baseUnitId: null,
    }
    const problems = []
    const fail = (m) => problems.push(m)

    if (out.sku.length > LIMITS.sku) fail(`SKU must be ${LIMITS.sku} characters or fewer`)

    // ---- existing item (same SKU, any capitalisation) --------------------------------------------------------------
    let existing = null
    if (out.sku) {
      const hits = existingBySku.get(key(out.sku)) || []
      existing = hits.find((h) => h.sku === out.sku) || (hits.length === 1 ? hits[0] : null)
      if (hits.length > 1 && !existing) fail('Several items already use this SKU with different capitalisation – make it match one exactly')
      const earlier = seenSku.get(key(out.sku))
      if (earlier) fail(`Same SKU as row ${earlier} – each SKU may appear only once in the file`)
      else seenSku.set(key(out.sku), row)
    }

    if (existing) {
      out.sku = existing.sku
      out.name = existing.name
      out.itemId = existing.id
      out.baseUnitId = existing.base_unit_id
      if (mode !== 'receive') {
        out.status = 'skip'
        out.message = 'Already in your inventory – left unchanged'
      } else if (existing.item_type === 'kit') {
        fail('This is a kit – receive kits on the Receive Stock page')
      } else {
        const q = readNumber(raw?.quantity, 'Quantity')
        if (q.error) fail(q.error)
        else if (!q.value) {
          out.status = 'skip'
          out.message = 'Already in your inventory – no quantity to add'
        } else {
          out.quantity = q.value
          out.status = 'receive'
          out.message = `Add ${q.value} to the existing stock`
        }
        const unitText = text(raw?.unit)
        if (!isBlank(unitText) && out.status === 'receive') {
          const u = unitByText.get(key(unitText))
          if (!u) fail(`Unknown unit "${unitText}". Available units: ${unitList}`)
          else if (u.id !== existing.base_unit_id) out.unitId = u.id // the server checks the item allows it
          out.unit = u ? u.name : unitText
        } else out.unit = existing.unit_name || ''
      }
    } else {
      // ---- new item ---------------------------------------------------------------------------------------------------
      if (!out.name) fail('Name is required')
      else if (out.name.length > LIMITS.name) fail(`Name must be ${LIMITS.name} characters or fewer`)
      if (!out.category) fail('Category is required')
      else if (out.category.length > LIMITS.category) fail(`Category must be ${LIMITS.category} characters or fewer`)

      const unitText = text(raw?.unit)
      if (isBlank(unitText)) {
        if (!baseUnit) fail('Unit is required')
        else {
          out.baseUnitId = baseUnit.id
          out.unit = baseUnit.name
        }
      } else {
        const u = unitByText.get(key(unitText))
        if (!u) fail(`Unknown unit "${unitText}". Available units: ${unitList}`)
        else {
          out.baseUnitId = u.id
          out.unit = u.name
        }
      }

      const typeText = text(raw?.type).toLowerCase()
      if (typeText) {
        if (typeText === 'kit') fail('Kits cannot be imported (they need their list of pieces) – add them on the Inventory page')
        else if (!IMPORT_ITEM_TYPES.includes(typeText)) fail(`Type must be ${IMPORT_ITEM_TYPES.join(' or ')}`)
        else out.type = typeText
      }

      const q = readNumber(raw?.quantity, 'Quantity')
      if (q.error) fail(q.error)
      else out.quantity = q.value ?? 0
      const r = readNumber(raw?.reorderLevel, 'Reorder level')
      if (r.error) fail(r.error)
      else out.reorderLevel = r.value ?? 0

      out.location = text(raw?.location)
      if (out.location.length > LIMITS.location) fail(`Location must be ${LIMITS.location} characters or fewer`)
      out.description = text(raw?.description, { multiline: true })
      if (out.description.length > LIMITS.description) fail(`Description must be ${LIMITS.description} characters or fewer`)

      if (!out.sku && out.name) {
        // Without a SKU the only way to tell "new" from "already there" is the name. A name that is already in use would
        // create a duplicate on every re-upload, so it must carry its SKU (then it is recognised as existing).
        const dupe = existingNames.get(key(out.name))
        if (dupe) fail(`An item named "${out.name}" already exists (SKU ${dupe}). Put its SKU in the file to add stock to it, or use a different name`)
        const earlier = seenBlankName.get(key(out.name))
        if (earlier) fail(`Same name as row ${earlier} and no SKU – give each item its own SKU`)
        else seenBlankName.set(key(out.name), row)
      } else if (out.sku && out.name) {
        const dupe = existingNames.get(key(out.name))
        if (dupe) out.warnings.push(`An item with this name already exists (SKU ${dupe})`)
      }
      out.message = out.sku ? 'New item' : 'New item – SKU will be generated'
    }

    if (problems.length) {
      out.status = 'error'
      out.message = problems.join('; ')
    }
    return out
  })
}

export function summarise(plan) {
  const count = (s) => plan.filter((p) => p.status === s).length
  return { total: plan.length, create: count('create'), receive: count('receive'), skipped: count('skip'), errors: count('error') }
}

// ---- running ------------------------------------------------------------------------------------------------------------

/** Rows as the client shows them (no internal ids). */
const publicRow = (p) => ({
  row: p.row, status: p.status, sku: p.sku, name: p.name, category: p.category, unit: p.unit, quantity: p.quantity,
  message: p.message, ...(p.warnings.length ? { warnings: p.warnings } : {}),
})

async function loadContext(client, siteId, rows, mode) {
  const { rows: units } = await client.query('SELECT id, name, abbreviation, is_base FROM units ORDER BY is_base DESC, name')

  const skuKeys = [...new Set(rows.map((r) => text(r?.sku)).filter(Boolean).map(key))]
  const existingBySku = new Map()
  if (skuKeys.length) {
    const { rows: found } = await client.query(
      `SELECT i.id, i.sku, i.name, i.item_type, i.base_unit_id, bu.name AS unit_name
       FROM items i LEFT JOIN units bu ON bu.id = i.base_unit_id
       WHERE i.site_id = $1 AND lower(i.sku) = ANY($2::text[])`,
      [siteId, skuKeys]
    )
    for (const f of found) {
      const k = key(f.sku)
      if (!existingBySku.has(k)) existingBySku.set(k, [])
      existingBySku.get(k).push(f)
    }
  }

  const nameKeys = [...new Set(rows.map((r) => text(r?.name)).filter(Boolean).map(key))]
  const existingNames = new Map()
  if (nameKeys.length) {
    const { rows: found } = await client.query(
      `SELECT sku, lower(btrim(name)) AS n FROM items WHERE site_id = $1 AND lower(btrim(name)) = ANY($2::text[]) ORDER BY created_at`,
      [siteId, nameKeys]
    )
    for (const f of found) if (!existingNames.has(f.n)) existingNames.set(f.n, f.sku)
  }
  return { units, existingBySku, existingNames, mode }
}

async function insertItemUnits(client, itemIds, unitIds) {
  if (!itemIds.length) return
  await client.query(
    `INSERT INTO item_units (item_id, unit_id)
     SELECT x.item_id, x.unit_id FROM unnest($1::uuid[], $2::uuid[]) AS x(item_id, unit_id)
     ON CONFLICT DO NOTHING`,
    [itemIds, unitIds]
  )
}

/**
 * Check and (unless `dryRun`) save the rows. `generateSku(client, category, siteId)` is injected so this file does not
 * depend on the route module. Returns the report; throws ImportValidationError when any row has a problem.
 */
async function runImport(client, { siteId, rows, mode = 'skip', dryRun = false, fileName = '', req, performedBy, generateSku }) {
  if (!Array.isArray(rows) || rows.length === 0) throw new HttpError(400, 'The file has no rows to import')
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new HttpError(400, `Too many rows in one file (max ${MAX_IMPORT_ROWS}) – split it into smaller files`)
  }
  if (!IMPORT_MODES.includes(mode)) throw new HttpError(400, 'Invalid import mode')

  const ctx = await loadContext(client, siteId, rows, mode)
  const plan = planRows(rows, ctx)
  const summary = summarise(plan)
  if (summary.errors) throw new ImportValidationError({ summary, rows: plan.map(publicRow), mode, dryRun })

  const result = await withRollbackOnPreview(client, dryRun, async () => {
    const creates = plan.filter((p) => p.status === 'create')
    const receives = plan.filter((p) => p.status === 'receive')

    // categories first (advisory lock), before any item row is touched; new spellings are created like the item form does
    // "new" = neither listed under Categories nor already used by any item (older data may only have the item text)
    const wanted = [...new Set(creates.map((p) => key(p.category)))]
    const { rows: knownCats } = await client.query(
      `SELECT lower(name) AS n FROM categories WHERE lower(name) = ANY($1::text[])
       UNION SELECT lower(btrim(category)) FROM items WHERE lower(btrim(category)) = ANY($1::text[])`,
      [wanted]
    )
    const known = new Set(knownCats.map((c) => c.n))
    const canon = new Map()
    const newCategories = []
    for (const p of creates) {
      const k = key(p.category)
      if (!canon.has(k)) {
        canon.set(k, await ensureCategory(client, p.category))
        if (!known.has(k)) newCategories.push(canon.get(k))
      }
      p.category = canon.get(k)
    }

    const withSku = creates.filter((p) => p.sku)
    const noSku = creates.filter((p) => !p.sku)
    const createdIds = []
    const createdUnits = []

    if (withSku.length) {
      const { rows: made } = await client.query(
        `INSERT INTO items (sku, name, description, category, quantity, base_unit_id, reorder_level, location, item_type, site_id)
         SELECT x.sku, x.name, x.description, x.category, x.quantity, x.base_unit_id, x.reorder_level, x.location, x.item_type, $10::uuid
         FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::numeric[], $6::uuid[], $7::numeric[], $8::text[], $9::text[])
              AS x(sku, name, description, category, quantity, base_unit_id, reorder_level, location, item_type)
         RETURNING id, sku`,
        [
          withSku.map((p) => p.sku), withSku.map((p) => p.name), withSku.map((p) => p.description), withSku.map((p) => p.category),
          withSku.map((p) => p.quantity), withSku.map((p) => p.baseUnitId), withSku.map((p) => p.reorderLevel),
          withSku.map((p) => p.location), withSku.map((p) => p.type), siteId,
        ]
      )
      const idBySku = new Map(made.map((m) => [m.sku, m.id]))
      for (const p of withSku) {
        p.itemId = idBySku.get(p.sku)
        createdIds.push(p.itemId)
        createdUnits.push(p.baseUnitId)
      }
    }
    // no SKU given: one at a time, so every generated number sees the ones before it
    for (const p of noSku) {
      p.sku = await generateSku(client, p.category, siteId)
      const { rows: made } = await client.query(
        `INSERT INTO items (sku, name, description, category, quantity, base_unit_id, reorder_level, location, item_type, site_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [p.sku, p.name, p.description, p.category, p.quantity, p.baseUnitId, p.reorderLevel, p.location, p.type, siteId]
      )
      p.itemId = made[0].id
      p.message = 'New item'
      createdIds.push(p.itemId)
      createdUnits.push(p.baseUnitId)
    }
    await insertItemUnits(client, createdIds, createdUnits)

    // existing items: the normal bulk-receive engine (ledger line + stock update), in batches of its own limit
    const receiveProblems = []
    for (let at = 0; at < receives.length; at += MAX_BULK_LINES) {
      const chunk = receives.slice(at, at + MAX_BULK_LINES)
      try {
        await bulkReceive(client, {
          siteId, performedBy, source: 'vendor',
          notes: `Bulk stock import${fileName ? ` (${fileName})` : ''}`.slice(0, 500),
          lines: chunk.map((p) => ({ itemId: p.itemId, unitId: p.unitId, unitQuantity: p.quantity })),
        })
      } catch (e) {
        if (!(e instanceof BulkValidationError)) throw e
        for (const le of e.extra.lineErrors) receiveProblems.push({ row: chunk[le.index].row, message: le.message })
      }
    }
    if (receiveProblems.length) {
      for (const rp of receiveProblems) {
        const p = plan.find((x) => x.row === rp.row)
        p.status = 'error'
        p.message = rp.message
      }
      throw new ImportValidationError({ summary: summarise(plan), rows: plan.map(publicRow), mode, dryRun })
    }

    if (!dryRun && (creates.length || receives.length)) {
      await recordAudit(client, req, {
        action: 'item.imported', entityType: 'item',
        entityLabel: fileName || 'Spreadsheet import',
        summary: `Imported stock from ${fileName ? `"${fileName}"` : 'a file'}: ${creates.length} new item(s)` +
          `${receives.length ? `, stock received on ${receives.length} existing item(s)` : ''}` +
          `${summary.skipped ? `, ${summary.skipped} row(s) skipped` : ''}`,
        details: {
          fileName: fileName || null, mode, newItems: creates.length, receivedOnExisting: receives.length, skipped: summary.skipped,
          newCategories,
          newSkus: creates.map((p) => p.sku),
          receivedSkus: receives.map((p) => p.sku),
        },
      })
    }
    return { newCategories }
  })

  const report = {
    dryRun, mode, summary: summarise(plan), rows: plan.map(publicRow), newCategories: result.newCategories,
    canImport: summary.create + summary.receive > 0,
  }
  return report
}

/**
 * A preview must change nothing. The work runs inside a savepoint that is ROLLED BACK for a dry run and released
 * otherwise, so a failed preview or a real run behaves identically to the real thing except for the final rollback.
 */
async function withRollbackOnPreview(client, dryRun, fn) {
  await client.query('SAVEPOINT stock_import')
  try {
    const out = await fn()
    if (dryRun) await client.query('ROLLBACK TO SAVEPOINT stock_import')
    else await client.query('RELEASE SAVEPOINT stock_import')
    return out
  } catch (e) {
    try {
      await client.query('ROLLBACK TO SAVEPOINT stock_import')
    } catch {
      /* the transaction is already aborted: the caller's rollback handles it */
    }
    throw e
  }
}

/**
 * Entry point for the route. A real run with problems throws ImportValidationError (the route answers 422 and the
 * transaction rolls back). A PREVIEW with problems is a normal answer: the same report, flagged canImport: false.
 */
export async function importStock(client, params) {
  try {
    return await runImport(client, params)
  } catch (e) {
    if (params.dryRun && e instanceof ImportValidationError) {
      const { rowErrors, ...report } = e.extra
      return { ...report, dryRun: true, newCategories: [], canImport: false }
    }
    throw e
  }
}
