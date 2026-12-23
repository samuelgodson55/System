/**
 * Event Planner maths (pure functions: no database, no side effects, easy to test).
 *
 * The idea is a simple, explainable "per attendee" rate:
 *     rate = (total used at past events) / (total attendance of those events)
 *     prediction = rate x expected attendance
 * Using the ratio of totals (not an average of per-event ratios) stops one tiny event from swinging the
 * result. Each prediction also carries a low / high range taken from the best and worst past event.
 * If at least two past events were held at the same location/area, only those are used (a main bowl and a
 * small hall do not consume the same); otherwise every past event counts.
 */

import { createHash } from 'node:crypto'

export const CREW_ROLES = ['security', 'fm', 'hse', 'firstaid', 'hvac', 'plumbing', 'electrical', 'generator', 'cleaners']
export const TECH_ROLES = ['hvac', 'plumbing', 'electrical', 'generator']
/** The work periods around the event. 'event' is the event day itself (stored in `crew`, as before). */
export const PHASE_KEYS = ['setup', 'teardown']
export const MAX_PHASE_HOURS = 14 * 24

const r4 = (n) => Math.round(n * 10000) / 10000

/**
 * How many days a past event ran, and how many shifts its recorded crew numbers add up. Both are 1 unless someone said
 * otherwise, so older records behave exactly as before. With them, a 2-day event recorded as totals is learned from as
 * "per shift" people and "per day" consumables instead of being mistaken for a one-day event twice the size.
 */
const atLeast1 = (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 ? Number(v) : 1)
export const daysOf = (e) => atLeast1(e?.phases?.event?.days)
export const shiftsOf = (e, phase = 'event') => atLeast1(e?.phases?.[phase]?.shifts)

export const normLocation = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

// ---- location matching -------------------------------------------------------------------------------------
// People write the same place many ways ("Main Bowl", "Mainbowl Hall", "Mainbowl, WSC") and one event can span several
// areas ("Mainbowl, Exhibition Hall 2, Banquet Hall, 2 Offices, VIP Lounge"). Exact text matching therefore found
// "the same location" far too rarely. A location is turned into a small set of area keys, and two locations are alike
// when their sets overlap enough. Identical text still always matches, so nothing that matched before stops matching.
const AREA_SPLIT = /[,;/&+|\n]+|\s[-\u2013\u2014]\s|\band\b/giu
const FILLER = new Set(['the', 'of', 'at', 'in', 'hall', 'halls', 'area', 'areas', 'room', 'rooms', 'venue'])
export const LOCATION_MATCH_MIN = 0.5 // overlap (Jaccard) needed for two locations to count as alike

const areaMemo = new Map() // raw text -> Set of area keys; each text is analysed once however many forecasts ask
const AREA_MEMO_MAX = 1000

/**
 * "Cinema 1-3" / "Cinema 1 to 3" -> "Cinema 1, 2, 3" (small ranges only), so a numbered place written as a range
 * is read as the same areas as when each one is spelled out.
 */
const RANGE = /(\d{1,3})\s*(?:-|\u2013|\u2014|to)\s*(\d{1,3})(?!\d)/giu
const expandRanges = (text) =>
  text.replace(RANGE, (whole, a, b) => {
    const from = Number(a)
    const to = Number(b)
    if (!(to > from) || to - from > 19) return whole
    return Array.from({ length: to - from + 1 }, (_, i) => from + i).join(', ')
  })

/**
 * The distinct areas named in a location text, each as a spelling-insensitive key ('Main Bowl' and 'Mainbowl Hall' -> 'mainbowl').
 * A numbered place keeps its number as part of its identity ('Cinema 1' -> 'cinema1', 'Exhibition Hall 2' -> 'exhibition2'),
 * and a bare number in a list takes the name before it: 'Cinema 1,2&3' -> cinema1, cinema2, cinema3 (a number is never an
 * area on its own when a numbered place came just before it).
 */
