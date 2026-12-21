/**
 * Recovered parts – a register of parts that came back from departments and are now in the store.
 * A recovered part is NOT assumed to be scrap: it is first assessed, then reused, repaired, exchanged or disposed of.
 *
 * There is NO separate stock. They are ordinary items in a category an administrator has marked "track as recovered
 * parts" (categories.track_returns), moved by the ordinary ledger, so stock always equals receipts minus issues:
 *
 *   received from a department  ->  'receive' source 'department'
 *   assessed                    ->  transactions.assessment on that receipt: { reuse, repair, exchange, dispose }
 *   reissued                    ->  'issue'   source 'reissued', WITH recipient (so it can be returned like any issue)
 *   sent for repair             ->  'issue'   source 'repair', no recipient
 *   back from repair            ->  'receive' source 'repaired' (source_txn_id = the 'repair' line)
 *   disposed of / exchanged     ->  'issue'   source 'disposed' | 'exchanged', no recipient
 *
 * Every outgoing line made here points at the receipt it took from (source_txn_id) and the assessment it used
 * (from_condition), so "which parts are still here, and what was decided about them" is exact.
 *
 * WHAT IS IN STORE. items.quantity is the truth. Each receipt's quantity, less what was explicitly taken from it, is
 * available; the on-hand quantity is made of the newest of those (anything issued another way – older records, the
 * ordinary Issue screen – is assumed to take the oldest first). Stock no receipt explains is "not recorded".
 *
 * ISSUE HOLD. Recording parts as gone, or sending them out for repair, ignores the hold. Reissue ignores a CATEGORY
 * hold (a manager has assessed those parts as reusable) but respects a hold set on the item itself.
 */
import { HttpError, setSets, setLooseMany, recordPieceEvents } from './kits.js'
import { applyStockDelta, roundQty, tidyQty, QTY_EPSILON } from './itemUnits.js'
import { BulkValidationError } from './bulk.js'
import { RECEIVE_SOURCE, canonicalDepartment, readPartsDetails } from './partsDetails.js'
import { isUuid, clean, wordSearchClause, isCalendarDate } from '../middleware/validate.js'
import { ensureRecipient } from './recipients.js'
import { HOLD_JOIN } from './issueHold.js'
import { randomUUID } from 'crypto'

export { RECEIVE_SOURCE }
export const DISPOSAL_KINDS = {
  disposed: 'Disposed of',
  exchanged: 'Exchanged with supplier',
}

/** What an assessment can say about a part. Anything not covered is "unassessed". */
export const CONDITIONS = ['reuse', 'repair', 'exchange', 'dispose']
export const CONDITION_LABELS = {
  unassessed: 'Awaiting assessment', reuse: 'Reusable', repair: 'Needs repair', exchange: 'For exchange', dispose: 'For disposal',
}
/** Ways parts leave the store from the register, and the assessment each one draws on. */
export const OUTCOMES = {
  reissued: { label: 'Reissued', condition: 'reuse' },
  repair: { label: 'Sent for repair', condition: 'repair' },
  exchanged: { label: DISPOSAL_KINDS.exchanged, condition: 'exchange' },
  disposed: { label: DISPOSAL_KINDS.disposed, condition: 'dispose' },
}
export const OUTCOME_SOURCES = Object.keys(OUTCOMES)
export const REPAIRED_SOURCE = 'repaired'
/** A receipt written by Faults & Missing when a found/replaced item is added back: not a batch of recovered parts. */
export const RESTOCKED_SOURCE = 'restocked'
/** Every ledger source the register is built from: only these screens write them, and they can never be edited into another. */
export const REGISTER_SOURCES = [RECEIVE_SOURCE, REPAIRED_SOURCE, ...OUTCOME_SOURCES]
export const MAX_DISPOSAL_LINES = 200
const MAX_LINE_QTY = 1e9
const DAY_MS = 86_400_000
export const NO_DEPARTMENT_LABEL = 'Not recorded'

const round4 = (n) => Math.round(Number(n) * 10000) / 10000

/**
 * Which receipts make up the stock that is on the shelf now.
 * `receipts` are the item's receipts, NEWEST FIRST: [{ qty, ... }]; `stock` is the quantity on hand.
 * Walks from the newest receipt back until `stock` is used up (the oldest were disposed of first).
 * Returns { batches: [{ ...receipt, remaining }], unrecorded } – batches newest first; `unrecorded` is any
 * stock no receipt explains.
 */
export function allocatePending(receipts, stock) {
  let left = roundQty(Math.max(0, Number(stock) || 0))
  const batches = []
  for (const r of receipts) {
    if (left <= QTY_EPSILON) break
    const take = Math.min(left, Number(r.qty) || 0)
    if (take <= QTY_EPSILON) continue
    batches.push({ ...r, remaining: roundQty(take) })
    left = roundQty(left - take)
  }
  return { batches, unrecorded: left > QTY_EPSILON ? tidyQty(left) : 0 }
}

const ageDays = (at, now) => (at ? Math.max(0, Math.floor((now - new Date(at).getTime()) / DAY_MS)) : null)

/**
 * Split what is left of one receipt by assessment. `assessment` holds the totals ever assigned and `used` what has already
 * left under each, so the difference is what is still here; whatever no assessment covers is "unassessed".
 */
export function splitByCondition(remaining, assessment, used) {
  let left = roundQty(remaining)
  const out = {}
  for (const c of CONDITIONS) {
    const want = Math.max(0, roundQty((Number(assessment?.[c]) || 0) - (Number(used?.[c]) || 0)))
    const n = Math.min(left, want)
    out[c] = n > QTY_EPSILON ? roundQty(n) : 0
    left = roundQty(left - out[c])
  }
  out.unassessed = left > QTY_EPSILON ? left : 0
  return out
}

const tidyConditions = (c) => Object.fromEntries(Object.entries(c).filter(([, n]) => n > QTY_EPSILON).map(([k, n]) => [k, tidyQty(n)]))

function sumConditions(batches, unrecorded = 0) {
  const out = { unassessed: roundQty(unrecorded), reuse: 0, repair: 0, exchange: 0, dispose: 0 }
  for (const b of batches) for (const k of Object.keys(out)) out[k] = roundQty(out[k] + (b.conditions?.[k] || 0))
  return out
}

const batchOut = (b, now) => ({
  conditions: tidyConditions(b.conditions || {}),
  id: b.id,
  receivedAt: b.at,
  ageDays: ageDays(b.at, now),
  quantity: tidyQty(b.received ?? b.qty), // what that receipt brought in
  remaining: tidyQty(b.remaining), // how much of it is still waiting
  department: b.department || null,
  equipment: b.equipment || null,
  reference: b.reference || null,
  handedBy: b.counterparty || null,
  receivedBy: b.by || null,
  notes: b.notes || null,
  source: b.source || null,
})

/**
 * The batches (receipts still in store, newest first) of the given items: [{ id, quantity }] -> Map(itemId -> { batches, unrecorded }).
 * Only the receipts that can still be on the shelf are read: newest first, a receipt is needed only while what is available
 * from the NEWER ones adds up to less than the quantity on hand, so the register stays fast as the history grows.
 */
