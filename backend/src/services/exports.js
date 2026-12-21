/**
 * Data exports.
 *
 * Every dataset is described once (title, columns, how to read the rows) and can then be
 * delivered as CSV (a download), or as JSON rows (used by the browser to build PDF reports).
 *
 *  - Read-only: nothing here writes to the database, so it needs no migration.
 *  - Large tables (the transaction ledger) are read in keyset-paginated batches and streamed,
 *    so memory stays flat however long the history grows.
 *  - Times are rendered in the caller's time zone (`tz`), the same way Daily Issues does it.
 */
import { query } from '../db/pool.js'
import { hasEventPhaseColumn } from './eventPhase.js'
import { isUuid, wordSearchClause } from '../middleware/validate.js'
import { listOutstanding } from './outstanding.js'
import { tidyQty } from './itemUnits.js'
import { canSwitchSites } from './accounts.js'
import { ACTIONS, ENTITY_TYPES, CATEGORIES as AUDIT_CATEGORIES, auditFilter } from './audit.js'
import { isTimeZone } from './timezones.js'

export class ExportError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
const bad = (m) => new ExportError(400, m)

const BATCH = 1000
// 8 decimals: drops rounding dust from fractional units (0.9999999984 -> 1) without hiding real values
const num = (v) => (v == null ? '' : Math.round(Number(v) * 1e8) / 1e8)
const text = (v) => (v == null ? '' : String(v))
const yn = (v) => (v ? 'Yes' : 'No')

/** A timestamp as "YYYY-MM-DD HH:mm" in the caller's time zone. */
const stamp = (v, tz) => {
  if (!v) return ''
  const d = v instanceof Date ? v : new Date(v)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(d)
}

// ---------------------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------------------

const isRealDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

const ITEM_TYPES = ['consumable', 'reusable', 'kit']
const TXN_TYPES = ['receive', 'issue', 'return']
const EVENT_STATUSES = ['upcoming', 'active', 'completed']
const OUT_TYPES = ['expected', 'consumable', 'all']

const str = (v, max = 200) => {
  const s = Array.isArray(v) ? v[0] : v
  return s == null ? '' : String(s).trim().slice(0, max)
}

/** Validate and normalise the query string. Throws a 400 for anything malformed. */
export async function parseParams(q = {}) {
  const p = {
    from: str(q.from, 10),
    to: str(q.to, 10),
    tz: str(q.tz, 64) || 'UTC',
    search: str(q.search),
    category: str(q.category, 100),
    itemType: str(q.itemType, 20),
    type: str(q.type, 20),
    status: str(q.status, 20),
    itemId: str(q.itemId, 36),
    eventId: str(q.eventId, 36),
    outType: str(q.outType, 20) || 'expected',
    days: Math.min(365, Math.max(1, Math.trunc(Number(q.days)) || 30)),
    lowStock: ['1', 'true'].includes(str(q.lowStock, 5)),
    topLevel: ['1', 'true'].includes(str(q.topLevel, 5)),
    faultStatus: str(q.faultStatus, 20) || 'all',
    department: str(q.department, 120),
    usability: str(q.usability, 20),
    kind: str(q.kind, 20),
    // audit-log export only
    action: str(q.action, 60),
    actor: str(q.actor, 36),
    entityType: str(q.entityType, 30),
    entityId: str(q.entityId, 120),
    outcome: str(q.outcome, 10),
  }
  for (const k of ['from', 'to']) {
    if (p[k] && !isRealDate(p[k])) throw bad(`"${k}" must be a valid date (YYYY-MM-DD)`)
  }
  if (p.from && p.to && p.from > p.to) throw bad('"from" must be on or before "to"')
  if (p.itemType && !ITEM_TYPES.includes(p.itemType)) throw bad('Unknown item type')
  if (p.type && !TXN_TYPES.includes(p.type)) throw bad('Unknown transaction type')
  if (p.status && !EVENT_STATUSES.includes(p.status)) throw bad('Unknown event status')
  if (!['all', 'open', 'resolved'].includes(p.faultStatus)) throw bad('Unknown fault status')
  if (p.usability && !['usable', 'unusable'].includes(p.usability)) throw bad('Unknown usability')
  if (p.kind && !['fault', 'missing', 'unaccounted'].includes(p.kind)) throw bad('Unknown kind')
  if (!OUT_TYPES.includes(p.outType)) throw bad('Unknown outstanding type')
  if (p.action && !ACTIONS[p.action]) throw bad('Unknown audit action')
  if (p.actor && !isUuid(p.actor)) throw bad('Invalid person')
  if (p.entityType && !ENTITY_TYPES.includes(p.entityType)) throw bad('Unknown record type')
  if (p.outcome && !['success', 'failure'].includes(p.outcome)) throw bad('Unknown outcome')
  if (p.itemId && !isUuid(p.itemId)) throw bad('Invalid item id')
  if (p.eventId && !isUuid(p.eventId)) throw bad('Invalid event id')
  if (p.tz !== 'UTC') {
    if (!(await isTimeZone(p.tz))) throw bad('Unknown time zone')
    // PostgreSQL knows a few zone names that Node's Intl does not; catch that here, as a clean 400,
    // instead of crashing half-way through a streamed download when the first date is formatted.
    try {
      new Intl.DateTimeFormat('sv-SE', { timeZone: p.tz })
    } catch {
      throw bad('Unknown time zone')
    }
  }
  return p
}

// ---------------------------------------------------------------------------------------
// Shared SQL
// ---------------------------------------------------------------------------------------

/** Quantity currently out and expected back (same rule as the Inventory page). */
const OUTSTANDING_SQL = `
  CASE WHEN i.item_type = 'consumable' THEN 0 ELSE COALESCE((
    SELECT SUM(GREATEST(0, bal)) FROM (
      SELECT SUM(CASE WHEN t.type = 'issue' THEN t.quantity ELSE 0 END)
           - SUM(CASE WHEN t.type = 'return' THEN t.quantity ELSE 0 END) AS bal
      FROM transactions t
      WHERE t.item_id = i.id AND t.recipient IS NOT NULL AND t.recipient <> ''
        AND t.component_id IS NULL
      GROUP BY t.recipient, COALESCE(t.department, '')
    ) per_recipient
  ), 0) END`

function itemFilters(p, args) {
  // every item report is limited to ONE site (the route puts the request's site on p.siteId)
  if (!p.siteId) throw new Error('export needs a siteId')
  args.push(p.siteId)
  const where = [`i.site_id = $${args.length}`]
  // same word-in-any-order search as the Inventory page
  const wordSql = wordSearchClause(
    args,
    p.search,
    (ph) => `i.name ILIKE ${ph} OR i.sku ILIKE ${ph} OR i.category ILIKE ${ph} OR i.location ILIKE ${ph}
      OR EXISTS (SELECT 1 FROM kit_components kc WHERE kc.kit_id = i.id AND kc.is_active AND kc.name ILIKE ${ph})`
  )
  if (wordSql) where.push(wordSql)
  if (p.category) {
    args.push(p.category)
    where.push(`lower(btrim(i.category)) = lower($${args.length})`)
  }
  if (p.itemType) {
    args.push(p.itemType)
    where.push(`i.item_type = $${args.length}`)
  }
  if (p.lowStock) where.push('i.reorder_level > 0 AND i.quantity <= i.reorder_level')
  return `WHERE ${where.join(' AND ')}`
}

const col = (key, label) => ({ key, label })

// ---------------------------------------------------------------------------------------
// Datasets
// ---------------------------------------------------------------------------------------