export function locationAreas(text) {
  const raw = String(text ?? '')
  const hit = areaMemo.get(raw)
  if (hit) return hit
  const keys = new Set()
  let prefix = null // the name of the numbered place just before ('cinema' after 'Cinema 1')
  for (const part of expandRanges(raw.toLowerCase()).split(AREA_SPLIT)) {
    let words = part.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)
    const kept = words.filter((w) => !FILLER.has(w))
    if (kept.length) words = kept // "Hall" on its own stays "hall"
    if (words.length === 1 && /^\d+$/.test(words[0]) && prefix) {
      keys.add(prefix + words[0]) // the "2" and "3" of "Cinema 1,2&3"
      continue
    }
    if (words.length > 1 && /^\d+$/.test(words[0])) words = words.slice(1) // "2 Offices" -> "offices"
    words = words.map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)) // offices -> office
    const last = words[words.length - 1]
    prefix = words.length > 1 && /^\d+$/.test(last) ? words.slice(0, -1).join('') : null
    if (words.length) keys.add(words.join(''))
  }
  if (areaMemo.size >= AREA_MEMO_MAX) areaMemo.clear()
  areaMemo.set(raw, keys)
  return keys
}

/** 0..1: how much two locations overlap (1 = the same areas). */
export function locationSimilarity(a, b) {
  const A = locationAreas(a)
  const B = locationAreas(b)
  if (!A.size || !B.size) return 0
  let shared = 0
  for (const k of A) if (B.has(k)) shared++
  return shared / (A.size + B.size - shared)
}

/** How much to trust a prediction, from the number of past events it rests on. */
export function confidenceFor(n) {
  if (n >= 6) return 'good'
  if (n >= 3) return 'fair'
  if (n >= 1) return 'low'
  return 'none'
}

/**
 * Prefer past events held at the same or a similar location when there are at least 2 of them, else use all.
 * `similar` is true when some of the chosen events are alike rather than word-for-word the same.
 */
export function pickBasis(events, location) {
  const loc = normLocation(location)
  if (loc && locationAreas(loc).size) {
    let similar = false
    const same = events.filter((e) => {
      if (normLocation(e.location) === loc) return true
      if (locationSimilarity(loc, e.location) >= LOCATION_MATCH_MIN) {
        similar = true
        return true
      }
      return false
    })
    if (same.length >= 2) return { scope: 'location', similar, events: same }
  }
  return { scope: 'all', similar: false, events }
}

// ---- robust, recency-aware rate -----------------------------------------------------------------------------
// The per-guest rate is still "ratio of totals", but each past event now contributes in two sensible ways:
//  * recency: a recent event counts more than an old one (half-life ~18 months, never below 25%), because venues,
//    suppliers and habits drift. Events with no usable date count fully, so nothing is ever dropped for lack of a date.
//  * outliers: with 5+ events, an event whose per-guest rate is far outside the rest (beyond 1.5 x IQR, the usual Tukey
//    fence) is pulled back to the fence instead of dragging the average (a one-off spill, a recording slip). It still counts.
export const RECENCY_HALF_LIFE_DAYS = 548
export const RECENCY_FLOOR = 0.25
export const OUTLIER_MIN_EVENTS = 5
/** Items used at fewer than this share of the comparable events are "occasional": their quantity is scaled by how often they were used. */
export const OCCASIONAL_BELOW = 0.5

const DAY_MS = 86400000

/** A start date (Date or 'YYYY-MM-DD...') as milliseconds, or null when missing / not a date. */
const dateMs = (d) => {
  if (d === null || d === undefined || d === '') return null
  const t = d instanceof Date ? d.getTime() : Date.parse(String(d))
  return Number.isFinite(t) ? t : null
}

/** 0.25..1: how much a past event counts, from its age. Unknown / future dates count fully. */
export function recencyWeight(startDate, asOf = Date.now()) {
  if (startDate === null || startDate === undefined || startDate === '') return 1
  const t = startDate instanceof Date ? startDate.getTime() : Date.parse(String(startDate))
  if (!Number.isFinite(t)) return 1
  const days = (Number(asOf) - t) / DAY_MS
  if (!(days > 0)) return 1
  return Math.max(RECENCY_FLOOR, Math.pow(0.5, days / RECENCY_HALF_LIFE_DAYS))
}