async function loadBatches(db, items) {
  const out = new Map()
  if (!items.length) return out
  const ids = items.map((i) => i.id)
  const { rows: taken } = await db.query(
    // Lines of one request share a timestamp, so ties are broken by the age of the receipt each one took from (the order the
    // parts were drawn in: oldest receipt first), never by the random line id. Otherwise parts that come back would be put
    // back into a different receipt from one run to the next.
    `SELECT t.item_id, t.source_txn_id, t.from_condition, t.source, t.type, t.quantity, t.created_at
     FROM transactions t
     LEFT JOIN transactions rc ON rc.id = t.source_txn_id
     WHERE t.item_id = ANY($1::uuid[])
       AND ((t.type = 'issue' AND (t.source_txn_id IS NOT NULL OR t.source = 'reissued')) OR (t.type = 'return' AND t.source = 'reissued'))
     ORDER BY t.created_at, rc.created_at NULLS LAST, t.id`,
    [ids]
  )
  const takenFrom = new Map() // receipt id -> quantity gone from it
  const used = new Map() // receipt id -> { condition: quantity }
  const reissues = new Map() // item id -> reissue lines, oldest first
  const returned = new Map() // item id -> quantity of reissued parts that came back
  for (const t of taken) {
    const q = Number(t.quantity)
    if (t.type === 'return') { returned.set(t.item_id, (returned.get(t.item_id) || 0) + q); continue }
    if (t.source === 'reissued') reissues.set(t.item_id, [...(reissues.get(t.item_id) || []), { receipt: t.source_txn_id, q }])
    if (!t.source_txn_id) continue
    takenFrom.set(t.source_txn_id, (takenFrom.get(t.source_txn_id) || 0) + q)
    if (t.from_condition) {
      const u = used.get(t.source_txn_id) || {}
      u[t.from_condition] = (u[t.from_condition] || 0) + q
      used.set(t.source_txn_id, u)
    }
  }
  // When did parts of each receipt come back from service? Walk the returns in time order against the reissues, oldest first.
  // Used only to restart the "waiting for a decision" clock; it never changes a quantity.
  const back = new Map() // receipt id -> { qty, at }
  const open = new Map(reissues.size ? [...reissues].map(([k, v]) => [k, v.map((l) => ({ ...l }))]) : [])
  for (const t of taken) {
    if (t.type !== 'return') continue
    let left = Number(t.quantity)
    for (const l of open.get(t.item_id) || []) {
      if (left <= QTY_EPSILON) break
      const n = Math.min(left, l.q)
      if (n <= QTY_EPSILON) continue
      l.q -= n
      left -= n
      if (l.receipt) back.set(l.receipt, { qty: (back.get(l.receipt)?.qty || 0) + n, at: t.created_at })
    }
  }
  // A reissued part that is returned is back in its receipt, but its old "reusable" assessment stays used up:
  // it shows as awaiting assessment, because it has been out in service since it was last looked at.
  for (const [itemId, total] of returned) {
    let left = total
    for (const l of reissues.get(itemId) || []) {
      if (left <= QTY_EPSILON) break
      const n = Math.min(left, l.q)
      if (l.receipt) takenFrom.set(l.receipt, Math.max(0, (takenFrom.get(l.receipt) || 0) - n))
      left -= n
    }
  }

  const { rows: receipts } = await db.query(
    `SELECT r.* FROM (
       SELECT t.id, t.item_id, t.quantity, t.created_at, t.department, t.equipment, t.reference, t.counterparty,
              t.notes, t.performed_by, t.source, t.assessment,
              COALESCE(SUM(GREATEST(t.quantity - COALESCE(o.qty, 0), 0)) OVER (PARTITION BY t.item_id ORDER BY t.created_at DESC, t.id DESC
                                             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer_qty
       FROM transactions t
       LEFT JOIN (SELECT source_txn_id, SUM(quantity) AS qty FROM transactions
                  WHERE item_id = ANY($1::uuid[]) AND type = 'issue' AND source_txn_id IS NOT NULL GROUP BY 1) o ON o.source_txn_id = t.id
       WHERE t.item_id = ANY($1::uuid[]) AND t.type = 'receive' AND t.component_id IS NULL
         AND t.source IS DISTINCT FROM '${RESTOCKED_SOURCE}' -- added back from Faults & Missing: not a new batch of recovered parts
     ) r
     JOIN items i ON i.id = r.item_id
     WHERE r.newer_qty < i.quantity
     ORDER BY r.created_at DESC, r.id DESC`,
    [ids]
  )
  const byItem = new Map()
  for (const r of receipts) {
    if (!byItem.has(r.item_id)) byItem.set(r.item_id, [])
    byItem.get(r.item_id).push({
      id: r.id,
      received: Number(r.quantity),
      qty: Math.max(0, roundQty(Number(r.quantity) - (takenFrom.get(r.id) || 0))),
      at: r.created_at, department: r.department ? String(r.department).trim() : '',
      equipment: r.equipment, reference: r.reference, counterparty: r.counterparty, notes: r.notes, by: r.performed_by, source: r.source,
      assessment: r.assessment || {}, used: used.get(r.id) || {},
      backQty: back.get(r.id)?.qty || 0, backAt: back.get(r.id)?.at || null, // parts that came back from service, and when
    })
  }
  for (const i of items) {
    const { batches, unrecorded } = allocatePending(byItem.get(i.id) || [], Number(i.quantity))
    for (const b of batches) b.conditions = splitByCondition(b.remaining, b.assessment, b.used)
    out.set(i.id, { batches, unrecorded })
  }
  return out
}

/** Rows of every tracked item of the site, with their pending batches worked out. */
async function loadPending(db, siteId) {
  const { rows: items } = await db.query(
    `SELECT i.id, i.sku, i.name, i.location, i.quantity, i.category, i.issue_hold, bu.abbreviation AS unit
     FROM items i
     JOIN categories c ON lower(c.name) = lower(btrim(i.category)) AND c.track_returns
     LEFT JOIN units bu ON bu.id = i.base_unit_id
     WHERE i.site_id = $1 AND i.item_type <> 'kit' AND i.quantity > 0.000001
     ORDER BY lower(i.name), i.id`,
    [siteId]
  )
  const batches = await loadBatches(db, items)
  return items.map((i) => ({ item: i, ...batches.get(i.id) }))
}

/**
 * The register. Filters: search (every word, any order), attention (only what the menu badge counts), department (one department, or NO_DEPARTMENT_LABEL),
 * olderThan (days; parts waiting at least that long). The summary and the by-department table cover every
 * match of search / olderThan so the department chips stay visible while one is chosen.
 */
export async function pendingRegister(db, { siteId, search = '', department = '', olderThan = 0, condition = '', attention = false, page = 1, limit = 25 }) {
  const now = Date.now()
  const [all, tracking, withRepairer] = await Promise.all([loadPending(db, siteId), trackingState(db), repairTotal(db, siteId)])
  const words = String(search || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)
  const minAge = Math.max(0, Number(olderThan) || 0)
  const deptKey = (d) => d || NO_DEPARTMENT_LABEL

  // 1) per item, keep the batches that pass the age filter (department is applied afterwards)
  const rows = []
  for (const { item, batches, unrecorded } of all) {
    const hay = [item.name, item.sku, item.location, ...batches.flatMap((b) => [b.department, b.equipment, b.reference, b.counterparty, b.notes])]
      .filter(Boolean).join(' ').toLowerCase()
    if (words.length && !words.every((w) => hay.includes(w))) continue
    const parts = batches.map((b) => ({ ...b, age: ageDays(b.at, now) }))
    let kept = minAge ? parts.filter((b) => b.age >= minAge) : parts
    if (attention) kept = kept.filter((b) => (decisionWait(b, now) ?? -1) >= OVERDUE_DAYS) // exactly what the menu badge counts
    const keepUnrecorded = !minAge && !attention ? unrecorded : 0
    if (!kept.length && !keepUnrecorded) continue
    rows.push({ item, batches: kept, unrecorded: keepUnrecorded })
  }

  // 2) by-department table (before the department filter)
  const depts = new Map()
  const addDept = (name, itemId, qty, age) => {
    const d = depts.get(name) || { name, items: new Set(), quantity: 0, oldestDays: 0 }
    d.items.add(itemId)
    d.quantity = roundQty(d.quantity + qty)
    if (age !== null && age > d.oldestDays) d.oldestDays = age
    depts.set(name, d)
  }
  for (const r of rows) {
    for (const b of r.batches) addDept(deptKey(b.department), r.item.id, b.remaining, b.age)
    if (r.unrecorded) addDept(NO_DEPARTMENT_LABEL, r.item.id, r.unrecorded, null)
  }
  const departments = [...depts.values()]
    .map((d) => ({ name: d.name, items: d.items.size, quantity: tidyQty(d.quantity), oldestDays: d.oldestDays }))
    .sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name))

  // 3) department filter, then condition filter, then shape
  const wantCondition = Object.hasOwn(CONDITION_LABELS, condition) ? condition : ''
  const totals = { unassessed: 0, reuse: 0, repair: 0, exchange: 0, dispose: 0 } // before the condition filter, so the chips stay put
  const want = String(department || '').trim().toLowerCase()
  const shaped = []
  for (const r of rows) {
    let batches = want ? r.batches.filter((b) => deptKey(b.department).toLowerCase() === want) : r.batches
    let unrecorded = !want || want === NO_DEPARTMENT_LABEL.toLowerCase() ? r.unrecorded : 0
    for (const [k, n] of Object.entries(sumConditions(batches, unrecorded))) totals[k] = roundQty(totals[k] + n)
    if (wantCondition) {
      batches = batches
        .filter((b) => b.conditions[wantCondition] > 0)
        .map((b) => ({ ...b, remaining: b.conditions[wantCondition], conditions: { [wantCondition]: b.conditions[wantCondition] } }))
      if (wantCondition !== 'unassessed') unrecorded = 0
    }
    if (!batches.length && !unrecorded) continue
    const pending = roundQty(batches.reduce((n, b) => n + b.remaining, 0) + unrecorded)
    const oldest = batches.reduce((m, b) => (m === null || b.age > m ? b.age : m), null)
    const byDept = new Map()
    for (const b of batches) byDept.set(deptKey(b.department), roundQty((byDept.get(deptKey(b.department)) || 0) + b.remaining))
    if (unrecorded) byDept.set(NO_DEPARTMENT_LABEL, roundQty((byDept.get(NO_DEPARTMENT_LABEL) || 0) + unrecorded))
    shaped.push({
      itemId: r.item.id,
      sku: r.item.sku,
      name: r.item.name,
      location: r.item.location || null,
      unit: r.item.unit || null,
      onHold: r.item.issue_hold === true,
      inStore: tidyQty(Number(r.item.quantity)), // everything on the shelf (the filters above may show less)
      pending: tidyQty(pending),
      oldestDays: oldest,
      oldestAt: batches.length ? batches[batches.length - 1].at : null,
      unrecorded: tidyQty(unrecorded),
      conditions: tidyConditions(sumConditions(batches, unrecorded)),
      _byDept: byDept, // turned into the response shape below, for the requested page only
      _batches: batches,
    })
  }
  // longest waiting first: that is the order management should act in
  shaped.sort((a, b) => (b.oldestDays ?? -1) - (a.oldestDays ?? -1) || a.name.localeCompare(b.name))

  const total = shaped.length
  const lim = Math.max(1, Math.min(200, Number(limit) || 25))
  const pg = Math.max(1, Number(page) || 1)
  const summary = {
    items: total,
    quantity: tidyQty(shaped.reduce((n, r) => n + r.pending, 0)),
    departments: departments.filter((d) => d.name !== NO_DEPARTMENT_LABEL).length,
    oldestDays: shaped.reduce((m, r) => (r.oldestDays !== null && r.oldestDays > m ? r.oldestDays : m), 0),
    conditions: Object.fromEntries(Object.entries(totals).map(([k, n]) => [k, tidyQty(n)])),
    withRepairer,
    overdueItems: overdueStats(all, now).overdueItems, // the menu badge; whole site, whatever the filters
  }
  return {
    summary,
    departments,
    items: shaped.slice((pg - 1) * lim, pg * lim).map(({ _byDept, _batches, ...row }) => ({
      ...row,
      departments: [..._byDept.entries()].map(([name, quantity]) => ({ name, quantity: tidyQty(quantity) })).sort((a, b) => b.quantity - a.quantity),
      batches: _batches.map((b) => batchOut(b, now)),
    })),
    total,
    page: pg,
    limit: lim,
    // is any category switched on at all? (lets the screen explain an empty register)
    tracking,
  }
}