async function* inventoryRows(p) {
  const args = []
  const where = itemFilters(p, args)
  const { rows } = await query(
    `SELECT i.*, bu.abbreviation AS unit, ${OUTSTANDING_SQL} AS outstanding,
            COALESCE((SELECT SUM(kc.loose_quantity) FROM kit_components kc
                      WHERE kc.kit_id = i.id AND kc.is_active), 0) AS loose
     FROM items i LEFT JOIN units bu ON bu.id = i.base_unit_id
     ${where} ORDER BY i.name, i.id`,
    args
  )
  yield rows.map((r) => ({
    sku: r.sku,
    name: r.name,
    category: text(r.category),
    type: r.item_type,
    available: num(r.quantity),
    outstanding: num(r.outstanding),
    total: Number(r.quantity) + Number(r.outstanding),
    unit: r.item_type === 'kit' ? 'sets' : text(r.unit),
    reorder: num(r.reorder_level),
    status: Number(r.reorder_level) > 0 && Number(r.quantity) <= Number(r.reorder_level) ? 'Low' : 'OK',
    location: text(r.location),
    loose: r.item_type === 'kit' ? num(r.loose) : '',
    description: text(r.description),
    created: stamp(r.created_at, p.tz),
    updated: stamp(r.updated_at, p.tz),
  }))
}

async function* lowStockRows(p) {
  yield* inventoryRows({ ...p, lowStock: true })
}

async function* kitRows(p) {
  const args = []
  const where = itemFilters({ ...p, itemType: 'kit' }, args)
  const { rows } = await query(
    `SELECT i.sku, i.name AS kit, i.quantity AS sets, kc.name AS piece, kc.quantity_per_kit,
            kc.loose_quantity, kc.notes,
            COALESCE((
              SELECT SUM(GREATEST(0, bal)) FROM (
                SELECT SUM(CASE WHEN t.type = 'issue' THEN t.quantity ELSE 0 END)
                     - SUM(CASE WHEN t.type = 'return' THEN t.quantity ELSE 0 END) AS bal
                FROM transactions t
                WHERE t.component_id = kc.id AND t.recipient IS NOT NULL AND t.recipient <> ''
                GROUP BY t.recipient, COALESCE(t.department, '')
              ) per_recipient
            ), 0) AS out
     FROM items i JOIN kit_components kc ON kc.kit_id = i.id AND kc.is_active
     ${where} ORDER BY i.name, i.id, kc.position, kc.name`,
    args
  )
  yield rows.map((r) => ({
    sku: r.sku,
    kit: r.kit,
    piece: r.piece,
    perSet: r.quantity_per_kit,
    loose: r.loose_quantity,
    inStore: Number(r.sets) * r.quantity_per_kit + r.loose_quantity,
    out: num(r.out),
    notes: text(r.notes),
  }))
}

async function* outstandingRows(p) {
  const out = []
  for (let page = 1; ; page++) {
    const res = await listOutstanding({
      search: p.search, type: p.outType, days: p.days, department: p.department, groupBy: 'recipient', page, limit: 50,
      siteId: p.siteId,
    })
    for (const g of res.groups) {
      for (const l of g.lines) {
        const pieces = l.components.reduce((n, c) => n + c.outstanding, 0)
        out.push({
          recipient: l.recipient,
          department: text(l.department),
          sku: l.sku,
          item: l.itemName,
          type: l.itemType,
          outstanding: l.outstanding,
          unit: l.unit,
          pieces: l.itemType === 'kit' ? pieces : '',
          pieceList: l.components.map((c) => `${c.outstanding} x ${c.name}`).join('; '),
          lastIssued: stamp(l.lastIssuedAt, p.tz),
        })
      }
    }
    if (page * res.limit >= res.total) break
  }
  yield out
}

async function* eventRows(p) {
  const args = [p.siteId]
  const where = ['e.site_id = $1']
  if (p.status) { args.push(p.status); where.push(`e.status = $${args.length}`) }
  if (p.from) { args.push(p.from); where.push(`e.start_date >= $${args.length}::date`) }
  if (p.to) { args.push(p.to); where.push(`e.start_date <= $${args.length}::date`) }
  const { rows } = await query(
    `SELECT e.*, to_char(e.start_date, 'YYYY-MM-DD') AS start_txt, to_char(e.end_date, 'YYYY-MM-DD') AS end_txt,
            (SELECT COUNT(*) FROM transactions t WHERE t.event_id = e.id AND t.parent_txn_id IS NULL) AS txns
     FROM events e WHERE ${where.join(' AND ')}
     ORDER BY e.start_date DESC NULLS LAST, e.name`,
    args
  )
  yield rows.map((r) => ({
    name: r.name,
    status: r.status,
    location: text(r.location),
    start: text(r.start_txt),
    end: text(r.end_txt),
    description: text(r.description),
    txns: num(r.txns),
  }))
}

async function* eventUsageRows(p) {
  const args = [p.siteId]
  const where = ['t.event_id IS NOT NULL', 't.parent_txn_id IS NULL', 'i.site_id = $1']
  if (p.eventId) { args.push(p.eventId); where.push(`t.event_id = $${args.length}`) }
  if (p.from || p.to) args.push(p.tz)
  const tzRef = `$${args.length}`
  if (p.from) { args.push(p.from); where.push(`t.created_at >= ($${args.length}::date)::timestamp AT TIME ZONE ${tzRef}`) }
  if (p.to) { args.push(p.to); where.push(`t.created_at < ($${args.length}::date + 1)::timestamp AT TIME ZONE ${tzRef}`) }
  const { rows } = await query(
    `SELECT e.name AS event, to_char(e.start_date, 'YYYY-MM-DD') AS start_txt, i.sku, i.name AS item, i.item_type, bu.abbreviation AS unit,
            SUM(CASE WHEN t.type = 'issue' THEN t.quantity ELSE 0 END) AS issued,
            SUM(CASE WHEN t.type = 'return' THEN t.quantity ELSE 0 END) AS returned,
            SUM(CASE WHEN t.type = 'receive' THEN t.quantity ELSE 0 END) AS received
     FROM transactions t
     JOIN events e ON e.id = t.event_id
     JOIN items i ON i.id = t.item_id
     LEFT JOIN units bu ON bu.id = i.base_unit_id
     WHERE ${where.join(' AND ')}
     GROUP BY e.id, e.name, e.start_date, i.id, i.sku, i.name, i.item_type, bu.abbreviation
     ORDER BY e.start_date DESC NULLS LAST, e.name, i.name`,
    args
  )
  yield rows.map((r) => ({
    event: r.event,
    start: text(r.start_txt),
    sku: r.sku,
    item: r.item,
    issued: num(r.issued),
    returned: num(r.returned),
    net: Number(r.issued) - Number(r.returned),
    received: num(r.received),
    unit: r.item_type === 'kit' ? 'sets' : text(r.unit),
  }))
}

async function* unitRows(p) {
  const { rows } = await query(
    `SELECT u.*, (SELECT COUNT(*) FROM item_units iu JOIN items i ON i.id = iu.item_id
                   WHERE iu.unit_id = u.id AND i.site_id = $1) AS items
     FROM units u ORDER BY u.is_base DESC, u.name`,
    [p.siteId]
  )
  yield rows.map((r) => ({
    name: r.name,
    abbr: r.abbreviation,
    factor: num(r.conversion_factor),
    base: yn(r.is_base),
    items: num(r.items),
  }))
}

async function* userRows(p) {
  const { rows } = await query(
    `SELECT u.name, u.username, u.role, u.created_at, s.name AS site
     FROM users u LEFT JOIN sites s ON s.id = u.site_id ORDER BY u.name`
  )
  yield rows.map((r) => ({
    name: r.name, username: r.username, role: r.role,
    site: canSwitchSites(r.role) ? 'All sites' : text(r.site),
    created: stamp(r.created_at, p.tz),
  }))
}

