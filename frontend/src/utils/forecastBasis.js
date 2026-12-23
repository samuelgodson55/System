/**
 * The Event Planner's figures, explained: people per shift x shifts x days, and where each number came from.
 * Pure functions: no network, no state.
 *
 * A request has up to three periods (set-up, event days, tear-down). In each, a role has a number for the day shift and,
 * when the period runs two shifts, one for the night shift. The total asked for is (day + night) x days.
 */
import { CREW_FIELDS, roundUpQty, toCount } from './eventPlanner.js'

const YMD = /^\d{4}-\d{2}-\d{2}$/
const dayNumber = (ymd) => (YMD.test(ymd || '') ? Math.round(Date.parse(`${ymd}T00:00:00Z`) / 86400000) : null)

/** Calendar days a period covers. A last date that is only the morning a night shift ends does not count as a day. */
export function periodDays({ startDate, endDate, startTime, endTime } = {}) {
  const a = dayNumber(startDate)
  const b = dayNumber(endDate)
  if (a === null || b === null || b <= a) return 1
  const overnight = !!startTime && !!endTime && endTime <= startTime
  return b - a + (overnight ? 0 : 1)
}

/** Days of the event itself: first to last day, 1 when no last day is given. */
export function eventDays(date, lastDay) {
  const a = dayNumber(date)
  const b = dayNumber(lastDay)
  return a === null || b === null || b < a ? 1 : b - a + 1
}

const filled = (v) => v !== '' && v !== null && v !== undefined

/**
 * { day, night, shiftsPerDay, days, total } for one role. A night box left empty means "same as the day shift";
 * type 0 for nobody at night.
 */
export function roleFigure(dayValue, nightValue, { days = 1, shiftsPerDay = 1 } = {}) {
  const day = toCount(dayValue)
  const night = shiftsPerDay === 2 ? (filled(nightValue) ? toCount(nightValue) : day) : 0
  return { day, night, shiftsPerDay, days, total: (day + night) * days }
}

const n = (v) => Number(v).toLocaleString('en')

/** "55 day + 70 night, x 2 days" / "39 x 2 days" / "" when there is nothing to multiply. */
export function working(f) {
  const both = f.shiftsPerDay === 2 && f.night > 0
  const perDay = f.shiftsPerDay !== 2 ? n(f.day) : both ? `${n(f.day)} day + ${n(f.night)} night` : `${n(f.day)} day shift only`
  if (f.days > 1) return `${perDay}${both ? ' per day' : ''} × ${f.days} days`
  return f.shiftsPerDay === 2 ? perDay : ''
}

const PLACES = 3
const eventName = (history, id) => history?.find((h) => h.id === id)?.name || 'a past event'
const listEvidence = (items) => {
  const shown = items.slice(0, PLACES).join('; ')
  return items.length > PLACES ? `${shown}; and ${items.length - PLACES} more` : shown
}

/** What the past events say for one role, in words. '' when there is no prediction. */
export function historyReason(row, history) {
  if (!row || row.predicted === null || row.predicted === undefined) return ''
  const used = row.evidence || []
  const ex = listEvidence(used.map((e) => `${eventName(history, e.eventId)}: ${n(e.recorded)}${e.shifts > 1 ? ` over ${e.shifts} shifts` : ''} for ${n(e.attendance)} guests`))
  const how = row.model === 'flat' ? 'about the same at past events whatever the crowd' : `${row.per100} per 100 guests`
  return `${row.predicted} per shift from ${row.basedOn} past event${row.basedOn === 1 ? '' : 's'} (${how})${ex ? `: ${ex}` : ''}`
}

/** What the cleaning plan says, zone by zone. */
export function planReason(calc) {
  if (!calc) return ''
  const zones = (calc.zones || []).filter((z) => z.active).map((z) => `${String(z.name).split('—')[0].trim()} ${z.cleaners}`)
  const perShift = calc.adjusted?.cleaners ?? calc.totals?.cleaners
  return `Cleaning plan, duty post by duty post for the spaces in use: ${perShift} per shift${zones.length ? ` (${zones.join(', ')})` : ''}`
}

/**
 * The reason printed beside a figure. A typed note always comes first. `supported` is false when nothing backs the number:
 * no note, and it matches neither the past events nor the cleaning plan.
 */
export function crewReason({ figure, note, historyRow, history, planCleaners, calc, forEventDay = true }) {
  const parts = []
  const typed = String(note || '').trim()
  if (typed) parts.push(typed)
  const predicted = historyRow?.predicted
  const fromPlan = forEventDay && planCleaners && calc
  const matches = predicted !== null && predicted !== undefined && figure.day === predicted && (figure.shiftsPerDay === 1 || figure.night === predicted)
  if (fromPlan) parts.push(planReason(calc))
  else if (matches) parts.push(historyReason(historyRow, history))
  else if (predicted !== null && predicted !== undefined) parts.push(`Past events alone would suggest ${predicted} per shift`)
  return { text: parts.join('. '), supported: !!typed || !!fromPlan || matches }
}

/** The reason for a consumable line: guests, days, margin and the past events behind it. */
export function consumableReason({ row, note, qty, days, guests, margin, history }) {
  const parts = []
  const typed = String(note || '').trim()
  if (typed) parts.push(typed)
  let matches = false
  if (row) {
    const suggested = roundUpQty(row.predicted * days, margin)
    matches = Number(qty) === suggested
    const base = row.model === 'flat' ? 'about the same amount at past events whatever the crowd' : `${row.per100} per 100 guests × ${n(guests)} guests`
    const ex = listEvidence((row.evidence || []).map((e) => `${eventName(history, e.eventId)}: ${n(e.used)}${e.days > 1 ? ` over ${e.days} days` : ''}`))
    const how = `${base}${days > 1 ? ` × ${days} days` : ''}${margin ? `, plus ${margin}% margin` : ''} = ${suggested}. Used at ${row.usedIn} of ${row.outOf} past events${ex ? ` (${ex})` : ''}`
    parts.push(matches ? how : `Past use alone would suggest ${suggested}`)
  }
  return { text: parts.join('. '), supported: !!typed || matches }
}

/** The crew rows of one period that ask for someone: [{ key, label, figure, working, total }]. */
export function crewRows(crew, night, shift) {
  return CREW_FIELDS.map((f) => {
    const figure = roleFigure(crew?.[f.key], night?.[f.key], shift)
    return { key: f.key, label: f.label, figure, total: figure.total, working: working(figure) }
  }).filter((r) => r.total > 0)
}
