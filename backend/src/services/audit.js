/**
 * Audit trail for admin / manager operations: who changed what, when, from where.
 *
 * Design rules (why it looks the way it does)
 *  - APPEND-ONLY. Rows are only ever inserted (the database refuses UPDATE / DELETE / TRUNCATE, see db/schema.js).
 *  - ATOMIC. Pass the transaction's client to recordAudit() and the entry commits (or rolls back) together with the change:
 *    there is never a change without its record, nor a record of a change that did not happen. An audit write that fails
 *    inside a transaction fails the whole operation on purpose (fail closed).
 *  - SELF-CONTAINED. The person, site and thing changed are copied in as text, so the record still reads correctly after
 *    the user, site or item is renamed or deleted.
 *  - NO SECRETS. Only whitelisted fields are ever diffed, and sanitize() additionally drops anything that looks like a
 *    password / token / hash / recovery code, so a careless caller cannot leak one into the log.
 *  - ONE VOCABULARY. Every action is declared once in ACTIONS (label + category). The screen's filters, the export and the
 *    tests all read that list; an undeclared action is a programming error and throws.
 */
import { query as poolQuery } from '../db/pool.js'
import { isCalendarDate, wordSearchClause, isUuid, intParam } from '../middleware/validate.js'
import { isAdmin } from './accounts.js'

// ---- who may read the trail ---------------------------------------------------------------------------------------------
// Administrators only. Managers perform audited actions themselves (approvals, holds), so letting them read - or judge -
// the trail would let them review their own work. To open it to managers later, change this one function (and the
// matching frontend/src/utils/permissions.js helper).
export const canViewAudit = (role) => isAdmin(role)

// ---- vocabulary ---------------------------------------------------------------------------------------------------------
export const CATEGORIES = {
  users: 'Users & access',
  sites: 'Sites',
  items: 'Items',
  catalogue: 'Categories & units',
  events: 'Events',
  stock: 'Stock records',
  counts: 'Stock counts',
  people: 'Recipients',
  faults: 'Faults',
  settings: 'Settings',
  backups: 'Backups & data',
}

const A = (category, label) => ({ category, label })