/** One line per changed field: "Name: Drill → Cordless drill; Location: (empty) → Shelf 3". */
const changesText = (c) =>
  c && typeof c === 'object'
    ? Object.entries(c).map(([k, v]) => `${k}: ${v?.from ?? '(empty)'} → ${v?.to ?? '(empty)'}`).join('; ')
    : ''

/** Audit trail (administrators only): newest first, read in keyset batches so a long download stays consistent. */
async function* auditRows(p) {
  const { where, params } = auditFilter(p)
  let cursor = null
  for (;;) {
    const a = [...params]
    let w = where
    if (cursor) {
      a.push(cursor.at, cursor.id)
      w = `${w ? `${w} AND` : 'WHERE'} (occurred_at, id) < ($${a.length - 1}::timestamptz, $${a.length}::uuid)`
    }
    a.push(BATCH)
    const { rows } = await query(
      `SELECT *, occurred_at::text AS at_raw FROM audit_log ${w} ORDER BY occurred_at DESC, id DESC LIMIT $${a.length}`,
      a
    )
    if (!rows.length) return
    yield rows.map((r) => ({
      when: stamp(r.occurred_at, p.tz),
      who: text(r.actor_name),
      username: text(r.actor_username),
      role: text(r.actor_role),
      action: ACTIONS[r.action]?.label || r.action,
      category: AUDIT_CATEGORIES[r.category] || r.category,
      outcome: r.outcome === 'failure' ? 'Failed' : 'Done',
      recordType: text(r.entity_type),
      record: text(r.entity_label),
      site: text(r.site_name),
      summary: text(r.summary),
      changes: changesText(r.changes),
      ip: text(r.ip),
      id: r.id,
    }))
    const last = rows[rows.length - 1]
    cursor = { at: last.at_raw, id: last.id }
    if (rows.length < BATCH) return
  }
}

async function auditOverview(p) {
  const { where, params } = auditFilter(p)
  const { rows } = await query(
    `SELECT COUNT(*)::int AS total, COUNT(DISTINCT actor_id)::int AS people,
            COUNT(*) FILTER (WHERE outcome = 'failure')::int AS failed,
            to_char(MIN(occurred_at) AT TIME ZONE $${params.length + 1}, 'YYYY-MM-DD') AS first_day,
            to_char(MAX(occurred_at) AT TIME ZONE $${params.length + 1}, 'YYYY-MM-DD') AS last_day
     FROM audit_log ${where}`,
    [...params, p.tz]
  )
  const r = rows[0] || {}
  return [
    stat('Entries', r.total || 0),
    stat('People involved', r.people || 0),
    stat('Failed attempts', r.failed || 0),
    r.first_day ? stat('First entry', r.first_day) : null,
    r.last_day ? stat('Latest entry', r.last_day) : null,
  ].filter(Boolean)
}

/** Department filter value meaning "lines with no department" (what the Department History chip shows). */
export const NO_DEPARTMENT = '(no department)'

const LEDGER_SELECT = `
  SELECT t.id, t.type, t.quantity, t.unit_quantity, t.source, t.vendor, t.recipient, t.department,
         t.equipment, t.reference, t.counterparty,
         t.notes, t.performed_by, t.component_id, t.parent_txn_id, t.created_at::text AS created_raw,
         to_char(t.created_at AT TIME ZONE $1, 'YYYY-MM-DD') AS d,
         to_char(t.created_at AT TIME ZONE $1, 'HH24:MI:SS') AS tm,
         i.sku, i.name AS item, i.item_type, u.abbreviation AS unit, bu.abbreviation AS base_unit,
         kc.name AS piece, e.name AS event
  FROM transactions t
  JOIN items i ON i.id = t.item_id
  LEFT JOIN kit_components kc ON kc.id = t.component_id
  LEFT JOIN units u ON u.id = t.unit_id
  LEFT JOIN units bu ON bu.id = i.base_unit_id
  LEFT JOIN events e ON e.id = t.event_id`

/** WHERE parts shared by the ledger rows and the ledger overview ($1 is always the time zone). */
function ledgerFilter(p) {
  const args = [p.tz]
  const where = []
  const add = (sql, v) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)) }
  // a ledger line belongs to the site of its item
  add('t.item_id IN (SELECT id FROM items WHERE site_id = ?)', p.siteId)
  if (p.type) add('t.type = ?', p.type)
  if (p.itemId) add('t.item_id = ?', p.itemId)
  if (p.eventId) add('t.event_id = ?', p.eventId)
  if (p.from) add(`t.created_at >= (?::date)::timestamp AT TIME ZONE $1`, p.from)
  if (p.to) add(`t.created_at < (?::date + 1)::timestamp AT TIME ZONE $1`, p.to)
  if (p.topLevel) where.push('t.parent_txn_id IS NULL')
  // Additive filters used by the Reports page and Department History export path
  if (p.itemType) add('i.item_type = ?', p.itemType)
  if (p.department === NO_DEPARTMENT) {
    where.push(`btrim(COALESCE(t.department, '')) = ''`)
  } else if (p.department) {
    add(`lower(btrim(COALESCE(t.department, ''))) = lower(btrim(?))`, p.department)
  }
  if (p.search) {
    // wordSearchClause expects a mutable params array; mirror its behaviour with ILIKE any-order words
    const words = String(p.search).trim().split(/\s+/).filter(Boolean).slice(0, 8)
    for (const w of words) {
      const ph = `%${w.replace(/[%_\\]/g, '\\$&')}%`
      args.push(ph)
      const n = `$${args.length}`
      where.push(`(i.name ILIKE ${n} OR i.sku ILIKE ${n} OR COALESCE(t.recipient,'') ILIKE ${n} OR COALESCE(t.department,'') ILIKE ${n} OR COALESCE(t.notes,'') ILIKE ${n} OR COALESCE(kc.name,'') ILIKE ${n})`)
    }
  }
  return { args, where }
}

/** The whole movement ledger, newest first, read in keyset-paginated batches. */
/** The ledger query, plus the event period when the column exists (it is optional, see services/eventPhase.js). */
const ledgerSelect = (withPeriod) =>
  withPeriod ? LEDGER_SELECT.replace('e.name AS event\n  FROM', 'e.name AS event, t.event_phase\n  FROM') : LEDGER_SELECT
const PERIOD_LABEL = { setup: 'Set-up', event: 'Event day', teardown: 'Tear-down' }

async function* ledgerRows(p) {
  const { args, where } = ledgerFilter(p)
  const select = ledgerSelect(await hasEventPhaseColumn())

  let cursor = null
  for (;;) {
    const a = [...args]
    const w = [...where]
    if (cursor) {
      a.push(cursor.created, cursor.id)
      w.push(`(t.created_at, t.id) < ($${a.length - 1}::timestamptz, $${a.length}::uuid)`)
    }
    a.push(BATCH)
    const { rows } = await query(
      `${select} ${w.length ? `WHERE ${w.join(' AND ')}` : ''}
       ORDER BY t.created_at DESC, t.id DESC LIMIT $${a.length}`,
      a
    )
    if (!rows.length) return
    yield rows.map((r) => {
      const kit = r.item_type === 'kit'
      return {
        date: r.d,
        time: r.tm,
        type: r.type,
        sku: r.sku,
        item: r.item,
        line: r.component_id ? 'Kit piece' : kit ? 'Whole kit' : 'Item',
        piece: text(r.piece),
        qty: kit ? num(r.quantity) : num(r.unit_quantity),
        unit: kit ? (r.component_id ? 'pcs' : 'sets') : text(r.unit),
        baseQty: num(r.quantity),
        baseUnit: kit ? (r.component_id ? 'pcs' : 'sets') : text(r.base_unit),
        source: text(r.source),
        event: text(r.event),
        period: PERIOD_LABEL[r.event_phase] || '',
        vendor: text(r.vendor),
        recipient: text(r.recipient),
        department: text(r.department),
        by: text(r.performed_by),
        notes: text(r.notes),
        id: r.id,
      }
    })
    if (rows.length < BATCH) return
    const last = rows[rows.length - 1]
    cursor = { created: last.created_raw, id: last.id }
  }
}