async function trackingState(db) {
  const { rows } = await db.query('SELECT name FROM categories WHERE track_returns ORDER BY lower(name)')
  return { categories: rows.map((r) => r.name) }
}

export const OVERDUE_DAYS = 30

/**
 * How long a batch has been waiting for a decision, in days; null when nothing in it is waiting. Parts assessed as reusable are
 * being kept on purpose, so they never count, and parts that came back from service start waiting again on the day they came back. The menu badge, the register's headline figure and its "needs action" filter
 * all use this one rule, so the number in the menu is exactly the number of items the filter lists.
 */
const decisionWait = (b, now) => {
  const waiting = b.remaining - (b.conditions?.reuse || 0)
  if (waiting <= QTY_EPSILON) return null
  // parts that came back from service start waiting again on the day they came back; older parts keep their own clock
  const onlyReturned = b.backAt && waiting - Math.min(waiting, b.backQty || 0) <= QTY_EPSILON
  return ageDays(onlyReturned ? b.backAt : b.at, now) || 0
}

/** Items with a batch that has waited OVERDUE_DAYS or more for a decision, and the longest such wait. */
function overdueStats(all, now) {
  let overdueItems = 0
  let oldestDays = 0
  for (const { batches } of all) {
    let itemOldest = 0
    for (const b of batches) itemOldest = Math.max(itemOldest, decisionWait(b, now) ?? 0)
    if (itemOldest >= OVERDUE_DAYS) overdueItems++
    oldestDays = Math.max(oldestDays, itemOldest)
  }
  return { overdueItems, oldestDays }
}

/**
 * Figures for the small badge in the menu: items waiting, the longest wait, and how many items have had a part
 * waiting OVERDUE_DAYS or more (the ones management should act on).
 */
export async function pendingSummary(db, siteId) {
  const all = await loadPending(db, siteId)
  return { items: all.length, ...overdueStats(all, Date.now()) }
}

/**
 * Department names already used on received parts: the pick-list of the receive form. One small indexed query,
 * so the form does not have to compute the whole register just to suggest names.
 */
export async function departmentNames(db, siteId) {
  const { rows } = await db.query(
    `SELECT btrim(t.department) AS name
     FROM transactions t JOIN items i ON i.id = t.item_id
     WHERE t.source = 'department' AND t.type = 'receive' AND i.site_id = $1
       AND t.department IS NOT NULL AND btrim(t.department) <> ''
     GROUP BY 1 ORDER BY 1 LIMIT 500`,
    [siteId]
  )
  return rows.map((r) => r.name)
}

/**
 * What has happened to recovered parts (reissued, repair, exchanged, disposed of): the ledger lines, newest first, with the item and who authorised it.
 * Filters: search (item, SKU, reference, people, notes), kind (one of OUTCOMES), from / to (calendar days).
 */
