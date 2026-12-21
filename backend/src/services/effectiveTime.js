/**
 * "Effective date & time" of a stock movement (administrators only).
 *
 * Why: stock is sometimes handed out at night and entered the next morning. Without this, the entry is stamped with the
 * moment it was typed in, so the daily report, the event log, the item history and the exports all show the wrong day.
 *
 * How (and why it is safe for data already in use):
 *  - Every report already reads transactions.created_at, so the moment the administrator chooses simply becomes
 *    created_at. Nothing that reads the ledger needs to change.
 *  - The real moment of entry is kept in transactions.recorded_at (NULL for every normal line), and every back-dated
 *    entry or re-dated line is written to the audit trail (who, when it was really entered, as of when).
 *  - The moment is applied by a database trigger (db/schema.js) from a transaction-local setting that only this module
 *    sets, after checking the role. No INSERT site can forget it, and a non-admin can never trigger it.
 *  - Guard rails: never in the future, never older than MAX_BACKDATE_DAYS, an explicit UTC offset is required (so the
 *    server's own time zone never matters), and a return can never be placed before the issue it gives back.
 *
 * Everything here expects to run inside withTransaction().
 */
import { HttpError, movePieceEvents } from './kits.js'
import { expandKitEntry } from './kitEntry.js'
import { isAdmin } from './accounts.js'
import { recordAudit } from './audit.js'
import { QTY_EPSILON } from './itemUnits.js'

/** How far back an administrator may place an entry. Override with BACKDATE_MAX_DAYS (1 to 365). */
export const MAX_BACKDATE_DAYS = Math.min(365, Math.max(1, Number(process.env.BACKDATE_MAX_DAYS) || 60))
/** A clock a little ahead of the server's is not an error. */
const FUTURE_SLACK_MS = 2 * 60 * 1000
/** Within this of "now" the entry is simply recorded as now (nothing to back-date). */
const NOW_WINDOW_MS = 60 * 1000

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * Validate a date & time sent by the browser. Admin only. Returns a Date (never in the future), or throws HttpError.
 * `value` must be an ISO-8601 text WITH an offset, e.g. 2026-12-12T21:30:00+01:00 or ...Z.
 */
export function parseMoment(value, user, now = new Date()) {
  if (!isAdmin(user?.role)) throw new HttpError(403, 'Only an administrator can set the date and time of an entry')
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value)) throw new HttpError(400, 'Enter a valid date and time')
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Enter a valid date and time')
  if (d.getTime() - now.getTime() > FUTURE_SLACK_MS) throw new HttpError(400, 'The date and time cannot be in the future')
  if (now.getTime() - d.getTime() > MAX_BACKDATE_DAYS * 86400000) {
    throw new HttpError(400, `The date and time cannot be more than ${MAX_BACKDATE_DAYS} days ago`)
  }
  return d.getTime() > now.getTime() ? new Date(now.getTime()) : d
}

/**
 * For a NEW entry: null when nothing was asked for (or the moment is "just now"), else the Date to record it as.
 * A non-admin who sends the field at all is refused (403) rather than silently ignored.
 */
export function readOccurredAt(value, user, now = new Date()) {
  if (value === undefined || value === null || value === '') return null
  const d = parseMoment(value, user, now)
  return now.getTime() - d.getTime() <= NOW_WINDOW_MS ? null : d
}

/** "12 Dec 2026, 21:30" in the viewer's time zone when it is a real one, else UTC. Display only. */
export function formatMoment(date, tz) {
  const opts = { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
  try {
    return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: tz || 'UTC' }).format(date) + (tz ? '' : ' UTC')
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: 'UTC' }).format(date) + ' UTC'
  }
}

// ---- who has what, in time order ----------------------------------------------------------------------------------------

/**
 * The lowest running balance (issued − returned, oldest first) of one item + recipient + department (+ kit piece).
 * Negative = at some moment more had been returned than had been issued, i.e. a return sits before its issue.
 * Same-moment lines count the issue first. `excludeIds` leaves lines out (to see how things stood before a change).
 */
export async function lowestBalance(client, key, excludeIds = []) {
  const { rows } = await client.query(
    `SELECT MIN(run) AS low FROM (
       SELECT SUM(CASE WHEN type = 'issue' THEN quantity ELSE -quantity END)
                OVER (ORDER BY created_at, (type = 'return'), id) AS run
       FROM transactions
       WHERE item_id = $1 AND recipient = $2 AND COALESCE(department, '') = $3
         AND component_id IS NOT DISTINCT FROM $4::uuid
         AND type IN ('issue', 'return')
         AND NOT (id = ANY($5::uuid[]))
     ) x`,
    [key.itemId, key.recipient, key.department || '', key.componentId || null, excludeIds]
  )
  return rows[0]?.low == null ? 0 : Number(rows[0].low)
}

/** Distinct { itemId, recipient, department, componentId } of the issue / return lines in `rows`. */
export function balanceKeys(rows) {
  const map = new Map()
  for (const r of rows) {
    if (!['issue', 'return'].includes(r.type) || !r.recipient) continue
    const key = { itemId: r.item_id, recipient: r.recipient, department: r.department || '', componentId: r.component_id || null }
    map.set(JSON.stringify(key), key)
  }
  return [...map.values()]
}

const ORDER_MESSAGE = (who) =>
  `That date and time would put a return before the issue it gives back${who ? ` (${who})` : ''}. Choose a time after the issue.`

// ---- new entries ----------------------------------------------------------------------------------------------------------