/**
 * Stock receipts (type = 'receive') for the "Receipt history" export.
 * Mirrors what the Receive Stock page lists: top-level receipts only (a kit's piece lines are part of
 * their parent), limited to this site, with the same free-text search as that page.
 */
function receiptFilter(p) {
  // search is handled by the receipt-specific clause below (it also matches vendor / who recorded it), and the
  // ledger-only itemType / department filters never applied to receipts: keep ledgerFilter from adding them
  const { args, where } = ledgerFilter({ ...p, type: 'receive', topLevel: true, search: '', itemType: '', department: '' })
  // every word typed must match somewhere, in any order (% _ \\ match literally)
  const wordSql = wordSearchClause(
    args,
    p.search,
    (ph) => `EXISTS (SELECT 1 FROM items si WHERE si.id = t.item_id AND (si.name ILIKE ${ph} OR si.sku ILIKE ${ph}))
        OR EXISTS (SELECT 1 FROM kit_components sk WHERE sk.id = t.component_id AND sk.name ILIKE ${ph})
        OR t.vendor ILIKE ${ph} OR t.recipient ILIKE ${ph} OR t.notes ILIKE ${ph} OR t.performed_by ILIKE ${ph}
        OR COALESCE(t.department,'') ILIKE ${ph} OR COALESCE(t.equipment,'') ILIKE ${ph} OR COALESCE(t.reference,'') ILIKE ${ph}`
  )
  if (wordSql) where.push(wordSql)
  return { args, where }
}

async function* receiptRows(p) {
  const { args, where } = receiptFilter(p)
  let cursor = null
  for (;;) {
    const a = [...args]
    const w = [...where]
    if (cursor) {
      a.push(cursor.created, cursor.id)
      w.push(`(t.created_at, t.id) < ($${a.length - 1}::timestamptz, $${a.length}::uuid)`)
    }
    a.push(BATCH)
    const { rows } = await query(
      `${LEDGER_SELECT} WHERE ${w.join(' AND ')}
       ORDER BY t.created_at DESC, t.id DESC LIMIT $${a.length}`,
      a
    )
    if (!rows.length) return
    yield rows.map((r) => {
      const kit = r.item_type === 'kit'
      return {
        date: r.d,
        time: r.tm,
        sku: r.sku,
        item: r.item,
        line: r.component_id ? 'Kit piece' : kit ? 'Whole kit' : 'Item',
        piece: text(r.piece),
        qty: kit ? num(r.quantity) : num(r.unit_quantity),
        unit: kit ? (r.component_id ? 'pcs' : 'sets') : text(r.unit),
        source: r.source === 'head_office' ? 'Head Office' : r.source === 'department' ? `Department${r.department ? `: ${r.department}` : ''}` : r.source === 'repaired' ? 'Back from repair' : r.source === 'restocked' ? 'Back in stock' : 'Vendor',
        vendor: text(r.vendor),
        equipment: text(r.equipment),
        reference: text(r.reference),
        handedBy: text(r.counterparty),
        by: text(r.performed_by),
        notes: text(r.notes),
        id: r.id,
      }
    })
    if (rows.length < BATCH) return
    const last = rows[rows.length - 1]
    cursor = { created: last.created_raw, id: last.id }
  }
}

/** Receipts stream, so (like the ledger) their overview is one aggregate query. */
async function receiptsOverview(p) {
  const { args, where } = receiptFilter(p)
  const { rows } = await query(
    `SELECT COUNT(*) AS total,
            COUNT(DISTINCT t.item_id) AS items,
            COUNT(*) FILTER (WHERE t.source = 'head_office') AS head_office,
            COUNT(*) FILTER (WHERE COALESCE(t.source, '') NOT IN ('head_office', 'restocked', 'department', 'repaired')) AS vendors,
            COUNT(DISTINCT NULLIF(btrim(t.vendor), '')) AS vendor_names,
            to_char(MIN(t.created_at) AT TIME ZONE $1, 'YYYY-MM-DD') AS first_day,
            to_char(MAX(t.created_at) AT TIME ZONE $1, 'YYYY-MM-DD') AS last_day
     FROM transactions t WHERE ${where.join(' AND ')}`,
    args
  )
  const r = rows[0] || {}
  return [
    stat('Receipts', Number(r.total || 0)),
    stat('Different items', Number(r.items || 0)),
    stat('From head office', Number(r.head_office || 0)),
    stat('From vendors', Number(r.vendors || 0)),
    stat('Different vendors', Number(r.vendor_names || 0)),
    r.first_day ? stat('First receipt', r.first_day) : null,
    r.last_day ? stat('Latest receipt', r.last_day) : null,
  ].filter(Boolean)
}

async function* faultRows(p) {
  const args = [p.tz]
  const where = []
  const add = (sql, v) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)) }
  add('i.site_id = ?', p.siteId)
  if (p.faultStatus !== 'all') add('f.status = ?', p.faultStatus)
  if (p.kind) add('f.kind = ?', p.kind)
  if (p.usability) { add('f.usability = ?', p.usability); where.push("f.kind = 'fault'") }
  if (p.itemId) add('f.item_id = ?', p.itemId)
  if (p.from) add(`f.reported_at >= (?::date)::timestamp AT TIME ZONE $1`, p.from)
  if (p.to) add(`f.reported_at < (?::date + 1)::timestamp AT TIME ZONE $1`, p.to)
  const faultWordSql = wordSearchClause(
    args,
    p.search,
    (ph) => `i.name ILIKE ${ph} OR i.sku ILIKE ${ph} OR f.description ILIKE ${ph} OR kc.name ILIKE ${ph}
      OR f.found_with ILIKE ${ph} OR f.workaround ILIKE ${ph} OR f.returned_by ILIKE ${ph}`
  )
  if (faultWordSql) where.push(faultWordSql)
  const { rows } = await query(
    `SELECT f.*, i.sku, i.name AS item, i.item_type, kc.name AS piece, bu.abbreviation AS base_unit,
            to_char(f.reported_at AT TIME ZONE $1, 'YYYY-MM-DD HH24:MI') AS rep_txt,
            to_char(f.resolved_at AT TIME ZONE $1, 'YYYY-MM-DD HH24:MI') AS res_txt,
            GREATEST(0, EXTRACT(DAY FROM (COALESCE(f.resolved_at, NOW()) - f.reported_at)))::int AS days_open
     FROM item_faults f
     JOIN items i ON i.id = f.item_id
     LEFT JOIN kit_components kc ON kc.id = f.component_id
     LEFT JOIN units bu ON bu.id = i.base_unit_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY f.reported_at DESC, f.id`,
    args
  )
  const RES = { repaired: 'Repaired', replaced: 'Replaced', written_off: 'Written off', no_fault: 'No fault found', found: 'Found and returned' }
  const KIND = { fault: 'Fault', missing: 'Missing', unaccounted: 'Unaccounted' }
  // how a missing / unaccounted record ended (same words as on screen)
  const LOST_RES = { no_fault: 'Recorded in error', replaced: 'Replaced and returned' }
  yield rows.map((r) => ({
    reported: text(r.rep_txt),
    kind: KIND[r.kind] || 'Fault',
    sku: r.sku,
    item: r.item,
    piece: text(r.piece),
    qty: num(r.quantity_affected),
    unit: r.item_type === 'kit' ? (r.component_id ? 'pcs' : 'sets') : text(r.base_unit),
    fault: r.description,
    canIssue: r.kind !== 'fault' ? 'No - not in the store' : r.usability === 'usable' ? 'Yes - usable with fault' : 'No - out of service',
    workaround: text(r.workaround),
    foundWith: text(r.found_with),
    status: r.status === 'open' ? 'Open' : 'Resolved',
    reportedBy: text(r.reported_by),
    resolution: r.resolution ? (r.kind !== 'fault' && LOST_RES[r.resolution]) || RES[r.resolution] || r.resolution : '',
    returnedBy: text(r.returned_by),
    resolutionNotes: text(r.resolution_notes),
    resolved: text(r.res_txt),
    resolvedBy: text(r.resolved_by),
    stock: [
      Number(r.stock_held) > 0 ? `${tidyQty(r.stock_held)} taken off stock` : '',
      Number(r.stock_returned) > 0 ? `${tidyQty(r.stock_returned)} added back` : '',
    ].filter(Boolean).join(', '),
    daysOpen: num(r.days_open),
  }))
}