export const ACTIONS = {
  // users & access (administrators)
  'user.created': A('users', 'Account created'),
  'user.updated': A('users', 'Account changed (role, name or site)'),
  'user.password_reset': A('users', 'Password reset by an admin'),
  'user.deleted': A('users', 'Account removed'),
  'user.confirm_failed': A('users', 'Wrong admin password when confirming a change'),
  'auth.credentials_changed': A('users', 'Own username / password changed (admin or manager)'),
  'auth.recovery_codes_generated': A('users', 'Recovery codes generated'),
  'auth.recovery_used': A('users', 'Password reset with a recovery code'),
  // sites
  'site.created': A('sites', 'Site created'),
  'site.updated': A('sites', 'Site changed'),
  'site.deleted': A('sites', 'Site deleted'),
  // items
  'item.updated': A('items', 'Item edited'),
  'item.deleted': A('items', 'Item deleted'),
  'item.hold_changed': A('items', 'Item issue hold changed'),
  'item.base_unit_changed': A('items', 'Item base unit changed (history converted)'),
  'item.imported': A('items', 'Items imported from a spreadsheet'),
  // categories & units
  'category.renamed': A('catalogue', 'Category renamed / merged'),
  'category.deleted': A('catalogue', 'Category deleted'),
  'category.hold_changed': A('catalogue', 'Category issue hold changed'),
  'category.tracking_changed': A('catalogue', 'Category recovered-parts tracking changed'),
  'unit.created': A('catalogue', 'Unit created'),
  'unit.updated': A('catalogue', 'Unit changed'),
  'unit.deleted': A('catalogue', 'Unit deleted'),
  // events
  'event.updated': A('events', 'Event edited'),
  'event.deleted': A('events', 'Event deleted'),
  'event.requests_updated': A('events', 'Event stock request list changed'),
  // stock records
  'ledger.deleted': A('stock', 'Ledger entry deleted (stock corrected)'),
  'ledger.updated': A('stock', 'Ledger entry details edited'),
  'ledger.backdated': A('stock', 'Stock recorded as of an earlier date & time'),
  'ledger.retimed': A('stock', 'Ledger entry date & time changed'),
  'ledger.due_date_changed': A('stock', 'Return date changed'),
  'ledger.reassigned': A('stock', 'Issued stock moved between the site and an event (stock unchanged)'),
  'stock.fault_removed': A('stock', 'Stock taken off (Faults & Missing)'),
  'stock.fault_restored': A('stock', 'Stock added back (Faults & Missing)'),
  'parts.cleared': A('stock', 'Recovered parts disposed of / exchanged'),
  'parts.assessed': A('stock', 'Recovered parts assessed'),
  'parts.reissued': A('stock', 'Recovered parts reissued'),
  'parts.sent_for_repair': A('stock', 'Recovered parts sent for repair'),
  'parts.repair_returned': A('stock', 'Recovered parts back from repair'),
  'parts.records_completed': A('stock', 'Recovered-parts records completed'),
  'parts.receipt_updated': A('stock', 'Recovered-parts receipt details completed'),
  // stock counts (manager / admin review)
  'count.line_adjusted': A('counts', 'Count line changed during review'),
  'count.reopened': A('counts', 'Count sent back to counting'),
  'count.closed': A('counts', 'Count approved (stock adjusted)'),
  'count.cancelled': A('counts', 'Count cancelled'),
  // recipients
  'recipient.updated': A('people', 'Recipient edited'),
  'recipient.merged': A('people', 'Recipients merged'),
  'department.renamed': A('people', 'Department renamed / merged'),
  // faults
  'fault.deleted': A('faults', 'Fault record deleted'),
  // settings
  'settings.branding_updated': A('settings', 'Company branding changed'),
  'settings.reminders_updated': A('settings', 'Return reminder setting changed'),
  'settings.cleaning_plan_saved': A('settings', 'Event-planner cleaning plan saved'),
  'settings.cleaning_plan_removed': A('settings', 'Event-planner cleaning plan removed'),
  'planner.activation_sheet_deleted': A('events', 'Event activation sheet deleted'),
  // backups & data
  'backup.created': A('backups', 'Backup created'),
  'backup.uploaded': A('backups', 'Backup uploaded'),
  'backup.downloaded': A('backups', 'Backup downloaded'),
  'backup.restored': A('backups', 'Database restored from a backup'),
  'backup.deleted': A('backups', 'Backup deleted'),
  'export.downloaded': A('backups', 'Sensitive export downloaded'),
}

export const ACTION_LIST = Object.entries(ACTIONS).map(([action, a]) => ({ action, category: a.category, label: a.label }))
export const CATEGORY_LIST = Object.entries(CATEGORIES).map(([id, label]) => ({ id, label }))

export const ENTITY_TYPES = [
  'user', 'site', 'item', 'category', 'unit', 'event', 'ledger', 'count', 'recipient', 'department', 'fault',
  'settings', 'backup', 'export',
]

/** Columns, in the order they are copied when a restore puts newer entries back (see preserveForRestore). */
export const AUDIT_COLUMNS = [
  'id', 'occurred_at', 'actor_id', 'actor_username', 'actor_name', 'actor_role', 'action', 'category', 'outcome',
  'entity_type', 'entity_id', 'entity_label', 'site_id', 'site_name', 'summary', 'changes', 'details', 'ip', 'user_agent',
]

// ---- sanitising ---------------------------------------------------------------------------------------------------------
const SECRET_KEY = /pass(word|wd)?|secret|token|hash|recovery.?code|authorization|cookie/i
const MAX_STRING = 500
const MAX_DEPTH = 4
const MAX_KEYS = 40
const MAX_ARRAY = 25
const MAX_JSON_BYTES = 8000

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/**
 * A JSON-safe, bounded copy of `value`: long strings are cut, deep / huge structures are trimmed, dates become ISO text,
 * and any key that looks like a secret is dropped. Returns null for empty input.
 */
