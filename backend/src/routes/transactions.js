import { Router } from 'express'
import { query, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin, requireStockOperator } from '../middleware/auth.js'
import { recordAudit } from '../services/audit.js'
import { requireSite, siteItemParam, assertItemsInSite, assertEventInSite } from '../middleware/site.js'
import { uuidParam, isUuid, clean, intParam, isCalendarDate, wordSearchClause, matchesAllWords } from '../middleware/validate.js'
import { mapTxn } from '../services/mappers.js'
import {
  HttpError, activeComponentCount, issueWholeKit, issuePieces, returnKit, receivePieces,
} from '../services/kits.js'
import { resolveUnitFactor, applyStockDelta, roundQty, QTY_EPSILON } from '../services/itemUnits.js'
import { returnableBalance, returnEverything, resolveReturnAttribution } from '../services/returns.js'
import { listOutstanding } from '../services/outstanding.js'
import { ensureRecipient } from '../services/recipients.js'
import { assertIssuable } from '../services/issueHold.js'
import { RECEIVE_SOURCE, canonicalDepartment, readPartsDetails, prepareKitReceipt } from '../services/partsDetails.js'
import { OUTCOME_SOURCES, REGISTER_SOURCES, REPAIRED_SOURCE } from '../services/replacedParts.js'
import { bulkIssue, bulkReceive } from '../services/bulk.js'
import { runOnce } from '../services/idempotency.js'
import { saveOnce } from '../services/saveOnce.js'
import { getDueSoonDays, listDue, readDueDate, setDueDate } from '../services/dueDates.js'
import { readEventPhase, tagEventPhase, withReturnPhases } from '../services/eventPhase.js'
import { reverseLedgerLines, MAX_UNDO_LINES } from '../services/undo.js'
import { assertPlaceUnchanged, handOver, sameSaveLines } from '../services/ledgerEdit.js'
import { reassignLedgerLines } from '../services/reassign.js'
import { NO_DEPARTMENT, DEPT_HISTORY_FROM, departmentHistoryFilter } from '../services/exports.js'
import { stamped, retimeLine } from '../services/effectiveTime.js'
import { isTimeZone } from '../services/timezones.js'
import { OUT_SOURCES, FAULT_SOURCES, linkedToRegister, LINKED_MESSAGE } from '../services/faultStock.js'

const NO_RECIPIENT_SOURCES = ['disposed', 'exchanged', 'repair', ...OUT_SOURCES]

const router = Router()
router.use(authenticate, requireSite)
router.param('id', uuidParam)
router.param('itemId', uuidParam)
// an item of another site answers 404, for every role (see middleware/site.js)
router.param('itemId', siteItemParam)