// ---------------------------------------------------------------------------------------
// Report overview: the headline figures printed above the table (CSV top block / PDF tiles)
// ---------------------------------------------------------------------------------------

const fmtN = (v) => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })
const stat = (label, value) => ({ label, value: typeof value === 'number' ? fmtN(value) : text(value) })
const distinct = (list) => new Set(list.map((x) => String(x ?? '').trim().toLowerCase()).filter(Boolean)).size
const countBy = (rows, fn) => rows.filter(fn).length

const OVERVIEWS = {
  inventory: (rows) => {
    const kits = rows.filter((r) => r.type === 'kit')
    return [
      stat('Total SKUs in store', rows.length),
      stat('Consumables', countBy(rows, (r) => r.type === 'consumable')),
      stat('Reusable items', countBy(rows, (r) => r.type === 'reusable')),
      stat('Kits', kits.length),
      stat('Categories', distinct(rows.map((r) => r.category))),
      stat('Low stock (at/below reorder)', countBy(rows, (r) => r.status === 'Low')),
      stat('Out of stock', countBy(rows, (r) => Number(r.available) <= 0)),
      stat('Items currently issued out', countBy(rows, (r) => Number(r.outstanding) > 0)),
    ]
  },
  'low-stock': (rows) => [
    stat('Items to reorder', rows.length),
    stat('Out of stock', countBy(rows, (r) => Number(r.available) <= 0)),
    stat('Categories affected', distinct(rows.map((r) => r.category))),
  ],
  'kit-contents': (rows) => [
    stat('Kits', distinct(rows.map((r) => r.sku))),
    stat('Pieces listed', rows.length),
    stat('Pieces in store', rows.reduce((n, r) => n + Number(r.inStore || 0), 0)),
    stat('Pieces currently out', rows.reduce((n, r) => n + Number(r.out || 0), 0)),
  ],
  outstanding: (rows) => {
    const dates = rows.map((r) => r.lastIssued).filter(Boolean).sort()
    return [
      stat('Recipients holding stock', distinct(rows.map((r) => r.recipient))),
      stat('Departments', distinct(rows.map((r) => r.department))),
      stat('Outstanding lines', rows.length),
      stat('Different items', distinct(rows.map((r) => r.sku))),
      dates.length ? stat('Oldest issue still out', dates[0].slice(0, 10)) : null,
    ].filter(Boolean)
  },
  events: (rows) => [
    stat('Events', rows.length),
    stat('Upcoming', countBy(rows, (r) => r.status === 'upcoming')),
    stat('Active', countBy(rows, (r) => r.status === 'active')),
    stat('Completed', countBy(rows, (r) => r.status === 'completed')),
    stat('Stock transactions', rows.reduce((n, r) => n + Number(r.txns || 0), 0)),
  ],
  'event-usage': (rows) => [
    stat('Events covered', distinct(rows.map((r) => r.event))),
    stat('Different items', distinct(rows.map((r) => r.sku))),
    stat('Usage lines', rows.length),
  ],
  faults: (rows) => {
    const open = rows.filter((r) => r.status === 'Open')
    return [
      stat('Records', rows.length),
      stat('Open', open.length),
      stat('Resolved / returned', rows.length - open.length),
      stat('Open faults - out of service', countBy(open, (r) => r.kind === 'Fault' && String(r.canIssue).startsWith('No'))),
      stat('Open - missing', countBy(open, (r) => r.kind === 'Missing')),
      stat('Open - unaccounted', countBy(open, (r) => r.kind === 'Unaccounted')),
      stat('Items affected', distinct(rows.map((r) => r.sku))),
      open.length ? stat('Oldest open (days)', Math.max(...open.map((r) => Number(r.daysOpen || 0)))) : null,
    ].filter(Boolean)
  },
  units: (rows) => [
    stat('Units defined', rows.length),
    stat('Base units', countBy(rows, (r) => r.base === 'Yes')),
    stat('Unit assignments to items', rows.reduce((n, r) => n + Number(r.items || 0), 0)),
  ],
  users: (rows) => [
    stat('Accounts', rows.length),
    stat('Admins', countBy(rows, (r) => r.role === 'admin')),
    stat('Managers', countBy(rows, (r) => r.role === 'manager')),
    stat('Staff', countBy(rows, (r) => r.role === 'staff')),
  ],
}

// ---------------------------------------------------------------------------------------
// Department history: one filter shared by the on-screen report (routes/transactions.js) and its export,
// so the numbers on screen and in the file always agree.
// ---------------------------------------------------------------------------------------

/** FROM + joins every department-history query uses (the filter below may reference t, i, kc and e). */
export const DEPT_HISTORY_FROM = `FROM transactions t
  JOIN items i ON i.id = t.item_id
  LEFT JOIN kit_components kc ON kc.id = t.component_id
  LEFT JOIN events e ON e.id = t.event_id`

/**
 * WHERE parts for issues and returns of one site. `$1` is the site; further placeholders follow in `params`.
 * Whole-kit piece lines (parent_txn_id) are left out: the kit line already stands for them.
 * Search: every word typed must match somewhere (item, SKU, kit piece, recipient, department, event, notes,
 * who recorded it), in any order.
 */
export function departmentHistoryFilter({ siteId, from, to, tz = 'UTC', type, itemType, department, search }) {
  const params = [siteId]
  const conditions = [
    't.item_id IN (SELECT id FROM items WHERE site_id = $1)',
    `t.type IN ('issue', 'return')`,
    `COALESCE(t.source, '') NOT IN ('disposed', 'exchanged', 'repair', 'faulty', 'missing', 'unaccounted')`, // written off / at the repairer / faulty / missing = not issued to a department
    't.parent_txn_id IS NULL',
  ]
  const add = (sql, ...vals) => {
    const refs = vals.map((v) => { params.push(v); return `$${params.length}` })
    conditions.push(sql.replace(/\?/g, () => refs.shift()))
  }
  if (from) add('t.created_at >= (?::date)::timestamp AT TIME ZONE ?', from, tz)
  if (to) add('t.created_at < (?::date + 1)::timestamp AT TIME ZONE ?', to, tz)
  if (type) add('t.type = ?', type)
  if (itemType) add('i.item_type = ?', itemType)
  if (department === NO_DEPARTMENT) conditions.push(`btrim(COALESCE(t.department, '')) = ''`)
  else if (department) add(`lower(btrim(COALESCE(t.department, ''))) = lower(btrim(?))`, department)
  const words = wordSearchClause(
    params,
    search || '',
    (ph) => `i.name ILIKE ${ph} OR i.sku ILIKE ${ph} OR COALESCE(kc.name,'') ILIKE ${ph}
      OR COALESCE(t.recipient,'') ILIKE ${ph} OR COALESCE(t.department,'') ILIKE ${ph}
      OR COALESCE(e.name,'') ILIKE ${ph} OR COALESCE(t.notes,'') ILIKE ${ph} OR COALESCE(t.performed_by,'') ILIKE ${ph}`
  )
  if (words) conditions.push(words)
  return { conditions, params, where: `WHERE ${conditions.join(' AND ')}` }
}

