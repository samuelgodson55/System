/**
 * Event Planner: a small log of the cleaning plans people actually used, compared later with what the event needed
 * (pure functions: no database, easy to test).
 *
 * Why: the planner could say how good its predictions were against old events, but never how good the plans people
 * really sent were. A saved plan records the locations ticked and the Cleaners number used. When the event's real
 * numbers are recorded (Event Planner > Record event numbers) the two are compared, and the planner learns two things:
 *   - the headcount ran short / long by about N% (a suggested uplift, never applied silently);
 *   - places the event used that the plan left out (they come back as "probably also in use" suggestions).
 *
 * Stored per site as one JSON value in app_settings (key planner_log_<siteId>), like the cleaning plan and the activation
 * sheets: no new table or column, so older backups restore exactly as before.
 */
import { matchVenue } from './cleaningPlan.js'

export const LOG_VERSION = 1
export const MAX_ENTRIES = 60
export const RECENT = 12 // how many compared plans feed the figures: old habits should not outweigh recent ones
export const MAX_LOG_BYTES = 150_000

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const line = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
const whole = (v, min, max) => {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : null
}

/** Validates a plan to log. Returns { value } or { error } (a sentence a person can act on). Unknown fields are dropped. */
export function readEntry(input) {
  const bad = (error) => ({ error })
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('The plan to save is not valid')
  const name = line(input.name)
  if (!name || name.length > 200) return bad('Give the event a name (up to 200 characters)')
  const date = line(input.date)
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return bad('The event date must look like 2026-12-12')
  const venue = line(input.venue)
  if (venue.length > 200) return bad('The venue must be 200 characters or fewer')
  const eventId = input.eventId ? String(input.eventId) : null
  if (eventId && !UUID.test(eventId)) return bad('The event is not valid')
  if (!Array.isArray(input.areas) || input.areas.length > 150 || input.areas.some((x) => !SLUG.test(String(x)))) return bad('The locations are not valid')
  const cleaners = whole(input.cleaners, 0, 5000)
  if (cleaners === null) return bad('Cleaners must be a whole number from 0 to 5,000')
  const attendance = input.attendance === undefined || input.attendance === null || input.attendance === '' ? null : whole(input.attendance, 0, 1_000_000)
  if (input.attendance !== undefined && input.attendance !== null && input.attendance !== '' && attendance === null) return bad('Attendance must be a whole number')
  const basis = ['shift', 'all', 'manual'].includes(input.basis) ? input.basis : 'manual'
  const uplift = input.uplift === undefined || input.uplift === null || input.uplift === '' ? 0 : whole(input.uplift, 0, 50)
  if (uplift === null) return bad('The uplift must be a whole number from 0 to 50')
  return { value: { eventId, name, date, venue, areas: [...new Set(input.areas.map(String))], cleaners, attendance, basis, uplift } }
}

/** The stored log, or an empty one. Anything unreadable is treated as empty for reading; writers refuse to overwrite it. */
export function readStore(raw) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, entries: [] }
  let doc = raw
  if (typeof raw === 'string') { try { doc = JSON.parse(raw) } catch { return { ok: false, entries: [] } } }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.entries)) return { ok: false, entries: [] }
  const entries = []
  for (const e of doc.entries) {
    const r = readEntry(e)
    if (r.error || !e.id || !e.savedAt) continue // an entry this version cannot read is skipped, not fatal
    entries.push({ id: String(e.id), savedAt: String(e.savedAt), ...r.value })
  }
  return { ok: true, entries }
}

export const serialiseStore = (entries) => JSON.stringify({ version: LOG_VERSION, entries: entries.slice(0, MAX_ENTRIES) })

const keyOf = (e) => (e.eventId ? `e:${e.eventId}` : `n:${e.name.toLowerCase()}|${e.date}`)

/** Adds (or, for the same event, replaces) one entry, newest first, keeping the log bounded. */
export function addEntry(entries, value, { id, now = new Date() }) {
  const entry = { id, savedAt: now.toISOString(), ...value }
  const rest = entries.filter((e) => keyOf(e) !== keyOf(entry))
  return [entry, ...rest].slice(0, MAX_ENTRIES)
}

const round1 = (n) => Math.round(n * 10) / 10
const roundTo5 = (n) => Math.round(n / 5) * 5

/**
 * Compares logged plans with what really happened.
 *   entries  the stored log (newest first)
 *   events   Map(eventId -> { location, cleaners })  the event's current venue text and recorded Cleaners (null when none)
 *   plan     the site's cleaning plan (to read the venue text back into locations), or null
 * Returns the rows (one per entry), the summary of the RECENT compared plans, and the locations most often left out.
 */
export function analyseLapses(entries, events, plan) {
  const names = new Map((plan?.locations || []).map((l) => [l.id, l.name]))
  const rows = entries.map((e) => {
    const ev = e.eventId ? events.get(e.eventId) : null
    const actual = ev && Number.isInteger(ev.cleaners) ? ev.cleaners : null
    const diff = actual === null ? null : actual - e.cleaners
    const pct = actual === null || e.cleaners <= 0 ? null : round1((diff / e.cleaners) * 100)
    let left = []
    if (plan && ev?.location) {
      const used = new Set(e.areas)
      left = matchVenue(plan, ev.location).filter((id) => !used.has(id))
    }
    return {
      id: e.id, eventId: e.eventId, name: e.name, date: e.date, savedAt: e.savedAt, attendance: e.attendance,
      planned: e.cleaners, basis: e.basis, actual, diff, pct,
      leftOut: left.map((id) => ({ id, name: names.get(id) || id })),
      status: actual === null ? (e.eventId ? 'waiting' : 'unlinked') : 'compared',
    }
  })

  const compared = rows.filter((r) => r.status === 'compared' && r.pct !== null).slice(0, RECENT)
  const n = compared.length
  const mean = n ? compared.reduce((s, r) => s + r.pct, 0) / n : 0
  const within10 = n ? compared.filter((r) => Math.abs(r.pct) <= 10).length : 0
  let suggestedUpliftPct = 0
  if (n >= 3 && mean >= 5) suggestedUpliftPct = Math.min(30, Math.max(5, roundTo5(mean)))

  const counts = new Map()
  for (const r of rows.filter((x) => x.status === 'compared').slice(0, RECENT)) for (const l of r.leftOut) counts.set(l.id, { id: l.id, name: l.name, count: (counts.get(l.id)?.count || 0) + 1 })
  const oftenLeftOut = [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))

  return {
    rows,
    summary: {
      compared: n,
      waiting: rows.filter((r) => r.status === 'waiting').length,
      meanPct: n ? round1(mean) : null,
      within10Pct: n ? Math.round((within10 / n) * 100) : null,
      suggestedUpliftPct,
      ranOverPct: n >= 3 && mean <= -10 ? Math.abs(round1(mean)) : 0, // told, never applied: a smaller team is the planner's call
    },
    oftenLeftOut,
  }
}