router.get('/', async (req, res) => {
  try {
    const { itemId, eventId, type, from, to, topLevel, withTotal, search, piece } = req.query
    if ((itemId && !isUuid(itemId)) || (eventId && !isUuid(eventId))) {
      return res.status(400).json({ error: 'Invalid id' })
    }
    // piece: 'whole' = whole-kit lines only, or a kit component id = that piece only (item history filter)
    if (piece && piece !== 'whole' && !isUuid(piece)) return res.status(400).json({ error: 'Invalid piece' })
    if (type && !['receive', 'issue', 'return'].includes(type)) {
      return res.status(400).json({ error: 'Invalid transaction type' })
    }
    // from / to are calendar days; anything else used to reach the database and come back as a 500
    for (const [label, v] of [['from', from], ['to', to]]) {
      if (v && !isCalendarDate(String(v))) return res.status(400).json({ error: `"${label}" must be a date (YYYY-MM-DD)` })
    }
    // "a day" is the viewer's own day (same rule as the Daily Issues and Department History reports); without `tz` it is UTC
    const tz = typeof req.query.tz === 'string' && req.query.tz.trim() ? req.query.tz.trim() : 'UTC'
    if ((from || to) && !(await isTimeZone(tz))) return res.status(400).json({ error: 'Unknown time zone' })
    const conditions = ['t.item_id IN (SELECT id FROM items WHERE site_id = $1)']
    const params = [req.siteId]
    let i = 2
    if (itemId) { conditions.push(`t.item_id = $${i++}`); params.push(itemId) }
    if (eventId) { conditions.push(`t.event_id = $${i++}`); params.push(eventId) }
    if (type) { conditions.push(`t.type = $${i++}`); params.push(type) }
    if (from) { conditions.push(`t.created_at >= ($${i}::date)::timestamp AT TIME ZONE $${i + 1}`); params.push(from, tz); i += 2 }
    // "to" is a whole calendar day: everything before the start of the NEXT day (the old "<= 23:59:59" dropped the last second)
    if (to) { conditions.push(`t.created_at < ($${i}::date + 1)::timestamp AT TIME ZONE $${i + 1}`); params.push(to, tz); i += 2 }
    if (piece === 'whole') conditions.push('t.component_id IS NULL')
    else if (piece) { conditions.push(`t.component_id = $${i++}`); params.push(piece) }
    if (topLevel) conditions.push('t.parent_txn_id IS NULL')
    // Optional free-text filter (item name / SKU / piece / vendor / recipient / notes / who recorded it).
    // `%`, `_` and `\` are escaped so they match literally.
    // Every word typed must match somewhere, in any order.
    const wordSql = wordSearchClause(
      params,
      typeof search === 'string' ? search : '',
      (ph) => `EXISTS (SELECT 1 FROM items si WHERE si.id = t.item_id AND (si.name ILIKE ${ph} OR si.sku ILIKE ${ph}))
          OR EXISTS (SELECT 1 FROM kit_components sk WHERE sk.id = t.component_id AND sk.name ILIKE ${ph})
          OR t.vendor ILIKE ${ph} OR t.recipient ILIKE ${ph} OR t.notes ILIKE ${ph} OR t.performed_by ILIKE ${ph}
          OR COALESCE(t.department,'') ILIKE ${ph} OR COALESCE(t.equipment,'') ILIKE ${ph} OR COALESCE(t.reference,'') ILIKE ${ph}`
    )
    if (wordSql) {
      conditions.push(wordSql)
      i = params.length + 1
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const lim = intParam(req.query.limit, { fallback: 100, min: 1, max: 2000 })
    const off = intParam(req.query.offset, { fallback: 0, min: 0, max: 1e9 })
    const wantTotal = withTotal && withTotal !== '0' && withTotal !== 'false'
    const [{ rows }, countRes] = await Promise.all([
      query(
        `SELECT t.*, kc.name AS component_name
         FROM transactions t LEFT JOIN kit_components kc ON kc.id = t.component_id
         ${where} ORDER BY t.created_at DESC, t.id DESC LIMIT $${i} OFFSET $${i + 1}`,
        [...params, lim, off]
      ),
      wantTotal ? query(`SELECT COUNT(*) FROM transactions t ${where}`, params) : null,
    ])
    // Default response stays a plain array so existing callers are unaffected.
    // With ?withTotal=1 the response is { transactions, total, limit, offset } for server-side paging.
    if (wantTotal) {
      return res.json({
        transactions: rows.map(mapTxn),
        total: Number(countRes.rows[0].count),
        limit: lim,
        offset: off,
      })
    }
    res.json(rows.map(mapTxn))
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to fetch transactions' })
  }
})

/**
 * Everything issued out on a given calendar day (`entries`), and what was returned that day (`returns`).
 * GET /api/transactions/daily?date=YYYY-MM-DD&tz=Area/City
 * `tz` is the viewer's IANA time zone so "a day" matches their local day.
 */
router.get('/daily', async (req, res) => {
  try {
    const { date, tz = 'UTC' } = req.query
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
      return res.status(400).json({ error: 'date is required (YYYY-MM-DD)' })
    }
    if (Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
      return res.status(400).json({ error: 'date is not a valid calendar day' })
    }
    if (!(await isTimeZone(tz))) {
      return res.status(400).json({ error: 'Unknown time zone' })
    }

    // One query for both: issues (what the report has always listed) and returns (new, shown highlighted).
    // Same joins, same day window and the same site rule for both.
    const { rows: all } = await query(
      `SELECT t.*,
              i.name AS item_name, i.sku AS item_sku, i.item_type,
              u.abbreviation AS unit_abbr,
              bu.abbreviation AS base_unit_abbr,
              e.name AS event_name,
              kc.name AS component_name
       FROM transactions t
       JOIN items i ON i.id = t.item_id
       LEFT JOIN kit_components kc ON kc.id = t.component_id
       LEFT JOIN units u ON u.id = t.unit_id
       LEFT JOIN units bu ON bu.id = i.base_unit_id
       LEFT JOIN events e ON e.id = t.event_id
       WHERE t.type IN ('issue', 'return')
         AND COALESCE(t.source, '') NOT IN ('disposed', 'exchanged', 'repair', 'faulty', 'missing', 'unaccounted') -- written off / at the repairer / faulty / missing: not issued to anyone
         AND t.created_at >= ($1::date)::timestamp AT TIME ZONE $2
         AND t.created_at <  (($1::date + 1))::timestamp AT TIME ZONE $2
         AND i.site_id = $3
       ORDER BY t.created_at DESC, t.parent_txn_id NULLS FIRST, kc.position`,
      [date, tz, req.siteId]
    )
    const shape = (r) => ({
      ...mapTxn(r),
      itemName: r.item_name,
      itemSku: r.item_sku,
      itemType: r.item_type,
      unitAbbr: r.unit_abbr,
      baseUnitAbbr: r.base_unit_abbr,
      eventName: r.event_name,
    })

    res.json({
      date,
      timezone: tz,
      // `entries` is unchanged: issue lines only, so older screens keep working exactly as before
      entries: all.filter((r) => r.type === 'issue').map(shape),
      // new and additive: stock returned the same day
      returns: all.filter((r) => r.type === 'return').map(shape),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to fetch daily issues' })
  }
})

/**
 * Issue / return history for a department (or all departments) over a date range,
 * classified by stock type (consumable / reusable / kit).
 *
 * GET /api/transactions/department-history
 *   ?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=Area/City
 *   &department=Generator          (exact, case-insensitive; "(no department)" = lines without one; omit for all)
 *   &itemType=consumable|reusable|kit
 *   &type=issue|return             (default: both)
 *   &search=…                      (every word must match: item, SKU, kit piece, recipient, department, event, notes, recorded by)
 *   &view=movements|items          (default movements: one row per line; items: one row per item with totals)
 *   &page=1&limit=50
 *
 * Response:
 *   {
 *     from, to, timezone, department, itemType, type, view,
 *     summary: {
 *       consumable: { issued, returned, issueLines, returnLines },
 *       reusable:   { … },
 *       kit:        { …, issuedPieces, returnedPieces },   // issued/returned = whole sets; pieces moved on their own are separate
 *       total:      { issued, returned, issueLines, returnLines, lines }
 *     },
 *     departments: [{ name, lines }],   // active depts in range (when no department filter)
 *     entries: [ …shaped txn rows… ],   // view=movements
 *     items:   [ { itemId, itemName, …, issued, returned, net, lines, lastAt } ],   // view=items
 *     total, page, limit                // total = rows of the chosen view
 *   }
 *
 * A whole-kit movement also logs one line per piece; only the kit line is counted/listed here (see
 * departmentHistoryFilter). The same filter drives the "department-history" export, so file and screen agree.
 */
router.get('/department-history', async (req, res) => {
  try {
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : ''
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : ''
    const tz = typeof req.query.tz === 'string' && req.query.tz.trim() ? req.query.tz.trim() : 'UTC'
    const department = typeof req.query.department === 'string' ? req.query.department.trim().slice(0, 120) : ''
    const itemType = typeof req.query.itemType === 'string' ? req.query.itemType.trim() : ''
    const type = typeof req.query.type === 'string' ? req.query.type.trim() : ''
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 200) : ''
    const view = req.query.view === 'items' ? 'items' : 'movements'
    const page = intParam(req.query.page, { fallback: 1, min: 1, max: 1e6 })
    const limit = intParam(req.query.limit, { fallback: 50, min: 1, max: 200 })

    for (const [label, v] of [['from', from], ['to', to]]) {
      if (v && !isCalendarDate(v)) return res.status(400).json({ error: `"${label}" must be a date (YYYY-MM-DD)` })
    }
    if (from && to && from > to) return res.status(400).json({ error: '"from" must be on or before "to"' })
    if (itemType && !['consumable', 'reusable', 'kit'].includes(itemType)) {
      return res.status(400).json({ error: 'Invalid item type' })
    }
    if (type && !['issue', 'return'].includes(type)) {
      return res.status(400).json({ error: 'type must be issue or return' })
    }
    if (!(await isTimeZone(tz))) return res.status(400).json({ error: 'Unknown time zone' })

    const { params, where } = departmentHistoryFilter({
      siteId: req.siteId, from, to, tz, type, itemType, department, search,
    })
    const i = params.length + 1
    const offset = (page - 1) * limit

    const emptyBucket = () => ({ issued: 0, returned: 0, issueLines: 0, returnLines: 0 })
    const summary = {
      consumable: emptyBucket(),
      reusable: emptyBucket(),
      kit: { ...emptyBucket(), issuedPieces: 0, returnedPieces: 0 },
      total: { ...emptyBucket(), lines: 0 },
    }

    const listQuery = view === 'items'
      ? query(
          `SELECT i.id AS item_id, i.name AS item_name, i.sku AS item_sku, i.item_type,
                  t.component_id, kc.name AS component_name, bu.abbreviation AS base_unit_abbr,
                  COALESCE(SUM(CASE WHEN t.type = 'issue' THEN t.quantity END), 0)::float AS issued,
                  COALESCE(SUM(CASE WHEN t.type = 'return' THEN t.quantity END), 0)::float AS returned,
                  COUNT(*)::int AS lines, MAX(t.created_at) AS last_at
           ${DEPT_HISTORY_FROM}
           LEFT JOIN units bu ON bu.id = i.base_unit_id
           ${where}
           GROUP BY i.id, i.name, i.sku, i.item_type, t.component_id, kc.name, bu.abbreviation
           ORDER BY issued DESC, i.name, kc.name NULLS FIRST
           LIMIT $${i} OFFSET $${i + 1}`,
          [...params, limit, offset]
        )
      : query(
          `SELECT t.*,
                  i.name AS item_name, i.sku AS item_sku, i.item_type,
                  u.abbreviation AS unit_abbr,
                  bu.abbreviation AS base_unit_abbr,
                  e.name AS event_name,
                  kc.name AS component_name
           ${DEPT_HISTORY_FROM}
           LEFT JOIN units u ON u.id = t.unit_id
           LEFT JOIN units bu ON bu.id = i.base_unit_id
           ${where}
           ORDER BY t.created_at DESC, t.id DESC
           LIMIT $${i} OFFSET $${i + 1}`,
          [...params, limit, offset]
        )

    const countQuery = view === 'items'
      ? query(
          `SELECT COUNT(*)::int AS n FROM (
             SELECT 1 ${DEPT_HISTORY_FROM} ${where} GROUP BY i.id, t.component_id
           ) g`,
          params
        )
      : null // movements view: the line count is the sum of the summary below (same filter), one scan less

    const [summaryRes, countRes, deptsRes, listRes] = await Promise.all([
      // Summary by stock type (always over the full filtered set, not just the page)
      query(
        `SELECT i.item_type, t.type AS txn_type, (t.component_id IS NOT NULL) AS is_piece,
                COUNT(*)::int AS lines, COALESCE(SUM(t.quantity), 0)::float AS qty
         ${DEPT_HISTORY_FROM} ${where}
         GROUP BY i.item_type, t.type, (t.component_id IS NOT NULL)`,
        params
      ),
      countQuery || Promise.resolve(null),
      // Distinct departments with activity in range (only when not filtered to one dept)
      department
        ? Promise.resolve({ rows: [] })
        : query(
            `SELECT COALESCE(NULLIF(btrim(t.department), ''), '') AS name, COUNT(*)::int AS lines
             ${DEPT_HISTORY_FROM} ${where}
             GROUP BY 1
             ORDER BY lines DESC, name
             LIMIT 100`,
            params
          ),
      listQuery,
    ])

    for (const r of summaryRes.rows) {
      const bucket = summary[r.item_type] || emptyBucket()
      const q = Number(r.qty) || 0
      const n = Number(r.lines) || 0
      // kits: whole sets and loose pieces are different things, so pieces are kept in their own figures
      const pieces = r.item_type === 'kit' && r.is_piece
      if (r.txn_type === 'issue') {
        bucket[pieces ? 'issuedPieces' : 'issued'] = (bucket[pieces ? 'issuedPieces' : 'issued'] || 0) + q
        bucket.issueLines += n
      } else if (r.txn_type === 'return') {
        bucket[pieces ? 'returnedPieces' : 'returned'] = (bucket[pieces ? 'returnedPieces' : 'returned'] || 0) + q
        bucket.returnLines += n
      }
      summary[r.item_type] = bucket
    }
    for (const key of ['consumable', 'reusable', 'kit']) {
      const b = summary[key]
      summary.total.issued += b.issued
      summary.total.returned += b.returned
      summary.total.issueLines += b.issueLines
      summary.total.returnLines += b.returnLines
      summary.total.lines += b.issueLines + b.returnLines
    }

    const shape = (r) => ({
      ...mapTxn(r),
      itemName: r.item_name,
      itemSku: r.item_sku,
      itemType: r.item_type,
      unitAbbr: r.unit_abbr,
      baseUnitAbbr: r.base_unit_abbr,
      eventName: r.event_name,
    })
    const shapeItem = (r) => ({
      itemId: r.item_id,
      itemName: r.item_name,
      itemSku: r.item_sku,
      itemType: r.item_type,
      componentId: r.component_id,
      componentName: r.component_name,
      baseUnitAbbr: r.base_unit_abbr,
      issued: Number(r.issued) || 0,
      returned: Number(r.returned) || 0,
      net: roundQty((Number(r.issued) || 0) - (Number(r.returned) || 0)),
      lines: Number(r.lines) || 0,
      lastAt: r.last_at,
    })

    res.json({
      from: from || null,
      to: to || null,
      timezone: tz,
      department: department || null,
      itemType: itemType || null,
      type: type || null,
      view,
      summary,
      departments: deptsRes.rows.map((r) => ({
        name: r.name || NO_DEPARTMENT,
        lines: Number(r.lines) || 0,
      })),
      entries: view === 'movements' ? listRes.rows.map(shape) : [],
      items: view === 'items' ? listRes.rows.map(shapeItem) : [],
      total: countRes
        ? Number(countRes.rows[0]?.n) || 0
        : summaryRes.rows.reduce((n, r) => n + (Number(r.lines) || 0), 0),
      page,
      limit,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to fetch department history' })
  }
})

/**
 * Everything that is out, across all items, grouped by person or by item (Return Stock page).
 * GET /api/transactions/outstanding?type=expected|consumable|all&groupBy=recipient|item
 *     &search=&days=&page=&limit=
 */
router.get('/outstanding', async (req, res) => {
  try {
    res.json(await listOutstanding({ ...req.query, siteId: req.siteId }))
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to fetch outstanding stock' })
  }
})

/** Return-date reminders. GET /due?today=YYYY-MM-DD  |  PATCH /due { ids, dueDate } (null removes the date) */
router.get('/due', async (req, res) => {
  try {
    const soonDays = await getDueSoonDays({ query })
    res.json(await listDue({ query }, { siteId: req.siteId, today: req.query.today, soonDays }))
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e)
    res.status(e.status || 500).json({ error: e instanceof HttpError ? e.message : 'Failed to fetch return dates' })
  }
})

router.patch('/due', requireStockOperator, async (req, res) => {
  try {
    const { ids, dueDate = null } = req.body || {}
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(isUuid)) {
      return res.status(400).json({ error: 'ids must be a list of valid ids' })
    }
    await withTransaction(async (client) => {
      const { rows } = await client.query(
        `SELECT MAX(t.created_at) AS issued, COUNT(*)::int AS n, MAX(i.name) AS item, MAX(t.recipient) AS recipient,
                MAX(t.due_date)::text AS was,
                BOOL_OR(i.item_type = 'consumable') AS consumable FROM transactions t JOIN items i ON i.id = t.item_id
         WHERE t.id = ANY($1::uuid[]) AND t.type = 'issue' AND i.site_id = $2`,
        [ids, req.siteId]
      )
      if (rows[0].n !== new Set(ids).size) throw new HttpError(404, 'That entry no longer exists – refresh the list')
      const next = readDueDate(dueDate, rows[0].issued)
      if (next && rows[0].consumable) throw new HttpError(400, 'Consumables don’t have a return date')
      await setDueDate(client, ids, next)
      if (next !== rows[0].was) {
        await recordAudit(client, req, {
          action: 'ledger.due_date_changed', entityType: 'ledger', entityId: ids[0], entityLabel: rows[0].item,
          summary: `${next ? `Set the return date to ${next}` : 'Removed the return date'} – ${rows[0].item}, ${rows[0].recipient}`,
          changes: { 'Return by': { from: rows[0].was, to: next } },
        })
      }
    })
    res.json({ ok: true })
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e)
    res.status(e.status || 500).json({ error: e instanceof HttpError ? e.message : 'Failed to change the return date' })
  }
})