async function* departmentHistoryRows(p) {
  const f = departmentHistoryFilter(p)
  let cursor = null
  for (;;) {
    const a = [...f.params, p.tz]
    const tz = `$${a.length}`
    const w = [...f.conditions]
    if (cursor) {
      a.push(cursor.created, cursor.id)
      w.push(`(t.created_at, t.id) < ($${a.length - 1}::timestamptz, $${a.length}::uuid)`)
    }
    a.push(BATCH)
    const { rows } = await query(
      `SELECT t.id, t.type, t.quantity, t.unit_quantity, t.source, t.recipient, t.department, t.notes,
              t.performed_by, t.component_id, t.created_at::text AS created_raw,
              to_char(t.created_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS d,
              to_char(t.created_at AT TIME ZONE ${tz}, 'HH24:MI:SS') AS tm,
              i.sku, i.name AS item, i.item_type, u.abbreviation AS unit, kc.name AS piece, e.name AS event
       ${DEPT_HISTORY_FROM}
       LEFT JOIN units u ON u.id = t.unit_id
       WHERE ${w.join(' AND ')}
       ORDER BY t.created_at DESC, t.id DESC LIMIT $${a.length}`,
      a
    )
    if (!rows.length) return
    yield rows.map((r) => {
      const kit = r.item_type === 'kit'
      return {
        date: r.d,
        time: r.tm,
        type: r.type,
        stockType: r.item_type,
        sku: r.sku,
        item: r.item,
        piece: text(r.piece),
        qty: kit ? num(r.quantity) : num(r.unit_quantity),
        unit: kit ? (r.component_id ? 'pcs' : 'sets') : text(r.unit),
        recipient: text(r.recipient),
        department: text(r.department),
        source: text(r.source),
        event: text(r.event),
        by: text(r.performed_by),
        notes: text(r.notes),
      }
    })
    if (rows.length < BATCH) return
    const last = rows[rows.length - 1]
    cursor = { created: last.created_raw, id: last.id }
  }
}

async function departmentHistoryOverview(p) {
  const f = departmentHistoryFilter(p)
  const { rows } = await query(
    `SELECT COUNT(*) AS total,
            COUNT(*) FILTER (WHERE t.type = 'issue') AS issues,
            COUNT(*) FILTER (WHERE t.type = 'return') AS returns,
            COUNT(DISTINCT NULLIF(lower(btrim(t.department)), '')) AS departments,
            COUNT(DISTINCT t.item_id) AS items,
            COUNT(DISTINCT NULLIF(btrim(t.recipient), '')) AS recipients
     ${DEPT_HISTORY_FROM} ${f.where}`,
    f.params
  )
  const r = rows[0] || {}
  return [
    stat('Lines', Number(r.total || 0)),
    stat('Issue lines', Number(r.issues || 0)),
    stat('Return lines', Number(r.returns || 0)),
    stat('Departments', Number(r.departments || 0)),
    stat('Different items', Number(r.items || 0)),
    stat('Recipients', Number(r.recipients || 0)),
  ]
}

/** The ledger can be huge and streams, so its overview is one aggregate query instead of a pass over the rows. */
async function ledgerOverview(p) {
  const { args, where } = ledgerFilter(p)
  const { rows } = await query(
    `SELECT COUNT(*) AS total,
            COUNT(*) FILTER (WHERE t.type = 'receive' AND COALESCE(t.source, '') <> 'restocked') AS receives,
            COUNT(*) FILTER (WHERE t.type = 'issue' AND COALESCE(t.source, '') NOT IN ('faulty', 'missing', 'unaccounted')) AS issues,
            COUNT(*) FILTER (WHERE t.type = 'return') AS returns,
            COUNT(*) FILTER (WHERE COALESCE(t.source, '') IN ('faulty', 'missing', 'unaccounted', 'restocked')) AS register_lines,
            COUNT(DISTINCT t.item_id) AS items,
            COUNT(DISTINCT NULLIF(btrim(t.recipient), '')) AS recipients,
            to_char(MIN(t.created_at) AT TIME ZONE $1, 'YYYY-MM-DD') AS first_day,
            to_char(MAX(t.created_at) AT TIME ZONE $1, 'YYYY-MM-DD') AS last_day
     FROM transactions t
     JOIN items i ON i.id = t.item_id
     LEFT JOIN kit_components kc ON kc.id = t.component_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`,
    args
  )
  const r = rows[0] || {}
  return [
    stat('Transactions', Number(r.total || 0)),
    stat('Received', Number(r.receives || 0)),
    stat('Issued', Number(r.issues || 0)),
    stat('Returned', Number(r.returns || 0)),
    // stock taken off / added back from Faults & Missing: counted in Transactions, but not as received or issued
    Number(r.register_lines || 0) > 0 ? stat('Faults & Missing stock lines', Number(r.register_lines)) : null,
    stat('Different items', Number(r.items || 0)),
    stat('Recipients', Number(r.recipients || 0)),
    r.first_day ? stat('First movement', r.first_day) : null,
    r.last_day ? stat('Latest movement', r.last_day) : null,
  ].filter(Boolean)
}

/**
 * Headline figures for a report. `rows` are every row the report will contain (before any column choice);
 * the ledger passes nothing because it streams. Never throws: an overview problem must not block a download.
 */
export async function buildOverview(id, params, rows) {
  try {
    if (id === 'transactions') return await ledgerOverview(params)
    if (id === 'department-history') return await departmentHistoryOverview(params)
    if (id === 'receipts') return await receiptsOverview(params)
    if (id === 'audit-log') return await auditOverview(params)
    const fn = OVERVIEWS[id]
    return fn && rows ? fn(rows) : []
  } catch (e) {
    console.error('[export] overview failed', e)
    return []
  }
}

/** Plain-language list of the filters that shaped a report (only the ones that report supports). */
export function describeFilters(dataset, p) {
  const has = (f) => dataset.filters?.includes(f)
  const out = []
  if (has('search') && p.search) out.push(`Search: "${p.search}"`)
  if (has('category') && p.category) out.push(`Category: ${p.category}`)
  if (has('itemType') && p.itemType) out.push(`Item type: ${p.itemType}`)
  if (has('department') && p.department) out.push(`Department: ${p.department}`)
  if ((has('type') || dataset.showType) && p.type) out.push(`Transaction type: ${p.type}`)
  if (has('status') && p.status) out.push(`Status: ${p.status}`)
  if (has('outType') && p.outType && p.outType !== 'expected') out.push(`Stock type: ${p.outType}`)
  if (has('faultStatus') && p.faultStatus !== 'all') out.push(`Fault status: ${p.faultStatus}`)
  if (has('kind') && p.kind) out.push(`Type: ${p.kind}`)
  if (has('usability') && p.usability) out.push(`Usability: ${p.usability}`)
  if (has('range') && (p.from || p.to)) out.push(`${dataset.rangeLabel || 'Date range'}: ${p.from || 'start'} to ${p.to || 'today'}`)
  if (has('audit')) {
    if (p.category) out.push(`Area: ${AUDIT_CATEGORIES[p.category] || p.category}`)
    if (p.action) out.push(`Action: ${ACTIONS[p.action]?.label || p.action}`)
    if (p.actor) out.push('One person only')
    if (p.entityType) out.push(`Record type: ${p.entityType}`)
    if (p.entityId) out.push('One record only')
    if (p.outcome) out.push(`Outcome: ${p.outcome === 'failure' ? 'failed attempts' : 'completed'}`)
  }
  if (p.lowStock) out.push('Low stock only')
  return out.length ? out : ['None (all records)']
}

