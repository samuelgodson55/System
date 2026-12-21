/**
 * "Units version": a counter that goes up every time an administrator converts an item to another base unit
 * (services/baseUnitChange.js). A screen that was loaded before that still shows (and would send) numbers in the OLD unit:
 * a fault quantity, the stock figure of the Edit form. Each browser therefore remembers the version it loaded with and sends it
 * on every change (header X-Units-Epoch); a request that carries an older one is refused with 409 UNITS_CHANGED, the screen
 * reloads, and nothing is written in the wrong unit.
 *
 * The version alone leaves one gap: a change that passed the check an instant BEFORE a conversion started would then wait on the
 * item's row lock and be written in the old unit AFTER it. So a conversion first closes a gate and waits for every change that
 * already passed to finish; changes arriving meanwhile wait at the gate and are checked again against the new version.
 * (The gate lives in this process, which is how the app runs: one backend. The conversion itself is protected by database locks
 * regardless.)
 *
 * Stored as one app_settings row (no schema change; no row means 0). Requests WITHOUT the header (older browsers, scripts,
 * integrations) are not affected. If the check itself cannot run, the request goes through: this is a safety net and must never be
 * the reason writes stop.
 */
// The pool is loaded only when the guard actually runs, never at import: importing this file (e.g. from the conversion service
// or a test) must not open a connection configuration before the caller has set DATABASE_URL.
const getPool = async () => (await import('../db/pool.js')).pool

export const EPOCH_KEY = 'units_epoch'
export const HEADER = 'x-units-epoch'
export const UNITS_CHANGED = 'UNITS_CHANGED'
export const UNITS_CHANGED_MESSAGE =
  'An administrator has just changed how an item is counted, and this screen was showing the old unit. It has been refreshed: check the quantities and try again.'

/** Makes the gate (one per process; tests make their own). */
export function makeGate() {
  const g = { closed: false, opened: Promise.resolve(), open: () => {}, inFlight: 0, onDrained: null }
  /** a change that passed the check is running until leave() */
  g.enter = async () => {
    while (g.closed) await g.opened
    g.inFlight++ // no await between leaving the loop and counting: nothing can close the gate in between
  }
  g.leave = () => {
    g.inFlight--
    if (g.inFlight <= 0 && g.onDrained) g.onDrained()
  }
  /** run fn with no checked change in flight and none starting; others queue behind it */
  g.runExclusively = async (fn, { drainMs = 15000 } = {}) => {
    while (g.closed) await g.opened
    g.closed = true
    g.opened = new Promise((resolve) => { g.open = resolve })
    try {
      if (g.inFlight > 0) {
        await Promise.race([
          new Promise((resolve) => { g.onDrained = resolve }),
          new Promise((resolve) => setTimeout(resolve, drainMs)), // something hung: the database locks still keep the conversion safe
        ])
        g.onDrained = null
      }
      return await fn()
    } finally {
      g.closed = false
      g.open()
    }
  }
  return g
}
export const gate = makeGate()

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
// the conversion carries its own guard (the unit the admin saw), and sign-in has nothing to do with units
const EXEMPT = [/^\/auth(\/|$)/, /^\/items\/[^/]+\/change-base-unit\/?$/]

/** The current version as text ("0" when it was never changed). */
export async function readEpoch(db) {
  const { rows } = await db.query('SELECT value FROM app_settings WHERE key = $1', [EPOCH_KEY])
  return rows[0] ? String(rows[0].value) : '0'
}

/** Go up by one, inside the caller's transaction, so the new version appears together with the converted data. */
export async function bumpEpoch(client) {
  const { rows } = await client.query(
    `INSERT INTO app_settings (key, value) VALUES ($1, '1')
     ON CONFLICT (key) DO UPDATE SET value = (app_settings.value::bigint + 1)::text, updated_at = NOW()
     RETURNING value`,
    [EPOCH_KEY]
  )
  return String(rows[0].value)
}

/**
 * Express guard for every change (POST / PUT / PATCH / DELETE). `deps` exist so the logic can be tested without a database.
 */
export function makeUnitsEpochGuard(deps = {}) {
  const read = deps.readEpoch || (async () => readEpoch(await getPool()))
  const g = deps.gate || gate
  return async function unitsEpochGuard(req, res, next) {
    if (SAFE_METHODS.has(req.method)) return next()
    const sent = req.get(HEADER)
    if (sent === undefined || sent === '') return next()
    if (EXEMPT.some((re) => re.test(req.path))) return next()
    await g.enter() // waits while a conversion is running, so the version read below is the one that conversion committed
    let left = false
    const leave = () => { if (!left) { left = true; g.leave() } }
    let stale = false
    try {
      stale = String(sent).trim() !== (await read())
    } catch (e) {
      console.error('units version check skipped (the request goes ahead):', e.message)
    }
    if (stale) {
      leave()
      return res.status(409).json({ error: UNITS_CHANGED_MESSAGE, code: UNITS_CHANGED })
    }
    res.once('finish', leave)
    res.once('close', leave)
    return next()
  }
}

export const unitsEpochGuard = makeUnitsEpochGuard()
