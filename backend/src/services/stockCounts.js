/**
 * Stock counts – the physical count done at month end (or any time).
 *
 *   open  ──submit──▶  submitted  ──close (manager/admin)──▶  closed        (cancel, manager/admin: open/submitted ▶ cancelled)
 *   counting           review: variances, recounts,    adjustments posted, record locked
 *                      a reason for each difference
 *
 * Rules that keep the numbers trustworthy:
 *  - Blind counting (default): while a count is open nobody sees the system quantity, so people count what is on the shelf.
 *  - A line stores the in-store quantity at the moment it was counted (`system_qty`). The adjustment is the RELATIVE
 *    difference (counted − system_qty), applied to the live quantity, so receipts / issues made while counting are kept.
 *  - Counting is done by staff or an administrator; closing needs a manager or administrator, and every difference needs a reason; the reason must agree with the direction
 *    (e.g. "Lost" cannot raise stock) and "Other" needs a note. Everything is posted in ONE transaction – all or nothing.
 *  - The ledger (receive / issue / return) is never edited or faked; adjustments live in stock_count_lines with who, when,
 *    why, and the quantity before and after. A closed count is read-only history.
 *  - Only IN-STORE stock is counted. Items out on issue are not "missing" and are not part of the count.
 */
import { lockUnitsAndCounts } from './siteLocks.js'
import { HttpError } from './kits.js'
import { applyStockDelta, roundQty } from './itemUnits.js'
import { isCalendarDate } from '../middleware/validate.js'
import { canOperateStock, isManagerOrAdmin } from './accounts.js'

export const MAX_NAME = 120
export const MAX_NOTE = 300
export const MAX_QTY = 1e9

/** reason → which direction of difference it can explain (+1 stock goes up, -1 goes down, 0 either) */
export const REASONS = {
  unrecorded_issue: { label: 'Issued but not recorded', sign: -1 },
  lost: { label: 'Lost / missing', sign: -1 },
  damaged: { label: 'Damaged / written off', sign: -1 },
  expired: { label: 'Expired / spoiled', sign: -1 },
  unrecorded_receipt: { label: 'Received but not recorded', sign: 1 },
  found: { label: 'Found / returned to shelf', sign: 1 },
  unit_error: { label: 'Wrong unit or quantity recorded', sign: 0 },
  earlier_miscount: { label: 'Earlier count or entry mistake', sign: 0 },
  other: { label: 'Other (explain in the note)', sign: 0 },
}

const bad = (msg, status = 400) => new HttpError(status, msg)
const num = (v) => (v === null || v === undefined ? null : Number(v))
const sameQty = (a, b) => Math.abs(a - b) < 1e-9

/** The difference for one line: null until counted. */
export function lineVariance(l) {
  if (l.counted_qty === null || l.counted_qty === undefined) return null
  const v = roundQty(Number(l.counted_qty) - Number(l.system_qty))
  return sameQty(v, 0) ? 0 : v
}

/** Why a line cannot be closed yet ('' when fine). Pure, so it is easy to test. */
export function reasonProblem(variance, reason, note) {
  if (variance === null || variance === 0) return ''
  if (!reason) return 'choose a reason for the difference'
  const r = REASONS[reason]
  if (!r) return 'unknown reason'
  if (r.sign > 0 && variance < 0) return `“${r.label}” cannot explain a shortage`
  if (r.sign < 0 && variance > 0) return `“${r.label}” cannot explain a surplus`
  if (reason === 'other' && !String(note || '').trim()) return 'explain “Other” in the note'
  return ''
}

export function readCountedQty(v) {
  // only a plain number or a plain decimal string ("12", "2.5"); not true, [], "0x10", "1e3" or blanks
  const plain = typeof v === 'number' || (typeof v === 'string' && /^\d*\.?\d+$/.test(v.trim()))
  const n = plain ? Number(typeof v === 'string' ? v.trim() : v) : NaN
  if (!Number.isFinite(n)) throw bad('Enter the quantity counted (a number)')
  if (n < 0) throw bad('The quantity counted cannot be negative')
  if (n > MAX_QTY) throw bad('That quantity is too large')
  return roundQty(n)
}