export const DATASETS = {
  inventory: {
    title: 'Inventory',
    description: 'Every item with stock on hand, what is out on issue, reorder level and location.',
    group: 'Stock',
    filters: ['search', 'category', 'itemType'],
    columns: [
      col('sku', 'SKU'), col('name', 'Name'), col('category', 'Category'), col('type', 'Type'),
      col('available', 'Available Qty'), col('outstanding', 'Issued Out'), col('total', 'Total Qty'),
      col('unit', 'Unit'), col('reorder', 'Reorder Level'), col('status', 'Status'),
      col('location', 'Location'), col('loose', 'Loose Pieces (kits)'), col('description', 'Description'),
      col('created', 'Created'), col('updated', 'Last Updated'),
    ],
    rows: inventoryRows,
  },
  'low-stock': {
    title: 'Low stock / reorder list',
    description: 'Items at or below their reorder level (items with no reorder level set are not listed).',
    group: 'Stock',
    filters: ['category'],
    columns: [
      col('sku', 'SKU'), col('name', 'Name'), col('category', 'Category'), col('type', 'Type'),
      col('available', 'Available Qty'), col('reorder', 'Reorder Level'), col('unit', 'Unit'),
      col('location', 'Location'),
    ],
    rows: lowStockRows,
  },
  'kit-contents': {
    title: 'Tool kit contents',
    description: 'Every piece inside each kit: per set, loose, in store and currently out.',
    group: 'Stock',
    filters: ['search'],
    columns: [
      col('sku', 'Kit SKU'), col('kit', 'Kit'), col('piece', 'Piece'), col('perSet', 'Per Set'),
      col('loose', 'Loose'), col('inStore', 'In Store (pcs)'), col('out', 'Out (pcs)'), col('notes', 'Notes'),
    ],
    rows: kitRows,
  },
  outstanding: {
    title: 'Stock currently out',
    description: 'Who has what: reusable items, kits and (optionally) consumables not yet returned.',
    group: 'Movements',
    filters: ['outType', 'search'],
    columns: [
      col('recipient', 'Recipient'), col('department', 'Department'), col('sku', 'SKU'), col('item', 'Item'),
      col('type', 'Type'), col('outstanding', 'Outstanding'), col('unit', 'Unit'),
      col('pieces', 'Pieces Out (kits)'), col('pieceList', 'Pieces'), col('lastIssued', 'Last Issued'),
    ],
    rows: outstandingRows,
  },
  transactions: {
    title: 'Transaction ledger',
    description: 'Every receive, issue and return, newest first. Filter by date, type, stock type or department.',
    group: 'Movements',
    filters: ['range', 'type', 'itemType', 'department', 'search'],
    columns: [
      col('date', 'Date'), col('time', 'Time'), col('type', 'Type'), col('sku', 'SKU'), col('item', 'Item'),
      col('line', 'Line'), col('piece', 'Kit Piece'), col('qty', 'Quantity'), col('unit', 'Unit'),
      col('baseQty', 'Quantity (base)'), col('baseUnit', 'Base Unit'), col('source', 'Source'),
      col('event', 'Event'), col('period', 'Event Period'), col('vendor', 'Vendor'), col('recipient', 'Recipient'),
      col('department', 'Department'), col('by', 'Performed By'), col('notes', 'Notes'),
      col('id', 'Transaction ID'),
    ],
    pdfDefault: [
      'date', 'time', 'type', 'sku', 'item', 'line', 'piece', 'qty', 'unit', 'source',
      'event', 'vendor', 'recipient', 'department', 'by', 'notes',
    ],
    rows: ledgerRows,
    streams: true,
  },
  'department-history': {
    title: 'Department history',
    description: 'What departments collected and returned: issues and returns (a whole kit counts once). Filter by date, department, stock type or search.',
    group: 'Movements',
    filters: ['range', 'itemType', 'department', 'search'],
    showType: true, // the movement (issue / return) is chosen on the Department History page
    columns: [
      col('date', 'Date'), col('time', 'Time'), col('type', 'Movement'), col('stockType', 'Stock Type'),
      col('sku', 'SKU'), col('item', 'Item'), col('piece', 'Kit Piece'), col('qty', 'Quantity'), col('unit', 'Unit'),
      col('recipient', 'Recipient'), col('department', 'Department'), col('source', 'Source'),
      col('event', 'Event'), col('by', 'Performed By'), col('notes', 'Notes'),
    ],
    pdfDefault: ['date', 'type', 'stockType', 'item', 'piece', 'qty', 'unit', 'recipient', 'department', 'source', 'by'],
    rows: departmentHistoryRows,
    streams: true,
  },
  receipts: {
    title: 'Receipt history',
    description: 'Every stock receipt (from head office, a vendor or a department), newest first. Filter by date, item or search.',
    group: 'Movements',
    filters: ['range', 'search'],
    columns: [
      col('date', 'Date'), col('time', 'Time'), col('sku', 'SKU'), col('item', 'Item'),
      col('line', 'Line'), col('piece', 'Kit Piece'), col('qty', 'Quantity'), col('unit', 'Unit'),
      col('source', 'Received From'), col('vendor', 'Vendor'),
      col('equipment', 'Equipment (recovered parts)'), col('reference', 'Reference'), col('handedBy', 'Handed In By'),
      col('by', 'Recorded By'), col('notes', 'Notes'), col('id', 'Transaction ID'),
    ],
    pdfDefault: ['date', 'time', 'sku', 'item', 'line', 'piece', 'qty', 'unit', 'source', 'vendor', 'by', 'notes'],
    rows: receiptRows,
    streams: true,
  },
  events: {
    title: 'Events',
    description: 'All events with dates, status and number of stock transactions.',
    group: 'Events',
    filters: ['range', 'status'],
    rangeLabel: 'Event start date',
    columns: [
      col('name', 'Event'), col('status', 'Status'), col('location', 'Location'), col('start', 'Start Date'),
      col('end', 'End Date'), col('txns', 'Stock Transactions'), col('description', 'Description'),
    ],
    rows: eventRows,
  },
  'event-usage': {
    title: 'Stock used per event',
    description: 'Issued, returned and net quantity of each item for every event.',
    group: 'Events',
    filters: ['range'],
    columns: [
      col('event', 'Event'), col('start', 'Event Start'), col('sku', 'SKU'), col('item', 'Item'),
      col('issued', 'Issued'), col('returned', 'Returned'), col('net', 'Net Used'),
      col('received', 'Received'), col('unit', 'Unit'),
    ],
    rows: eventUsageRows,
  },
  faults: {
    title: 'Faults, missing & unaccounted register',
    description: 'Every reported fault, missing or unaccounted item or kit piece: what is wrong, whether it can still be issued (and how), who reported it, and how it ended (repaired, found, replaced, returned or written off).',
    group: 'Faults',
    filters: ['range', 'faultStatus', 'kind', 'usability', 'search'],
    rangeLabel: 'Reported between',
    columns: [
      col('reported', 'Reported'), col('kind', 'Type'), col('sku', 'SKU'), col('item', 'Item'), col('piece', 'Kit Piece'),
      col('qty', 'Qty Affected'), col('unit', 'Unit'), col('fault', 'Fault'), col('canIssue', 'Can Be Issued?'),
      col('workaround', 'Workaround / How To Use'), col('foundWith', 'Found / Last Seen With'), col('status', 'Status'),
      col('reportedBy', 'Reported By'), col('resolution', 'Resolution'), col('resolutionNotes', 'Resolution Notes'),
      col('returnedBy', 'Returned By'), col('resolved', 'Resolved'), col('resolvedBy', 'Resolved By'), col('stock', 'Stock'), col('daysOpen', 'Days Open'),
    ],
    rows: faultRows,
  },
  units: {
    title: 'Units of measurement',
    description: 'Units, their conversion factors and how many items use each.',
    group: 'Setup',
    filters: [],
    columns: [
      col('name', 'Unit'), col('abbr', 'Abbreviation'), col('factor', 'Conversion Factor'),
      col('base', 'Base Unit'), col('items', 'Items Using It'),
    ],
    rows: unitRows,
  },
  users: {
    title: 'Users',
    description: 'Accounts and roles (no passwords).',
    group: 'Setup',
    adminOnly: true,
    sensitive: true,
    companyWide: true,
    filters: [],
    columns: [col('name', 'Name'), col('username', 'Username'), col('role', 'Role'), col('site', 'Site'), col('created', 'Created')],
    rows: userRows,
  },
  'audit-log': {
    title: 'Audit log',
    description: 'Who changed what and when: every admin and manager change (users, items, sites, stock counts, backups…).',
    group: 'Setup',
    adminOnly: true,
    sensitive: true,
    companyWide: true,
    filters: ['range', 'search', 'audit'],
    rangeLabel: 'Date of change',
    columns: [
      col('when', 'When'), col('who', 'Who'), col('username', 'Username'), col('role', 'Role'), col('action', 'Action'),
      col('category', 'Area'), col('outcome', 'Outcome'), col('recordType', 'Record type'), col('record', 'Record'),
      col('site', 'Site'), col('summary', 'What happened'), col('changes', 'Changes (before → after)'), col('ip', 'IP address'),
      col('id', 'Entry ID'),
    ],
    pdfDefault: ['when', 'who', 'role', 'action', 'record', 'summary', 'changes'],
    rows: auditRows,
    streams: true,
  },
}

