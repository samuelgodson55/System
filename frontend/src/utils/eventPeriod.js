/**
 * The optional "Period" of an event that stock is issued for. Kept next to the issue forms, separate from the
 * Event Planner screen: the planner reads this tag when it exists and otherwise works the period out from the time.
 * '' (the default) means "not stated" and sends nothing, so an issue without a period is exactly what it was before.
 */
export const EVENT_PERIODS = [
  { value: 'setup', label: 'Set-up (before the event)', short: 'Set-up' },
  { value: 'event', label: 'Event day', short: 'Event day' },
  { value: 'teardown', label: 'Tear-down & clean-up (after the event)', short: 'Tear-down' },
]

export const periodLabel = (value) => EVENT_PERIODS.find((p) => p.value === value)?.short || ''

const pad = (n) => String(n).padStart(2, '0')
const YMD = /^\d{4}-\d{2}-\d{2}$/
const HM = /^(\d{2}):(\d{2})$/

/** Today as 'YYYY-MM-DD' on the person's own clock. */
export function localToday(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Right now as 'YYYY-MM-DDTHH:MM' on the person's own clock (sorts correctly as plain text). */
export function localNow(now = new Date()) {
  return `${localToday(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}`
}

const day = (v) => {
  const s = String(v || '').slice(0, 10)
  return YMD.test(s) ? s : ''
}
const at = (date, time) => (date && HM.test(time || '') ? `${date}T${time}` : '')
const addDay = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + 1))
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}

/**
 * Which period is it right now for this event? A suggestion only: it is offered, never saved unless accepted.
 * Uses what the event already knows, most exact first, and needs no extra data entry:
 *
 *   1. Set-up / tear-down times recorded in the Event Planner (event.times) -- the very same rule the planner uses
 *      for lines without a period: up to the end of set-up = set-up, from the start of tear-down = tear-down.
 *   2. The event's start/end dates (always present), refined by the event-day times when the planner has them:
 *      before the first day -> set-up, after the last day -> tear-down, on its days -> event day. With times,
 *      the first morning before the doors open reads as set-up and the evening after close as tear-down
 *      (an end time at or before the start time means it finishes after midnight).
 *   3. A single-day event with no dates at all gives null (unknown), never a guess.
 *
 * `now` is 'YYYY-MM-DDTHH:MM' on the person's clock (default: the current moment). Returns 'setup' | 'event' | 'teardown' | null.
 */
export function suggestPeriod(event, now = localNow()) {
  const today = now.slice(0, 10)
  const t = event?.times || {}

  // 1. recorded work periods win (identical to the planner's time-based rule, so what we suggest is what it would infer)
  const setupEnd = at(day(t.setup?.endDate), t.setup?.endTime)
  const tearStart = at(day(t.teardown?.startDate), t.teardown?.startTime)
  if (setupEnd && now <= setupEnd) return 'setup'
  if (tearStart && now >= tearStart) return 'teardown'

  // 2. the event's own dates
  const start = day(event?.startDate)
  if (!start) return null
  const rawEnd = day(event?.endDate)
  const end = rawEnd && rawEnd >= start ? rawEnd : start
  if (today < start) return 'setup'

  // event-day times (when the planner has them) refine the two edges of the event
  const ev = t.event
  const timed = ev && HM.test(ev.startTime || '') && HM.test(ev.endTime || '')
  const overnight = timed && ev.endTime <= ev.startTime // finishes after midnight
  const closes = timed ? at(overnight ? addDay(end) : end, ev.endTime) : ''

  if (today > end) {
    // still inside an event that runs past midnight on its last night
    return closes && now <= closes ? 'event' : 'teardown'
  }
  if (timed) {
    if (today === start && now < at(start, ev.startTime) && !setupEnd) return 'setup'
    if (closes && now > closes) return 'teardown'
  }
  return 'event'
}