export function sanitize(value, depth = 0) {
  if (value === undefined || value === null) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (typeof value === 'string') return clip(value, MAX_STRING)
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  if (typeof value === 'bigint') return String(value)
  if (depth >= MAX_DEPTH) return '…'
  if (Array.isArray(value)) {
    const out = value.slice(0, MAX_ARRAY).map((v) => sanitize(v, depth + 1))
    if (value.length > MAX_ARRAY) out.push(`… ${value.length - MAX_ARRAY} more`)
    return out
  }
  if (typeof value === 'object') {
    const out = {}
    let n = 0
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k)) continue
      if (++n > MAX_KEYS) break
      const s = sanitize(v, depth + 1)
      if (s !== null || v === null) out[clip(k, 80)] = s
    }
    return out
  }
  return String(value)
}

/** sanitize() plus a hard cap on the stored size, so one odd payload can never bloat the table. */
function boundedJson(value) {
  const s = sanitize(value)
  if (s === null || (typeof s === 'object' && !Array.isArray(s) && !Object.keys(s).length)) return null
  const text = JSON.stringify(s)
  if (text.length <= MAX_JSON_BYTES) return text
  return JSON.stringify({ truncated: true, preview: text.slice(0, 2000) })
}

// ---- diffing ------------------------------------------------------------------------------------------------------------
const isBlank = (v) => v === null || v === undefined || v === ''

/** Normalised for comparison: '' ~ null, "5" ~ 5, dates by instant. */
function comparable(v) {
  if (isBlank(v)) return null
  if (v instanceof Date) return v.toISOString()
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) && !/^0\d/.test(v.trim())) return Number(v)
  if (typeof v === 'string') return v.trim()
  return v
}

/** How a value is stored in `changes`: blank → null, "5.0000" (a database numeric) → 5, everything else as sanitize(). */
function shown(v) {
  if (isBlank(v)) return null
  if (typeof v === 'string' && /^-?\d+\.\d+$/.test(v.trim())) return Number(v)
  return sanitize(v)
}

/**
 * { field: { from, to } } for the whitelisted `fields` whose value differs. `labels` (optional) renames a field for display.
 * Only the listed fields are ever compared, so a column that should never be logged (a hash, a secret) cannot slip in.
 */
export function diffFields(before, after, fields, labels = {}) {
  const out = {}
  for (const f of fields) {
    const a = comparable(before?.[f])
    const b = comparable(after?.[f])
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    out[labels[f] || f] = { from: shown(before?.[f]), to: shown(after?.[f]) }
  }
  return out
}

/** "name, quantity and location" for a summary sentence. */
export function listFields(changes, max = 4) {
  const keys = Object.keys(changes || {})
  if (!keys.length) return ''
  if (keys.length <= max) return keys.length === 1 ? keys[0] : `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]}`
  return `${keys.slice(0, max).join(', ')} and ${keys.length - max} more`
}

// ---- who did it ---------------------------------------------------------------------------------------------------------
/** Actor + request context from an Express request (after authenticate / requireSite). */
export function contextFromReq(req) {
  const u = req?.user || {}
  return {
    actor: { id: u.id || null, username: u.username || null, name: u.name || null, role: u.role || null },
    ip: req?.ip || null,
    userAgent: typeof req?.get === 'function' ? req.get('user-agent') || null : req?.headers?.['user-agent'] || null,
    siteId: req?.siteId || null,
    siteName: req?.site?.name || null,
  }
}

// ---- writing ------------------------------------------------------------------------------------------------------------
/**
 * Record one audit entry.
 *
 * @param db   a pg client INSIDE the operation's transaction (preferred: atomic), or the pool.
 * @param req  the Express request (or a context from contextFromReq / a hand-made { actor, ip } for unauthenticated flows)
 * @param e    { action, summary, entityType?, entityId?, entityLabel?, changes?, details?, outcome?, siteId?, siteName? }
 * @returns    the new row's id
 */
