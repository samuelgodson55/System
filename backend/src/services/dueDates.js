/**
 * Optional "return by" date on an issue (transactions.due_date) and the reminders made from it.
 *
 * Nothing is stored about "still out": it is worked out from the ledger each time, so returns, undo, edits and deletes
 * are reflected at once. Returns settle the OLDEST issue of the same item / piece, person and department first (the
 * same rule the return screens use), and whatever is left of an issue that has a date is what a reminder is about.
 */
import { HttpError } from './kits.js'
import { tidyQty, QTY_EPSILON } from './itemUnits.js'

export const DUE_SOON_DAYS = 3 // used until an administrator chooses another figure in Settings
export const DUE_SOON_KEY = 'due_soon_days'
export const MAX_DUE_SOON_DAYS = 90

/** A whole number of days, 0 (only the day itself) to MAX_DUE_SOON_DAYS; null when it is not one. */
export function parseDueSoonDays(value) {
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN
  return Number.isInteger(n) && n >= 0 && n <= MAX_DUE_SOON_DAYS ? n : null
}

export async function getDueSoonDays(db) {
  const { rows } = await db.query('SELECT value FROM app_settings WHERE key = $1', [DUE_SOON_KEY])
  return parseDueSoonDays(rows[0]?.value) ?? DUE_SOON_DAYS
}
const DAY = 86_400_000

const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY)

/** null when none was given. `issuedAt`: when the stock went out (a day of slack covers time zones). */
export function readDueDate(value, issuedAt = new Date()) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !isDay(value)) throw new HttpError(400, 'Enter a valid return date')
  const ahead = daysBetween(new Date(issuedAt).toISOString().slice(0, 10), value)
  if (ahead < -1) throw new HttpError(400, 'The return date can’t be before the issue date')
  if (ahead > 731) throw new HttpError(400, 'The return date is more than two years away')
  return value
}

export async function setDueDate(client, ids, dueDate) {
  if (!ids.length) return
  // consumables are used up, so they never get a date (clearing one is always allowed)
  await client.query(
    `UPDATE transactions t SET due_date = $1::date FROM items i
     WHERE t.id = ANY($2::uuid[]) AND t.type = 'issue' AND i.id = t.item_id
       AND ($1::date IS NULL OR i.item_type <> 'consumable')`,
    [dueDate, ids]
  )
}

/** Everything still out that has a return date, most urgent first. `today` is the viewer's own calendar day. */
export async function listDue(db, { siteId, today, soonDays = DUE_SOON_DAYS }) {
  if (!isDay(String(today || ''))) throw new HttpError(400, 'today must be a date (YYYY-MM-DD)')
  const { rows } = await db.query(
    `WITH wanted AS (
       SELECT DISTINCT t.item_id, t.recipient, COALESCE(t.department, '') AS department
       FROM transactions t JOIN items i ON i.id = t.item_id
       WHERE i.site_id = $1 AND i.item_type <> 'consumable' -- dates saved on consumables earlier are ignored
         AND t.type = 'issue' AND t.due_date IS NOT NULL AND t.recipient <> ''
     )
     SELECT t.id, t.type, t.quantity, t.due_date::text AS due_date, t.item_id, t.component_id, t.recipient, t.parent_txn_id,
            w.department, i.name AS item_name, i.sku, i.item_type, bu.abbreviation AS base_unit, kc.name AS piece
     FROM wanted w
     JOIN transactions t ON t.item_id = w.item_id AND t.recipient = w.recipient
       AND COALESCE(t.department, '') = w.department
       AND t.type IN ('issue', 'return')
     JOIN items i ON i.id = t.item_id
     LEFT JOIN units bu ON bu.id = i.base_unit_id
     LEFT JOIN kit_components kc ON kc.id = t.component_id
     ORDER BY t.created_at, t.id`,
    [siteId]
  )
  const groups = new Map()
  for (const r of rows) {
    const key = JSON.stringify([r.item_id, r.component_id, r.recipient, r.department])
    const g = groups.get(key) || groups.set(key, { issues: [], returned: 0 }).get(key)
    if (r.type === 'return') g.returned += Number(r.quantity)
    else g.issues.push(r)
  }
  // what is left of every issue line, oldest first
  const open = new Map() // issue row -> quantity still out
  for (const g of groups.values()) {
    let returned = g.returned
    for (const r of g.issues) {
      const used = Math.min(returned, Number(r.quantity))
      returned -= used
      open.set(r, tidyQty(Number(r.quantity) - used))
    }
  }
  const byId = new Map([...open.keys()].map((r) => [r.id, r]))
  const out = new Map()
  for (const [r, left] of open) {
    // A whole-kit issue is dated on its set line. While the set is out that one line covers its pieces; once the
    // set is closed, any piece still missing is reminded about under the set's date.
    const set = r.parent_txn_id ? byId.get(r.parent_txn_id) : null
    if (set && open.get(set) > QTY_EPSILON) continue
    const due = set ? set.due_date : r.due_date
    if (!due || !(left > QTY_EPSILON)) continue
    const key = JSON.stringify([r.item_id, r.recipient, r.department, due])
    let line = out.get(key)
    if (!line) {
      line = {
        key, itemId: r.item_id, itemName: r.item_name, sku: r.sku, recipient: r.recipient, department: r.department,
        dueDate: due, days: daysBetween(today, due), quantity: 0,
        unit: r.item_type === 'kit' ? 'sets' : r.base_unit || 'pcs', pieces: [], ids: [],
      }
      out.set(key, line)
    }
    line.ids.push(r.id)
    if (set && !line.ids.includes(set.id)) line.ids.push(set.id) // so changing or removing the date sticks
    if (!r.component_id) line.quantity = tidyQty(line.quantity + left)
    else {
      const p = line.pieces.find((x) => x.name === r.piece)
      if (p) p.quantity += left
      else line.pieces.push({ name: r.piece, quantity: left })
    }
  }
  const lines = [...out.values()].sort((a, b) => a.days - b.days || a.itemName.localeCompare(b.itemName))
  const overdue = lines.filter((l) => l.days < 0).length
  const dueSoon = lines.filter((l) => l.days >= 0 && l.days <= soonDays).length
  return { today, soonDays, overdue, dueSoon, lines }
}