export async function clearedHistory(db, { siteId, search = '', kind = '', from = '', to = '', tz = 'UTC', page = 1, limit = 25 }) {
  const params = [siteId, OUTCOME_SOURCES] // one list of outcomes for the whole feature
  const where = [
    `i.site_id = $1`,
    `t.type = 'issue'`,
    `(t.component_id IS NULL OR t.parent_txn_id IS NULL)`, // a whole-kit issue also writes one line per piece (parent set): list the kit line only
    `t.source = ANY($2::text[])`,
  ]
  // a day is the viewer's own day (see routes/transactions.js)
  if (from) { params.push(from, tz); where.push(`t.created_at >= ($${params.length - 1}::date)::timestamp AT TIME ZONE $${params.length}`) }
  if (to) { params.push(to, tz); where.push(`t.created_at < ($${params.length - 1}::date + 1)::timestamp AT TIME ZONE $${params.length}`) }
  const wordSql = wordSearchClause(
    params, String(search || ''),
    (ph) => `i.name ILIKE ${ph} OR i.sku ILIKE ${ph} OR COALESCE(kc.name,'') ILIKE ${ph} OR COALESCE(t.reference,'') ILIKE ${ph}
             OR COALESCE(t.counterparty,'') ILIKE ${ph} OR COALESCE(t.recipient,'') ILIKE ${ph} OR COALESCE(t.department,'') ILIKE ${ph} OR COALESCE(t.notes,'') ILIKE ${ph} OR COALESCE(t.performed_by,'') ILIKE ${ph}`
  )
  if (wordSql) where.push(wordSql)
  const lim = Math.max(1, Math.min(200, Number(limit) || 25))
  const pg = Math.max(1, Number(page) || 1)
  const FROM = 'FROM transactions t JOIN items i ON i.id = t.item_id LEFT JOIN units bu ON bu.id = i.base_unit_id LEFT JOIN kit_components kc ON kc.id = t.component_id'
  // the figures above the list cover every outcome that matches the search and dates, so they stay put while one outcome is chosen
  const sumBase = `${FROM} WHERE ${where.join(' AND ')}`
  const sumParams = [...params]
  if (kind && OUTCOME_SOURCES.includes(kind)) { params.push(kind); where.push(`t.source = $${params.length}`) }
  const base = `${FROM} WHERE ${where.join(' AND ')}`
  const [list, count, sums] = await Promise.all([
    db.query(
      `SELECT t.id, t.item_id, t.quantity, t.source, t.reference, t.counterparty, t.notes, t.performed_by, t.created_at, t.recipient, t.department,
              i.name, i.sku, i.item_type, kc.name AS piece_name, bu.abbreviation AS unit
       ${base} ORDER BY t.created_at DESC, t.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, lim, (pg - 1) * lim]
    ),
    db.query(`SELECT COUNT(*)::int AS n ${base}`, params),
    db.query(`SELECT t.source, COALESCE(SUM(t.quantity), 0) AS qty ${sumBase} GROUP BY t.source`, sumParams),
  ])
  const qtyOf = (s) => tidyQty(Number(sums.rows.find((r) => r.source === s)?.qty || 0))
  return {
    entries: list.rows.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      itemName: r.piece_name ? `${r.piece_name} – ${r.name}` : r.name,
      sku: r.sku,
      unit: r.item_type === 'kit' ? (r.piece_name ? 'pcs' : 'sets') : r.unit || null, // kits are counted in sets and pieces
      quantity: tidyQty(Number(r.quantity)),
      kind: r.source,
      kindLabel: OUTCOMES[r.source]?.label || r.source,
      recipient: r.recipient || null,
      department: r.department || null,
      reference: r.reference || null,
      authorisedBy: r.counterparty || null,
      notes: r.notes || null,
      recordedBy: r.performed_by || null,
      at: r.created_at,
    })),
    total: count.rows[0].n,
    page: pg,
    limit: lim,
    summary: Object.fromEntries(OUTCOME_SOURCES.map((k) => [k, qtyOf(k)])),
  }
}

const readText = (v, max, label) => {
  const s = clean(v) || null
  if (s && s.length > max) throw new HttpError(400, `${label} must be ${max} characters or fewer`)
  return s
}

/** Lock the items of a request in id order (as every other writer does, so concurrent requests cannot deadlock). */
async function lockParts(client, siteId, ids) {
  const sorted = [...new Set(ids.filter(isUuid))].sort()
  const locked = new Map()
  if (!sorted.length) return locked
  const { rows } = await client.query(
    `SELECT i.id, i.name, i.sku, i.quantity, i.item_type, i.base_unit_id, i.issue_hold, bu.abbreviation AS unit,
            EXISTS (SELECT 1 FROM categories c WHERE lower(c.name) = lower(btrim(i.category)) AND c.track_returns) AS tracked
     FROM items i LEFT JOIN units bu ON bu.id = i.base_unit_id
     WHERE i.id = ANY($1::uuid[]) AND i.site_id = $2 ORDER BY i.id FOR UPDATE OF i`,
    [sorted, siteId]
  )
  const batches = await loadBatches(client, rows)
  for (const r of rows) {
    const b = batches.get(r.id)
    locked.set(r.id, { ...r, stock: Number(r.quantity), batches: b.batches, unrecorded: b.unrecorded })
  }
  return locked
}

const itemProblem = (item) =>
  !item ? 'Item not found (it may have been deleted)'
    : !item.tracked ? 'This item is not in a recovered-parts category'
      : item.item_type === 'kit' ? 'Kits cannot be recorded here' : ''

/**
 * Reissue / send for repair / exchange / dispose of parts, ALL-OR-NOTHING (runs inside withTransaction()).
 * p = { siteId, kind, lines: [{ itemId, quantity, receiptIds?, includeUnrecorded? }], recipient, department,
 *       reference, authorisedBy, notes, performedBy }
 * Quantities are in the item's base unit. An action takes parts assessed for it first (oldest first), then parts not yet
 * assessed – never parts assessed for something else. Reissue takes ONLY parts assessed as reusable.
 * `receiptIds` limits a line to those receipts (what the screen was showing under a filter).
 */
export async function recordOutcome(client, p) {
  const kind = String(p.kind || '')
  if (!Object.hasOwn(OUTCOMES, kind)) throw new HttpError(400, 'Choose what happened to the parts')
  const { condition } = OUTCOMES[kind]
  const reference = readText(p.reference, 120, 'The reference')
  const authorisedBy = readText(p.authorisedBy, 200, 'The name')
  const notes = clean(p.notes) || null
  if (!Array.isArray(p.lines) || !p.lines.length) throw new HttpError(400, 'Choose at least one part')
  if (p.lines.length > MAX_DISPOSAL_LINES) throw new HttpError(400, `Too many lines in one request (max ${MAX_DISPOSAL_LINES})`)
  let recipient = null
  let department = null
  if (kind === 'reissued') {
    const name = readText(p.recipient, 200, 'The recipient')
    if (!name) throw new HttpError(400, 'Recipient is required')
    const r = await ensureRecipient(client, name, readText(p.department, 120, 'The department'))
    recipient = r.name
    department = r.department || null
  }

  const parsed = p.lines.map((l, index) => {
    const q = Number(l?.quantity)
    const only = Array.isArray(l?.receiptIds) ? new Set(l.receiptIds) : null
    const out = { index, itemId: l?.itemId, qty: 0, only, includeUnrecorded: !only || l.includeUnrecorded === true, error: null }
    if (!isUuid(l?.itemId)) out.error = 'Item not found'
    else if (!Number.isFinite(q) || q <= 0) out.error = 'Quantity must be a number greater than 0'
    else if (q > MAX_LINE_QTY) out.error = 'Quantity is too large'
    else out.qty = roundQty(q)
    return out
  })
  const locked = await lockParts(client, p.siteId, parsed.filter((l) => !l.error).map((l) => l.itemId))

  const rows = [] // one ledger line per receipt drawn from
  for (const l of parsed) {
    if (l.error) continue
    const item = locked.get(l.itemId)
    l.error = itemProblem(item)
    if (l.error) continue
    const unit = item.unit ? ` ${item.unit}` : ''
    if (kind === 'reissued' && item.issue_hold === true) { l.error = 'This item is on hold. Release the hold before reissuing it.'; continue }
    if (l.qty > item.stock + QTY_EPSILON) { l.error = `Only ${round4(item.stock)}${unit} in store`; continue }
    const batches = item.batches.filter((b) => !l.only || l.only.has(b.id)).reverse() // oldest first
    let left = l.qty
    const draws = []
    const draw = (batch, bucket) => {
      if (left <= QTY_EPSILON) return
      const have = batch ? batch.conditions[bucket] : item.unrecorded
      const n = roundQty(Math.min(left, have))
      if (n <= QTY_EPSILON) return
      if (batch) batch.conditions[bucket] = roundQty(have - n) // running balance: the same item may be listed twice
      else item.unrecorded = roundQty(have - n)
      draws.push({ receiptId: batch?.id || null, fromCondition: batch && bucket !== 'unassessed' ? bucket : null, qty: n })
      left = roundQty(left - n)
    }
    for (const b of batches) draw(b, condition)
    if (kind !== 'reissued') {
      for (const b of batches) draw(b, 'unassessed')
      if (l.includeUnrecorded) draw(null, 'unassessed')
    }
    if (left > QTY_EPSILON) {
      const can = round4(l.qty - left)
      l.error = kind === 'reissued'
        ? `Only ${can}${unit} is assessed as reusable. Assess the parts as reusable first.`
        : `Only ${can}${unit} can be used for this. The rest is assessed for something else – change the assessment first.`
      continue
    }
    item.stock = Math.max(0, roundQty(item.stock - l.qty))
    l.item = item
    for (const d of draws) rows.push({ ...d, id: randomUUID(), itemId: l.itemId, unitId: item.base_unit_id || null, line: l.index })
  }
  const problems = parsed.filter((l) => l.error).map((l) => ({ index: l.index, itemId: isUuid(l.itemId) ? l.itemId : null, message: l.error }))
  if (problems.length) throw new BulkValidationError(problems)

  const delta = new Map()
  for (const l of parsed) delta.set(l.itemId, roundQty((delta.get(l.itemId) || 0) + l.qty))
  for (const id of [...delta.keys()].sort()) await applyStockDelta(client, id, -delta.get(id), { clampAtZero: true })

  await client.query(
    `INSERT INTO transactions
       (id, item_id, type, quantity, unit_id, unit_quantity, source, reference, counterparty, notes, performed_by,
        recipient, department, source_txn_id, from_condition)
     SELECT x.id, x.item_id, 'issue', x.quantity, x.unit_id, x.quantity, $1::text, $2::text, $3::text, $4::text, $5::text,
            $6::text, $7::text, x.receipt_id, x.cond
     FROM unnest($8::uuid[], $9::uuid[], $10::numeric[], $11::uuid[], $12::uuid[], $13::text[])
       AS x(id, item_id, quantity, unit_id, receipt_id, cond)`,
    [
      kind, reference, authorisedBy, notes, p.performedBy || 'Unknown', recipient, department,
      rows.map((r) => r.id), rows.map((r) => r.itemId), rows.map((r) => r.qty), rows.map((r) => r.unitId),
      rows.map((r) => r.receiptId), rows.map((r) => r.fromCondition),
    ]
  )
  const lines = parsed.map((l) => ({
    transactionId: rows.find((r) => r.line === l.index)?.id,
    itemId: l.itemId,
    itemName: l.item.name,
    sku: l.item.sku,
    quantity: l.qty,
    unit: l.item.unit || null,
    newStock: tidyQty(l.item.stock),
  }))
  return { kind, kindLabel: OUTCOMES[kind].label, reference, authorisedBy, recipient, department, count: lines.length, lines }
}

/**
 * Reissue kits and kit pieces that a department handed back, ALL-OR-NOTHING (runs inside withTransaction()). The kit counterpart of
 * recordOutcome(kind 'reissued'), with the same rules:
 *   - only parts a manager assessed as REUSABLE can go out – never parts assessed for something else, never parts not yet assessed;
 *   - they are taken from the OLDEST receipts first (`receiptIds` limits a line to the receipts the screen showed);
 *   - a hold set on the kit itself stops it, a category hold does not (a manager has assessed these parts as reusable);
 *   - it needs a recipient, writes an ordinary issue (source 'reissued') that can be returned like any other, links each line to the
 *     receipt it took from (source_txn_id) and the decision it used (from_condition), and a bad line rejects the whole request.
 * p = { siteId, lines: [{ itemId, quantity, componentId?, receiptIds? }], recipient, department, reference, notes, performedBy }
 * A line WITHOUT componentId is complete sets (drawn from set receipts, logged like a whole-kit issue: the kit line plus one line
 * per piece); a line WITH componentId is loose pieces of that piece (drawn from that piece's receipts, logged like a piece issue,
 * opening a complete set only when loose pieces run out). Quantities are whole numbers.
 */
export async function reissueKits(client, p) {
  const reference = readText(p.reference, 120, 'The reference')
  const notes = clean(p.notes) || null
  if (!Array.isArray(p.lines) || !p.lines.length) throw new HttpError(400, 'Choose at least one kit or piece')
  if (p.lines.length > MAX_DISPOSAL_LINES) throw new HttpError(400, `Too many lines in one request (max ${MAX_DISPOSAL_LINES})`)
  const name = readText(p.recipient, 200, 'The recipient')
  if (!name) throw new HttpError(400, 'Recipient is required')
  const who = await ensureRecipient(client, name, readText(p.department, 120, 'The department'))
  const recipient = who.name
  const department = who.department || null

  const parsed = p.lines.map((l, index) => {
    const q = Number(l?.quantity)
    const out = { index, itemId: l?.itemId, componentId: l?.componentId || null, qty: 0, only: Array.isArray(l?.receiptIds) ? new Set(l.receiptIds) : null, error: null }
    if (!isUuid(l?.itemId)) out.error = 'Item not found'
    else if (out.componentId && !isUuid(out.componentId)) out.error = 'That piece does not belong to this kit'
    else if (!Number.isInteger(q) || q <= 0) out.error = 'Quantity must be a whole number greater than 0'
    else if (q > MAX_LINE_QTY) out.error = 'Quantity is too large'
    else out.qty = q
    return out
  })

  // lock the kits (id order, as every writer does), then their pieces, then the receipts they may draw from (id order, as the assessment does)
  const kitIds = [...new Set(parsed.filter((l) => !l.error).map((l) => l.itemId))].sort()
  const kits = new Map()
  if (kitIds.length) {
    const { rows: items } = await client.query(
      `SELECT i.id, i.name, i.sku, i.quantity, i.item_type, i.issue_hold FROM items i
       WHERE i.id = ANY($1::uuid[]) AND i.site_id = $2 ORDER BY i.id FOR UPDATE OF i`,
      [kitIds, p.siteId]
    )
    const { rows: pieces } = await client.query(
      `SELECT * FROM kit_components WHERE kit_id = ANY($1::uuid[]) AND is_active ORDER BY kit_id, position, name FOR UPDATE`,
      [items.map((i) => i.id)]
    )
    await client.query(
      `SELECT id FROM transactions WHERE item_id = ANY($1::uuid[]) AND type = 'receive' AND source = '${RECEIVE_SOURCE}' ORDER BY id FOR UPDATE`,
      [items.map((i) => i.id)]
    )
    const { rows: receipts } = await client.query(
      `SELECT id, item_id, component_id, quantity, assessment FROM transactions
       WHERE item_id = ANY($1::uuid[]) AND type = 'receive' AND source = '${RECEIVE_SOURCE}' ORDER BY created_at, id`,
      [items.map((i) => i.id)]
    )
    const use = await kitReceiptUse(client, receipts.map((r) => r.id))
    for (const item of items) {
      kits.set(item.id, {
        item,
        sets: Number(item.quantity),
        start: Number(item.quantity),
        opened: 0,
        comps: new Map(pieces.filter((c) => c.kit_id === item.id).map((c) => [c.id, { row: c, loose: Number(c.loose_quantity), start: Number(c.loose_quantity) }])),
        // what each receipt line can still give: the reusable part of what is left of it, oldest first
        pool: receipts.filter((r) => r.item_id === item.id).map((r) => {
          const u = use.get(r.id) || { taken: 0, used: {} }
          const left = Math.max(0, Number(r.quantity) - u.taken)
          return { id: r.id, componentId: r.component_id || null, reuse: splitByCondition(left, r.assessment || {}, u.used).reuse }
        }),
        plan: [], // [{ line, componentId, draws: [{ receiptId, qty }] }]
      })
    }
  }

  // take `want` from the oldest reusable receipts; returns the draws, or the quantity that could not be found
  const drawFrom = (k, componentId, only, want) => {
    const draws = []
    let left = want
    for (const r of k.pool) {
      if (left <= 0) break
      if (r.componentId !== componentId || (only && !only.has(r.id)) || r.reuse <= 0) continue
      const n = Math.min(left, r.reuse)
      draws.push({ receiptId: r.id, qty: n, pool: r })
      left -= n
    }
    return { draws, short: left }
  }

  for (const l of parsed) {
    if (l.error) continue
    const k = kits.get(l.itemId)
    if (!k) { l.error = 'Item not found (it may have been deleted)'; continue }
    if (k.item.item_type !== 'kit') { l.error = 'This item is not a kit'; continue }
    if (!k.comps.size) { l.error = 'This kit has no components defined'; continue }
    if (k.item.issue_hold === true) { l.error = 'This kit is on hold. Release the hold before reissuing it.'; continue }
    const piece = l.componentId ? k.comps.get(l.componentId) : null
    if (l.componentId && !piece) { l.error = 'That piece does not belong to this kit'; continue }
    const per = piece ? piece.row.quantity_per_kit : 1
    const inStore = piece ? k.sets * per + piece.loose : k.sets
    if (l.qty > inStore) { l.error = `Only ${inStore} ${piece ? 'pcs' : `complete set${inStore === 1 ? '' : 's'}`} in store`; continue }
    const { draws, short } = drawFrom(k, l.componentId, l.only, l.qty)
    if (short > 0) {
      l.error = `Only ${l.qty - short} ${piece ? 'pcs' : `set${l.qty - short === 1 ? '' : 's'}`} ${l.qty - short === 1 ? 'is' : 'are'} assessed as reusable. Assess the ${piece ? 'pieces' : 'kits'} as reusable first.`
      continue
    }
    for (const d of draws) d.pool.reuse -= d.qty // running balance: the same receipt may be drawn from by two lines
    if (piece) {
      // the pieces come from loose ones first; a complete set is opened (on the shelf: its pieces become loose) only when they run out
      const short = l.qty - piece.loose
      if (short > 0) {
        const open = Math.ceil(short / per)
        k.sets -= open
        k.opened += open
        for (const c of k.comps.values()) c.loose += open * c.row.quantity_per_kit
      }
      piece.loose -= l.qty
    } else {
      k.sets -= l.qty
    }
    k.plan.push({ line: l.index, componentId: l.componentId, qty: l.qty, draws: draws.map(({ receiptId, qty }) => ({ receiptId, qty })) })
  }
  const problems = parsed.filter((l) => l.error).map((l) => ({ index: l.index, itemId: isUuid(l.itemId) ? l.itemId : null, message: l.error }))
  if (problems.length) throw new BulkValidationError(problems)

  // write: stock first (kit id order), then the ledger
  const first = [] // parents / loose-piece lines
  const children = [] // one line per piece of every whole set issued
  const made = new Map() // request line -> first ledger line id
  for (const id of [...kits.keys()].sort()) {
    const k = kits.get(id)
    if (!k.plan.length) continue
    const loose = [...k.comps.entries()].filter(([, c]) => c.loose !== c.start).map(([cid, c]) => ({ id: cid, loose: c.loose }))
    await setLooseMany(client, id, loose)
    if (k.sets !== k.start) await setSets(client, id, k.sets - k.start)
    const ids = [] // this kit's ledger lines, so the "set opened" note can remember them (deleting the entry takes the note back)
    for (const step of k.plan) {
      for (const d of step.draws) {
        const rowId = randomUUID()
        ids.push(rowId)
        if (!made.has(step.line)) made.set(step.line, rowId)
        first.push({ id: rowId, itemId: id, qty: d.qty, componentId: step.componentId, parentId: null, receiptId: d.receiptId, cond: 'reuse', reference })
        if (!step.componentId) {
          for (const c of k.comps.values()) {
            const childId = randomUUID()
            ids.push(childId)
            children.push({ id: childId, itemId: id, qty: d.qty * c.row.quantity_per_kit, componentId: c.row.id, parentId: rowId, receiptId: null, cond: null, reference: null })
          }
        }
      }
    }
    if (k.opened > 0) await recordPieceEvents(client, id, { kind: 'opened', reason: 'issue', sets: k.opened, comps: [...k.comps.values()].map((c) => c.row), performedBy: p.performedBy, txnIds: ids })
  }
  const insert = (rows, withNotes) => client.query(
    `INSERT INTO transactions
       (id, item_id, type, quantity, unit_quantity, source, reference, notes, recipient, department, performed_by,
        component_id, parent_txn_id, source_txn_id, from_condition)
     SELECT x.id, x.item_id, 'issue', x.quantity, x.quantity, 'reissued', x.reference, CASE WHEN $4::boolean THEN $5::text END, $1::text, $2::text, $3::text,
            x.component_id, x.parent_id, x.receipt_id, x.cond
     FROM unnest($6::uuid[], $7::uuid[], $8::numeric[], $9::text[], $10::uuid[], $11::uuid[], $12::uuid[], $13::text[])
       AS x(id, item_id, quantity, reference, component_id, parent_id, receipt_id, cond)`,
    [
      recipient, department, p.performedBy || 'Unknown', withNotes, notes,
      rows.map((r) => r.id), rows.map((r) => r.itemId), rows.map((r) => r.qty), rows.map((r) => r.reference),
      rows.map((r) => r.componentId), rows.map((r) => r.parentId), rows.map((r) => r.receiptId), rows.map((r) => r.cond),
    ]
  )
  if (first.length) await insert(first, true)
  if (children.length) await insert(children, false) // after their parents: they point at them

  const lines = parsed.map((l) => {
    const k = kits.get(l.itemId)
    const piece = l.componentId ? k.comps.get(l.componentId) : null
    return {
      transactionId: made.get(l.index),
      itemId: l.itemId,
      itemName: piece ? `${piece.row.name} – ${k.item.name}` : k.item.name,
      sku: k.item.sku,
      quantity: l.qty,
      unit: piece ? 'pcs' : 'sets',
      newStock: piece ? k.sets * piece.row.quantity_per_kit + piece.loose : k.sets,
    }
  })
  return {
    kind: 'reissued', kindLabel: OUTCOMES.reissued.label, kits: true, reference, recipient, department, count: lines.length,
    setsOpened: [...kits.values()].reduce((n, k) => n + k.opened, 0), lines,
  }
}

/**
 * Record the assessment of parts in store, ALL-OR-NOTHING. Nothing moves and no stock figure changes.
 * Each line is either
 *   { receiptId, itemId, split: { reuse, repair, exchange, dispose } }  quantities of what is left of one receipt
 *   { itemId, condition, receiptIds?, fromCondition? }  everything recorded in store (or in those receipts) gets one
 *       condition; with fromCondition, only the parts currently assessed as that (or 'unassessed') move to it
 * Quantity not covered by the split is "awaiting assessment". Stock with no receipt cannot be assessed.
 */
export async function assessParts(client, { siteId, lines }) {
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'Choose at least one part')
  if (lines.length > MAX_DISPOSAL_LINES) throw new HttpError(400, `Too many lines in one request (max ${MAX_DISPOSAL_LINES})`)
  const locked = await lockParts(client, siteId, lines.map((l) => l?.itemId))
  const problems = []
  const changed = []
  const writes = new Map()
  lines.forEach((l, index) => {
    const fail = (message) => problems.push({ index, itemId: isUuid(l?.itemId) ? l.itemId : null, message })
    const item = locked.get(l?.itemId)
    const bad = itemProblem(item)
    if (bad) return fail(bad)
    let targets
    if (l.receiptId) {
      const batch = item.batches.find((b) => b.id === l.receiptId)
      if (!batch) return fail('Those parts are no longer in store – refresh the list')
      const split = {}
      for (const c of CONDITIONS) {
        const n = Number(l.split?.[c] || 0)
        if (!Number.isFinite(n) || n < 0) return fail('Quantities must be 0 or more')
        split[c] = roundQty(n)
      }
      if (CONDITIONS.reduce((s, c) => s + split[c], 0) > batch.remaining + QTY_EPSILON) return fail(`Only ${round4(batch.remaining)} left from that receipt`)
      targets = [[batch, split]]
    } else {
      const condition = String(l.condition || '')
      if (!Object.hasOwn(CONDITION_LABELS, condition)) return fail('Choose a condition')
      const only = Array.isArray(l.receiptIds) ? new Set(l.receiptIds) : null
      const from = l.fromCondition ? String(l.fromCondition) : ''
      if (from && !Object.hasOwn(CONDITION_LABELS, from)) return fail('Unknown condition')
      targets = item.batches.filter((b) => !only || only.has(b.id))
        .map((b) => {
          // keep what is assessed for something else when only one portion is being moved
          const split = Object.fromEntries(CONDITIONS.map((c) => [c, from ? (c === from ? 0 : b.conditions[c]) : 0]))
          if (condition !== 'unassessed') split[condition] = roundQty(split[condition] + (from ? b.conditions[from] : b.remaining))
          return [b, split]
        })
      if (!targets.length) return fail('These parts have no record yet. Use “Complete records” first.')
    }
    let quantity = 0
    for (const [b, split] of targets) {
      const stored = {}
      for (const c of CONDITIONS) {
        const total = roundQty((b.used[c] || 0) + split[c])
        if (total > QTY_EPSILON) stored[c] = total
      }
      writes.set(b.id, stored)
      b.conditions = splitByCondition(b.remaining, stored, b.used) // running state: a later line of this request sees this one
      quantity = roundQty(quantity + b.remaining)
    }
    changed.push({
      item: item.name, sku: item.sku, quantity: tidyQty(quantity),
      assessment: l.receiptId
        ? CONDITIONS.filter((c) => targets[0][1][c] > 0).map((c) => `${CONDITION_LABELS[c]} ${round4(targets[0][1][c])}`).join(', ') || CONDITION_LABELS.unassessed
        : CONDITION_LABELS[l.condition],
    })
  })
  if (problems.length) throw new BulkValidationError(problems)
  for (const [id, stored] of writes) await client.query('UPDATE transactions SET assessment = $2::jsonb WHERE id = $1', [id, JSON.stringify(stored)])
  return { count: changed.length, lines: changed }
}

// ---- repairs ---------------------------------------------------------------------------------------------------------

const OPEN_REPAIRS = `
  SELECT t.id, t.item_id, t.quantity, t.reference, t.counterparty, t.notes, t.performed_by, t.created_at,
         i.name, i.sku, bu.abbreviation AS unit, s.department, s.equipment,
         t.quantity - COALESCE((SELECT SUM(b.quantity) FROM transactions b WHERE b.source_txn_id = t.id AND b.type = 'receive'), 0) AS open_qty
  FROM transactions t
  JOIN items i ON i.id = t.item_id
  LEFT JOIN units bu ON bu.id = i.base_unit_id
  LEFT JOIN transactions s ON s.id = t.source_txn_id
  WHERE i.site_id = $1 AND t.type = 'issue' AND t.source = 'repair'`

export async function openRepairs(db, siteId) {
  const { rows } = await db.query(`SELECT * FROM (${OPEN_REPAIRS}) r WHERE r.open_qty > 0.000001 ORDER BY r.created_at, r.id`, [siteId])
  const now = Date.now()
  return {
    entries: rows.map((r) => ({
      id: r.id, itemId: r.item_id, itemName: r.name, sku: r.sku, unit: r.unit || null,
      quantity: tidyQty(Number(r.open_qty)), sent: tidyQty(Number(r.quantity)),
      department: r.department || null, equipment: r.equipment || null,
      reference: r.reference || null, repairer: r.counterparty || null, notes: r.notes || null,
      recordedBy: r.performed_by || null, at: r.created_at, ageDays: ageDays(r.created_at, now),
    })),
  }
}

async function repairTotal(db, siteId) {
  const { rows } = await db.query(`SELECT COALESCE(SUM(r.open_qty), 0) AS q FROM (${OPEN_REPAIRS}) r WHERE r.open_qty > 0.000001`, [siteId])
  return tidyQty(Number(rows[0].q))
}

/**
 * Parts come back from the repairer: `repaired` return to store as reusable; `scrapped` (beyond repair) are recorded as
 * received and disposed of in the same step, so the history is complete and the stock figure stays right.
 */
export async function finishRepair(client, { siteId, id, repaired, scrapped, notes, performedBy }) {
  const good = roundQty(Number(repaired || 0))
  const scrap = roundQty(Number(scrapped || 0))
  if (![good, scrap].every((n) => Number.isFinite(n) && n >= 0) || good + scrap <= QTY_EPSILON) throw new HttpError(400, 'Enter how many came back repaired or were beyond repair')
  const note = clean(notes) || null
  const peek = await client.query(
    `SELECT t.item_id FROM transactions t JOIN items i ON i.id = t.item_id
     WHERE t.id = $1 AND i.site_id = $2 AND t.type = 'issue' AND t.source = 'repair'`, [id, siteId])
  if (!peek.rows.length) throw new HttpError(404, 'That repair no longer exists')
  await client.query('SELECT id FROM items WHERE id = $1 FOR UPDATE', [peek.rows[0].item_id])
  const { rows } = await client.query(`SELECT r.*, i2.base_unit_id FROM (${OPEN_REPAIRS} AND t.id = $2) r JOIN items i2 ON i2.id = r.item_id`, [siteId, id])
  const r = rows[0]
  if (!r) throw new HttpError(404, 'That repair no longer exists')
  const open = Number(r.open_qty)
  const total = roundQty(good + scrap)
  if (total > open + QTY_EPSILON) throw new HttpError(409, open > QTY_EPSILON ? `Only ${round4(open)} is still with the repairer` : 'This repair is already closed')
  const receiptId = randomUUID()
  await applyStockDelta(client, r.item_id, total)
  await client.query(
    `INSERT INTO transactions (id, item_id, type, quantity, unit_id, unit_quantity, source, department, equipment, reference,
                               counterparty, notes, performed_by, source_txn_id, assessment)
     VALUES ($1, $2, 'receive', $3, $4, $3, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)`,
    [receiptId, r.item_id, total, r.base_unit_id || null, REPAIRED_SOURCE, r.department, r.equipment, r.reference,
     r.counterparty, note, performedBy || 'Unknown', id, JSON.stringify(good > 0 ? { reuse: good } : {})])
  if (scrap > QTY_EPSILON) {
    await applyStockDelta(client, r.item_id, -scrap, { clampAtZero: true })
    await client.query(
      `INSERT INTO transactions (item_id, type, quantity, unit_id, unit_quantity, source, reference, counterparty, notes, performed_by, source_txn_id)
       VALUES ($1, 'issue', $2, $3, $2, 'disposed', $4, $5, $6, $7, $8)`,
      [r.item_id, scrap, r.base_unit_id || null, r.reference, r.counterparty, note ? `Beyond repair – ${note}` : 'Beyond repair', performedBy || 'Unknown', receiptId])
  }
  return { itemName: r.name, sku: r.sku, repaired: tidyQty(good), scrapped: tidyQty(scrap), stillOut: tidyQty(roundQty(open - total)) }
}

/** The furthest-ahead time zone on Earth is UTC+14, so a calendar day up to this far ahead of UTC may still be "today" somewhere. */
const MAX_ZONE_AHEAD_MS = 14 * 3600 * 1000

/**
 * 'YYYY-MM-DD' typed as "date received" -> the moment to store (noon UTC of that day), or null for "leave as it is".
 * - The check "not in the future" is made against the furthest-ahead time zone, not the server's own UTC date:
 *   the browser's "today" is the person's local day, and a person at UTC+1 who picks today in the first hour after
 *   midnight would otherwise be told their date is in the future.
 * - Noon UTC of today can still be a few hours ahead of the clock, and a receipt must never be dated in the future
 *   (reports and "waiting time" would run backwards), so the stamp is capped at the current moment.
 */
export function receivedStamp(day, now = new Date()) {
  const v = String(day ?? '').trim()
  if (!v) return null
  if (!isCalendarDate(v)) throw new HttpError(400, 'The date received must be a date (YYYY-MM-DD)')
  if (v > new Date(now.getTime() + MAX_ZONE_AHEAD_MS).toISOString().slice(0, 10)) {
    throw new HttpError(400, 'The date received cannot be in the future')
  }
  const noon = new Date(`${v}T12:00:00Z`)
  return (noon.getTime() > now.getTime() ? now : noon).toISOString()
}

/**
 * Complete the details of an EARLIER receipt of recovered parts (e.g. one booked as "vendor" before departments were
 * recorded): the department it came from, what it came off, the work-order reference and who handed it in.
 * Only descriptive text is changed – never a quantity, date or stock figure – and the receipt becomes a "from department"
 * receipt. Runs inside withTransaction(). Returns { before, after, itemName, sku } for the audit entry.
 */
export async function updateReceiptDetails(client, { siteId, id, department, equipment, reference, handedBy, receivedAt }) {
  const { rows } = await client.query(
    `SELECT t.id, t.source, t.department, t.equipment, t.reference, t.counterparty, t.created_at, i.name, i.sku, i.item_type,
            EXISTS (SELECT 1 FROM categories c WHERE lower(c.name) = lower(btrim(i.category)) AND c.track_returns) AS tracked
     FROM transactions t JOIN items i ON i.id = t.item_id
     WHERE t.id = $1 AND i.site_id = $2 AND t.type = 'receive' AND t.component_id IS NULL
     FOR UPDATE OF t`,
    [id, siteId]
  )
  const t = rows[0]
  if (!t) throw new HttpError(404, 'That receipt no longer exists')
  if (!t.tracked) throw new HttpError(400, 'This item is not in a recovered-parts category')
  // kits are counted in sets and pieces and assessed under Kits & pieces: relabelling a kit receipt here would hand it to the parts register
  if (t.item_type === 'kit') throw new HttpError(400, 'Kits cannot be completed here')
  // added back from Faults & Missing: it is not a batch of recovered parts, and relabelling it would add stock to the register
  if (t.source === RESTOCKED_SOURCE) throw new HttpError(400, 'This receipt was added back from Faults & Missing, so it is not a recovered-parts receipt')
  const dept = await canonicalDepartment(client, department)
  if (!dept) throw new HttpError(400, 'Enter the department the parts came from')
  const d = readPartsDetails({ equipment, reference, handedBy })
  const when = receivedStamp(receivedAt) // null = leave the date as it is
  if (when) {
    // parts cannot have left the store before they came in: keep the receipt ahead of everything taken from it
    const { rows: first } = await client.query('SELECT MIN(created_at) AS at FROM transactions WHERE source_txn_id = $1', [id])
    if (first[0]?.at && new Date(when).getTime() > new Date(first[0].at).getTime()) {
      throw new HttpError(400, 'The date received cannot be later than the day parts from this receipt were issued, sent for repair or disposed of')
    }
  }
  const source = t.source === REPAIRED_SOURCE ? REPAIRED_SOURCE : RECEIVE_SOURCE // a return from repair stays one
  await client.query(
    `UPDATE transactions SET source = $2, department = $3, equipment = $4, reference = $5, counterparty = $6,
            created_at = COALESCE($7::timestamptz, created_at) WHERE id = $1`,
    [id, source, dept, d.equipment, d.reference, d.counterparty, when]
  )
  return {
    itemName: t.name,
    sku: t.sku,
    before: { source: t.source, department: t.department || null, equipment: t.equipment || null, reference: t.reference || null, handedBy: t.counterparty || null, receivedAt: new Date(t.created_at).toISOString() },
    after: { source, department: dept, equipment: d.equipment, reference: d.reference, handedBy: d.counterparty, receivedAt: when || new Date(t.created_at).toISOString() },
  }
}

export const MAX_COMPLETE_ENTRIES = 200

/**
 * Fill in the records of parts that are already in the store, ALL-OR-NOTHING (runs inside withTransaction()).
 * Each entry is either
 *   { receiptId, department, equipment?, reference?, handedBy?, receivedAt? }  complete an existing receipt, or
 *   { itemId, quantity, department, equipment?, reference?, handedBy?, receivedAt? }
 *       stock that is on the shelf but has NO receipt on record (opening stock): writes the missing receipt, dated
 *       receivedAt (default: now), WITHOUT touching the stock figure – the stock was already counted, this only
 *       adds the record of where it came from, so receipts and stock agree afterwards.
 * `quantity` may be less than all the unrecorded stock (several departments can share one item: run it again for the rest).
 * Returns { updated, created, lines } for the audit entry; throws BulkValidationError listing every bad entry.
 */
export async function completeRecords(client, { siteId, entries, performedBy }) {
  if (!Array.isArray(entries) || !entries.length) throw new HttpError(400, 'Nothing to save')
  if (entries.length > MAX_COMPLETE_ENTRIES) throw new HttpError(400, `Too many rows in one request (max ${MAX_COMPLETE_ENTRIES})`)
  const problems = []
  const fail = (index, message) => problems.push({ index, itemId: null, message })
  const lines = []
  let updated = 0
  let created = 0

  // receipts first, then opening stock, so what is "unrecorded" is judged after the receipts were completed
  const order = entries.map((e, index) => ({ e, index })).sort((a, b) => (a.e?.receiptId ? 0 : 1) - (b.e?.receiptId ? 0 : 1) || a.index - b.index)
  const remaining = new Map() // itemId -> unrecorded stock still to attach (running)
  for (const { e, index } of order) {
    try {
      if (e?.receiptId) {
        if (!isUuid(e.receiptId)) { fail(index, 'Receipt not found'); continue }
        const r = await updateReceiptDetails(client, { siteId, id: e.receiptId, ...e })
        updated++
        lines.push({ item: r.itemName, sku: r.sku, department: r.after.department, change: 'receipt completed' })
      } else if (e?.itemId) {
        if (!isUuid(e.itemId)) { fail(index, 'Item not found'); continue }
        const q = roundQty(Number(e.quantity))
        if (!Number.isFinite(q) || q <= 0) { fail(index, 'Quantity must be a number greater than 0'); continue }
        const { rows } = await client.query(
          `SELECT i.id, i.name, i.sku, i.quantity, i.base_unit_id,
                  EXISTS (SELECT 1 FROM categories c WHERE lower(c.name) = lower(btrim(i.category)) AND c.track_returns) AS tracked
           FROM items i WHERE i.id = $1 AND i.site_id = $2 AND i.item_type <> 'kit' FOR UPDATE OF i`,
          [e.itemId, siteId]
        )
        const item = rows[0]
        if (!item) { fail(index, 'Item not found'); continue }
        if (!item.tracked) { fail(index, 'This item is not in a recovered-parts category'); continue }
        if (!remaining.has(item.id)) {
          remaining.set(item.id, (await loadBatches(client, [item])).get(item.id).unrecorded)
        }
        const left = remaining.get(item.id)
        if (q > left + QTY_EPSILON) { fail(index, left > QTY_EPSILON ? `Only ${tidyQty(left)} has no record` : 'Every part of this item already has a record'); continue }
        const dept = await canonicalDepartment(client, e.department)
        if (!dept) { fail(index, 'Enter the department the parts came from'); continue }
        const d = readPartsDetails(e)
        const when = receivedStamp(e.receivedAt)
        await client.query(
          `INSERT INTO transactions
             (item_id, type, quantity, unit_id, unit_quantity, source, department, equipment, reference, counterparty, notes, performed_by, created_at)
           VALUES ($1, 'receive', $2, $3, $2, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, NOW()))`,
          [item.id, q, item.base_unit_id || null, RECEIVE_SOURCE, dept, d.equipment, d.reference, d.counterparty,
           'Record added for stock already in the store (stock figure not changed)', performedBy || 'Unknown', when]
        )
        remaining.set(item.id, roundQty(left - q))
        created++
        lines.push({ item: item.name, sku: item.sku, department: dept, quantity: q, change: 'record added' })
      } else {
        fail(index, 'Nothing to complete on this row')
      }
    } catch (err) {
      if (err instanceof HttpError) fail(index, err.message)
      else throw err
    }
  }
  if (problems.length) throw new BulkValidationError(problems.sort((a, b) => a.index - b.index))
  return { updated, created, lines }
}

/**
 * Assess what came back as a kit or a kit piece. Kits are counted in complete sets and loose pieces, not in the batches the
 * register above works out from stock, so each RECEIPT LINE is assessed as it was handed in – a set receipt in sets, a piece
 * receipt in pieces – and the answer is kept in the same `transactions.assessment` column, with the same four decisions.
 * Like assessParts() this only records a decision: no stock figure, set count or loose-piece count changes.
 */
/**
 * The decisions of each kit receipt line worked out IN SQL exactly as kitConditions() does it: in the order of CONDITIONS, each one
 * limited to what is left of the quantity received (so a quantity corrected downwards later cannot leave a filter and the figures
 * on screen disagreeing). Adds k_<condition> columns; k_left is what is still awaiting assessment.
 */
const KIT_DECISIONS_JOIN = (() => {
  // what has already been reissued from the receipt line (ku.taken) and under which decision (ku.u_<condition>): the part of the
  // receipt that is gone no longer counts, exactly as splitByCondition() does it for stock. A receipt nothing was reissued from
  // reads taken = 0 and every u_ = 0, so it is worked out exactly as before.
  const usedJoin = `LEFT JOIN LATERAL (
       SELECT COALESCE(SUM(x.quantity), 0) AS taken,
              ${CONDITIONS.map((c) => `COALESCE(SUM(x.quantity) FILTER (WHERE x.from_condition = '${c}'), 0) AS u_${c}`).join(', ')}
       FROM transactions x WHERE x.source_txn_id = t.id AND x.type = 'issue') ku ON TRUE`
  const stored = (c) => `GREATEST(GREATEST(COALESCE((t.assessment->>'${c}')::numeric, 0), 0) - ku.u_${c}, 0)`
  const total = 'GREATEST(t.quantity - ku.taken, 0)'
  let used = '0'
  const joins = CONDITIONS.map((c) => {
    const j = `CROSS JOIN LATERAL (SELECT LEAST(${stored(c)}, GREATEST(${total} - (${used}), 0)) AS v) k_${c}`
    used = `${used} + k_${c}.v`
    return j
  })
  return `${usedJoin} ${joins.join(' ')} CROSS JOIN LATERAL (SELECT GREATEST(${total} - (${used}), 0) AS v) k_left`
})()

/**
 * How much has been reissued from each of the given kit receipt lines, and under which decision:
 * Map(receiptId -> { taken, used: { reuse, repair, exchange, dispose } }). Receipts nothing was reissued from are absent.
 * Read AFTER the receipt rows are locked, so a concurrent reissue is always seen.
 */
async function kitReceiptUse(client, ids) {
  const map = new Map()
  if (!ids.length) return map
  const { rows } = await client.query(
    `SELECT source_txn_id AS id, SUM(quantity) AS taken,
            ${CONDITIONS.map((c) => `COALESCE(SUM(quantity) FILTER (WHERE from_condition = '${c}'), 0) AS u_${c}`).join(', ')}
     FROM transactions WHERE source_txn_id = ANY($1::uuid[]) AND type = 'issue' GROUP BY 1`,
    [ids]
  )
  for (const r of rows) map.set(r.id, { taken: Number(r.taken) || 0, used: Object.fromEntries(CONDITIONS.map((c) => [c, Number(r[`u_${c}`]) || 0])) })
  return map
}

/** What is not yet decided, and the decision of each part, for one receipt line: { reuse, repair, exchange, dispose, unassessed }. */
export const kitConditions = (quantity, assessment) => splitByCondition(Number(quantity) || 0, assessment || {}, {})

/**
 * The assessment to store for one receipt line of `quantity` sets / pieces, from a request line:
 *   { split: { reuse, repair, exchange, dispose } }   whole numbers that add up to no more than the receipt
 *   { condition }                                     the whole receipt gets that one decision ('unassessed' clears it)
 * Returns { stored } or { error }.
 */
export function kitAssessmentFor(quantity, line, { reissued = 0 } = {}) {
  const q = Number(quantity)
  const tooMany = reissued > 0
    ? `Only ${tidyQty(q)} of that receipt is still here – the rest was reissued`
    : `Only ${tidyQty(q)} came back in that receipt`
  if (line?.split && typeof line.split === 'object') {
    const stored = {}
    let sum = 0
    for (const c of CONDITIONS) {
      const n = Number(line.split[c] ?? 0)
      if (!Number.isInteger(n) || n < 0) return { error: 'Quantities must be whole numbers, 0 or more' }
      sum += n
      if (n > 0) stored[c] = n
    }
    if (sum > q + QTY_EPSILON) return { error: tooMany }
    return { stored }
  }
  const condition = String(line?.condition || '')
  if (!Object.hasOwn(CONDITION_LABELS, condition)) return { error: 'Choose a condition' }
  return { stored: condition === 'unassessed' ? {} : { [condition]: q } }
}

/**
 * Record the assessment of kits / kit pieces handed back by departments, ALL-OR-NOTHING (runs inside withTransaction()).
 * Each line is { receiptId, split } or { receiptId, condition } (see kitAssessmentFor). A receipt line may be listed once.
 * Only receipts of kits at this site that came from a department can be assessed; nothing else is touched.
 */
export async function assessKitReceipts(client, { siteId, lines }) {
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'Choose at least one kit or piece')
  if (lines.length > MAX_DISPOSAL_LINES) throw new HttpError(400, `Too many lines in one request (max ${MAX_DISPOSAL_LINES})`)
  const ids = [...new Set(lines.map((l) => l?.receiptId).filter(isUuid))].sort() // fixed order: concurrent requests cannot deadlock
  const found = new Map()
  if (ids.length) {
    const { rows } = await client.query(
      `SELECT t.id, t.quantity, t.component_id, i.name AS kit_name, i.sku, c.name AS piece_name
       FROM transactions t
       JOIN items i ON i.id = t.item_id
       LEFT JOIN kit_components c ON c.id = t.component_id
       WHERE t.id = ANY($1::uuid[]) AND i.site_id = $2 AND i.item_type = 'kit' AND t.type = 'receive' AND t.source = '${RECEIVE_SOURCE}'
       ORDER BY t.id FOR UPDATE OF t`,
      [ids, siteId]
    )
    for (const r of rows) found.set(r.id, r)
  }
  const reissued = await kitReceiptUse(client, [...found.keys()]) // after the lock: what has already left each receipt
  const problems = []
  const writes = new Map()
  const changed = []
  lines.forEach((l, index) => {
    const fail = (message) => problems.push({ index, itemId: null, message })
    const r = found.get(l?.receiptId)
    if (!r) return fail('That kit record no longer exists – refresh the list')
    if (writes.has(r.id)) return fail('The same kit record is listed twice')
    // Like assessParts(): the decision is about what is still here. What was reissued keeps the decision it left under, so a
    // reissued set is never un-reissued by a later assessment. Nothing reissued: exactly the stored decision of the request.
    const out = reissued.get(r.id) || { taken: 0, used: {} }
    const left = Math.max(0, Number(r.quantity) - out.taken)
    const { stored: wanted, error } = kitAssessmentFor(left, l, { reissued: out.taken })
    if (error) return fail(error)
    const stored = { ...wanted }
    for (const c of CONDITIONS) {
      const total = (wanted[c] || 0) + (out.used[c] || 0)
      if (total > QTY_EPSILON) stored[c] = total
    }
    writes.set(r.id, stored)
    const split = splitByCondition(left, stored, out.used)
    changed.push({
      item: r.piece_name ? `${r.piece_name} – ${r.kit_name}` : r.kit_name,
      sku: r.sku,
      quantity: tidyQty(left),
      assessment: CONDITIONS.filter((c) => split[c] > 0).map((c) => `${CONDITION_LABELS[c]} ${tidyQty(split[c])}`).join(', ') || CONDITION_LABELS.unassessed,
    })
  })
  if (problems.length) throw new BulkValidationError(problems)
  for (const [id, stored] of writes) await client.query('UPDATE transactions SET assessment = $2::jsonb WHERE id = $1', [id, JSON.stringify(stored)])
  return { count: changed.length, lines: changed }
}

/**
 * Kits and kit pieces that came back from departments, newest first.
 * A kit is counted in sets and pieces, so it is not part of the register above (reissue / repair / disposal draw on stock
 * batches); this is the trail instead: what came back, from which department, for which equipment, who handed it in and who
 * booked it, how much of that piece is in store now, whether the kit is on hold (nothing in it can be issued while it is) and
 * what a manager has assessed it as (see assessKitReceipts). Filters: search, condition (one of CONDITION_LABELS).
 * `summary` covers every match of the search, so the figure stays put while a condition is chosen.
 */
export async function kitReceipts(db, { siteId, search = '', condition = '', page = 1, limit = 25 }) {
  const params = [siteId]
  const where = [`i.site_id = $1`, `i.item_type = 'kit'`, `t.type = 'receive'`, `t.source = '${RECEIVE_SOURCE}'`]
  const wordSql = wordSearchClause(
    params, String(search || ''),
    (ph) => `i.name ILIKE ${ph} OR i.sku ILIKE ${ph} OR COALESCE(c.name,'') ILIKE ${ph} OR COALESCE(t.department,'') ILIKE ${ph}
             OR COALESCE(t.equipment,'') ILIKE ${ph} OR COALESCE(t.reference,'') ILIKE ${ph} OR COALESCE(t.counterparty,'') ILIKE ${ph}
             OR COALESCE(t.notes,'') ILIKE ${ph} OR COALESCE(t.performed_by,'') ILIKE ${ph}`
  )
  if (wordSql) where.push(wordSql)
  const lim = Math.max(1, Math.min(200, Number(limit) || 25))
  const pg = Math.max(1, Number(page) || 1)
  const from = `FROM transactions t JOIN items i ON i.id = t.item_id LEFT JOIN kit_components c ON c.id = t.component_id ${HOLD_JOIN} ${KIT_DECISIONS_JOIN}`
  const summaryBase = `${from} WHERE ${where.join(' AND ')}`
  const listWhere = [...where]
  const wantCondition = Object.hasOwn(CONDITION_LABELS, condition) ? condition : ''
  if (wantCondition === 'unassessed') listWhere.push('k_left.v > 0')
  else if (wantCondition) listWhere.push(`k_${wantCondition}.v > 0`) // wantCondition is one of CONDITION_LABELS: never free text
  const base = `${from} WHERE ${listWhere.join(' AND ')}`
  const [list, count, sums] = await Promise.all([
    db.query(
      `SELECT t.id, t.item_id, t.component_id, t.quantity, t.created_at, t.department, t.equipment, t.reference, t.counterparty,
              t.notes, t.performed_by, t.assessment, i.name AS kit_name, i.sku, i.quantity AS sets_in_store,
              c.name AS piece_name, c.loose_quantity, COALESCE(i.issue_hold, hc.issue_hold, FALSE) AS issue_held,
              i.issue_hold AS item_hold, ku.taken, ${CONDITIONS.map((k) => `ku.u_${k}`).join(', ')}
       ${base} ORDER BY t.created_at DESC, t.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, lim, (pg - 1) * lim]
    ),
    db.query(`SELECT COUNT(*)::int AS n ${base}`, params),
    db.query(`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE k_left.v > 0)::int AS awaiting ${summaryBase}`, params),
  ])
  return {
    entries: list.rows.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      kitName: r.kit_name,
      sku: r.sku,
      isPiece: !!r.component_id,
      componentId: r.component_id || null,
      pieceName: r.piece_name || null,
      quantity: tidyQty(Number(r.quantity)),
      inStore: tidyQty(Number(r.component_id ? r.loose_quantity : r.sets_in_store)), // loose pieces of that piece, or complete sets
      onHold: r.issue_held === true,
      department: r.department || null,
      equipment: r.equipment || null,
      reference: r.reference || null,
      handedBy: r.counterparty || null,
      notes: r.notes || null,
      recordedBy: r.performed_by || null,
      at: r.created_at,
      // what was decided about the parts of this receipt that are still here; the rest awaits assessment. Parts already reissued
      // from it are counted in `reissued` and no longer in the decisions (the same way the register treats stock that has gone).
      conditions: tidyConditions(splitByCondition(
        Math.max(0, Number(r.quantity) - (Number(r.taken) || 0)), r.assessment || {},
        Object.fromEntries(CONDITIONS.map((k) => [k, Number(r[`u_${k}`]) || 0])))),
      reissued: tidyQty(Number(r.taken) || 0), // sets / pieces of this record that have been reissued
      remaining: tidyQty(Math.max(0, Number(r.quantity) - (Number(r.taken) || 0))), // what is left of it to decide about
      itemHold: r.item_hold === true, // a hold set on the kit itself (a category hold does not stop a reissue of assessed parts)
    })),
    total: count.rows[0].n,
    page: pg,
    limit: lim,
    summary: { entries: sums.rows[0].n, awaiting: sums.rows[0].awaiting },
  }
}