export async function recordAudit(db, req, e) {
  const def = ACTIONS[e?.action]
  if (!def) throw new Error(`recordAudit: unknown action "${e?.action}" (declare it in services/audit.js)`)
  if (!e.summary || typeof e.summary !== 'string') throw new Error('recordAudit: a summary is required')
  if (e.entityType && !ENTITY_TYPES.includes(e.entityType)) throw new Error(`recordAudit: unknown entity type "${e.entityType}"`)
  const ctx = req && req.actor ? req : contextFromReq(req)
  const a = ctx.actor || {}
  const { rows } = await db.query(
    `INSERT INTO audit_log
       (actor_id, actor_username, actor_name, actor_role, action, category, outcome, entity_type, entity_id, entity_label,
        site_id, site_name, summary, changes, details, ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17)
     RETURNING id`,
    [
      isUuid(a.id) ? a.id : null,
      a.username ? clip(String(a.username), 50) : null,
      a.name ? clip(String(a.name), 120) : null,
      a.role ? clip(String(a.role), 20) : null,
      e.action,
      def.category,
      e.outcome === 'failure' ? 'failure' : 'success',
      e.entityType || null,
      e.entityId != null ? clip(String(e.entityId), 120) : null,
      e.entityLabel ? clip(String(e.entityLabel), 300) : null,
      isUuid(e.siteId ?? ctx.siteId) ? e.siteId ?? ctx.siteId : null,
      clip(String(e.siteName ?? ctx.siteName ?? ''), 120) || null,
      clip(e.summary, 600),
      boundedJson(e.changes),
      boundedJson(e.details),
      ctx.ip ? clip(String(ctx.ip), 64) : null,
      ctx.userAgent ? clip(String(ctx.userAgent), 300) : null,
    ]
  )
  return rows[0].id
}

/**
 * For events that cannot share a transaction with the change (a file written to disk, a failed password check, a
 * restore that replaced the database): never throws. A failure is logged loudly instead, so the action itself is not lost.
 */
export async function recordAuditBestEffort(req, e, db = { query: poolQuery }) {
  try {
    return await recordAudit(db, req, e)
  } catch (err) {
    console.error(`[audit] COULD NOT WRITE audit entry ${e?.action}: ${e?.summary}`, err)
    return null
  }
}

// ---- reading ------------------------------------------------------------------------------------------------------------
export const AUDIT_PAGE_MAX = 200

/**
 * WHERE clause + parameters for the audit list and its export, from the (already validated) filter values.
 * `from` / `to` are calendar days in the viewer's time zone `tz`. Search: every word must appear somewhere
 * (summary, person, thing changed, action label), in any order.
 */
export function auditFilter({ from, to, tz = 'UTC', category, action, actor, entityType, entityId, outcome, search } = {}) {
  const params = []
  const where = []
  const add = (sql, v) => {
    params.push(v)
    where.push(sql.replace('?', `$${params.length}`))
  }
  if (from) { params.push(from, tz); where.push(`occurred_at >= ($${params.length - 1}::date)::timestamp AT TIME ZONE $${params.length}`) }
  if (to) { params.push(to, tz); where.push(`occurred_at < ($${params.length - 1}::date + 1)::timestamp AT TIME ZONE $${params.length}`) }
  if (category) add('category = ?', category)
  if (action) add('action = ?', action)
  if (actor) add('actor_id = ?', actor)
  if (entityType) add('entity_type = ?', entityType)
  if (entityId) add('entity_id = ?', entityId)
  if (outcome) add('outcome = ?', outcome)
  const words = wordSearchClause(
    params,
    search,
    (ph) => `summary ILIKE ${ph} OR actor_name ILIKE ${ph} OR actor_username ILIKE ${ph} OR entity_label ILIKE ${ph}
             OR action ILIKE ${ph} OR site_name ILIKE ${ph} OR entity_id ILIKE ${ph}`
  )
  if (words) where.push(`(${words})`)
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', params }
}

/** Validates the query string of GET /api/audit-log (and the export). Throws { status, message } style errors via `bad`. */
export function readAuditQuery(q = {}, bad) {
  const s = (v, n = 100) => String(Array.isArray(v) ? v[0] ?? '' : v ?? '').trim().slice(0, n)
  const f = {
    from: s(q.from, 10), to: s(q.to, 10), tz: s(q.tz, 64) || 'UTC',
    category: s(q.category, 30), action: s(q.action, 60), actor: s(q.actor, 36),
    entityType: s(q.entityType, 30), entityId: s(q.entityId, 120), outcome: s(q.outcome, 10), search: s(q.search, 300),
  }
  for (const k of ['from', 'to']) if (f[k] && !isCalendarDate(f[k])) throw bad(`"${k}" must be a valid date (YYYY-MM-DD)`)
  if (f.from && f.to && f.from > f.to) throw bad('"from" must be on or before "to"')
  if (f.category && !CATEGORIES[f.category]) throw bad('Unknown category')
  if (f.action && !ACTIONS[f.action]) throw bad('Unknown action')
  if (f.actor && !isUuid(f.actor)) throw bad('Invalid person')
  if (f.entityType && !ENTITY_TYPES.includes(f.entityType)) throw bad('Unknown record type')
  if (f.outcome && !['success', 'failure'].includes(f.outcome)) throw bad('Unknown outcome')
  return f
}