/** Linear-interpolated quantile of an ascending array. */
export function quantile(sorted, q) {
  if (!sorted.length) return NaN
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * entries: [{ amount, att, w }]  (amount = what was used / crew, att = that event's attendance, w = recency weight)
 * Returns { rate, clamped } where rate = weighted ratio of totals after pulling outlier events back to the fence.
 */
export function robustRate(entries) {
  let fences = null
  if (entries.length >= OUTLIER_MIN_EVENTS) {
    const sorted = entries.map((e) => e.amount / e.att).sort((a, b) => a - b)
    const q1 = quantile(sorted, 0.25)
    const q3 = quantile(sorted, 0.75)
    const iqr = q3 - q1
    if (iqr > 0) fences = [Math.max(0, q1 - 1.5 * iqr), q3 + 1.5 * iqr]
  }
  let num = 0
  let den = 0
  let clamped = 0
  for (const e of entries) {
    let r = e.amount / e.att
    if (fences && (r < fences[0] || r > fences[1])) {
      r = Math.min(fences[1], Math.max(fences[0], r))
      clamped++
    }
    num += r * e.att * e.w
    den += e.att * e.w
  }
  return { rate: den > 0 ? num / den : 0, clamped }
}

/** Weighted mean of the amounts, with outlier events pulled back to the Tukey fence (5+ events), like robustRate. */
export function robustMean(entries) {
  let fences = null
  if (entries.length >= OUTLIER_MIN_EVENTS) {
    const sorted = entries.map((e) => e.amount).sort((a, b) => a - b)
    const q1 = quantile(sorted, 0.25)
    const q3 = quantile(sorted, 0.75)
    const iqr = q3 - q1
    if (iqr > 0) fences = [Math.max(0, q1 - 1.5 * iqr), q3 + 1.5 * iqr]
  }
  let num = 0
  let den = 0
  let clamped = 0
  for (const e of entries) {
    let a = e.amount
    if (fences && (a < fences[0] || a > fences[1])) {
      a = Math.min(fences[1], Math.max(fences[0], a))
      clamped++
    }
    num += a * e.w
    den += e.w
  }
  return { mean: den > 0 ? num / den : 0, clamped }
}

// ---- per-line model choice ------------------------------------------------------------------------------------
// Not everything grows with the crowd: an FM / HSE / technical crew, or a fixed set of cleaning chemicals, is about the
// same at 1,000 guests as at 5,000, while security, cleaners and tissue scale with head-count. Forcing every line to
// scale per guest over-asks for the first kind. With 4+ past events each line therefore tries both models on its own
// history (leave-one-out: every event predicted from the others) and uses "flat" only when it is clearly better.
export const MODEL_MIN_EVENTS = 4
export const FLAT_MUST_BEAT = 0.85 // flat's error must be under 85% of per-guest's, so noise cannot flip the model

/** Total absolute error / total actual, leave-one-out, for the per-guest and the flat model. Null with too few events. */
export function modelErrors(entries) {
  if (entries.length < MODEL_MIN_EVENTS) return null
  let perGuest = 0
  let flat = 0
  let actual = 0
  for (let i = 0; i < entries.length; i++) {
    const rest = entries.filter((_, j) => j !== i)
    const e = entries[i]
    perGuest += Math.abs(robustRate(rest).rate * e.att - e.amount)
    flat += Math.abs(robustMean(rest).mean - e.amount)
    actual += e.amount
  }
  return actual > 0 ? { perGuest: perGuest / actual, flat: flat / actual } : null
}

/** 'flat' when it clearly beats per-guest on this line's own history, else 'per-guest' (the default and the old behaviour). */
export function chooseModel(entries) {
  const err = modelErrors(entries)
  return err && err.flat < err.perGuest * FLAT_MUST_BEAT ? 'flat' : 'per-guest'
}

/**
 * events: [{ id, attendance, location }] (attendance > 0)
 * usage:  [{ eventId, itemId, sku, name, baseUnitId, net }]  net = issued - returned, consumables only
 * only:    optional Set of item ids; rows are built just for those (each row depends only on its own item's history and on
 *          the chosen events, so it is identical to the row of a full run; the backtest uses this to skip unneeded work)
 */
export function consumableForecast({ events, usage, attendance, location, asOf = Date.now(), only = null, perDay = false }) {
  const used = new Set(usage.map((u) => u.eventId))
  const eligible = events.filter((e) => used.has(e.id) && e.attendance > 0)
  const basis = pickBasis(eligible, location)
  const byId = new Map(basis.events.map((e) => [e.id, e]))
  const weightOf = new Map(basis.events.map((e) => [e.id, recencyWeight(e.startDate, asOf)]))

  const items = new Map()
  for (const u of usage) {
    const ev = byId.get(u.eventId)
    // event-day usage of a multi-day event is learned per day (attendance is guests per day)
    const net = Number(u.net) / (ev && perDay ? daysOf(ev) : 1)
    if (!ev || !(net > 0)) continue
    if (only && !only.has(u.itemId)) continue
    let rec = items.get(u.itemId)
    if (!rec) {
      rec = { itemId: u.itemId, sku: u.sku, name: u.name, baseUnitId: u.baseUnitId || null, entries: [], rates: [], dates: [], evidence: [] }
      items.set(u.itemId, rec)
    }
    rec.entries.push({ amount: net, att: ev.attendance, w: weightOf.get(ev.id) })
    rec.dates.push(dateMs(ev.startDate))
    rec.rates.push(net / ev.attendance)
    rec.evidence.push({ eventId: ev.id, used: r4(Number(u.net)), days: perDay ? daysOf(ev) : 1, attendance: ev.attendance })
  }

  const rows = [...items.values()]
    .map((r) => {
      const model = chooseModel(r.entries)
      const flat = model === 'flat'
      const rr = robustRate(r.entries)
      const rm = flat ? robustMean(r.entries) : null // only the flat model needs the weighted mean
      const usedRate = rr.rate
      const clamped = flat ? rm.clamped : rr.clamped
      // An item used at only a few of the comparable events is an occasional need: rating it over just those events
      // would ask for its full amount every time, so its quantity is scaled by how often it was actually used.
      // Only events from the item's first use onward count as chances to use it: an item introduced recently must not
      // look "occasional" just because older events happened before it existed. Events without a date always count.
      const known = r.dates.filter((d) => d !== null)
      const since = known.length ? Math.min(...known) : null
      const chances = since === null ? basis.events.length : basis.events.filter((e) => { const d = dateMs(e.startDate); return d === null || d >= since }).length
      const frequency = Math.min(1, r.entries.length / Math.max(1, chances))
      const occasional = frequency < OCCASIONAL_BELOW
      const rate = occasional ? usedRate * frequency : usedRate
      // flat: the same amount whatever the attendance (weighted mean of past events), scaled by frequency like the rate
      const flatQty = flat ? rm.mean * (occasional ? frequency : 1) : 0
      return {
        itemId: r.itemId,
        sku: r.sku,
        name: r.name,
        baseUnitId: r.baseUnitId,
        per100: r4(rate * 100),
        predicted: r4(flat ? flatQty : rate * attendance),
        low: r4(flat ? Math.min(...r.entries.map((x) => x.amount)) : Math.min(...r.rates) * attendance),
        high: r4(flat ? Math.max(...r.entries.map((x) => x.amount)) : Math.max(...r.rates) * attendance),
        model,
        usedIn: r.rates.length,
        outOf: chances,
        frequency: r4(frequency),
        occasional,
        evidence: r.evidence,
        ...(clamped ? { outliers: clamped } : {}),
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))

  return {
    rows,
    basis: { scope: basis.scope, similar: !!basis.similar, events: basis.events.length, confidence: confidenceFor(basis.events.length), eventIds: basis.events.map((e) => e.id) },
  }
}

/**
 * Splits each (event, item) consumable usage across the three work periods.
 * rows: [{ eventId, itemId, sku, name, baseUnitId, issuedSetup, issuedEvent, issuedTeardown, returned,
 *          returnedSetup, returnedEvent, returnedTeardown }]
 * Issues are attributed to the period they were issued for (the period chosen on Issue Stock, else the recorded phase
 * times). A return that carries a period (returnedSetup / returnedEvent / returnedTeardown: it took the period of the
 * issue it gave back) comes off exactly that period. A return without one (`returned`, e.g. older data) is taken off
 * each period in proportion to what it still has. The total per item is therefore still exactly issued - returned,
 * and an event without recorded phase times or periods is all "event". The `returned*` fields are optional (0).
 * Returns { event: [...], setup: [...], teardown: [...] } of usage rows { eventId, itemId, sku, name, baseUnitId, net }.
 */
export function splitUsageByPhase(rows) {
  const out = { event: [], setup: [], teardown: [] }
  const keys = Object.keys(out)
  const cap = (k) => k[0].toUpperCase() + k.slice(1)
  for (const r of rows) {
    const issued = { setup: Number(r.issuedSetup) || 0, event: Number(r.issuedEvent) || 0, teardown: Number(r.issuedTeardown) || 0 }
    const total = issued.setup + issued.event + issued.teardown
    if (!(total > 0)) continue
    // returns that name their period come off that period first; any excess (a tagged return larger than what that
    // period issued) is passed on to the proportional pool so the item total never drifts
    const left = {}
    let pool = Math.max(0, Number(r.returned) || 0)
    for (const k of keys) {
      const tagged = Math.max(0, Number(r[`returned${cap(k)}`]) || 0)
      left[k] = Math.max(0, issued[k] - tagged)
      pool += Math.max(0, tagged - issued[k])
    }
    const remaining = keys.reduce((s, k) => s + left[k], 0)
    const kept = remaining > 0 ? Math.max(0, 1 - Math.min(pool, remaining) / remaining) : 0
    for (const k of keys) {
      const net = left[k] * kept
      if (net > 1e-9) out[k].push({ eventId: r.eventId, itemId: r.itemId, sku: r.sku, name: r.name, baseUnitId: r.baseUnitId, net })
    }
  }
  return out
}

// ---- shift length -------------------------------------------------------------------------------------------
// Optional "adjust for shift length": each past event's crew is scaled to the planned hours before averaging, so a
// 6-hour tear-down asks for fewer people than a 12-hour one. Staffing never scales perfectly with hours (shifts and
// minimum crews exist), so the scale is capped; one unusual event cannot swing the result. Off unless asked for.
export const MIN_HOURS_FACTOR = 0.5
export const MAX_HOURS_FACTOR = 2

/** Hours between two clock times on the event day; an end at or before the start means it ends the next day. Null if not valid. */
export function clockHours(p) {
  const a = HM.exec(String(p?.startTime || ''))
  const b = HM.exec(String(p?.endTime || ''))
  if (!a || !b) return null
  const from = Number(a[1]) * 60 + Number(a[2])
  const to = Number(b[1]) * 60 + Number(b[2])
  // the same start and end time is a full day (07:00 to 07:00 the next morning = 24 hours)
  return (to > from ? to - from : to + 1440 - from) / 60
}

/** The hours a past event recorded for a period ('event' = the event day itself), or null when not recorded. */
export function recordedHours(e, phase = 'event') {
  const h = phase === 'event' ? clockHours(e?.phases?.event) : phaseHours(e?.phases?.[phase])
  return h > 0 ? h : null
}

/** planned / past hours, kept within the cap. Null when either is unknown. */
export function hoursFactor(planned, past) {
  if (!(planned > 0) || !(past > 0)) return null
  const raw = planned / past
  const factor = Math.min(MAX_HOURS_FACTOR, Math.max(MIN_HOURS_FACTOR, raw))
  return { factor, capped: factor !== raw }
}

const MAX_DAYS = 31
const MAX_SHIFTS = 93
/** An optional whole number from 1 to max: { value } (null when empty) or { error }. */
const readCount = (v, max, label) => {
  if (v === undefined || v === null || v === '') return { value: null }
  const n = Number(v)
  return Number.isInteger(n) && n >= 1 && n <= max ? { value: n } : { error: `${label} must be a whole number from 1 to ${max}` }
}

/**
 * Validate the event-day details from a request: { startTime, endTime } as HH:MM, plus optionally `days` (how long the
 * event ran) and `shifts` (how many shifts the recorded crew numbers add up). Returns { error } or { value } (null = none).
 */
export function readEventTimes(input) {
  if (input === undefined || input === null || input === '') return { value: null }
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Event-day times are not valid' }
  const given = ['startTime', 'endTime'].filter((k) => input[k] !== undefined && input[k] !== null && input[k] !== '')
  const value = {}
  if (given.length) {
    if (given.length !== 2) return { error: 'Event day: enter both the start and end time, or leave them both empty' }
    value.startTime = String(input.startTime).trim()
    value.endTime = String(input.endTime).trim()
    if (!HM.test(value.startTime) || !HM.test(value.endTime)) return { error: 'Event day: the times are not valid' }
  }
  for (const [key, max, label] of [['days', MAX_DAYS, 'Days'], ['shifts', MAX_SHIFTS, 'Shifts covered']]) {
    const r = readCount(input[key], max, label)
    if (r.error) return { error: `Event day: ${r.error}` }
    if (r.value > 1) value[key] = r.value
  }
  return { value: Object.keys(value).length ? value : null }
}

/** The crew an event recorded for a phase: 'event' (default) is `crew`; 'setup' / 'teardown' live in `phases`. */
export const crewOf = (e, phase = 'event') => (phase === 'event' ? e?.crew : e?.phases?.[phase]?.crew) || null

/**
 * events: [{ id, attendance, location, crew, phases }] where a crew is { role: number } (absent role = not recorded).
 * `phase` picks which crew to learn from; the default keeps the original event-day behaviour exactly.
 */
export function crewForecast({ events, attendance, location, phase = 'event', hours = null, asOf = Date.now() }) {
  const planned = hours > 0 ? Number(hours) : null // planned length of this period; null = do not adjust (the default)
  const hasValue = (c, r) => c && c[r] !== null && c[r] !== undefined && c[r] !== '' && Number.isFinite(Number(c[r]))
  const eligible = events.filter((e) => e.attendance > 0 && CREW_ROLES.some((r) => hasValue(crewOf(e, phase), r)))
  const basis = pickBasis(eligible, location)

  const rows = CREW_ROLES.map((role) => {
    let raw = 0
    let att = 0
    let scaledEvents = 0
    let cappedEvents = 0
    const entries = [] // crew scaled to the planned hours when adjusting, with the event's attendance and recency weight
    const rates = []
    const evidence = []
    for (const e of basis.events) {
      const recorded = crewOf(e, phase)?.[role]
      if (recorded === null || recorded === undefined || recorded === '' || !Number.isFinite(Number(recorded))) continue
      const shifts = shiftsOf(e, phase)
      const v = Number(recorded) / shifts // people on one shift
      evidence.push({ eventId: e.id, recorded: Number(recorded), shifts, attendance: e.attendance })
      // an event without recorded hours is used as it is (factor 1): it still counts, it just cannot be scaled.
      // Hours of a record that adds up several shifts say nothing about one shift, so it is not scaled either.
      const f = planned && shifts === 1 ? hoursFactor(planned, recordedHours(e, phase)) : null
      const k = f ? f.factor : 1
      if (f) {
        scaledEvents++
        if (f.capped) cappedEvents++
      }
      entries.push({ amount: Number(v) * k, att: e.attendance, w: recencyWeight(e.startDate, asOf) })
      raw += Number(v)
      att += e.attendance
      rates.push((Number(v) * k) / e.attendance)
    }
    if (!rates.length) return { role, per100: null, predicted: null, low: null, high: null, basedOn: 0 }
    const model = chooseModel(entries)
    const flat = model === 'flat'
    const { rate, clamped } = robustRate(entries)
    const mean = robustMean(entries)
    const total = entries.reduce((sum, x) => sum + x.amount, 0)
    const amounts = entries.map((x) => x.amount)
    const row = {
      role,
      per100: r4((raw / att) * 100), // the plain per-guest rate, before any hours scaling, weighting or outlier handling
      predicted: Math.ceil((flat ? mean.mean : rate * attendance) - 1e-9),
      low: Math.ceil((flat ? Math.min(...amounts) : Math.min(...rates) * attendance) - 1e-9),
      high: Math.ceil((flat ? Math.max(...amounts) : Math.max(...rates) * attendance) - 1e-9),
      model,
      basedOn: rates.length,
      evidence,
      ...((flat ? mean.clamped : clamped) ? { outliers: flat ? mean.clamped : clamped } : {}),
    }
    if (planned) row.hours = { planned, scale: raw > 0 ? Math.round((total / raw) * 100) / 100 : 1, scaledFrom: scaledEvents, capped: cappedEvents }
    return row
  })

  const techRows = rows.filter((r) => TECH_ROLES.includes(r.role) && r.predicted !== null)
  return {
    rows,
    technicalTotal: techRows.length ? techRows.reduce((s, r) => s + r.predicted, 0) : null,
    basis: { scope: basis.scope, similar: !!basis.similar, events: basis.events.length, confidence: confidenceFor(basis.events.length), eventIds: basis.events.map((e) => e.id) },
    // present only when adjusting: how many of the events used recorded their hours (the rest were used unscaled)
    ...(planned ? { hours: { planned, events: basis.events.filter((e) => recordedHours(e, phase)).length, of: basis.events.length } } : {}),
  }
}

/** Validate a crew object from a request. Returns { error } or { value } (null when nothing was given). */
export function readCrew(input) {
  if (input === undefined || input === null || input === '') return { value: null }
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Crew numbers are not valid' }
  const out = {}
  for (const role of CREW_ROLES) {
    const raw = input[role]
    if (raw === undefined || raw === null || raw === '') continue
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 0 || n > 10000) return { error: `${role}: enter a whole number between 0 and 10,000` }
    out[role] = n
  }
  return { value: Object.keys(out).length ? out : null }
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** 'YYYY-MM-DD' that is a real calendar day, as a UTC day number (ms), else null. */
function dayMs(ymd) {
  const m = YMD.exec(String(ymd || ''))
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const d = new Date(ms)
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? ms : null
}

/** Whole hours (can be fractional) between two local date/time pairs, or null if either is not valid. */
export function phaseHours(p) {
  const a = dayMs(p?.startDate)
  const b = dayMs(p?.endDate)
  if (a === null || b === null || !HM.test(p?.startTime || '') || !HM.test(p?.endTime || '')) return null
  const [sh, sm] = p.startTime.split(':').map(Number)
  const [eh, em] = p.endTime.split(':').map(Number)
  return (b + (eh * 60 + em) * 60000 - (a + (sh * 60 + sm) * 60000)) / 3600000
}

/**
 * Validate the `phases` object from a request. Returns { error } or { value } (null when nothing was given).
 * A phase is { startDate, startTime, endDate, endTime, crew }. The timing is all-or-nothing, the end must be after
 * the start (an overnight tear-down simply ends on the next date), and a phase is dropped if it has neither timing
 * nor crew. Unknown keys are ignored.
 */
export function readPhases(input) {
  if (input === undefined || input === null || input === '') return { value: null }
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Set-up / tear-down details are not valid' }
  const label = { setup: 'Set-up', teardown: 'Tear-down' }
  const out = {}
  for (const key of PHASE_KEYS) {
    const raw = input[key]
    if (raw === undefined || raw === null || raw === '') continue
    if (typeof raw !== 'object' || Array.isArray(raw)) return { error: `${label[key]} details are not valid` }
    const phase = {}
    const timing = ['startDate', 'startTime', 'endDate', 'endTime']
    const given = timing.filter((k) => raw[k] !== undefined && raw[k] !== null && raw[k] !== '')
    if (given.length) {
      if (given.length !== timing.length) return { error: `${label[key]}: enter the start and end date and time, or leave them all empty` }
      for (const k of timing) phase[k] = String(raw[k]).trim()
      if (dayMs(phase.startDate) === null || dayMs(phase.endDate) === null) return { error: `${label[key]}: the dates are not valid` }
      if (!HM.test(phase.startTime) || !HM.test(phase.endTime)) return { error: `${label[key]}: the times are not valid` }
      const h = phaseHours(phase)
      if (!(h > 0)) return { error: `${label[key]}: the end must be after the start` }
      if (h > MAX_PHASE_HOURS) return { error: `${label[key]}: the period is longer than 14 days` }
    }
    const { error, value: crew } = readCrew(raw.crew)
    if (error) return { error: `${label[key]} - ${error}` }
    if (crew) phase.crew = crew
    const shifts = readCount(raw.shifts, MAX_SHIFTS, 'Shifts covered')
    if (shifts.error) return { error: `${label[key]}: ${shifts.error}` }
    if (shifts.value > 1 && Object.keys(phase).length) phase.shifts = shifts.value
    if (Object.keys(phase).length) out[key] = phase
  }
  return { value: Object.keys(out).length ? out : null }
}

// ---- backtest: how good were these predictions, really? ---------------------------------------------------------
// Leave-one-out: each past event is predicted from all the OTHER events (same method, same location rule), then
// compared with what it really used. That gives an honest accuracy figure instead of an assumed one, and a safety
// margin that would actually have covered most past shortfalls.
export const BACKTEST_MIN_PAIRS = 8
export const BACKTEST_TOLERANCE = 0.2
export const BACKTEST_COVER = 0.8
export const BACKTEST_MAX_MARGIN = 50

/** pairs: [{ predicted, actual }] -> accuracy summary, or null when there are too few comparisons to say anything. */
export function summariseBacktest(pairs) {
  const ok = pairs.filter((p) => p.predicted > 0 && p.actual > 0)
  if (ok.length < BACKTEST_MIN_PAIRS) return null
  const err = ok.map((p) => (p.actual - p.predicted) / p.predicted) // + = we under-predicted
  const abs = err.map(Math.abs).sort((a, b) => a - b)
  const shortfall = err.map((e) => Math.max(0, e)).sort((a, b) => a - b)
  const margin = Math.min(BACKTEST_MAX_MARGIN, Math.ceil((quantile(shortfall, BACKTEST_COVER) * 100 - 1e-9) / 5) * 5)
  return {
    n: ok.length,
    withinPct: Math.round((abs.filter((e) => e <= BACKTEST_TOLERANCE).length / abs.length) * 100),
    medianErrorPct: Math.round(quantile(abs, 0.5) * 100),
    suggestedMarginPct: Math.max(0, margin),
  }
}

/** Leave-one-out comparison of the event-day consumable predictions. */
export function consumableBacktest({ events, usage, asOf = Date.now() }) {
  const used = new Set(usage.map((u) => u.eventId))
  const eligible = events.filter((e) => used.has(e.id) && e.attendance > 0)
  if (eligible.length < 3) return null
  const byEvent = new Map()
  for (const u of usage) {
    if (!(Number(u.net) > 0)) continue
    if (!byEvent.has(u.eventId)) byEvent.set(u.eventId, [])
    byEvent.get(u.eventId).push(u)
  }
  const pairs = []
  for (const e of eligible) {
    const held = byEvent.get(e.id) || []
    // only what this event really used can be compared, so rows for other items are not built at all
    const f = consumableForecast({ events: eligible.filter((x) => x.id !== e.id), usage, attendance: e.attendance, location: e.location, asOf, only: new Set(held.map((u) => u.itemId)), perDay: true })
    const predicted = new Map(f.rows.map((r) => [r.itemId, r.predicted]))
    for (const u of held) if (predicted.has(u.itemId)) pairs.push({ predicted: predicted.get(u.itemId), actual: Number(u.net) / daysOf(e) })
  }
  return summariseBacktest(pairs)
}

/** Leave-one-out comparison of the event-day crew predictions. */
export function crewBacktest({ events, asOf = Date.now() }) {
  const eligible = events.filter((e) => e.attendance > 0 && e.crew && CREW_ROLES.some((r) => Number.isFinite(Number(e.crew[r])) && e.crew[r] !== null && e.crew[r] !== ''))
  if (eligible.length < 3) return null
  const pairs = []
  for (const e of eligible) {
    const f = crewForecast({ events: eligible.filter((x) => x.id !== e.id), attendance: e.attendance, location: e.location, asOf })
    for (const r of f.rows) {
      const actual = e.crew[r.role]
      if (r.predicted !== null && actual !== null && actual !== undefined && actual !== '' && Number.isFinite(Number(actual))) pairs.push({ predicted: r.predicted, actual: Number(actual) / shiftsOf(e) })
    }
  }
  return summariseBacktest(pairs)
}

// ---- remembered accuracy ---------------------------------------------------------------------------------------
// The backtest does not depend on the attendance, margin, hours or location of the event being planned: it only looks at
// past events. Yet every Calculate used to redo it (about 0.3 s of blocked server time with a few hundred items, about 1 s
// with a thousand). Its result is therefore remembered, keyed by a hash of exactly the data it reads, so it can never be
// stale: any change to a past event's attendance / crew / location / date or to its consumable usage changes the hash and
// the figure is recomputed. The key also carries the calendar day, because recent events weigh slightly more as time passes.
const ACCURACY_CACHE_MAX = 32
const accuracyCache = new Map() // insertion order = least recently used first

function accuracyKey(events, usage, day) {
  const h = createHash('sha1')
  h.update(`day:${day}\n`)
  for (const e of events) {
    const d = e.startDate instanceof Date ? e.startDate.getTime() : e.startDate
    h.update(`${e.id}|${e.attendance}|${e.location ?? ''}|${d ?? ''}|${JSON.stringify(e.crew ?? null)}|${daysOf(e)}|${shiftsOf(e)}\n`)
  }
  h.update('usage\n')
  for (const u of usage) h.update(`${u.eventId}|${u.itemId}|${u.net}\n`)
  return h.digest('hex')
}

/** { consumables, crew } accuracy summaries (see summariseBacktest), computed once per distinct set of past-event data. */
export function cachedAccuracy({ events, usage, asOf = Date.now() }) {
  const key = accuracyKey(events, usage, Math.floor(Number(asOf) / DAY_MS))
  const hit = accuracyCache.get(key)
  if (hit) {
    accuracyCache.delete(key) // refresh its place: most recently used goes last
    accuracyCache.set(key, hit)
    return hit
  }
  const value = { consumables: consumableBacktest({ events, usage, asOf }), crew: crewBacktest({ events, asOf }) }
  if (accuracyCache.size >= ACCURACY_CACHE_MAX) accuracyCache.delete(accuracyCache.keys().next().value)
  accuracyCache.set(key, value)
  return value
}

/** Forget every remembered accuracy figure (tests). */
export const clearAccuracyCache = () => accuracyCache.clear()
