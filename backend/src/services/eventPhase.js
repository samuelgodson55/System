/**
 * Optional "period" tag on stock issued to an event: 'setup' | 'event' | 'teardown'.
 *
 * It is stored in ONE nullable column, transactions.event_phase. NULL (the value for every existing line, and for
 * anything issued without choosing a period) means "not stated": the Event Planner then falls back to the
 * time-based split it always used. The tag is written with a separate UPDATE after the normal INSERT, and only when
 * a period was actually chosen, so an issue without a period runs exactly the same SQL as before. If the column is
 * ever missing (a migration step that failed, an older database) the tag is skipped and the issue still succeeds.
 */
import { query } from '../db/pool.js'

export const EVENT_PHASES = ['setup', 'event', 'teardown']

/** Validate the `eventPhase` value of a request. Returns { value } (null = not stated) or { error }. */
export function readEventPhase(input) {
  if (input === undefined || input === null || input === '') return { value: null }
  if (typeof input === 'string' && EVENT_PHASES.includes(input)) return { value: input }
  return { error: 'Period must be set-up, event day or tear-down' }
}

let column = null
let checkedAt = 0
const RECHECK_MS = 30_000
/**
 * Does transactions.event_phase exist? Only a positive answer is cached (so it self-heals after a later migration),
 * and even that is re-checked every 30 seconds, so if the column ever disappears under a running server (a manual
 * change, an unusual restore) the app returns to the time-based behaviour on its own within half a minute.
 */
export async function hasEventPhaseColumn(client = null) {
  if (column === true && Date.now() - checkedAt < RECHECK_MS) return true
  checkedAt = Date.now()
  const sql = `SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'transactions' AND column_name = 'event_phase' LIMIT 1`
  try {
    // Inside a request that already holds a database connection, ask on THAT connection (in a savepoint, so a failure
    // cannot spoil its transaction). Asking the pool for a second connection while holding one can starve the pool
    // when many requests do it at once.
    if (client) {
      await client.query('SAVEPOINT event_phase_check')
      try {
        const { rows } = await client.query(sql)
        column = rows.length > 0
        await client.query('RELEASE SAVEPOINT event_phase_check')
      } catch (e) {
        await client.query('ROLLBACK TO SAVEPOINT event_phase_check')
        throw e
      }
    } else {
      column = (await query(sql)).rows.length > 0
    }
  } catch {
    column = false
  }
  return column
}

/**
 * Tag ledger lines (inside the caller's database transaction) with their period. No-op without a period or column.
 * Best effort by design: it runs inside a savepoint, so if the update ever fails (for instance the column vanished
 * during a restore) only the tag is lost, the issue itself still goes through. Returns true when the tag was written.
 */
export async function tagEventPhase(client, ids, phase) {
  if (!phase || !ids?.length) return false
  if (!(await hasEventPhaseColumn(client))) return false
  await client.query('SAVEPOINT event_phase_tag')
  try {
    await client.query('UPDATE transactions SET event_phase = $1 WHERE id = ANY($2::uuid[])', [phase, ids])
    await client.query('RELEASE SAVEPOINT event_phase_tag')
    return true
  } catch (e) {
    await client.query('ROLLBACK TO SAVEPOINT event_phase_tag')
    column = null // look again next time
    console.error('Could not tag the period on the issued lines (the issue itself was saved):', e.message)
    return false
  }
}

/**
 * A return has no period of its own: it takes the period of the issue it gives back. The return code already splits a
 * return into slices { quantity, source, eventId } by walking the person's open issues oldest-first (FIFO); this walks
 * the very same lots, also reading each issue's period, and splits an event slice further when the stock it covers was
 * issued under different periods. The quantities per event are unchanged (only more, smaller slices), and a slice
 * whose source issue had no period stays untagged. If anything does not line up, or the column is missing, the slices
 * come back exactly as given, so a return can never be blocked or changed by this.
 */
export async function withReturnPhases(client, { itemId, recipient, department, slices }) {
  if (!slices.some((s) => s.eventId)) return slices
  if (!(await hasEventPhaseColumn(client))) return slices
  await client.query('SAVEPOINT event_phase_return')
  try {
    const { rows } = await client.query(
      `SELECT type, quantity, event_id, event_phase
       FROM transactions
       WHERE item_id = $1 AND recipient = $2 AND COALESCE(department, '') = $3 AND component_id IS NULL
       ORDER BY created_at ASC, id ASC`,
      [itemId, recipient, department || '']
    )
    const EPS = 1e-6
    const lots = []
    for (const r of rows) {
      const q = Number(r.quantity) || 0
      if (r.type === 'issue') lots.push({ eventId: r.event_id || null, phase: r.event_phase || null, qty: q })
      else if (r.type === 'return') {
        let left = q
        while (left > EPS && lots.length) {
          const take = Math.min(lots[0].qty, left)
          lots[0].qty -= take
          left -= take
          if (lots[0].qty <= EPS) lots.shift()
        }
      }
    }
    const open = lots.filter((l) => l.qty > EPS)
    const out = []
    let k = 0
    for (const s of slices) {
      let need = s.quantity
      const parts = []
      while (need > EPS && k < open.length) {
        const lot = open[k]
        if ((lot.eventId || null) !== (s.eventId || null)) throw new Error('open issues do not line up with the return slices')
        const take = Math.round(Math.min(lot.qty, need) * 1e10) / 1e10
        const last = parts[parts.length - 1]
        if (last && last.eventPhase === (s.eventId ? lot.phase : null)) last.quantity = Math.round((last.quantity + take) * 1e10) / 1e10
        else parts.push({ ...s, quantity: take, eventPhase: s.eventId ? lot.phase : null })
        lot.qty -= take
        need -= take
        if (lot.qty <= EPS) k++
      }
      if (need > EPS) throw new Error('return is larger than the open issues')
      // keep the slice's own (already rounded) quantity when it was not split, so nothing drifts
      if (parts.length === 1) parts[0].quantity = s.quantity
      out.push(...parts)
    }
    await client.query('RELEASE SAVEPOINT event_phase_return')
    return out
  } catch (e) {
    await client.query('ROLLBACK TO SAVEPOINT event_phase_return')
    return slices
  }
}