/**
 * Wrap the body of a withTransaction() so every ledger line it writes is recorded as of the moment the administrator chose
 * (body.occurredAt). With no moment chosen this returns `fn` behaviour unchanged. After `fn` has run it checks the history
 * still makes sense and writes ONE audit entry (all-or-nothing with the entries themselves).
 *
 *   withTransaction(stamped(req, async (client) => { ... }))
 */
export function stamped(req, fn, body = req.body) {
  return async (client) => {
    const at = readOccurredAt(body?.occurredAt, req.user)
    if (!at) return fn(client)
    await client.query("SELECT set_config('app.effective_at', $1, true)", [at.toISOString()])
    const out = await fn(client)
    await verifyAndAudit(client, req, at, typeof body?.tz === 'string' ? body.tz : null)
    return out
  }
}

async function verifyAndAudit(client, req, at, tz) {
  // the lines this very transaction wrote (recorded_at = NOW() is the transaction's start; created_at is the chosen moment)
  const { rows: made } = await client.query(
    `SELECT t.id, t.item_id, t.type, t.quantity, t.recipient, t.department, t.component_id, t.parent_txn_id, i.name AS item_name
     FROM transactions t JOIN items i ON i.id = t.item_id
     WHERE t.recorded_at = NOW() AND t.created_at = $1::timestamptz`,
    [at.toISOString()]
  )
  if (!made.length) return
  const ids = made.map((r) => r.id)
  for (const key of balanceKeys(made)) {
    const [before, after] = [await lowestBalance(client, key, ids), await lowestBalance(client, key)]
    if (after < -QTY_EPSILON && before >= -QTY_EPSILON) throw new HttpError(409, ORDER_MESSAGE(key.recipient))
  }
  const names = [...new Set(made.map((r) => r.item_name))]
  const lines = made.filter((r) => !r.parent_txn_id).length || made.length
  await recordAudit(client, req, {
    action: 'ledger.backdated',
    entityType: 'ledger',
    entityLabel: names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : ''),
    summary: `Recorded ${lines} stock ${lines === 1 ? 'line' : 'lines'} as of ${formatMoment(at, tz)} (entered later)`,
    details: {
      effectiveAt: at.toISOString(),
      enteredAt: new Date().toISOString(),
      lines,
      types: [...new Set(made.map((r) => r.type))],
      items: names.slice(0, 10),
    },
  })
}

// ---- existing entries -----------------------------------------------------------------------------------------------------

/**
 * Change the date & time of an existing line (administrators). `t` is the transactions row. Kit lines move together with
 * the rest of their set (the kit line and its piece lines share one moment).
 *   { occurredAt: ISO }            re-date it
 *   { restoreOriginalTime: true }  put back the moment it was really entered
 * Returns null when nothing changes, else { changes, ids } for the caller's audit entry.
 */
export async function retimeLine(client, t, body, user) {
  const wantsReset = body?.restoreOriginalTime === true
  const hasTime = body?.occurredAt !== undefined && body?.occurredAt !== null && body?.occurredAt !== ''
  if (!wantsReset && !hasTime) return null

  let target
  if (wantsReset) {
    if (!t.recorded_at) throw new HttpError(400, 'This entry still has the time it was entered')
    target = new Date(t.recorded_at)
  } else {
    target = parseMoment(body.occurredAt, user)
  }
  if (Math.abs(target.getTime() - new Date(t.created_at).getTime()) < 1000) return null

  // the whole entry moves together: a kit return is the set line, its pieces, and any further set / automatic closing line
  // written in the same save (a plain line, or a piece on its own, is just itself)
  const entry = await expandKitEntry(client, [t.id])
  const { rows: group } = await client.query(
    'SELECT *, created_at::text AS created_at_exact FROM transactions WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [entry.ids]
  )
  const ids = group.map((r) => r.id)
  const keys = balanceKeys(group)
  const before = []
  for (const key of keys) before.push(await lowestBalance(client, key))

  await client.query(
    wantsReset
      ? 'UPDATE transactions SET created_at = recorded_at, recorded_at = NULL WHERE id = ANY($1::uuid[]) AND recorded_at IS NOT NULL'
      : 'UPDATE transactions SET recorded_at = COALESCE(recorded_at, created_at), created_at = $2::timestamptz WHERE id = ANY($1::uuid[])',
    wantsReset ? [ids] : [ids, target.toISOString()]
  )

  // the "set opened" / "repacked" notes of a kit entry move with it (the whole entry shares one moment)
  const { rows: [moved] } = await client.query('SELECT created_at::text AS at FROM transactions WHERE id = $1', [t.id])
  for (const kitId of new Set(group.map((r) => r.item_id))) {
    await movePieceEvents(client, kitId, { lines: group.filter((r) => r.item_id === kitId), to: moved.at })
  }

  for (let i = 0; i < keys.length; i++) {
    const after = await lowestBalance(client, keys[i])
    if (after < -QTY_EPSILON && before[i] >= -QTY_EPSILON) throw new HttpError(409, ORDER_MESSAGE(keys[i].recipient))
  }
  // recovered parts: a line made from a receipt can never be older than that receipt
  const { rows: bad } = await client.query(
    `SELECT 1 FROM transactions c JOIN transactions p ON p.id = c.source_txn_id
     WHERE (c.id = ANY($1::uuid[]) OR p.id = ANY($1::uuid[])) AND c.created_at < p.created_at LIMIT 1`,
    [ids]
  )
  if (bad.length) {
    throw new HttpError(409, 'Parts from this entry were reissued, repaired or disposed of afterwards, so it cannot be moved after them.')
  }
  return { ids, from: t.created_at, to: target }
}