export const mapAudit = (r) => ({
  id: r.id,
  at: r.occurred_at instanceof Date ? r.occurred_at.toISOString() : r.occurred_at,
  actor: { id: r.actor_id, username: r.actor_username, name: r.actor_name, role: r.actor_role },
  action: r.action,
  actionLabel: ACTIONS[r.action]?.label || r.action,
  category: r.category,
  categoryLabel: CATEGORIES[r.category] || r.category,
  outcome: r.outcome,
  entityType: r.entity_type,
  entityId: r.entity_id,
  entityLabel: r.entity_label,
  siteId: r.site_id,
  siteName: r.site_name,
  summary: r.summary,
  changes: r.changes || null,
  details: r.details || null,
  ip: r.ip,
  userAgent: r.user_agent,
})

/** One page of entries, newest first, plus the total that matches. */
export async function listAudit(filter, { page = 1, limit = 50 } = {}, db = { query: poolQuery }) {
  const size = intParam(limit, { fallback: 50, min: 1, max: AUDIT_PAGE_MAX })
  const pg = intParam(page, { fallback: 1, min: 1, max: 1e6 })
  const { where, params } = auditFilter(filter)
  const [{ rows }, { rows: total }] = await Promise.all([
    db.query(
      `SELECT * FROM audit_log ${where} ORDER BY occurred_at DESC, id DESC LIMIT ${size} OFFSET ${(pg - 1) * size}`,
      params
    ),
    db.query(`SELECT COUNT(*)::int AS n FROM audit_log ${where}`, params),
  ])
  return { entries: rows.map(mapAudit), total: total[0].n, page: pg, limit: size }
}

/** People who appear in the trail (for the "Who" filter): newest activity first. */
export async function listAuditActors(db = { query: poolQuery }) {
  const { rows } = await db.query(
    `SELECT actor_id, MAX(actor_name) AS name, MAX(actor_username) AS username, MAX(actor_role) AS role,
            COUNT(*)::int AS entries, MAX(occurred_at) AS last_at
     FROM audit_log WHERE actor_id IS NOT NULL
     GROUP BY actor_id ORDER BY MAX(occurred_at) DESC LIMIT 200`
  )
  return rows.map((r) => ({ id: r.actor_id, name: r.name, username: r.username, role: r.role, entries: r.entries }))
}

// ---- surviving a restore ------------------------------------------------------------------------------------------------
const KEEP_TABLE = 'audit_log_before_restore'

/**
 * A restore replaces the whole database with the file's contents, which would silently rewind the trail to the day the
 * backup was taken. Before restoring, copy the trail aside; afterwards mergePreserved() puts back every entry the backup
 * did not have. (Entries are matched by id, so nothing is duplicated.)
 */
export async function preserveForRestore(db = { query: poolQuery }) {
  await mergePreserved(db) // puts back (then drops) any copy an earlier, interrupted restore left behind
  await db.query(`CREATE TABLE ${KEEP_TABLE} AS SELECT ${AUDIT_COLUMNS.join(', ')} FROM audit_log`)
}

/** Returns how many entries had to be put back (0 when the backup already contained them all). */
export async function mergePreserved(db = { query: poolQuery }) {
  const cols = AUDIT_COLUMNS.join(', ')
  const exists = await db.query(`SELECT to_regclass('${KEEP_TABLE}') AS t`)
  if (!exists.rows[0].t) return 0
  const { rowCount } = await db.query(
    `INSERT INTO audit_log (${cols}) SELECT ${cols} FROM ${KEEP_TABLE} ON CONFLICT (id) DO NOTHING`
  )
  await db.query(`DROP TABLE ${KEEP_TABLE}`)
  return rowCount
}