/** What the Reports & Exports page may list for this user. */
export function catalog(isAdmin) {
  return Object.entries(DATASETS)
    .filter(([, d]) => isAdmin || !d.adminOnly)
    .map(([id, d]) => ({
      id,
      title: d.title,
      description: d.description,
      group: d.group,
      filters: d.filters,
      rangeLabel: d.rangeLabel || 'Date range',
      columns: d.columns.map((c) => c.label), // kept for older clients
      columnDefs: d.columns.map((c) => ({ key: c.key, label: c.label })),
      pdfDefault: d.pdfDefault || null, // columns pre-selected for PDF when the user has not chosen any
    }))
}

/**
 * Narrow a dataset's columns to the ones the caller asked for (`columns=sku,item,notes`).
 * Keeps the dataset's own column order, ignores duplicates, and rejects unknown keys so a typo
 * is a clear 400 instead of a silently empty report. No/blank value = all columns (unchanged behaviour).
 */
export function pickColumns(dataset, requested) {
  const raw = Array.isArray(requested) ? requested.join(',') : requested
  if (raw == null || String(raw).trim() === '') return dataset.columns
  const wanted = new Set(String(raw).split(',').map((k) => k.trim()).filter(Boolean))
  if (wanted.size > 100) throw bad('Too many columns requested')
  const known = new Set(dataset.columns.map((c) => c.key))
  for (const k of wanted) if (!known.has(k)) throw bad(`Unknown column "${k.slice(0, 40)}"`)
  const cols = dataset.columns.filter((c) => wanted.has(c.key))
  if (!cols.length) throw bad('Choose at least one column')
  return cols
}

// ---------------------------------------------------------------------------------------
// Whole-database JSON export (admin) – for portability / analysis, not a restore file
// ---------------------------------------------------------------------------------------

const FULL_TABLES = [
  ['sites', 'SELECT * FROM sites ORDER BY created_at, id'],
  ['units', 'SELECT * FROM units ORDER BY created_at, id'],
  ['events', 'SELECT * FROM events ORDER BY created_at, id'],
  ['items', 'SELECT * FROM items ORDER BY created_at, id'],
  ['item_units', 'SELECT * FROM item_units ORDER BY item_id, unit_id'],
  ['item_faults', 'SELECT * FROM item_faults ORDER BY reported_at, id'],
  ['kit_components', 'SELECT * FROM kit_components ORDER BY kit_id, position, id'],
  ['app_settings', 'SELECT key, value, updated_at FROM app_settings ORDER BY key'],
  ['categories', 'SELECT * FROM categories ORDER BY lower(name), id'],
  ['recipients', 'SELECT * FROM recipients ORDER BY lower(name), id'],
  // password hashes never leave the database
  ['users', 'SELECT id, username, name, role, site_id, created_at FROM users ORDER BY created_at, id'],
]

/** Yields JSON text chunks for the whole database. */
export async function* fullExportChunks() {
  yield `{"exportedAt":${JSON.stringify(new Date().toISOString())},"format":"inventory-full-export","version":1,"tables":{`
  for (const [name, sql] of FULL_TABLES) {
    const { rows } = await query(sql)
    yield `${JSON.stringify(name)}:${JSON.stringify(rows)},`
  }
  // the ledger can be large: stream it in batches, oldest first
  yield '"transactions":['
  let cursor = null
  let first = true
  for (;;) {
    const { rows } = await query(
      `SELECT t.*, t.created_at::text AS created_raw FROM transactions t
       ${cursor ? 'WHERE (t.created_at, t.id) > ($1::timestamptz, $2::uuid)' : ''}
       ORDER BY t.created_at, t.id LIMIT ${BATCH}`,
      cursor ? [cursor.created, cursor.id] : []
    )
    if (!rows.length) break
    const out = rows.map(({ created_raw, ...r }) => JSON.stringify(r)).join(',')
    yield (first ? '' : ',') + out
    first = false
    if (rows.length < BATCH) break
    cursor = { created: rows[rows.length - 1].created_raw, id: rows[rows.length - 1].id }
  }
  yield ']'
  // the audit trail only ever grows, so it streams in batches too, oldest first
  yield ',"audit_log":['
  let acur = null
  let afirst = true
  for (;;) {
    const { rows } = await query(
      `SELECT a.*, a.occurred_at::text AS at_raw FROM audit_log a
       ${acur ? 'WHERE (a.occurred_at, a.id) > ($1::timestamptz, $2::uuid)' : ''}
       ORDER BY a.occurred_at, a.id LIMIT ${BATCH}`,
      acur ? [acur.at, acur.id] : []
    )
    if (!rows.length) break
    yield (afirst ? '' : ',') + rows.map(({ at_raw, ...r }) => JSON.stringify(r)).join(',')
    afirst = false
    if (rows.length < BATCH) break
    acur = { at: rows[rows.length - 1].at_raw, id: rows[rows.length - 1].id }
  }
  yield ']}}'
}

// ---------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------

/**
 * One CSV cell, RFC 4180 style, and safe to open in a spreadsheet: text that would be run
 * as a formula (= + - @ tab CR at the start) is defused with a leading apostrophe.
 */
export function csvCell(v) {
  if (v == null) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  if (v instanceof Date) return v.toISOString()
  let s = String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const csvLine = (cells) => `${cells.map(csvCell).join(',')}\r\n`
