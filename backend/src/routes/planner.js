/**
 * Event Planner (beta). Read-mostly and fully separate from stock: it never writes to items or
 * transactions. The only thing it stores is what each event actually needed (attendance + crew numbers,
 * two nullable columns on `events`) so later events can be predicted from the trend.
 *
 *   GET  /api/planner/actuals             recorded attendance / crew per event of this site
 *   PUT  /api/planner/events/:id/actuals  record (or clear) them for one event (incl. set-up / tear-down phases)
 *   GET  /api/planner/forecast            ?attendance=N[&location=..][&excludeEventId=..][&tz=Area/City]
 *                                         [&adjustHours=1&hours=H&setupHours=H&teardownHours=H]  (optional shift-length scaling of crew)
 *                                         The answer also carries `accuracy` (leave-one-out backtest on past events) and a per-line `model`.
 *
 * Cleaning plan (the site's zones / duty posts, see services/cleaningPlan.js). Stored per site in app_settings; it never
 * touches stock, events or the numbers above, and the planner works exactly as before while no plan is saved.
 *   GET    /api/planner/cleaning-plan            the site's saved plan (null when none) + when it was last saved
 *   GET    /api/planner/cleaning-plan/calc       ?locations=id,id[&venue=text]  people needed for the locations in use
 *   GET    /api/planner/cleaning-plan/template   admin: the built-in WSC plan, to review and save
 *   PUT    /api/planner/cleaning-plan            admin: save the plan { plan, expectedUpdatedAt? }
 *   DELETE /api/planner/cleaning-plan            admin: remove the plan
 *   (calc also takes optional &estimates=0|1 &teams=0,1 &uplift=N and answers with `coverage` (blank / unaccounted areas, see
 *    services/cleaningGaps.js), `adjusted` (the totals with those choices applied) and `lapses` (what past plans got wrong).)
 *
 * Plan log (the cleaning plans people really used, compared later with what the event needed; services/plannerLog.js).
 * One JSON value per site in app_settings (planner_log_<siteId>): no new table or column.
 *   GET    /api/planner/cleaning-log             logged plans compared with recorded numbers, plus the summary
 *   POST   /api/planner/cleaning-log             { eventId?, name, date, venue, areas, cleaners, attendance?, basis?, uplift? }
 *   DELETE /api/planner/cleaning-log/:entryId    remove one logged plan
 *
 * Activation sheets (the form the event team sends before an event, see services/activationSheet.js). Stored per site as
 * one JSON value in app_settings, like the cleaning plan: no new table or column, so nothing a restored backup could trip over.
 *   GET    /api/planner/activation-sheets            this site's sheets (newest first)
 *   POST   /api/planner/activation-sheets            { sheet }                         create
 *   PUT    /api/planner/activation-sheets/:sheetId   { sheet, expectedUpdatedAt? }     replace (409 if someone saved since)
 *   DELETE /api/planner/activation-sheets/:sheetId   remove
 */
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { query, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { requireSite, siteEventParam } from '../middleware/site.js'
import { uuidParam, isUuid } from '../middleware/validate.js'
import { hasEventPhaseColumn } from '../services/eventPhase.js'
import { recordAudit } from '../services/audit.js'
import { WSC_CLEANING_PLAN } from '../services/cleaningPlanTemplate.js'
import { computeCleaning, matchVenue, readPlan, LIMITS as PLAN_LIMITS } from '../services/cleaningPlan.js'
import { adjustTotals, analyseCoverage, readAdjustments, readRequested } from '../services/cleaningGaps.js'
import { MAX_LOG_BYTES, addEntry, analyseLapses, readEntry, readStore as readLogStore, serialiseStore as serialiseLogStore } from '../services/plannerLog.js'
import { LIMITS as SHEET_LIMITS, readSheet, readStore, serialiseStore } from '../services/activationSheet.js'
import { cachedAccuracy, consumableForecast, crewForecast, readCrew, readEventTimes, readPhases, splitUsageByPhase, MAX_PHASE_HOURS, PHASE_KEYS } from '../services/forecast.js'

const router = Router()
router.use(authenticate, requireSite)
router.param('id', uuidParam)
router.param('id', siteEventParam)

// Newest events first; older ones add little and would only slow the query down.
const HISTORY_LIMIT = 40
const MAX_ATTENDANCE = 1_000_000

// Time zones that were already confirmed to exist in PostgreSQL, so a repeat forecast does not ask the database again.
// Only valid names are remembered (bounded), so a bad name is still refused every time.
const knownZones = new Set(['UTC'])
async function zoneExists(name) {
  if (knownZones.has(name)) return true
  const z = await query('SELECT 1 FROM pg_timezone_names WHERE name = $1', [name])
  if (!z.rows.length) return false
  if (knownZones.size >= 200) knownZones.clear()
  knownZones.add(name)
  return true
}

// The set-up / tear-down column is added in its own guarded migration step. If it is ever missing (migration step
// failed, or an older database), the planner keeps working exactly as before without phases instead of erroring.
let phasesColumn = null
async function hasPhases() {
  if (phasesColumn === true) return true
  try {
    const { rows } = await query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'events' AND column_name = 'phases' LIMIT 1`
    )
    phasesColumn = rows.length > 0
  } catch {
    phasesColumn = false
  }
  return phasesColumn // only a positive answer is cached, so it self-heals after a later migration
}

router.get('/actuals', async (req, res) => {
  try {
    const ph = await hasPhases()
    const { rows } = await query(
      `SELECT id, attendance, crew${ph ? ', phases' : ''} FROM events
       WHERE site_id = $1 AND (attendance IS NOT NULL OR crew IS NOT NULL${ph ? ' OR phases IS NOT NULL' : ''})`,
      [req.siteId]
    )
    res.json(rows.map((r) => ({ eventId: r.id, attendance: r.attendance, crew: r.crew || {}, phases: r.phases || {} })))
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load recorded event numbers' })
  }
})

router.put('/events/:id/actuals', async (req, res) => {
  try {
    const b = req.body || {}
    let attendance = null
    if (b.attendance !== undefined && b.attendance !== null && b.attendance !== '') {
      const n = Number(b.attendance)
      if (!Number.isInteger(n) || n < 0 || n > MAX_ATTENDANCE) {
        return res.status(400).json({ error: 'Attendance must be a whole number between 0 and 1,000,000' })
      }
      attendance = n
    }
    const { error, value: crew } = readCrew(b.crew)
    if (error) return res.status(400).json({ error })

    // `phases` is only touched when the request carries `phases` or `eventTimes`, so an older screen that does not
    // know about set-up / tear-down (or event-day times) can never wipe what was recorded. Send phases: null to clear
    // the set-up / tear-down, eventTimes: null to clear the event-day times. The event-day times live in the same
    // JSON under `event` ({ startTime, endTime }); a request that only knows set-up / tear-down keeps them.
    const ph = await hasPhases()
    const touchPhases = ph && (b.phases !== undefined || b.eventTimes !== undefined)
    let phases = null
    if (touchPhases) {
      const r = readPhases(b.phases)
      if (r.error) return res.status(400).json({ error: r.error })
      const t = readEventTimes(b.eventTimes)
      if (t.error) return res.status(400).json({ error: t.error })
      const cur = (await query('SELECT phases FROM events WHERE id = $1 AND site_id = $2', [req.params.id, req.siteId])).rows[0]?.phases || {}
      const merged = {
        ...(b.phases !== undefined ? r.value || {} : { ...(cur.setup ? { setup: cur.setup } : {}), ...(cur.teardown ? { teardown: cur.teardown } : {}) }),
      }
      const event = b.eventTimes !== undefined ? t.value : cur.event || null
      if (event) merged.event = event
      phases = Object.keys(merged).length ? merged : null
    }
    const params = [attendance, crew ? JSON.stringify(crew) : null, req.params.id, req.siteId]
    if (touchPhases) params.push(phases ? JSON.stringify(phases) : null)
    const { rows } = await query(
      `UPDATE events SET attendance = $1, crew = $2${touchPhases ? ', phases = $5' : ''} WHERE id = $3 AND site_id = $4
       RETURNING id, attendance, crew${ph ? ', phases' : ''}`,
      params
    )
    if (!rows.length) return res.status(404).json({ error: 'Event not found' })
    res.json({ eventId: rows[0].id, attendance: rows[0].attendance, crew: rows[0].crew || {}, phases: rows[0].phases || {} })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to save the event numbers' })
  }
})

router.get('/forecast', async (req, res) => {
  try {
    // strict: a wrong number is refused, never silently "corrected" into a different forecast
    const rawAttendance = Array.isArray(req.query.attendance) ? req.query.attendance[0] : req.query.attendance
    const attendance = /^\d{1,7}$/.test(String(rawAttendance ?? '').trim()) ? Number(String(rawAttendance).trim()) : 0
    if (!attendance || attendance > MAX_ATTENDANCE) {
      return res.status(400).json({ error: 'Enter the expected attendance (a whole number from 1 to 1,000,000)' })
    }
    const location = String(req.query.location || '').slice(0, 200)
    // Optional "adjust for shift length": the planned hours of each period. Off unless adjustHours is 1/true; a
    // period whose hours are not given is simply not adjusted, and a malformed number is refused (never guessed).
    const one = (v) => String(Array.isArray(v) ? v[0] : v ?? '').trim()
    const adjust = ['1', 'true'].includes(one(req.query.adjustHours).toLowerCase())
    const plannedHours = { event: null, setup: null, teardown: null }
    if (adjust) {
      for (const [key, name] of [['event', 'hours'], ['setup', 'setupHours'], ['teardown', 'teardownHours']]) {
        const raw = one(req.query[name])
        if (!raw) continue
        if (!/^\d{1,3}(\.\d{1,2})?$/.test(raw) || !(Number(raw) > 0) || Number(raw) > MAX_PHASE_HOURS) {
          return res.status(400).json({ error: 'The planned hours are not valid (a number above 0 and up to 336)' })
        }
        plannedHours[key] = Number(raw)
      }
    }
    const exclude = isUuid(req.query.excludeEventId) ? req.query.excludeEventId : null
    // the caller's time zone, so recorded set-up / tear-down clock times line up with when stock was issued
    let tz = 'UTC'
    const rawTz = String(Array.isArray(req.query.tz) ? req.query.tz[0] : req.query.tz || '').slice(0, 64)
    if (rawTz && rawTz !== 'UTC') {
      if (!(await zoneExists(rawTz))) return res.status(400).json({ error: 'Unknown time zone' })
      tz = rawTz
    }

    // Does each issue line carry the period it was issued for (transactions.event_phase)? Optional, see services/eventPhase.js
    const tp = await hasEventPhaseColumn()

    // Past events with a recorded head-count. Upcoming events are left out: their numbers are plans, not facts.
    const ph = await hasPhases()
    const ev = await query(
      `SELECT id, name, location, start_date, status, attendance, crew${ph ? ', phases' : ''}
       FROM events
       WHERE site_id = $1 AND attendance > 0 AND status <> 'upcoming' AND ($2::uuid IS NULL OR id <> $2)
       ORDER BY start_date DESC NULLS LAST, created_at DESC
       LIMIT ${HISTORY_LIMIT}`,
      [req.siteId, exclude]
    )
    const events = ev.rows.map((r) => ({
      id: r.id,
      name: r.name,
      location: r.location || '',
      startDate: r.start_date,
      status: r.status,
      attendance: r.attendance,
      crew: r.crew || null,
      phases: r.phases || null,
    }))

    let usage = []
    let phaseUsage = { setup: [], teardown: [] }
    if (events.length) {
      // net used = issued - returned, consumables only, for those events. A line issued with a chosen period
      // (Set-up / Event day / Tear-down on Issue Stock) counts for exactly that period. Every other line keeps the
      // time-based rule: when an event has recorded set-up / tear-down times, what was issued up to the end of set-up
      // counts for set-up and what was issued from the start of tear-down counts for tear-down (compared on the
      // caller's local clock); the rest is the event day.
      const byClock = ph
        ? `CASE WHEN setup_end IS NOT NULL AND lts <= setup_end THEN 'setup'
                WHEN teardown_start IS NOT NULL AND lts >= teardown_start THEN 'teardown'
                ELSE 'event' END`
        : `'event'`
      const phaseSql = tp ? `COALESCE(t.event_phase, ${byClock})` : byClock
      // a return that carries a period (it took the period of the issue it gave back) comes off that period; one
      // without (older data) is shared out in proportion, as before
      const untagged = tp ? 't.event_phase IS NULL' : 'TRUE'
      const tagged = (k) => (tp ? `t.event_phase = '${k}'` : 'FALSE')
      const inner = ph
        ? `SELECT t.*, (t.created_at AT TIME ZONE $3::text) AS lts,
                  CASE WHEN e.phases->'setup'->>'endDate' IS NOT NULL AND e.phases->'setup'->>'endTime' IS NOT NULL
                       THEN ((e.phases->'setup'->>'endDate') || ' ' || (e.phases->'setup'->>'endTime'))::timestamp END AS setup_end,
                  CASE WHEN e.phases->'teardown'->>'startDate' IS NOT NULL AND e.phases->'teardown'->>'startTime' IS NOT NULL
                       THEN ((e.phases->'teardown'->>'startDate') || ' ' || (e.phases->'teardown'->>'startTime'))::timestamp END AS teardown_start
           FROM transactions t JOIN events e ON e.id = t.event_id`
        : `SELECT t.*, NULL::timestamp AS lts, NULL::timestamp AS setup_end, NULL::timestamp AS teardown_start FROM transactions t`
      const u = await query(
        `SELECT t.event_id, t.item_id, i.sku, i.name, i.base_unit_id,
                SUM(CASE WHEN t.type = 'issue' AND ${phaseSql} = 'setup' THEN t.quantity ELSE 0 END) AS issued_setup,
                SUM(CASE WHEN t.type = 'issue' AND ${phaseSql} = 'event' THEN t.quantity ELSE 0 END) AS issued_event,
                SUM(CASE WHEN t.type = 'issue' AND ${phaseSql} = 'teardown' THEN t.quantity ELSE 0 END) AS issued_teardown,
                SUM(CASE WHEN t.type = 'return' AND ${untagged} THEN t.quantity ELSE 0 END) AS returned,
                SUM(CASE WHEN t.type = 'return' AND ${tagged('setup')} THEN t.quantity ELSE 0 END) AS returned_setup,
                SUM(CASE WHEN t.type = 'return' AND ${tagged('event')} THEN t.quantity ELSE 0 END) AS returned_event,
                SUM(CASE WHEN t.type = 'return' AND ${tagged('teardown')} THEN t.quantity ELSE 0 END) AS returned_teardown
         FROM (${inner}) t
         JOIN items i ON i.id = t.item_id AND i.item_type = 'consumable' AND i.site_id = $2
         WHERE t.event_id = ANY($1::uuid[]) AND t.type IN ('issue', 'return') AND t.component_id IS NULL
         GROUP BY t.event_id, t.item_id, i.sku, i.name, i.base_unit_id`,
        ph ? [events.map((e) => e.id), req.siteId, tz] : [events.map((e) => e.id), req.siteId]
      )
      const split = splitUsageByPhase(
        u.rows.map((r) => ({
          eventId: r.event_id,
          itemId: r.item_id,
          sku: r.sku,
          name: r.name,
          baseUnitId: r.base_unit_id,
          issuedSetup: Number(r.issued_setup),
          issuedEvent: Number(r.issued_event),
          issuedTeardown: Number(r.issued_teardown),
          returned: Number(r.returned),
          returnedSetup: Number(r.returned_setup),
          returnedEvent: Number(r.returned_event),
          returnedTeardown: Number(r.returned_teardown),
        }))
      )
      usage = split.event
      phaseUsage = { setup: split.setup, teardown: split.teardown }
    }

    // How good were these predictions on the past events themselves (each one predicted from all the others)? Pure
    // calculation on data already loaded, remembered while that data is unchanged (it does not depend on the event being
    // planned); if it ever fails the forecast is still returned, just without this figure.
    let accuracy = { consumables: null, crew: null }
    try {
      accuracy = cachedAccuracy({ events, usage }) // remembered per distinct set of past-event data: see forecast.js
    } catch (e) {
      console.error('planner backtest failed', e)
    }

    const usedEvents = new Set([...usage, ...phaseUsage.setup, ...phaseUsage.teardown].map((x) => x.eventId))
    res.json({
      attendance,
      location,
      consumables: {
        ...consumableForecast({ events, usage, attendance, location }),
        // what was used in the set-up / tear-down periods of past events (empty until their times were recorded)
        phases: Object.fromEntries(PHASE_KEYS.map((k) => [k, consumableForecast({ events, usage: phaseUsage[k], attendance, location })])),
      },
      crew: {
        ...crewForecast({ events, attendance, location, hours: plannedHours.event }),
        // learned separately for each work period around the event; absent/empty when none was ever recorded
        phases: Object.fromEntries(PHASE_KEYS.map((k) => [k, crewForecast({ events, attendance, location, phase: k, hours: plannedHours[k] })])),
      },
      accuracy,
      history: events.map((e) => ({
        id: e.id,
        name: e.name,
        location: e.location,
        startDate: e.startDate,
        attendance: e.attendance,
        hasCrew: !!e.crew,
        hasPhases: !!e.phases,
        hasUsage: usedEvents.has(e.id),
      })),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to build the forecast' })
  }
})

// ---- cleaning plan ---------------------------------------------------------------------------------------------
// Kept as one JSON value per site in app_settings (no new table, nothing that a restored backup could trip over).
// Whatever is stored is re-validated on every read: a value that cannot be read is reported as `unreadable` and the
// planner carries on without it instead of failing.
const planKey = (siteId) => `cleaning_plan_${siteId}`

async function loadPlan(siteId, db = { query }) {
  const { rows } = await db.query('SELECT value, updated_at FROM app_settings WHERE key = $1', [planKey(siteId)])
  if (!rows.length) return { plan: null, updatedAt: null, unreadable: false }
  let parsed = null
  try { parsed = JSON.parse(rows[0].value) } catch { /* handled below */ }
  const r = parsed ? readPlan(parsed) : { error: 'unreadable' }
  if (r.error) return { plan: null, updatedAt: rows[0].updated_at, unreadable: true }
  return { plan: r.value, updatedAt: rows[0].updated_at, unreadable: false }
}

router.get('/cleaning-plan', async (req, res) => {
  try {
    res.json(await loadPlan(req.siteId))
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load the cleaning plan' })
  }
})

router.get('/cleaning-plan/template', requireAdmin, (_req, res) => {
  res.json({ plan: WSC_CLEANING_PLAN })
})

// What the planner has learned about a site, kept for a short while because it is the same for every ticked-location
// change made while planning one event: the venue texts of recent past events, and the places earlier plans left out.
// Dropped whenever the log changes; otherwise it expires on its own. A failure here only means "no learning this time".
const LEARN_TTL_MS = 30_000
const learned = new Map() // siteId -> { at, history, missed, summary }
async function loadLearned(siteId, plan) {
  const hit = learned.get(siteId)
  if (hit && Date.now() - hit.at < LEARN_TTL_MS) return hit
  const { rows: hist } = await query(
    `SELECT location FROM events WHERE site_id = $1 AND location IS NOT NULL AND location <> ''
     ORDER BY COALESCE(start_date, created_at::date) DESC LIMIT 60`,
    [siteId]
  )
  const store = await loadLog(siteId)
  const lap = await lapsesFor(siteId, store.entries, plan)
  if (learned.size >= 100) learned.clear()
  const out = { at: Date.now(), history: hist.map((r) => ({ venue: r.location })), missed: lap.oftenLeftOut, summary: lap.summary }
  learned.set(siteId, out)
  return out
}

router.get('/cleaning-plan/calc', async (req, res) => {
  try {
    const one = (v) => String(Array.isArray(v) ? v[0] : v ?? '')
    const raw = one(req.query.locations).trim()
    const ids = raw ? raw.split(',').map((x) => x.trim()).filter(Boolean) : []
    if (ids.length > PLAN_LIMITS.locations || ids.some((x) => !/^[a-z0-9][a-z0-9-]{0,39}$/.test(x))) {
      return res.status(400).json({ error: 'The locations are not valid' })
    }
    const { plan } = await loadPlan(req.siteId)
    if (!plan) return res.status(404).json({ error: 'No cleaning plan has been set up for this site' })
    const adj = readAdjustments(req.query, plan.sharedTeams.length)
    if (adj.error) return res.status(400).json({ error: adj.error })
    const asked = readRequested(req.query)
    if (asked.error) return res.status(400).json({ error: asked.error })
    const venue = one(req.query.venue).slice(0, 400)
    const base = computeCleaning(plan, ids)
    const out = {
      plan: { name: plan.name, source: plan.source || '' },
      ...base,
      suggested: venue ? matchVenue(plan, venue) : [],
    }
    // The extras never get in the way of the plain answer: if anything below fails, the caller still gets the numbers above.
    if (base.selected.length) {
      try {
        const learn = await loadLearned(req.siteId, plan).catch((e) => { console.error(e); return { history: [], missed: [], summary: null } })
        out.coverage = analyseCoverage(plan, ids, { history: learn.history, missed: learn.missed, requested: asked.value, base })
        out.adjusted = adjustTotals(plan, base, out.coverage, adj.value)
        out.lapses = learn.summary
      } catch (e) {
        console.error(e)
      }
    }
    res.json(out)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to work out the cleaning deployment' })
  }
})

router.put('/cleaning-plan', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {}
    const r = readPlan(body.plan)
    if (r.error) return res.status(400).json({ error: r.error })
    const plan = r.value
    const out = await withTransaction(async (client) => {
      // lock this site's row (if any) so two administrators saving at once cannot overwrite each other unseen
      const cur = (await client.query('SELECT updated_at FROM app_settings WHERE key = $1 FOR UPDATE', [planKey(req.siteId)])).rows[0]
      if ('expectedUpdatedAt' in body) {
        const expected = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt).getTime() : null
        const actual = cur ? new Date(cur.updated_at).getTime() : null
        if (expected !== actual) return { conflict: true }
      }
      const saved = (await client.query(
        `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
         RETURNING updated_at`,
        [planKey(req.siteId), JSON.stringify(plan)]
      )).rows[0]
      const full = computeCleaning(plan, plan.locations.map((l) => l.id))
      await recordAudit(client, req, {
        action: 'settings.cleaning_plan_saved', entityType: 'settings', entityLabel: 'Cleaning plan',
        summary: `Saved the cleaning plan "${plan.name}" (${plan.zones.length} zones, ${plan.locations.length} locations, ${full.full.posts} duty posts, ${full.full.cleaners} cleaners per shift at full use)`,
        details: { zones: plan.zones.length, locations: plan.locations.length, posts: full.full.posts, cleanersPerShift: full.full.cleaners, replaced: !!cur },
      })
      return { updatedAt: saved.updated_at }
    })
    if (out.conflict) return res.status(409).json({ error: 'The cleaning plan was changed by someone else. Reload it and apply your changes again.' })
    res.json({ plan, updatedAt: out.updatedAt, unreadable: false })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to save the cleaning plan' })
  }
})

router.delete('/cleaning-plan', requireAdmin, async (req, res) => {
  try {
    const removed = await withTransaction(async (client) => {
      const r = await client.query('DELETE FROM app_settings WHERE key = $1 RETURNING key', [planKey(req.siteId)])
      if (!r.rows.length) return false
      await recordAudit(client, req, {
        action: 'settings.cleaning_plan_removed', entityType: 'settings', entityLabel: 'Cleaning plan',
        summary: 'Removed the cleaning plan (the Event Planner no longer offers locations for this site)',
      })
      return true
    })
    res.json({ removed })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to remove the cleaning plan' })
  }
})

// ---- plan log (plans used vs what the event needed) -------------------------------------------------------------
// One row per site (key 'planner_log_<siteId>', 48 characters). Every write locks that row. A stored value this version cannot
// read is never overwritten: saving is refused instead, so nothing recorded earlier can be lost to a format surprise.
const logKey = (siteId) => `planner_log_${siteId}`

async function loadLog(siteId, db = { query }) {
  const { rows } = await db.query('SELECT value FROM app_settings WHERE key = $1', [logKey(siteId)])
  return rows.length ? readLogStore(rows[0].value) : { ok: true, entries: [] }
}

// Recorded Cleaners and the current venue text for the events behind the logged plans (one query, site-scoped).
async function lapsesFor(siteId, entries, plan) {
  const eventIds = [...new Set(entries.map((e) => e.eventId).filter(Boolean))]
  const events = new Map()
  if (eventIds.length) {
    const { rows } = await query('SELECT id, location, crew FROM events WHERE site_id = $1 AND id = ANY($2::uuid[])', [siteId, eventIds])
    for (const r of rows) {
      const c = Number(r.crew?.cleaners)
      events.set(r.id, { location: r.location || '', cleaners: r.crew?.cleaners !== undefined && r.crew?.cleaners !== null && Number.isInteger(c) ? c : null })
    }
  }
  return analyseLapses(entries, events, plan)
}

router.get('/cleaning-log', async (req, res) => {
  try {
    const { plan } = await loadPlan(req.siteId)
    const store = await loadLog(req.siteId)
    const out = await lapsesFor(req.siteId, store.entries, plan)
    res.json({ ...out, unreadable: !store.ok })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load the saved plans' })
  }
})

router.post('/cleaning-log', async (req, res) => {
  try {
    const r = readEntry(req.body)
    if (r.error) return res.status(400).json({ error: r.error })
    if (r.value.eventId) {
      const ev = await query('SELECT 1 FROM events WHERE id = $1 AND site_id = $2', [r.value.eventId, req.siteId])
      if (!ev.rows.length) return res.status(404).json({ error: 'Event not found' })
    }
    const out = await withTransaction(async (client) => {
      await client.query(`INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO NOTHING`, [logKey(req.siteId), serialiseLogStore([])])
      const cur = (await client.query('SELECT value FROM app_settings WHERE key = $1 FOR UPDATE', [logKey(req.siteId)])).rows[0]
      const store = readLogStore(cur.value)
      if (!store.ok) return { unreadable: true }
      const entries = addEntry(store.entries, r.value, { id: randomUUID() })
      const text = serialiseLogStore(entries)
      if (Buffer.byteLength(text) > MAX_LOG_BYTES) return { tooBig: true }
      await client.query('UPDATE app_settings SET value = $2, updated_at = NOW() WHERE key = $1', [logKey(req.siteId), text])
      return { saved: entries[0] }
    })
    if (out.unreadable) return res.status(409).json({ error: 'The saved plans could not be read, so nothing was changed. Ask an administrator to check the planner log.' })
    if (out.tooBig) return res.status(400).json({ error: 'The saved plans are full' })
    learned.delete(req.siteId)
    res.status(201).json({ saved: out.saved })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to save the plan' })
  }
})

router.delete('/cleaning-log/:entryId', async (req, res) => {
  try {
    const entryId = String(req.params.entryId)
    if (!/^[0-9a-f-]{36}$/i.test(entryId)) return res.status(404).json({ error: 'Not found' })
    const removed = await withTransaction(async (client) => {
      const cur = (await client.query('SELECT value FROM app_settings WHERE key = $1 FOR UPDATE', [logKey(req.siteId)])).rows[0]
      if (!cur) return false
      const store = readLogStore(cur.value)
      if (!store.ok) return false
      const entries = store.entries.filter((e) => e.id !== entryId)
      if (entries.length === store.entries.length) return false
      await client.query('UPDATE app_settings SET value = $2, updated_at = NOW() WHERE key = $1', [logKey(req.siteId), serialiseLogStore(entries)])
      return true
    })
    learned.delete(req.siteId)
    if (!removed) return res.status(404).json({ error: 'Not found' })
    res.json({ removed: true })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to remove the saved plan' })
  }
})

// ---- activation sheets -----------------------------------------------------------------------------------------
// One row per site (key 'activation_<siteId>', 47 characters: the key column holds 60). Every write locks that row, so two
// people saving at once cannot lose each other's sheet. Entries this version cannot read are carried along untouched, and a
// stored value that is not a sheet document at all is never overwritten (the request is refused instead).
const sheetKey = (siteId) => `activation_${siteId}`
const sortNewest = (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))

async function lockStore(client, siteId) {
  await client.query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, '', NOW()) ON CONFLICT (key) DO NOTHING`,
    [sheetKey(siteId)]
  )
  const { rows } = await client.query('SELECT value FROM app_settings WHERE key = $1 FOR UPDATE', [sheetKey(siteId)])
  return readStore(rows[0]?.value)
}
const saveStore = (client, siteId, rawSheets) =>
  client.query('UPDATE app_settings SET value = $2, updated_at = NOW() WHERE key = $1', [sheetKey(siteId), serialiseStore(rawSheets)])

async function eventInSite(client, eventId, siteId) {
  if (!eventId) return true
  const r = await client.query('SELECT 1 FROM events WHERE id = $1 AND site_id = $2', [eventId, siteId])
  return r.rows.length > 0
}

router.get('/activation-sheets', async (req, res) => {
  try {
    const { rows } = await query('SELECT value FROM app_settings WHERE key = $1', [sheetKey(req.siteId)])
    const store = readStore(rows[0]?.value)
    res.json({ sheets: store.sheets.sort(sortNewest), unreadable: store.unreadable, limit: SHEET_LIMITS.sheets })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load the activation sheets' })
  }
})

router.post('/activation-sheets', async (req, res) => {
  try {
    const r = readSheet(req.body?.sheet)
    if (r.error) return res.status(400).json({ error: r.error })
    const out = await withTransaction(async (client) => {
      if (!(await eventInSite(client, r.value.eventId, req.siteId))) return { status: 404, error: 'The linked event was not found' }
      const store = await lockStore(client, req.siteId)
      if (store.unreadable) return { status: 409, error: 'The saved activation sheets could not be read, so nothing was changed. Ask an administrator to check the stored data.' }
      if (store.rawSheets.length >= SHEET_LIMITS.sheets) return { status: 409, error: `A site can keep up to ${SHEET_LIMITS.sheets} activation sheets. Delete old ones first.` }
      const now = new Date().toISOString()
      const sheet = { id: randomUUID(), createdAt: now, updatedAt: now, createdBy: String(req.user?.name || req.user?.username || '').slice(0, 80), ...r.value }
      await saveStore(client, req.siteId, [...store.rawSheets, sheet])
      return { sheet }
    })
    if (out.error) return res.status(out.status).json({ error: out.error })
    res.status(201).json(out.sheet)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to save the activation sheet' })
  }
})

router.put('/activation-sheets/:sheetId', async (req, res) => {
  try {
    const sheetId = String(req.params.sheetId)
    if (!isUuid(sheetId)) return res.status(404).json({ error: 'Activation sheet not found' })
    const body = req.body || {}
    const r = readSheet(body.sheet)
    if (r.error) return res.status(400).json({ error: r.error })
    const out = await withTransaction(async (client) => {
      if (!(await eventInSite(client, r.value.eventId, req.siteId))) return { status: 404, error: 'The linked event was not found' }
      const store = await lockStore(client, req.siteId)
      if (store.unreadable) return { status: 409, error: 'The saved activation sheets could not be read, so nothing was changed. Ask an administrator to check the stored data.' }
      const at = store.rawSheets.findIndex((x) => x?.id === sheetId)
      if (at < 0) return { status: 404, error: 'Activation sheet not found (it may have been deleted)' }
      const cur = store.rawSheets[at]
      if (body.expectedUpdatedAt && cur.updatedAt && new Date(body.expectedUpdatedAt).getTime() !== new Date(cur.updatedAt).getTime()) {
        return { status: 409, error: 'This sheet was changed by someone else. Reload it and apply your changes again.' }
      }
      const sheet = { id: sheetId, createdAt: cur.createdAt || null, createdBy: cur.createdBy || '', updatedAt: new Date().toISOString(), ...r.value }
      const next = store.rawSheets.slice()
      next[at] = sheet
      await saveStore(client, req.siteId, next)
      return { sheet }
    })
    if (out.error) return res.status(out.status).json({ error: out.error })
    res.json(out.sheet)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to save the activation sheet' })
  }
})

router.delete('/activation-sheets/:sheetId', async (req, res) => {
  try {
    const sheetId = String(req.params.sheetId)
    if (!isUuid(sheetId)) return res.status(404).json({ error: 'Activation sheet not found' })
    const out = await withTransaction(async (client) => {
      const store = await lockStore(client, req.siteId)
      if (store.unreadable) return { status: 409, error: 'The saved activation sheets could not be read, so nothing was changed.' }
      const gone = store.rawSheets.find((x) => x?.id === sheetId)
      if (!gone) return { status: 404, error: 'Activation sheet not found (it may already have been deleted)' }
      await saveStore(client, req.siteId, store.rawSheets.filter((x) => x?.id !== sheetId))
      await recordAudit(client, req, {
        action: 'planner.activation_sheet_deleted', entityType: 'settings', entityId: sheetId,
        entityLabel: `Activation sheet: ${String(gone.title || '').slice(0, 120)}`,
        summary: `Deleted the activation sheet "${String(gone.title || '').slice(0, 120)}"`,
      })
      return { removed: true }
    })
    if (out.error) return res.status(out.status).json({ error: out.error })
    res.json({ removed: true })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to delete the activation sheet' })
  }
})

export default router