function readText(v, max, label) {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ')
  if (s.length > max) throw bad(`${label} must be ${max} characters or fewer`)
  return s || null
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export function defaultName(countDate) {
  const [y, m] = countDate.split('-').map(Number)
  return `Stock count – ${MONTHS[m - 1]} ${y}`
}

/* ------------------------------------------------------------------ reading */

const HEADER_SQL = `SELECT c.*, c.count_date::text AS count_date_text,
    COUNT(l.id)::int AS total_lines,
    COUNT(l.counted_qty)::int AS counted_lines,
    COUNT(l.id) FILTER (WHERE l.counted_qty IS NOT NULL AND l.counted_qty <> l.system_qty)::int AS variance_lines,
    COUNT(l.id) FILTER (WHERE l.applied_at IS NOT NULL)::int AS adjusted_lines
  FROM stock_counts c LEFT JOIN stock_count_lines l ON l.count_id = c.id`

/** Variances are hidden while a blind count is still open. */
const hidden = (c) => c.blind && c.status === 'open'

function mapHeader(r) {
  return {
    id: r.id,
    name: r.name,
    countDate: r.count_date_text,
    blind: r.blind,
    category: r.category,
    notes: r.notes,
    status: r.status,
    startedBy: r.started_by,
    startedAt: r.started_at,
    submittedBy: r.submitted_by,
    submittedAt: r.submitted_at,
    closedBy: r.closed_by,
    closedAt: r.closed_at,
    cancelledBy: r.cancelled_by,
    cancelledAt: r.cancelled_at,
    totalLines: r.total_lines,
    countedLines: r.counted_lines,
    varianceLines: hidden(r) ? null : r.variance_lines,
    adjustedLines: r.adjusted_lines,
  }
}

export async function listCounts(db, siteId) {
  const { rows } = await db.query(
    `${HEADER_SQL} WHERE c.site_id = $1 GROUP BY c.id ORDER BY c.count_date DESC, c.started_at DESC LIMIT 200`,
    [siteId]
  )
  return rows.map(mapHeader)
}

function mapLine(r, hide) {
  const variance = hide ? null : lineVariance(r)
  return {
    id: r.id,
    itemId: r.item_id,
    name: r.item_name,
    sku: r.sku,
    category: r.category,
    unit: r.unit,
    counted: num(r.counted_qty),
    firstCounted: num(r.first_counted_qty),
    recounted: r.first_counted_qty !== null && r.counted_qty !== null && !sameQty(Number(r.first_counted_qty), Number(r.counted_qty)),
    countedBy: r.counted_by,
    countedAt: r.counted_at,
    systemQty: hide ? null : Number(r.system_qty),
    variance,
    reason: r.reason,
    note: r.note,
    adjustment: num(r.adjustment),
    qtyBefore: num(r.qty_before),
    qtyAfter: num(r.qty_after),
    appliedAt: r.applied_at,
    // stock moved since this line was counted (only meaningful while the count is still being reviewed)
    movedSince: !hide && r.live_qty !== undefined && r.live_qty !== null && !r.applied_at && r.counted_qty !== null
      ? !sameQty(Number(r.live_qty), Number(r.system_qty)) : false,
  }
}

/** Summary by reason for the lines that carry a difference. */
export function summarise(lines) {
  const byReason = new Map()
  let shortage = 0
  let surplus = 0
  let matched = 0
  for (const l of lines) {
    if (l.variance === null) continue
    if (l.variance === 0) { matched++; continue }
    if (l.variance < 0) shortage += 1
    else surplus += 1
    const key = l.reason || 'none'
    const e = byReason.get(key) || { reason: key, lines: 0, net: 0 }
    e.lines += 1
    e.net = roundQty(e.net + l.variance)
    byReason.set(key, e)
  }
  return { matched, shortageLines: shortage, surplusLines: surplus, byReason: [...byReason.values()] }
}

export async function getCount(db, id, siteId) {
  const h = await db.query(`${HEADER_SQL} WHERE c.id = $1 AND c.site_id = $2 GROUP BY c.id`, [id, siteId])
  if (!h.rows[0]) throw bad('Stock count not found', 404)
  const header = h.rows[0]
  const { rows } = await db.query(
    `SELECT l.*, i.quantity AS live_qty
     FROM stock_count_lines l LEFT JOIN items i ON i.id = l.item_id
     WHERE l.count_id = $1 ORDER BY lower(l.category), lower(l.item_name), l.id`,
    [id]
  )
  const hide = hidden(header)
  const lines = rows.map((r) => mapLine(r, hide))
  return { count: mapHeader(header), lines, summary: hide ? null : summarise(lines) }
}

/**
 * One line plus the count's header, for the save that happens on every Enter press. It stays small (no other lines, no
 * summary) so counting a 5,000-item store does not re-send the whole sheet each time.
 */
export async function getLine(db, id, siteId, itemId) {
  const h = await db.query(`${HEADER_SQL} WHERE c.id = $1 AND c.site_id = $2 GROUP BY c.id`, [id, siteId])
  if (!h.rows[0]) throw bad('Stock count not found', 404)
  const { rows } = await db.query(
    `SELECT l.*, i.quantity AS live_qty FROM stock_count_lines l LEFT JOIN items i ON i.id = l.item_id
     WHERE l.count_id = $1 AND l.item_id = $2`,
    [id, itemId]
  )
  return { count: mapHeader(h.rows[0]), line: rows[0] ? mapLine(rows[0], hidden(h.rows[0])) : null }
}

/** Adjustments a count made to one item (shown on the item page). */
export async function adjustmentsForItem(db, itemId, siteId, limit = 20) {
  const { rows } = await db.query(
    `SELECT l.adjustment, l.unit, l.qty_before, l.qty_after, l.reason, l.note, l.applied_at, c.id AS count_id, c.name, c.count_date::text AS count_date, c.closed_by
     FROM stock_count_lines l
     JOIN stock_counts c ON c.id = l.count_id
     WHERE l.item_id = $1 AND c.site_id = $2 AND l.applied_at IS NOT NULL
     ORDER BY l.applied_at DESC LIMIT $3`,
    [itemId, siteId, limit]
  )
  return rows.map((r) => ({
    countId: r.count_id, countName: r.name, countDate: r.count_date,
    unit: r.unit || '', adjustment: Number(r.adjustment), before: Number(r.qty_before), after: Number(r.qty_after),
    reason: r.reason, reasonLabel: REASONS[r.reason]?.label || r.reason, note: r.note,
    appliedAt: r.applied_at, approvedBy: r.closed_by,
  }))
}

/* ------------------------------------------------------------------ writing (all inside the caller's transaction) */

async function lockCount(client, id, siteId) {
  const { rows } = await client.query('SELECT * FROM stock_counts WHERE id = $1 AND site_id = $2 FOR UPDATE', [id, siteId])
  if (!rows[0]) throw bad('Stock count not found', 404)
  return rows[0]
}

export async function startCount(client, { siteId, name, countDate, blind, category, notes, user }) {
  const date = String(countDate || '').slice(0, 10)
  if (!isCalendarDate(date)) throw bad('Choose the date of the count')
  // the server clock is UTC but people count in their own time zone (up to a day ahead of UTC), so allow tomorrow's UTC date
  const latest = new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10)
  if (date > latest) throw bad('The count date cannot be in the future')
  const finalName = readText(name, MAX_NAME, 'The name') || defaultName(date)
  const cat = readText(category, 120, 'The category')
  const note = readText(notes, 500, 'The notes')
  // never copy item quantities while an item is being converted to another unit (services/baseUnitChange.js takes the same lock)
  await lockUnitsAndCounts(client, siteId)
  let created
  try {
    created = await client.query(
      `INSERT INTO stock_counts (site_id, name, count_date, blind, category, notes, started_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [siteId, finalName, date, blind !== false, cat, note, user || 'Unknown']
    )
  } catch (e) {
    if (e.code === '23505') throw bad('A stock count is already in progress for this site. Finish or cancel it first.', 409)
    throw e
  }
  const id = created.rows[0].id
  const ins = await client.query(
    `INSERT INTO stock_count_lines (count_id, item_id, item_name, sku, category, unit, system_qty)
     SELECT $1, i.id, i.name, i.sku, i.category,
            CASE WHEN i.item_type = 'kit' THEN 'sets' ELSE bu.abbreviation END, i.quantity
     FROM items i LEFT JOIN units bu ON bu.id = i.base_unit_id
     WHERE i.site_id = $2 AND ($3::text IS NULL OR lower(btrim(i.category)) = lower($3))`,
    [id, siteId, cat]
  )
  if (!ins.rowCount) throw bad(cat ? `There are no items in “${cat}”` : 'There are no items to count')
  return id
}

/**
 * Record (or recount) one item, and/or set its reason and note.
 * body: { counted?: number, reason?: string|null, note?: string|null }
 */
export async function setLine(client, { id, siteId, itemId, body, user, role }) {
  const c = await lockCount(client, id, siteId)
  if (c.status !== 'open' && c.status !== 'submitted') throw bad('This count is closed and can no longer be changed', 409)
  // Separation of duties: the people who count are staff/admins; a submitted count is reviewed by a manager/admin.
  // A manager therefore cannot count (or alter) an open count, and staff cannot touch one that is in review.
  if (c.status === 'submitted' && !isManagerOrAdmin(role)) throw bad('This count is waiting for a manager’s review', 403)
  if (c.status === 'open' && !canOperateStock(role)) throw bad('Managers review counts; they do not take them. Ask a staff member to count.', 403)
  const cur = await client.query('SELECT * FROM stock_count_lines WHERE count_id = $1 AND item_id = $2 FOR UPDATE', [id, itemId])
  const line = cur.rows[0]
  if (!line) throw bad('That item is not part of this count', 404)

  const sets = []
  const vals = []
  const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`) }

  if (body.counted !== undefined) {
    if (body.counted === null && c.status === 'submitted') throw bad('Enter a quantity (reopen the count to clear a line)')
    if (body.counted === null) {
      add('counted_qty', null); add('first_counted_qty', null); add('counted_by', null); add('counted_at', null)
      add('reason', null); add('note', null)
    } else {
      const q = readCountedQty(body.counted)
      const live = await client.query('SELECT quantity FROM items WHERE id = $1', [itemId]) // a plain read: saving a count must not block issuing
      if (!live.rows[0]) throw bad('That item no longer exists', 404)
      add('counted_qty', q)
      if (line.first_counted_qty === null) add('first_counted_qty', q)
      add('system_qty', live.rows[0].quantity)
      add('counted_by', user || 'Unknown')
      sets.push('counted_at = NOW()')
    }
  }
  if (body.reason !== undefined && body.counted !== null) {
    const r = body.reason === '' ? null : body.reason
    if (r !== null && !REASONS[r]) throw bad('Unknown reason')
    add('reason', r)
  }
  if (body.note !== undefined && body.counted !== null) add('note', readText(body.note, MAX_NOTE, 'The note'))
  if (!sets.length) return
  vals.push(line.id)
  await client.query(`UPDATE stock_count_lines SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals)
}

export async function submitCount(client, { id, siteId, user, allowUncounted }) {
  const c = await lockCount(client, id, siteId)
  if (c.status !== 'open') throw bad('This count has already been submitted', 409)
  const { rows } = await client.query(
    'SELECT COUNT(*)::int AS total, COUNT(counted_qty)::int AS counted FROM stock_count_lines WHERE count_id = $1',
    [id]
  )
  const { total, counted } = rows[0]
  if (!counted) throw bad('Count at least one item before submitting')
  if (counted < total && !allowUncounted) {
    const e = bad(`${total - counted} item${total - counted === 1 ? ' has' : 's have'} not been counted yet`)
    e.extra = { code: 'UNCOUNTED', uncounted: total - counted }
    throw e
  }
  await client.query(`UPDATE stock_counts SET status = 'submitted', submitted_by = $2, submitted_at = NOW() WHERE id = $1`, [id, user || 'Unknown'])
}

export async function reopenCount(client, { id, siteId }) {
  const c = await lockCount(client, id, siteId)
  if (c.status !== 'submitted') throw bad('Only a submitted count can be reopened', 409)
  await client.query(`UPDATE stock_counts SET status = 'open', submitted_by = NULL, submitted_at = NULL WHERE id = $1`, [id])
}

export async function cancelCount(client, { id, siteId, user }) {
  const c = await lockCount(client, id, siteId)
  if (c.status !== 'open' && c.status !== 'submitted') throw bad('Only a count in progress can be cancelled', 409)
  await client.query(`UPDATE stock_counts SET status = 'cancelled', cancelled_by = $2, cancelled_at = NOW() WHERE id = $1`, [id, user || 'Unknown'])
}

/** Approve: post every difference as an adjustment (one transaction, all or nothing) and lock the record. */
export async function closeCount(client, { id, siteId, user }) {
  const c = await lockCount(client, id, siteId)
  if (c.status !== 'submitted') throw bad('Submit the count for review before closing it', 409)
  const { rows } = await client.query(
    `SELECT * FROM stock_count_lines WHERE count_id = $1 AND counted_qty IS NOT NULL ORDER BY item_id`,
    [id]
  )
  const problems = []
  const todo = []
  for (const l of rows) {
    const v = lineVariance(l)
    if (v === 0) continue
    const p = reasonProblem(v, l.reason, l.note)
    if (p) problems.push(`${l.item_name}: ${p}`)
    else todo.push({ l, v })
  }
  if (problems.length) {
    const e = bad(`${problems.length} difference${problems.length === 1 ? '' : 's'} still need a valid reason – ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; …' : ''}`)
    e.extra = { code: 'REASONS_MISSING', count: problems.length }
    throw e
  }
  for (const { l, v } of todo) {
    if (!l.item_id) continue // the item was deleted after it was counted; nothing to adjust
    const live = await client.query('SELECT quantity, name FROM items WHERE id = $1 FOR UPDATE', [l.item_id])
    if (!live.rows[0]) continue // item deleted meanwhile (its line goes with it)
    const before = Number(live.rows[0].quantity)
    if (before + v < -1e-9) {
      throw bad(`${live.rows[0].name}: stock changed since it was counted (now ${before}) so the adjustment of ${v} would go below zero. Reopen the count and recount it.`, 409)
    }
    const after = await applyStockDelta(client, l.item_id, v)
    await client.query(
      `UPDATE stock_count_lines SET adjustment = $2, qty_before = $3, qty_after = $4, applied_at = NOW() WHERE id = $1`,
      [l.id, v, before, after]
    )
  }
  await client.query(`UPDATE stock_counts SET status = 'closed', closed_by = $2, closed_at = NOW() WHERE id = $1`, [id, user || 'Unknown'])
  return { adjusted: todo.length }
}