/**
 * Outstanding balances by recipient for an item (for return flow).
 * GET /api/transactions/outstanding/:itemId?search=&page=&limit=
 */
router.get('/outstanding/:itemId', async (req, res) => {
  try {
    const { itemId } = req.params
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 200) : ''
    const page = intParam(req.query.page, { fallback: 1, min: 1, max: 1e6 })
    const limit = intParam(req.query.limit, { fallback: 10, min: 1, max: 50 })

    const typeRes = await query('SELECT item_type FROM items WHERE id = $1', [itemId])
    const itemType = typeRes.rows[0]?.item_type
    if (itemType === 'kit') {
      return res.json(await kitOutstanding(itemId, search, page, limit))
    }

    const params = [itemId]
    const searchClause = wordSearchClause(params, search, (ph) => `recipient ILIKE ${ph} OR department ILIKE ${ph}`)

    const baseSql = `
      FROM (
        SELECT
          COALESCE(recipient, 'Unknown') AS recipient,
          COALESCE(department, '') AS department,
          SUM(CASE WHEN type = 'issue' THEN quantity ELSE 0 END)
            - SUM(CASE WHEN type = 'return' THEN quantity ELSE 0 END) AS outstanding,
          MAX(created_at) FILTER (WHERE type = 'issue') AS last_issued
        FROM transactions
        WHERE item_id = $1
          AND component_id IS NULL
          AND recipient IS NOT NULL
          AND recipient <> ''
        GROUP BY COALESCE(recipient, 'Unknown'), COALESCE(department, '')
      ) bal
      WHERE outstanding > 0.000001
      ${searchClause ? `AND ${searchClause}` : ''}
    `

    const countRes = await query(`SELECT COUNT(*) ${baseSql}`, params)
    const total = Number(countRes.rows[0].count)
    const pageNum = page
    const lim = limit
    const offset = (pageNum - 1) * lim

    const { rows } = await query(
      `SELECT recipient, department, outstanding, last_issued
       ${baseSql}
       ORDER BY ${itemType === 'consumable' ? 'last_issued DESC NULLS LAST, recipient ASC' : 'outstanding DESC, recipient ASC'}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, lim, offset]
    )

    res.json({
      balances: rows.map((r) => ({
        recipient: r.recipient,
        department: r.department,
        outstanding: Math.round(Number(r.outstanding) * 1e8) / 1e8,
        lastIssuedAt: r.last_issued,
      })),
      total,
      page: pageNum,
      limit: lim,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to fetch outstanding balances' })
  }
})


/**
 * Outstanding balances for a kit, per recipient: complete sets still out, plus every
 * component piece still out (so someone who only borrowed a screwdriver shows up too).
 */
async function kitOutstanding(itemId, search, pageNum, limit) {
  const [setsRes, compRes, defRes] = await Promise.all([
    query(
      `SELECT recipient, COALESCE(department,'') AS department,
              SUM(CASE WHEN type='issue' THEN quantity ELSE 0 END)
            - SUM(CASE WHEN type='return' THEN quantity ELSE 0 END) AS bal
       FROM transactions
       WHERE item_id=$1 AND component_id IS NULL AND recipient IS NOT NULL AND recipient <> ''
       GROUP BY recipient, COALESCE(department,'')`,
      [itemId]
    ),
    query(
      `SELECT t.recipient, COALESCE(t.department,'') AS department, t.component_id,
              SUM(CASE WHEN t.type='issue' THEN t.quantity ELSE 0 END)
            - SUM(CASE WHEN t.type='return' THEN t.quantity ELSE 0 END) AS bal
       FROM transactions t
       WHERE t.item_id=$1 AND t.component_id IS NOT NULL AND t.recipient IS NOT NULL AND t.recipient <> ''
       GROUP BY t.recipient, COALESCE(t.department,''), t.component_id`,
      [itemId]
    ),
    query(
      `SELECT id, name, quantity_per_kit, is_active FROM kit_components
       WHERE kit_id=$1 ORDER BY position, name`,
      [itemId]
    ),
  ])
  const defs = new Map(defRes.rows.map((c) => [c.id, c]))
  const defPosition = new Map(defRes.rows.map((c, idx) => [c.id, idx]))
  const map = new Map()
  const row = (recipient, department) => {
    const key = `${recipient}\u0000${department}`
    if (!map.has(key)) map.set(key, { recipient, department, outstanding: 0, components: [] })
    return map.get(key)
  }
  for (const r of setsRes.rows) {
    if (Number(r.bal) > 0) row(r.recipient, r.department).outstanding = Number(r.bal)
  }
  for (const r of compRes.rows) {
    const bal = Number(r.bal)
    const d = defs.get(r.component_id)
    if (bal > 0 && d) {
      row(r.recipient, r.department).components.push({
        componentId: r.component_id,
        name: d.name,
        quantityPerKit: d.quantity_per_kit,
        outstanding: bal,
        position: defPosition.get(r.component_id),
      })
    }
  }
  let list = [...map.values()].filter(
    (b) => b.outstanding > 0 || b.components.length > 0
  )
  // every word typed must be in the recipient or department, in any order
  list = list.filter((b) => matchesAllWords(search, [b.recipient, b.department]))
  list.forEach((b) => b.components.sort((a, c) => a.position - c.position))
  list.sort((a, b) => b.outstanding - a.outstanding || a.recipient.localeCompare(b.recipient))
  const lim = Math.max(1, Math.min(50, limit || 10))
  const pg = Math.max(1, pageNum || 1)
  return {
    balances: list.slice((pg - 1) * lim, pg * lim),
    total: list.length,
    page: pg,
    limit: lim,
  }
}

function kitHandler(fn, label, { saveRecipient = false } = {}) {
  return async (req, res) => {
    try {
      const result = await withTransaction(stamped(req, async (client) => {
        const { requestId, ...b } = req.body || {}
        const content = { route: req.path, siteId: req.siteId, body: b }
        const userKey = String(req.user?.id || req.user?.username || req.user?.name || 'user')
        return saveOnce(client, { userKey, requestId, content }, async () => {
          if (FAULT_SOURCES.includes(b.source)) throw new HttpError(400, 'Invalid source')
          if (!isUuid(b.itemId)) throw new HttpError(404, 'Item not found')
          // the kit and any event it is booked against must belong to this request's site
          await assertItemsInSite(client, req.siteId, [b.itemId], (m) => new HttpError(404, m))
          if (b.eventId) {
            if (!isUuid(b.eventId)) throw new HttpError(400, 'Invalid event')
            await assertEventInSite(client, req.siteId, b.eventId, (m) => new HttpError(400, m))
          }
          let recipient = clean(b.recipient)
          let department = clean(b.department)
          if (saveRecipient && recipient) {
            // add a new recipient to the pick-list / re-use the saved spelling (before any item row is locked)
            const r = await ensureRecipient(client, recipient, department)
            recipient = r.name
            department = r.department
          }
          // Kits are counted in complete sets / single pieces, never in packs or cartons, so a
          // unit is not recorded (it would not be converted and would mislabel the quantity).
          return fn(client, {
            ...b,
            unitId: undefined,
            recipient,
            department,
            performedBy: req.user?.name || 'Unknown',
          })
        })
      }))
      res.status(201).json(result)
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e)
      res.status(e.status || 500).json({ error: e instanceof HttpError ? e.message : label })
    }
  }
}

/**
 * Kit operations.
 *  POST /kit-issue   { itemId, mode: 'whole' | 'pieces', sets | lines:[{componentId,quantity}],
 *                      recipient, department, source, eventId, notes, unitId? }
 *  POST /kit-return  { itemId, sets?, lines?:[{componentId,quantity}], recipient, department, notes }
 *  POST /kit-receive { itemId, lines:[{componentId,quantity}], source, vendor, notes }  (loose pieces)
 *                    source 'department' also takes department (required), equipment, reference, handedBy
 */
// Sources that only the Recovered Parts and Faults & Missing screens may write (POST / refuses them the same way)
const reservedSource = (source) => OUTCOME_SOURCES.includes(source) || source === REPAIRED_SOURCE || FAULT_SOURCES.includes(source)
// A kit can be reissued only from Recovered Parts → Kits & pieces, which checks the assessment; Issue Stock cannot write that source
router.post('/kit-issue', requireStockOperator, (req, res, next) => (OUTCOME_SOURCES.includes(req.body?.source) || req.body?.source === REPAIRED_SOURCE ? res.status(400).json({ error: 'Invalid source' }) : next()), kitHandler(async (client, p) => {
  if (p.mode !== 'pieces' && p.mode !== 'whole') throw new HttpError(400, "mode must be 'whole' or 'pieces'")
  const dueDate = readDueDate(p.dueDate, p.occurredAt || undefined)
  const res = p.mode === 'pieces' ? await issuePieces(client, p) : await issueWholeKit(client, p)
  // a whole set is dated on its set line only, so it is reminded about once, not once per piece
  if (dueDate) await setDueDate(client, res.parent ? [res.parent.id] : res.transactions.map((t) => t.id), dueDate)
  return res
}, 'Failed to issue kit', { saveRecipient: true }))
router.post('/kit-return', requireStockOperator, kitHandler(returnKit, 'Failed to return kit'))
router.post('/kit-receive', requireStockOperator, (req, res, next) => (reservedSource(req.body?.source) ? res.status(400).json({ error: 'Invalid source' }) : next()), kitHandler(async (client, p) => receivePieces(client, await prepareKitReceipt(client, p)), 'Failed to receive pieces'))

/**
 * Book back several items from one person, all-or-nothing.
 *  POST /return-batch  { recipient, department, lines: [{ itemId, quantity?, reason? }] | itemIds: [uuid], notes, requestId? }
 * No quantity = everything still out. Consumables must name one. `requestId` makes a retry safe.
 */
router.post('/return-batch', requireStockOperator, async (req, res) => {
  try {
    const { requestId, ...b } = req.body || {}
    if (b.lines !== undefined && !(Array.isArray(b.lines) && b.lines.every((l) => l && typeof l === 'object'))) {
      return res.status(400).json({ error: 'lines must be a list' })
    }
    const lines = b.lines?.map((l) => ({ itemId: l.itemId, quantity: l.quantity, reason: clean(l.reason) }))
    const itemIds = lines ? lines.map((l) => l.itemId) : b.itemIds
    if (!Array.isArray(itemIds) || !itemIds.every(isUuid)) {
      return res.status(400).json({ error: 'itemIds must be a list of valid item ids' })
    }
    const content = { route: req.path, siteId: req.siteId, body: b }
    const userKey = String(req.user?.id || req.user?.username || req.user?.name || 'user')
    const result = await withTransaction(stamped(req, (client) =>
      saveOnce(client, { userKey, requestId, content }, async () => {
        await assertItemsInSite(client, req.siteId, itemIds, (m) => new HttpError(404, m))
        return returnEverything(client, {
          lines,
          itemIds,
          recipient: clean(b.recipient),
          department: clean(b.department),
          notes: clean(b.notes),
          performedBy: req.user?.name || 'Unknown',
        })
      })
    ))
    res.status(201).json(result)
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e)
    res.status(e.status || 500).json({ error: e instanceof HttpError ? e.message : 'Failed to return items' })
  }
})

/**
 * Bulk issue / bulk receive – many items in ONE all-or-nothing request.
 *  POST /bulk-issue   { requestId, recipient, department, source: 'site'|'event', eventId, notes,
 *                       lines: [{ itemId, unitId?, unitQuantity }] }
 *  POST /bulk-receive { requestId, source: 'vendor'|'head_office', vendor, notes,
 *                       lines: [{ itemId, unitId?, unitQuantity }] }
 * Any bad line rejects the whole batch with 422 { error, lineErrors: [{ index, itemId, message }] }.
 * `requestId` (random, made by the browser) makes a retry or double-click safe: see idempotency.js.
 */
function bulkHandler(fn, label) {
  return async (req, res) => {
    try {
      const b = req.body || {}
      const { result, replayed } = await runOnce(
        req.user?.id || req.user?.username || req.user?.name || 'user',
        b.requestId,
        JSON.stringify([req.siteId, b.lines, b.recipient, b.department, b.source, b.eventId, b.vendor, b.notes, b.eventPhase ?? null, b.equipment ?? null, b.reference ?? null, b.handedBy ?? null, b.dueDate || null, b.occurredAt ?? null]),
        () => withTransaction(stamped(req, (client) => fn(client, { ...b, siteId: req.siteId, performedBy: req.user?.name || 'Unknown' }), b))
      )
      res.status(replayed ? 200 : 201).json({ ...result, replayed })
    } catch (e) {
      if (!(e instanceof HttpError) && !e.status) console.error(e)
      const known = e instanceof HttpError || e.status
      res.status(e.status || 500).json({ error: known ? e.message : label, ...(e.extra || {}) })
    }
  }
}
router.post('/bulk-issue', requireStockOperator, bulkHandler(bulkIssue, 'Failed to issue stock'))
router.post('/bulk-receive', requireStockOperator, bulkHandler(bulkReceive, 'Failed to receive stock'))

router.post('/', requireStockOperator, async (req, res) => {
  try {
    const {
      itemId, type, quantity, unitId, unitQuantity,
      source, eventId, vendor, notes,
    } = req.body
    let recipient = clean(req.body.recipient)
    let department = clean(req.body.department)
    // optional period of the event this issue is for (set-up / event day / tear-down); ignored for anything but event issues
    const phaseRead = readEventPhase(req.body.eventPhase)
    if (phaseRead.error) return res.status(400).json({ error: phaseRead.error })
    const eventPhase = type === 'issue' && source === 'event' && eventId ? phaseRead.value : null

    if (!['receive', 'issue', 'return'].includes(type)) {
      return res.status(400).json({ error: 'Invalid transaction type' })
    }
    // Reject zero, negative, non-numeric quantities (they would silently corrupt stock)
    if (!isUuid(itemId)) return res.status(400).json({ error: 'A valid itemId is required' })
    if (unitId && !isUuid(unitId)) return res.status(400).json({ error: 'Invalid unit' })
    if (eventId && !isUuid(eventId)) return res.status(400).json({ error: 'Invalid event' })
    // these sources are written only by the Recovered Parts screens (they check the category, assessment and who may do it)
    if (type !== 'return' && (OUTCOME_SOURCES.includes(source) || source === REPAIRED_SOURCE)) return res.status(400).json({ error: 'Invalid source' })
    // and these only by Faults & Missing
    if (FAULT_SOURCES.includes(source)) return res.status(400).json({ error: 'Invalid source' })
    if (type === 'issue' && !recipient) return res.status(400).json({ error: 'Recipient is required' })
    if (type === 'issue' && source === 'event' && !eventId) return res.status(400).json({ error: 'Select the event' })
    if (!Number.isFinite(Number(quantity)) || Number(quantity) <= 0) {
      return res.status(400).json({ error: 'Quantity must be a number greater than 0' })
    }
    const uQty = unitQuantity === undefined || unitQuantity === null || unitQuantity === ''
      ? Number(quantity)
      : Number(unitQuantity)
    if (!Number.isFinite(uQty) || uQty <= 0) {
      return res.status(400).json({ error: 'Unit quantity must be a number greater than 0' })
    }

    const result = await withTransaction(stamped(req, async (client) => {
      const { requestId, ...content } = req.body
      const userKey = String(req.user?.id || req.user?.username || req.user?.name || 'user')
      return saveOnce(client, { userKey, requestId, content: { route: '/', siteId: req.siteId, body: content } }, async () => {
        // parts handed back by a department: tidy the department spelling and read the repair details
        let parts = { equipment: null, reference: null, counterparty: null }
        if (type === 'receive' && source === RECEIVE_SOURCE) {
          department = await canonicalDepartment(client, department)
          if (!department) throw new HttpError(400, 'Enter the department the parts came from')
          parts = readPartsDetails(req.body)
        }
        const dueDate = type === 'issue' ? readDueDate(req.body.dueDate, req.body.occurredAt || undefined) : null
        if (type === 'issue') {
          // add a new recipient to the pick-list / re-use the saved spelling (before any item row is locked)
          const r = await ensureRecipient(client, recipient, department)
          recipient = r.name
          department = r.department
        }
        const itemRes = await client.query(
          `SELECT i.id, i.quantity, i.item_type, bu.abbreviation AS base_abbr
           FROM items i LEFT JOIN units bu ON bu.id = i.base_unit_id
           WHERE i.id = $1 AND i.site_id = $2 FOR UPDATE OF i`,
          [itemId, req.siteId]
        )
        if (!itemRes.rows.length) {
          const err = new Error('Item not found')
          err.status = 404
          throw err
        }
        const item = itemRes.rows[0]
        // stock on hold (e.g. recovered parts waiting for disposal) is never issued; receiving and returning are unaffected
        if (type === 'issue') await assertIssuable(client, itemId)
        if (eventId) await assertEventInSite(client, req.siteId, eventId, (m) => new HttpError(400, m))

        // The unit must be one that applies to this item. The server works out the base
        // quantity itself from the item's conversion factor, so a wrong or stale browser
        // can never put the wrong number into stock.
        const factor = await resolveUnitFactor(client, itemId, unitId)
        const hasUnitQty = !(unitQuantity === undefined || unitQuantity === null || unitQuantity === '')
        // With a unit and a unit quantity the server converts. With a unit but only a base
        // `quantity`, keep the base quantity and work the unit quantity out from it, so the
        // ledger never says "5 cartons" for what was really 5 pieces.
        // Base quantities keep 10 decimals (1 piece = 1/48 pack = 0.0208333333); 4 would turn 48 pieces into 0.9984 pack.
        const qty = unitId && hasUnitQty ? roundQty(uQty * factor) : roundQty(Number(quantity))
        const unitQty = unitId && !hasUnitQty ? Math.round((qty / factor) * 10000) / 10000 : uQty
        if (!Number.isFinite(qty) || qty <= 0) {
          const err = new Error('Quantity must be a number greater than 0')
          err.status = 400
          throw err
        }

        // Kits that list their contents must be issued/returned through the kit endpoints
        // so that every piece is traced. (Receiving whole sets is fine here.)
        if (item.item_type === 'kit' && type !== 'receive' && (await activeComponentCount(client, itemId)) > 0) {
          const err = new Error('This kit lists its contents – issue or return it as a whole kit or by piece')
          err.status = 400
          throw err
        }

        if (type === 'issue' && qty > Number(item.quantity) + QTY_EPSILON) {
          const err = new Error(`Insufficient stock. Available: ${Math.round(Number(item.quantity) * 10000) / 10000}${item.base_abbr ? ` ${item.base_abbr}` : ''}`)
          err.status = 400
          throw err
        }

        if (type === 'return') {
          // Consumables may come back too (wrong item issued, unopened pack, ...). The cap below
          // is what that person was issued minus what they already returned.
          if (!recipient) {
            const err = new Error('Recipient is required for returns')
            err.status = 400
            throw err
          }
          // Cap return at outstanding for this recipient
          const outstanding = await returnableBalance(client, itemId, recipient, department)
          if (qty > outstanding + QTY_EPSILON) {
            const err = new Error(
              `Cannot return more than outstanding (${Math.round(outstanding * 10000) / 10000}) for ${recipient}`
            )
            err.status = 400
            throw err
          }

          // Always attribute the return to the original issue context(s) via FIFO so
          // event history and the SOURCE column stay accurate. Client-supplied
          // source/eventId are ignored for returns – forcing "site" (or the wrong
          // event) was causing returns to disappear from event logs and show the
          // wrong SOURCE on item history.
          // a return also takes the period (set-up / event day / tear-down) of the issue it gives back, when that has one
          const slices = await withReturnPhases(client, {
            itemId, recipient, department, slices: await resolveReturnAttribution(client, itemId, recipient, department, qty),
          })

          await applyStockDelta(client, itemId, qty, { clampAtZero: true })

          // Scale unit_quantity proportionally across slices when the client sent one.
          const totalBase = qty
          let firstRow = null
          const allIds = []
          for (const slice of slices) {
            const sliceUnitQty = totalBase > QTY_EPSILON
              ? Math.round((unitQty * (slice.quantity / totalBase)) * 10000) / 10000
              : unitQty
            const txnRes = await client.query(
              `INSERT INTO transactions
               (item_id, type, quantity, unit_id, unit_quantity, source, event_id, vendor, recipient, department, notes, performed_by)
               VALUES ($1,'return',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
              [
                itemId, slice.quantity, unitId || null, sliceUnitQty,
                slice.source, slice.eventId, vendor || null,
                recipient || null, department || null, notes || null,
                req.user?.name || 'Unknown',
              ]
            )
            if (slice.eventPhase && (await tagEventPhase(client, [txnRes.rows[0].id], slice.eventPhase))) txnRes.rows[0].event_phase = slice.eventPhase
            if (!firstRow) firstRow = txnRes.rows[0]
            allIds.push(txnRes.rows[0].id)
          }
          // a return can be split over several ledger lines (one per original issue context): "Undo" needs all of them
          return { ...firstRow, _ids: allIds }
        }

        let delta = 0
        if (type === 'receive') delta = qty
        else if (type === 'issue') delta = -qty

        await applyStockDelta(client, itemId, delta, { clampAtZero: true })

        const txnRes = await client.query(
          `INSERT INTO transactions
           (item_id, type, quantity, unit_id, unit_quantity, source, event_id, vendor, recipient, department, notes, performed_by,
            equipment, reference, counterparty)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
          [
            itemId, type, qty, unitId || null, unitQty,
            source || null, eventId || null, vendor || null,
            recipient || null, department || null, notes || null,
            req.user?.name || 'Unknown',
            parts.equipment, parts.reference, parts.counterparty,
          ]
        )
        if (eventPhase && (await tagEventPhase(client, [txnRes.rows[0].id], eventPhase))) txnRes.rows[0].event_phase = eventPhase
        if (dueDate) await setDueDate(client, [txnRes.rows[0].id], dueDate)
        return txnRes.rows[0]
      })
    }))

    // `ids` = every ledger line this request wrote (a return can be split over several), for "Undo"
    res.status(201).json({ ...mapTxn(result), ids: result._ids || [result.id] })
  } catch (e) {
    // Only messages written for the user are sent back; a database/driver error text stays in the log
    const known = e instanceof HttpError || (Number.isInteger(e.status) && e.status < 500)
    if (!known) console.error(e)
    res.status(known ? e.status : 500).json({ error: known ? e.message : 'Failed to create transaction' })
  }
})

/**
 * "Undo" for the notice shown after a save: take back lines this request's user just recorded.
 *  POST /undo  { ids: [uuid, ...] }   (everything the save returned: one id, or one per line of a batch)
 * Only the person who recorded them (or an administrator), only within a few minutes (a kit entry goes with all its pieces),
 * and only while the history still allows it (see services/undo.js). All-or-nothing.
 */
router.post('/undo', requireStockOperator, async (req, res) => {
  try {
    const ids = req.body?.ids
    if (!Array.isArray(ids) || !ids.length || !ids.every(isUuid)) {
      return res.status(400).json({ error: 'ids must be a list of valid ids' })
    }
    if (ids.length > MAX_UNDO_LINES) return res.status(400).json({ error: `Too many lines (max ${MAX_UNDO_LINES})` })
    const result = await withTransaction((client) =>
      reverseLedgerLines(client, ids, { siteId: req.siteId, action: 'undo', actor: req.user })
    )
    res.json(result)
  } catch (e) {
    if (e instanceof HttpError || Number.isInteger(e.status)) return res.status(e.status).json({ error: e.message })
    console.error(e)
    res.status(500).json({ error: 'Failed to undo' })
  }
})

/**
 * POST /reassign  (admin) – change WHERE issued / returned stock went (site or an event, and the event period) on one or
 * many ledger lines, without deleting anything. Stock is never touched (see services/reassign.js).
 *   body: { ids: [uuid], to: { source: 'site'|'event', eventId?, eventPhase? } }          one place for all lines
 *     or  { changes: [{ id, to: {...} }] }                                                 per-line places (used by Undo)
 * Answers { count, lines:[{ id, itemId, itemName, type, before, after }] }; `before` is what Undo sends back.
 */
router.post('/reassign', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {}
    let changes
    if (Array.isArray(b.changes)) changes = b.changes
    else if (Array.isArray(b.ids)) changes = b.ids.map((id) => ({ id, to: b.to }))
    else return res.status(400).json({ error: 'Select at least one entry' })
    const out = await withTransaction(async (client) => {
      const r = await reassignLedgerLines(client, { siteId: req.siteId, changes })
      if (!r.changed.length) return r
      const events = new Map()
      const evIds = [...new Set(r.changed.flatMap((l) => [l.before.eventId, l.after.eventId]).filter(Boolean))]
      if (evIds.length) {
        const { rows } = await client.query('SELECT id, name FROM events WHERE id = ANY($1::uuid[])', [evIds])
        for (const e of rows) events.set(e.id, e.name)
      }
      const place = (p) => (p.eventId ? `Event: ${events.get(p.eventId) || 'deleted event'}` : 'Site') + (p.eventPhase ? ` (${p.eventPhase})` : '')
      const froms = [...new Set(r.changed.map((l) => place(l.before)))]
      const tos = [...new Set(r.changed.map((l) => place(l.after)))]
      const names = [...new Set(r.changed.map((l) => l.itemName))]
      const label = names.length === 1 ? names[0] : `${names.length} items`
      await recordAudit(client, req, {
        action: 'ledger.reassigned',
        entityType: 'ledger',
        entityId: r.changed.length === 1 ? r.changed[0].id : undefined,
        entityLabel: r.changed.length === 1 ? `${r.changed[0].itemName} (${r.changed[0].sku})` : `${r.changed.length} ledger entries`,
        summary: `Moved ${r.changed.length} ${r.changed.length === 1 ? 'entry' : 'entries'} (${label}) from ${froms.join(' / ')} to ${tos.join(' / ')}; stock unchanged`,
        changes: { 'Issued for': { from: froms.join(' / '), to: tos.join(' / ') } },
        details: {
          lines: r.changed.slice(0, 60).map((l) => ({
            id: l.id, item: l.itemName, sku: l.sku, type: l.type, quantity: l.quantity,
            from: place(l.before), to: place(l.after),
          })),
          total: r.changed.length,
        },
      })
      return r
    })
    res.json({ count: out.count, lines: out.lines })
  } catch (e) {
    if (e instanceof HttpError || Number.isInteger(e.status)) return res.status(e.status).json({ error: e.message })
    console.error(e)
    res.status(500).json({ error: 'Failed to move the entries' })
  }
})

/**
 * GET /:id/batch  (admin) – the other lines saved together with this one (a bulk issue writes all its lines in one
 * database transaction, so they share the exact same time, person, recipient and place). Lets the history screen offer
 * "fix all N lines from this save at once". Plain lines only; at most 200.
 */
router.get('/:id/batch', requireAdmin, async (req, res) => {
  try {
    const rows = await sameSaveLines({ query }, req.params.id, req.siteId)
    res.json({
      lines: rows.map((r) => ({
        id: r.id, itemId: r.item_id, itemName: r.item_name, sku: r.sku, type: r.type,
        unitQuantity: Number(r.unit_quantity), unit: r.unit_abbr || '', isThis: r.is_this,
        eventId: r.event_id || null, eventPhase: r.event_phase || null,
      })),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to look up the other lines' })
  }
})

/**
 * PATCH /:id  (admin)  – edit descriptive fields on a ledger line.
 * Quantity, type, item, unit and kit linkage never change. Stock is untouched.
 * Allowed fields: vendor, recipient, department, notes, source, eventId,
 * equipment, reference, counterparty. Empty string clears a field (null).
 * Kit component lines may be edited the same way (labels only).
 */
router.patch('/:id', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {}
    const out = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `SELECT t.*, t.due_date::text AS due_was, i.sku, i.name AS item_name, i.site_id, i.item_type
         FROM transactions t JOIN items i ON i.id = t.item_id
         WHERE t.id = $1`,
        [req.params.id]
      )
      const t = rows[0]
      if (!t || t.site_id !== req.siteId) throw new HttpError(404, 'That entry no longer exists')

      // Normalise inbound fields. Only keys that are present on the body are considered.
      // Length limits match the column sizes / existing create paths.
      const clip = (v, max) => {
        const s = clean(v)
        if (!s) return null
        if (s.length > max) throw new HttpError(400, `Value must be ${max} characters or fewer`)
        return s
      }
      let department = t.department
      if (b.department !== undefined) {
        department = b.department === null || b.department === ''
          ? null
          : (await canonicalDepartment(client, b.department)) || null
      }
      const next = {
        vendor: b.vendor !== undefined ? clip(b.vendor, 200) : t.vendor,
        recipient: b.recipient !== undefined ? clip(b.recipient, 200) : t.recipient,
        department,
        notes: b.notes !== undefined ? clip(b.notes, 2000) : t.notes,
        source: b.source !== undefined ? clip(b.source, 30) : t.source,
        equipment: b.equipment !== undefined ? clip(b.equipment, 160) : t.equipment,
        reference: b.reference !== undefined ? clip(b.reference, 120) : t.reference,
        counterparty: b.counterparty !== undefined ? clip(b.counterparty, 200) : t.counterparty,
        event_id: b.eventId !== undefined
          ? (b.eventId
              ? (isUuid(b.eventId) ? b.eventId : (() => { throw new HttpError(400, 'Invalid event id') })())
              : null)
          : t.event_id,
      }

      // An issue / return is "for the site" or "for an event", never a half-way state: the source follows the event, so a
      // line can no longer say "site" while carrying an event (or "event" with none). Free-text sources stay for receipts.
      const PLACE = ['site', 'event']
      if ((t.type === 'issue' || t.type === 'return')
          && (!t.source || PLACE.includes(t.source)) && (!next.source || PLACE.includes(next.source))
          && (b.eventId !== undefined || b.source !== undefined)) {
        next.source = next.event_id ? 'event' : 'site'
      }

      // where an issue / return went is changed with Move, which checks the returns still match their issues
      assertPlaceUnchanged(t, next)

      // Faults & Missing owns its ledger lines: only the notes may be edited, and no other line may pose as one
      const sourceChanged = (next.source || null) !== (t.source || null)
      if (sourceChanged && (FAULT_SOURCES.includes(t.source) || FAULT_SOURCES.includes(next.source))) {
        throw new HttpError(400, 'That source is set by Faults & Missing and can’t be changed here')
      }
      const retiming = b.restoreOriginalTime === true || !!b.occurredAt
      const otherChange = Object.keys(next).some((k) => k !== 'notes' && (next[k] || null) !== (t[k] || null))
      if ((retiming || otherChange) && (await linkedToRegister(client, [t.fault_id]))) {
        throw new HttpError(409, LINKED_MESSAGE)
      }

      // Recovered-parts lines (received from a department, disposed of, exchanged) are what the register is built from:
      // their source can never be changed, and no other line may be turned into one.
      if ((next.source || null) !== (t.source || null)
          && (REGISTER_SOURCES.includes(t.source) || REGISTER_SOURCES.includes(next.source))) {
        throw new HttpError(400, 'The source of a recovered-parts entry cannot be changed. Delete the entry and record it again instead.')
      }
      const isDisposal = NO_RECIPIENT_SOURCES.includes(t.source)
      if (isDisposal && next.recipient) {
        throw new HttpError(400, 'A disposal, exchange or repair has no recipient')
      }
      if (t.type === 'receive' && t.source === RECEIVE_SOURCE && !next.department) {
        throw new HttpError(400, 'A part received from a department needs the department')
      }
      // Type-specific sanity: issues / returns should keep a recipient (disposals never have one); receives may clear it
      if ((t.type === 'issue' || t.type === 'return') && !isDisposal && !next.recipient) {
        throw new HttpError(400, 'Issue and return entries need a recipient')
      }
      if (next.event_id) {
        await assertEventInSite(client, req.siteId, next.event_id, (m) => new HttpError(400, m))
      }

      // Keep the recipient directory in step when the name changes
      if (next.recipient && next.recipient !== t.recipient) {
        await ensureRecipient(client, next.recipient, next.department)
      }

      const labels = {
        vendor: 'Vendor',
        recipient: 'Recipient',
        department: 'Department',
        notes: 'Notes',
        source: 'Source',
        equipment: 'Equipment',
        reference: 'Reference',
        counterparty: 'Counterparty',
        event_id: 'Event',
      }
      const changes = {}
      for (const [col, label] of Object.entries(labels)) {
        const before = t[col] ?? null
        const after = next[col] ?? null
        if ((before || null) !== (after || null)) {
          changes[label] = { from: before, to: after }
        }
      }
      const wantsTime = b.restoreOriginalTime === true || (b.occurredAt !== undefined && b.occurredAt !== null && b.occurredAt !== '')
      // the "return by" date is saved with the other details, so a refused date saves nothing at all
      const wantsDue = b.dueDate !== undefined && (b.dueDate || null) !== t.due_was
      if (!Object.keys(changes).length && !wantsTime && !wantsDue) {
        // nothing changed – return current row without writing audit
        const { rows: mapped } = await client.query(
          `SELECT t.*, kc.name AS component_name FROM transactions t
           LEFT JOIN kit_components kc ON kc.id = t.component_id WHERE t.id = $1`,
          [req.params.id]
        )
        return mapTxn(mapped[0])
      }

      // Who has what is worked out from recipient + department (see services/returns.js). Moving one issue or return
      // to another person would leave its partner behind, so refuse any change that makes a balance negative. A kit
      // entry changes hands as a whole (set line and pieces), never one row.
      let handedOver = 0
      if ((t.type === 'issue' || t.type === 'return') && !isDisposal) {
        handedOver = await handOver(client, t, next)
      }

      await client.query(
        `UPDATE transactions SET
           vendor = $2, recipient = $3, department = $4, notes = $5, source = $6,
           equipment = $7, reference = $8, counterparty = $9, event_id = $10
         WHERE id = $1`,
        [
          req.params.id,
          next.vendor, next.recipient, next.department, next.notes, next.source,
          next.equipment, next.reference, next.counterparty, next.event_id,
        ]
      )

      // Admin: change WHEN the line happened (kit lines move together with their set). Checked against the rest of the history.
      const moved = await retimeLine(client, { ...t, recipient: next.recipient, department: next.department }, b, req.user)
      if (moved) changes['Date & time'] = { from: moved.from, to: moved.to }
      if (wantsDue) {
        if (b.dueDate && (t.type !== 'issue' || t.item_type === 'consumable' || t.parent_txn_id || isDisposal)) {
          throw new HttpError(400, 'This entry can’t have a return date')
        }
        // checked against the line's date as it is now, after any change of date & time above
        const { rows: [now] } = await client.query('SELECT created_at FROM transactions WHERE id = $1', [req.params.id])
        const due = readDueDate(b.dueDate, now.created_at)
        await setDueDate(client, [req.params.id], due)
        changes['Return by'] = { from: t.due_was, to: due }
      }
      if (!Object.keys(changes).length) {
        const { rows: same } = await client.query(
          `SELECT t.*, kc.name AS component_name FROM transactions t
           LEFT JOIN kit_components kc ON kc.id = t.component_id WHERE t.id = $1`,
          [req.params.id]
        )
        return mapTxn(same[0])
      }

      await recordAudit(client, req, {
        action: moved ? 'ledger.retimed' : 'ledger.updated',
        entityType: 'ledger',
        entityId: req.params.id,
        entityLabel: `${t.item_name} (${t.sku})`,
        summary: `${moved ? 'Changed the date & time of' : 'Edited details on'} the ${t.type} of ${Number(t.quantity)} ${t.item_name}`.replace(/\s+/g, ' '),
        changes,
        details: {
          type: t.type,
          quantity: Number(t.quantity),
          item: t.item_name,
          sku: t.sku,
          recordedBy: t.performed_by,
          recordedAt: t.recorded_at || t.created_at,
          ...(moved ? { linesMoved: moved.ids.length } : {}),
          ...(handedOver > 1 ? { linesHandedOver: handedOver } : {}),
        },
      })

      const { rows: afterRows } = await client.query(
        `SELECT t.*, kc.name AS component_name FROM transactions t
         LEFT JOIN kit_components kc ON kc.id = t.component_id WHERE t.id = $1`,
        [req.params.id]
      )
      return mapTxn(afterRows[0])
    })
    res.json(out)
  } catch (e) {
    if (e instanceof HttpError || Number.isInteger(e.status)) {
      return res.status(e.status).json({ error: e.status === 404 ? 'Not found' : e.message })
    }
    console.error(e)
    res.status(500).json({ error: 'Failed to update transaction' })
  }
})

// Deleting a ledger line must also undo its effect on stock, otherwise the
// inventory no longer matches the history. Admin only. (Same checks as "Undo", without the time limit.)
// A kit row is deleted together with the rest of its entry (the set line + its pieces, see services/undo.js):
// the pieces go back to where they came from, and the answer lists every line that was removed.
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const removed = await withTransaction(async (client) => {
      // read the line first: once it is deleted this is the only record of what it said
      const { rows } = await client.query(
        `SELECT t.type, t.quantity, t.recipient, t.department, t.performed_by, t.notes, t.created_at, t.component_id,
                i.sku, i.name AS item_name, i.item_type, bu.abbreviation AS unit, kc.name AS piece_name
         FROM transactions t JOIN items i ON i.id = t.item_id LEFT JOIN units bu ON bu.id = i.base_unit_id
         LEFT JOIN kit_components kc ON kc.id = t.component_id
         WHERE t.id = $1 AND i.site_id = $2`,
        [req.params.id, req.siteId]
      )
      const result = await reverseLedgerLines(client, [req.params.id], { siteId: req.siteId, action: 'delete', actor: req.user })
      const t = rows[0]
      if (t) {
        const qty = Number(t.quantity)
        const isKit = t.item_type === 'kit'
        const what = isKit ? (t.component_id ? `${qty} pcs of ${t.piece_name || 'a piece'} (${t.item_name})` : `${qty} ${qty === 1 ? 'set' : 'sets'} of ${t.item_name}`) : `${qty} ${t.unit || ''} ${t.item_name}`
        const lines = result.deletedIds.length
        await recordAudit(client, req, {
          action: 'ledger.deleted', entityType: 'ledger', entityId: req.params.id, entityLabel: `${t.item_name} (${t.sku})`,
          summary: `Deleted the ${t.type} of ${what}${t.recipient ? ` (${t.recipient})` : ''} from the ledger${lines > 1 ? ` together with ${lines - 1} related line${lines === 2 ? '' : 's'} of the same entry` : ''}; stock was corrected`.replace(/\s+/g, ' '),
          details: {
            type: t.type, quantity: qty, unit: isKit ? (t.component_id ? 'pcs' : 'sets') : t.unit, item: t.item_name, sku: t.sku, recipient: t.recipient || null,
            department: t.department || null, recordedBy: t.performed_by, recordedAt: t.created_at, notes: t.notes || null,
            ...(isKit ? { piece: t.piece_name || null, linesRemoved: lines } : {}),
          },
        })
      }
      return result.deletedIds
    })
    // one line (every plain item): nothing to report back, exactly as before. A kit entry: which lines went.
    if (removed.length <= 1) return res.status(204).end()
    res.json({ deletedIds: removed })
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.status === 404 ? 'Not found' : e.message })
    console.error(e)
    res.status(500).json({ error: 'Failed to delete transaction' })
  }
})

export default router
