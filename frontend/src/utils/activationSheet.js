/**
 * Event activation sheets: form shape, the "does this sheet make sense?" checks, the hand-off to the Event Planner and
 * the run sheet (what happens when, per day). Pure functions: no network, no state, nothing here writes anything.
 *
 * The checks exist because the paper sheet is easy to fill in wrongly and nobody notices until the night: "6pm - 12pm"
 * (noon or midnight?), a tear-down that starts before the event, tables with no chairs, parking without attendants.
 * They never block saving: a half-filled sheet is normal; the screen just shows what still needs a decision.
 */
import { addDays, longDate } from './eventPlanner.js'

// ---- vocabulary (keys are what is stored; the labels can change freely) ------------------------------------------
export const SPACES = [
  { key: 'cinema-1', label: 'Cinema 1', plan: ['cinema1', 'cinemahall1'] },
  { key: 'cinema-2', label: 'Cinema 2', plan: ['cinema2', 'cinemahall2'] },
  { key: 'cinema-3', label: 'Cinema 3', plan: ['cinema3', 'cinemahall3'] },
  { key: 'exhibition-1', label: 'Exhibition 1', plan: ['exhibition1', 'exhibitionhall1'] },
  { key: 'exhibition-2', label: 'Exhibition 2', plan: ['exhibition2', 'exhibitionhall2'] },
  { key: 'main-bowl', label: 'Main Bowl', plan: ['mainbowl'] },
  { key: 'rooftop-terrace', label: 'Rooftop Terrace', plan: ['rooftopterrace'] },
  { key: 'vip-lounge', label: 'VIP Lounge', plan: ['viplounge'] },
  { key: 'banquet-hall', label: 'Banquet Hall', plan: ['banquethall'] },
]
export const ENTRANCES = ['A', 'B', 'C', 'D']
export const SECURITY_TEAMS = [
  { key: 'bouncers', label: 'Bouncers' },
  { key: 'mobile-police', label: 'Mobile Police', external: true },
  { key: 'lastma', label: 'LASTMA', external: true },
  { key: 'parking-attendants', label: 'Parking attendants' },
]
export const spaceLabel = (key) => SPACES.find((s) => s.key === key)?.label || key
export const teamLabel = (key) => SECURITY_TEAMS.find((t) => t.key === key)?.label || key

export const emptySheet = () => ({
  reference: '', title: '', eventType: '', eventId: '',
  startDate: '', endDate: '', mainDate: '', startTime: '', endTime: '',
  guestsMin: '', guestsMax: '', cars: '', carPark: { needed: false, multilevel: false, generator: false },
  spaces: [], otherSpaces: '', entrances: [],
  contactName: '', contactPhone: '',
  setupDate: '', setupStart: '', setupEnd: '', overnightSetup: false,
  powerOn: '', powerOff: '', staffCall: '',
  power: [],
  security: { call: '', briefingDate: '', briefingTime: '', teams: [], other: '', layoutRequired: false, layoutSent: false },
  technical: { provider: '', vendor: '' },
  tables: { round: '', rect: '', seatsPerRound: '10' },
  chairs: { source: '', qty: '' },
  tearDown: { date: '', time: '', immediate: false },
  notes: '', authorisedBy: '', authorisedDate: '', authorisedTime: '',
})

const str = (v) => (v === null || v === undefined ? '' : String(v))

/** A saved sheet (numbers, nulls) as form state (strings), filling anything missing from older / partial data. */
export function toForm(saved) {
  const e = emptySheet()
  const s = saved || {}
  const sub = (k) => ({ ...e[k], ...(s[k] && typeof s[k] === 'object' ? s[k] : {}) })
  const f = { ...e, ...s }
  for (const k of ['guestsMin', 'guestsMax', 'cars']) f[k] = str(s[k])
  f.eventId = str(s.eventId)
  f.carPark = sub('carPark')
  f.security = { ...sub('security'), teams: [...(s.security?.teams || [])] }
  f.technical = sub('technical')
  f.tables = { round: str(s.tables?.round), rect: str(s.tables?.rect), seatsPerRound: s.tables ? str(s.tables.seatsPerRound) : '10' }
  f.chairs = { source: str(s.chairs?.source), qty: str(s.chairs?.qty) }
  f.tearDown = sub('tearDown')
  f.spaces = [...(s.spaces || [])]
  f.entrances = [...(s.entrances || [])]
  f.power = (s.power || []).map((p) => ({ date: str(p.date), spaces: [...(p.spaces || [])], on: str(p.on), off: str(p.off) }))
  return f
}

const toInt = (v) => {
  const t = str(v).trim()
  return t === '' ? null : Number(t)
}
/** Form state -> what the server accepts (empty number boxes become null, never 0). */
export function toPayload(f) {
  return {
    ...f,
    eventId: f.eventId || null,
    guestsMin: toInt(f.guestsMin), guestsMax: toInt(f.guestsMax), cars: toInt(f.cars),
    tables: { round: toInt(f.tables.round), rect: toInt(f.tables.rect), seatsPerRound: toInt(f.tables.seatsPerRound) },
    chairs: { source: f.chairs.source, qty: toInt(f.chairs.qty) },
  }
}

// ---- time arithmetic (calendar days, never shifted by time zone) -------------------------------------------------
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/
/** A time as the run sheet shows it: 24-hour, with midnight and noon spelled out so "12" can never be misread. */
export const tm = (t) => (!HM.test(t || '') ? '' : t === '00:00' ? '00:00 (midnight)' : t === '12:00' ? '12:00 (noon)' : t)
/** Minutes since 1970 for a date and a time (both required), else null. */
export function stamp(date, time) {
  const m = YMD.exec(date || '')
  if (!m || !HM.test(time || '')) return null
  const [h, mi] = time.split(':').map(Number)
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 60000 + h * 60 + mi
}
const dateOfStamp = (min) => new Date(min * 60000).toISOString().slice(0, 10)
const timeOfStamp = (min) => new Date(min * 60000).toISOString().slice(11, 16)
/** An end clock time on a given day: at or before the start means the next day (a 7 pm - midnight event ends at 00:00 next day). */
const endStamp = (date, start, end) => {
  const a = stamp(date, start)
  const b = stamp(date, end)
  if (a === null || b === null) return null
  return b <= a ? b + 1440 : b
}

export const fmtDay = (ymd) => {
  const m = YMD.exec(ymd || '')
  if (!m) return ''
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
}
const num = (v) => {
  const t = str(v).trim()
  if (t === '') return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}
const fmtNum = (n) => Number(n).toLocaleString('en')
const guestsText = (s) => {
  const lo = num(s.guestsMin)
  const hi = num(s.guestsMax)
  if (lo !== null && hi !== null && lo !== hi) return `${fmtNum(lo)} - ${fmtNum(hi)}`
  const one = hi ?? lo
  return one === null ? '' : fmtNum(one)
}

/** The day the main event (the dinner, the show) happens: the chosen main day, else the start date. */
export const mainDay = (s) => s.mainDate || s.startDate || ''
/** The planned head count: the top of the range, because that is what the building has to cope with. */
export const planningGuests = (s) => num(s.guestsMax) ?? num(s.guestsMin)
const lastDay = (s) => s.endDate || s.startDate || ''
const eventWindow = (s) => {
  const day = mainDay(s)
  const start = stamp(day, s.startTime)
  const end = endStamp(day, s.startTime, s.endTime)
  return { start, end }
}

/** Where tear-down starts: what the sheet says, else straight after the event ends. */
export function tearDownStart(s) {
  if (s.tearDown?.date && s.tearDown?.time) return { date: s.tearDown.date, time: s.tearDown.time, given: true }
  const { end } = eventWindow(s)
  if (end === null) return null
  // the last day's closing time when the event runs over several days, otherwise the main event's end
  const day = lastDay(s)
  const lastEnd = day && day !== mainDay(s) ? endStamp(day, s.startTime, s.endTime) : end
  return { date: dateOfStamp(lastEnd), time: timeOfStamp(lastEnd), given: false }
}

// ---- the checks --------------------------------------------------------------------------------------------------
const LEVEL_ORDER = { error: 0, warn: 1, info: 2 }
const withFix = (label, apply) => ({ label, apply })

/**
 * @param s     the sheet (form state or saved sheet)
 * @param ctx   { plan: the site's cleaning plan or null, today: 'YYYY-MM-DD' }
 * @returns [{ id, level: 'error' | 'warn' | 'info', text, fix?: { label, apply(sheet) -> sheet } }]
 *          errors = will go wrong as written; warnings = probably forgotten; info = worth knowing.
 */
export function checkSheet(s, ctx = {}) {
  const out = []
  const add = (id, level, text, fix) => out.push({ id, level, text, ...(fix ? { fix } : {}) })
  const day = mainDay(s)
  const { start: evStart, end: evEnd } = eventWindow(s)
  const guests = planningGuests(s)
  const cars = num(s.cars)
  const hhmm = (t) => tm(t) || t

  // --- the basics
  if (!s.startDate) add('no-date', 'error', 'The event date is missing.')
  if (!s.startTime || !s.endTime) add('no-times', 'error', 'The event start and end times are missing.')
  if (guests === null) add('no-guests', 'error', 'The expected number of guests is missing.')
  if (!s.spaces.length && !str(s.otherSpaces).trim()) add('no-spaces', 'error', 'No event space is ticked, so nobody knows which areas to prepare.')
  if (!s.entrances.length) add('no-entrances', 'error', 'No entrance is ticked, so security and cleaning cannot be posted.')

  // --- "12" on a paper sheet: noon or midnight? An end that lands before its own start is almost always a midnight.
  const noonTrap = (start, end) => end === '12:00' && HM.test(start || '') && start >= '12:00'
  if (noonTrap(s.startTime, s.endTime)) {
    add('event-noon', 'error', `The event is written as ${hhmm(s.startTime)} to 12:00, which is noon and BEFORE it starts. "12" on a sheet usually means midnight (00:00).`,
      withFix('Change the end to midnight (00:00)', (x) => ({ ...x, endTime: '00:00' })))
  }
  if (noonTrap(s.powerOn, s.powerOff)) {
    add('power-noon', 'error', `Power is on at ${hhmm(s.powerOn)} and off at 12:00 (noon), before it comes on. Did you mean midnight (00:00)?`,
      withFix('Change power off to midnight (00:00)', (x) => ({ ...x, powerOff: '00:00' })))
  }
  s.power.forEach((p, i) => {
    if (noonTrap(p.on, p.off)) {
      add(`window-noon-${i}`, 'error', `Power window ${i + 1} (${p.spaces.map(spaceLabel).join(', ') || 'no space'}) switches off at 12:00 noon, before it switches on at ${hhmm(p.on)}. Midnight?`,
        withFix('Change that window to end at midnight (00:00)', (x) => ({ ...x, power: x.power.map((q, j) => (j === i ? { ...q, off: '00:00' } : q)) })))
    }
    if (p.on && p.off && p.on === p.off) add(`window-same-${i}`, 'error', `Power window ${i + 1} switches on and off at the same time (${hhmm(p.on)}).`)
    if (!p.date) add(`window-nodate-${i}`, 'warn', `Power window ${i + 1} has no date.`)
    if (!p.spaces.length) add(`window-nospace-${i}`, 'warn', `Power window ${i + 1} lists no space.`)
    if (p.date && s.startDate && lastDay(s) && (p.date < addDays(s.startDate, -3) || p.date > addDays(lastDay(s), 3))) {
      add(`window-range-${i}`, 'warn', `Power window ${i + 1} is on ${fmtDay(p.date)}, well outside the event dates. Check the date.`)
    }
    for (const sp of p.spaces) {
      if (!s.spaces.includes(sp)) add(`window-unticked-${i}-${sp}`, 'warn', `Power window ${i + 1} is for ${spaceLabel(sp)}, which is not ticked as an event space.`)
    }
  })
  // two different windows for the same space on the same day that overlap
  {
    const seen = []
    s.power.forEach((p, i) => {
      const a = stamp(p.date, p.on)
      const b = endStamp(p.date, p.on, p.off)
      if (a === null || b === null) return
      for (const sp of p.spaces) {
        for (const o of seen) {
          if (o.sp === sp && a < o.b && o.a < b && !(a === o.a && b === o.b)) {
            add(`window-overlap-${i}-${sp}`, 'warn', `${spaceLabel(sp)} has two overlapping power windows on ${fmtDay(p.date)} (windows ${o.i + 1} and ${i + 1}). Which one applies?`)
          }
        }
        seen.push({ sp, a, b, i })
      }
    })
  }

  // --- more than one day: which day is the dinner?
  if (s.startDate && s.endDate && s.endDate !== s.startDate && !s.mainDate) {
    add('main-day', 'warn', `The event runs over several days (${fmtDay(s.startDate)} to ${fmtDay(s.endDate)}) but the sheet gives one set of times. Choose which day the ${str(s.eventType).trim().toLowerCase() || 'main event'} is on.`)
  }
  if (s.startDate && s.endDate && s.endDate !== s.startDate && s.mainDate) {
    add('multi-day', 'info', `Two or more days: the event times, call times and the planner use ${fmtDay(s.mainDate)}. The other days are covered by their own power windows.`)
  }

  // --- power versus the event
  if (evStart !== null && s.powerOn) {
    const on = stamp(day, s.powerOn)
    if (on !== null && on > evStart) add('power-late', 'error', `Power only comes on at ${hhmm(s.powerOn)}, after the event starts at ${hhmm(s.startTime)}. Lights and sound would not be ready for the guests.`)
  }
  if (evEnd !== null && s.powerOn && s.powerOff && !noonTrap(s.powerOn, s.powerOff)) {
    const off = endStamp(day, s.powerOn, s.powerOff)
    if (off !== null && off < evEnd) add('power-early', 'error', `Power goes off at ${hhmm(s.powerOff)}, before the event ends at ${hhmm(s.endTime)}.`)
  }
  if (evStart !== null && s.staffCall) {
    const call = stamp(day, s.staffCall)
    if (call !== null && call >= evStart) add('staff-late', 'error', `Facility staff call time (${hhmm(s.staffCall)}) is not before the event starts (${hhmm(s.startTime)}).`)
    const on = stamp(day, s.powerOn)
    if (call !== null && on !== null && call > on) add('staff-after-power', 'warn', `Facility staff arrive at ${hhmm(s.staffCall)}, after power is switched on at ${hhmm(s.powerOn)}.`)
  } else if (!s.staffCall) add('no-staff-call', 'warn', 'No facility staff call time is given.')

  // --- security
  const sec = s.security
  const teams = sec.teams || []
  if (!teams.length && !str(sec.other).trim()) {
    if ((guests ?? 0) >= 200) add('no-security', 'warn', `No security team is selected for ${fmtNum(guests)} guests.`)
  }
  if (cars !== null && cars > 0 && !teams.includes('parking-attendants')) {
    add('no-parking-staff', 'warn', `${fmtNum(cars)} cars are expected but parking attendants are not selected.`,
      withFix('Add parking attendants', (x) => ({ ...x, security: { ...x.security, teams: [...x.security.teams, 'parking-attendants'] } })))
  }
  if (sec.layoutRequired && !sec.layoutSent) add('layout', 'warn', 'The security layout and postings diagram is required but is not marked as sent.')
  const external = teams.filter((t) => SECURITY_TEAMS.find((x) => x.key === t)?.external).map(teamLabel)
  if (external.length) add('external-teams', 'info', `${external.join(' and ')} ${external.length > 1 ? 'are outside agencies' : 'is an outside agency'}: confirm they have been formally told the call time and place.`)
  if (teams.length && !sec.call) add('no-sec-call', 'warn', 'Security teams are selected but there is no security call time.')
  if (teams.length && (!sec.briefingDate || !sec.briefingTime)) add('no-briefing', 'warn', 'Security teams are selected but there is no briefing date and time.')
  if (sec.call && evStart !== null) {
    const call = stamp(day, sec.call)
    if (call !== null && call >= evStart) add('sec-call-late', 'error', `Security call time (${hhmm(sec.call)}) is not before the event starts (${hhmm(s.startTime)}).`)
  }
  if (sec.call && sec.briefingDate && sec.briefingTime && day) {
    const brief = stamp(sec.briefingDate, sec.briefingTime)
    const call = stamp(day, sec.call)
    if (brief !== null && call !== null && brief >= call) add('briefing-late', 'error', `The security briefing (${fmtDay(sec.briefingDate)} ${hhmm(sec.briefingTime)}) is not before the security call time (${fmtDay(day)} ${hhmm(sec.call)}).`)
  }

  // --- set-up and tear-down
  if (s.setupDate && s.startDate && s.setupDate > s.startDate) add('setup-late', 'error', `Set-up (${fmtDay(s.setupDate)}) is after the event starts (${fmtDay(s.startDate)}).`)
  if (s.overnightSetup && !s.setupDate) add('overnight-nodate', 'warn', 'Overnight set-up is ticked but no set-up date is given.')
  if (s.overnightSetup) add('overnight-cover', 'info', 'Overnight set-up: confirm night security, access for the crew and power for the night.')
  if (s.setupDate && (!s.setupStart || !s.setupEnd)) add('setup-times', 'info', 'No set-up start and end times are given. The Event Planner will assume 07:00 - 19:00; enter the real times to avoid that.')
  const td = tearDownStart(s)
  if (!s.tearDown.date && !s.tearDown.time && !s.tearDown.immediate) add('no-teardown', 'warn', 'No tear-down is given. Say when it starts, or tick "immediately after the event".')
  if (s.tearDown.date && s.tearDown.time && evEnd !== null) {
    const t = stamp(s.tearDown.date, s.tearDown.time)
    const lastEnd = lastDay(s) && lastDay(s) !== day ? endStamp(lastDay(s), s.startTime, s.endTime) : evEnd
    if (t !== null && lastEnd !== null && t < lastEnd) {
      add('teardown-early', 'error', `Tear-down starts at ${hhmm(s.tearDown.time)} on ${fmtDay(s.tearDown.date)}, before the event has ended (${fmtDay(dateOfStamp(lastEnd))} ${hhmm(timeOfStamp(lastEnd))}). After a midnight finish, "immediately after" is 00:00 on the NEXT day.`,
        withFix(`Start tear-down at ${hhmm(timeOfStamp(lastEnd))} on ${fmtDay(dateOfStamp(lastEnd))}`, (x) => ({ ...x, tearDown: { ...x.tearDown, date: dateOfStamp(lastEnd), time: timeOfStamp(lastEnd) } })))
    }
  } else if (s.tearDown.immediate && td && !td.given) {
    add('teardown-derived', 'info', `"Immediately after" is taken as ${fmtDay(td.date)} at ${hhmm(td.time)}.`)
  }

  // --- guests, cars and parking
  const lo = num(s.guestsMin)
  const hi = num(s.guestsMax)
  if (lo !== null && hi !== null && lo !== hi) add('range', 'info', `The sheet gives a range (${fmtNum(lo)} - ${fmtNum(hi)}). The Event Planner is set up with ${fmtNum(hi)}, the number the building must cope with.`)
  if (cars !== null && cars > 0 && !s.carPark.needed) add('car-park', 'warn', `${fmtNum(cars)} cars are expected but a car park is not requested.`)
  if (s.carPark.needed && !s.carPark.multilevel && cars !== null && cars >= 200) add('car-park-size', 'info', `${fmtNum(cars)} cars is a lot for a single-level car park. Is the multi-level car park needed?`)
  if (s.carPark.generator) add('car-park-gen', 'info', `Car park generator: confirm fuel for the whole event${s.powerOff ? ` (to ${hhmm(s.powerOff)})` : ''} and who runs it.`)

  // --- contact and sign-off
  const digits = str(s.contactPhone).replace(/\D/g, '')
  if (!str(s.contactName).trim() && !digits) add('no-contact', 'warn', 'No customer-service contact is given.')
  else if (digits.length < 10 || digits.length > 15) add('phone', 'warn', `The contact number "${s.contactPhone}" does not look like a full phone number.`)
  if (!str(s.authorisedBy).trim() || !s.authorisedDate) add('unauthorised', 'warn', 'The sheet is not signed off (who authorised it, and when).')
  else {
    const first = [s.setupDate, s.startDate].filter(Boolean).sort()[0]
    if (first) {
      if (s.authorisedDate > first) add('auth-after', 'error', `The sheet was authorised on ${fmtDay(s.authorisedDate)}, after work was due to start (${fmtDay(first)}).`)
      else {
        const days = Math.round((stamp(first, '00:00') - stamp(s.authorisedDate, '00:00')) / 1440)
        if (days < 2) add('short-notice', 'warn', `Only ${days === 0 ? 'the same day' : `${days} day`} of notice: the sheet was authorised on ${fmtDay(s.authorisedDate)}${s.authorisedTime ? ` at ${hhmm(s.authorisedTime)}` : ''} and work starts on ${fmtDay(first)}. Security, parking, cleaners and contractors may not be arranged in time.`)
      }
    }
  }

  // --- technical, seating
  if (!s.technical.provider) add('no-tech', 'warn', 'Technical services (lights and sound) are not stated: our own supplier or a third party?')
  else if (s.technical.provider === 'third-party' && !str(s.technical.vendor).trim()) add('no-vendor', 'warn', 'A third party does the lights and sound but no company or contact is named, so gate access cannot be arranged.')
  const round = num(s.tables.round) || 0
  const rect = num(s.tables.rect) || 0
  const seatsPer = num(s.tables.seatsPerRound) || 10
  const seated = /dinner|banquet|gala|wedding|lunch|reception/i.test(`${s.eventType} ${s.title}`)
  if (round + rect > 0 && !s.chairs.source) add('no-chairs', 'warn', `${round + rect} table${round + rect === 1 ? ' is' : 's are'} requested but chairs are not: say whether they are ours or a third party's, and how many.`)
  if (seated && round + rect === 0) add('no-tables', 'warn', 'This looks like a seated event but no tables are requested.')
  if (round > 0 && guests !== null) {
    const seats = round * seatsPer
    if (seats < guests) {
      const need = Math.ceil((guests - seats) / seatsPer)
      add('seats', seated ? 'warn' : 'info', `${round} round tables seat about ${fmtNum(seats)} (${seatsPer} per table), fewer than the ${fmtNum(guests)} guests planned for. ${need} more table${need === 1 ? '' : 's'} would be needed to seat everyone${lo !== null && seats < lo ? `; it does not even cover the lowest figure (${fmtNum(lo)})` : ''}. Ignore this if guests stand.`)
    }
  }
  const qty = num(s.chairs.qty)
  if (qty !== null && guests !== null && qty < guests && seated) add('chairs-short', 'info', `${fmtNum(qty)} chairs for ${fmtNum(guests)} guests.`)

  // --- spaces without power
  if (!s.powerOn && !s.powerOff) {
    for (const sp of s.spaces) {
      if (!s.power.some((p) => p.spaces.includes(sp))) add(`no-power-${sp}`, 'warn', `${spaceLabel(sp)} is in use but has no power time.`)
    }
  }

  // --- the cleaning plan (only when the site has one)
  if (ctx.plan) {
    const m = mapToPlan(s, ctx.plan)
    for (const x of m.missing) add(`plan-${x.key}`, 'info', `${x.label} is not in the cleaning plan, so no cleaning duty posts are counted for it. Cover it from the nearest zone team.`)
  }

  // --- stale sheets
  if (ctx.today && day && day < ctx.today) add('past', 'info', `The main event day (${fmtDay(day)}) has passed.`)

  return out.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level])
}

export const countLevels = (issues) => ({
  error: issues.filter((i) => i.level === 'error').length,
  warn: issues.filter((i) => i.level === 'warn').length,
  info: issues.filter((i) => i.level === 'info').length,
})

// ---- hand-off to the cleaning plan / Event Planner ---------------------------------------------------------------
const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** Which of the plan's locations the sheet's spaces, entrances and car park correspond to, and which have no match. */
export function mapToPlan(s, plan) {
  const wanted = []
  for (const k of s.spaces) {
    const sp = SPACES.find((x) => x.key === k)
    if (sp) wanted.push({ key: k, label: sp.label, names: sp.plan })
  }
  for (const e of s.entrances) wanted.push({ key: `entrance-${e.toLowerCase()}`, label: `Entrance ${e}`, names: [`entrance${e.toLowerCase()}`] })
  // Ticking "Multi-level car park" is itself a request for the car park, even when "Car park needed" was left unticked
  // (a sheet like that used to lose its car park here, and the planner never counted its cleaners).
  if (s.carPark?.needed || s.carPark?.multilevel) wanted.push({ key: 'car-park', label: 'Multi-level car park', names: s.carPark.multilevel ? ['multilevelcarpark', 'carpark'] : ['carpark', 'multilevelcarpark'] })
  if (!plan?.locations) return { ids: [], matched: [], missing: [], hasPlan: false }
  const ids = []
  const matched = []
  const missing = []
  for (const w of wanted) {
    const hit = plan.locations.find((l) => w.names.includes(norm(l.name)) || w.names.includes(norm(l.id)))
    if (hit) { if (!ids.includes(hit.id)) ids.push(hit.id); matched.push({ key: w.key, label: w.label, id: hit.id }) }
    else missing.push({ key: w.key, label: w.label })
  }
  return { ids, matched, missing, hasPlan: true }
}

/**
 * What the Event Planner is pre-filled with. It only fills the planner's boxes: nothing is calculated or saved here, and
 * the person still presses Calculate and can change every value.
 */
export function plannerHandoff(s, plan) {
  const notes = []
  const day = mainDay(s)
  const m = mapToPlan(s, plan)
  const guests = planningGuests(s)
  const lo = num(s.guestsMin)
  if (guests !== null && lo !== null && lo !== guests) notes.push(`The sheet expects ${fmtNum(lo)} - ${fmtNum(guests)} guests. The planner is set to ${fmtNum(guests)}; change it to see a smaller event.`)
  if (!m.hasPlan) notes.push('The site has no cleaning plan yet, so the spaces were not ticked. They are in the venue text.')
  for (const x of m.missing) notes.push(`${x.label} is not in the cleaning plan, so it adds no cleaners.`)

  const phases = {}
  if (s.setupDate) {
    if (s.setupStart && s.setupEnd) {
      const endsNext = s.overnightSetup || s.setupEnd <= s.setupStart
      phases.setup = { on: true, startDate: s.setupDate, startTime: s.setupStart, endDate: endsNext ? addDays(s.setupDate, 1) : s.setupDate, endTime: s.setupEnd }
    } else {
      phases.setup = { on: true, startDate: s.setupDate, startTime: '07:00', endDate: s.setupDate, endTime: '19:00' }
      notes.push('Set-up times were not on the sheet: the usual 07:00 - 19:00 was used.')
    }
  }
  const td = tearDownStart(s)
  if (td) {
    const from = stamp(td.date, td.time) + 12 * 60 // the sheet gives a start, not a length: the usual 12 hours
    phases.teardown = { on: true, startDate: td.date, startTime: td.time, endDate: dateOfStamp(from), endTime: timeOfStamp(from) }
    notes.push(`Tear-down is planned as 12 hours from ${fmtDay(td.date)} ${td.time}; the sheet does not say how long it takes.`)
  }

  const venue = [...s.spaces.map(spaceLabel), ...(str(s.otherSpaces).trim() ? [str(s.otherSpaces).trim()] : [])].join(', ')
  return {
    form: {
      name: s.title, venue, date: day, startTime: s.startTime, endTime: s.endTime,
      attendance: guests === null ? '' : String(guests), source: s.reference || '', areas: m.ids, eventId: s.eventId || '',
      // asked for on the sheet but not in the plan: the planner sizes them from the places most like them
      requested: m.hasPlan ? m.missing.map((x) => x.label) : [],
    },
    phases, notes,
  }
}

const HANDOFF_KEY = 'planner_handoff_v1'
export function stashHandoff(h) {
  try { sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ at: Date.now(), ...h })); return true } catch { return false }
}
/** Read the hand-off once (it is removed as it is read) and only if it is fresh and well-formed. */
export function takeHandoff() {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY)
    if (!raw) return null
    sessionStorage.removeItem(HANDOFF_KEY)
    const h = JSON.parse(raw)
    if (!h || typeof h !== 'object' || !h.form || Date.now() - Number(h.at) > 10 * 60 * 1000) return null
    return h
  } catch { return null }
}

// ---- the run sheet -----------------------------------------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const names = (keys) => keys.map(spaceLabel).join(', ')

/** The summary lines at the top of the run sheet. */
export function summaryLines(s) {
  const rows = []
  const add = (label, value) => { if (str(value).trim()) rows.push([label, str(value).trim()]) }
  add('Reference', s.reference)
  add('Type', s.eventType)
  const dates = s.startDate && s.endDate && s.endDate !== s.startDate ? `${fmtDay(s.startDate)} to ${fmtDay(s.endDate)}` : fmtDay(s.startDate)
  add('Dates', dates)
  if (s.startDate && s.endDate && s.endDate !== s.startDate && s.mainDate) add('Main event day', fmtDay(s.mainDate))
  if (s.startTime || s.endTime) add('Event hours', [tm(s.startTime), tm(s.endTime)].filter(Boolean).join(' - ') + (s.endTime && s.startTime && s.endTime <= s.startTime && s.endTime !== '00:00' ? ' (ends next day)' : ''))
  add('Guests expected', guestsText(s))
  const cars = num(s.cars)
  add('Cars / parking', [cars !== null ? `${fmtNum(cars)} cars` : '', s.carPark.needed ? (s.carPark.multilevel ? 'multi-level car park' : 'car park') : '', s.carPark.generator ? 'with generator' : ''].filter(Boolean).join(', '))
  add('Spaces in use', [names(s.spaces), str(s.otherSpaces).trim()].filter(Boolean).join(', '))
  add('Entrances in use', s.entrances.join(', '))
  add('Customer service', [s.contactName, s.contactPhone].filter((x) => str(x).trim()).join(' - '))
  add('Facility staff call', tm(s.staffCall))
  const sec = s.security
  const secTeams = [...sec.teams.map(teamLabel), str(sec.other).trim()].filter(Boolean).join(', ')
  add('Security teams', secTeams)
  add('Security call time', tm(sec.call))
  if (sec.briefingDate || sec.briefingTime) add('Security briefing', [fmtDay(sec.briefingDate), tm(sec.briefingTime)].filter(Boolean).join(' '))
  if (sec.layoutRequired) add('Security layout diagram', sec.layoutSent ? 'sent' : 'REQUIRED - not yet sent')
  add('Lights and sound', s.technical.provider === 'zmirage' ? 'Zmirage' : s.technical.provider === 'third-party' ? `Third party${str(s.technical.vendor).trim() ? ` (${s.technical.vendor.trim()})` : ''}` : '')
  const tables = [num(s.tables.round) ? `${num(s.tables.round)} round` : '', num(s.tables.rect) ? `${num(s.tables.rect)} rectangular` : ''].filter(Boolean).join(', ')
  add('Tables', tables)
  add('Chairs', s.chairs.source ? `${s.chairs.source === 'ours' ? 'Ours' : 'Third party'}${num(s.chairs.qty) ? `, ${fmtNum(num(s.chairs.qty))}` : ''}` : '')
  if (s.setupDate) add('Set-up', `${fmtDay(s.setupDate)}${s.setupStart ? ` from ${tm(s.setupStart)}` : ''}${s.setupEnd ? ` to ${tm(s.setupEnd)}` : ''}${s.overnightSetup ? ' (overnight)' : ''}`)
  const td = tearDownStart(s)
  if (td) add('Tear-down', `${fmtDay(td.date)} from ${tm(td.time)}${td.given ? '' : ' (straight after the event)'}`)
  if (s.authorisedBy) add('Authorised', `${s.authorisedBy}${s.authorisedDate ? `, ${fmtDay(s.authorisedDate)}` : ''}${s.authorisedTime ? ` ${tm(s.authorisedTime)}` : ''}`)
  return rows
}

/**
 * Everything that happens, in time order, grouped by day.
 * Power: explicit windows are used as written; spaces in use that have no window on the main day get the general
 * power on / off times. Each row is { at (minutes), time, what, detail, kind }.
 */
export function buildTimeline(s) {
  const rows = []
  const push = (at, what, detail, kind, timed = true) => { if (at !== null) rows.push({ at, time: timed ? timeOfStamp(at) : '', what, detail: detail || '', kind }) }
  const day = mainDay(s)

  if (s.setupDate) {
    const a = stamp(s.setupDate, s.setupStart || '00:00')
    push(a, 'Set-up begins', [s.overnightSetup ? 'Overnight set-up' : '', s.setupStart ? '' : 'start time not given'].filter(Boolean).join(' - '), 'setup', !!s.setupStart)
    if (s.setupEnd) {
      const e = stamp(s.setupDate, s.setupEnd)
      push(e !== null && a !== null && (e <= a || s.overnightSetup) ? e + 1440 : e, 'Set-up ends', '', 'setup')
    }
  }
  if (s.security.briefingDate && s.security.briefingTime) push(stamp(s.security.briefingDate, s.security.briefingTime), 'Security briefing', '', 'security')
  if (day && s.staffCall) push(stamp(day, s.staffCall), 'Facility staff call time', '', 'facility')
  if (day && s.security.call) {
    const t = [...s.security.teams.map(teamLabel), str(s.security.other).trim()].filter(Boolean).join(', ')
    push(stamp(day, s.security.call), 'Security call time', t, 'security')
  }

  const windowsToday = s.power.filter((p) => p.date === day)
  const covered = new Set(windowsToday.flatMap((p) => p.spaces))
  for (const p of s.power) {
    if (!p.date || !p.on || !p.off) continue
    const label = names(p.spaces) || 'No space named'
    push(stamp(p.date, p.on), 'Power ON', label, 'power')
    push(endStamp(p.date, p.on, p.off), 'Power OFF', label, 'power')
  }
  const rest = s.spaces.filter((k) => !covered.has(k))
  if (day && s.powerOn && rest.length) push(stamp(day, s.powerOn), 'Power ON', `${names(rest)}${covered.size ? ' (general)' : ''}`, 'power')
  if (day && s.powerOn && s.powerOff && rest.length) push(endStamp(day, s.powerOn, s.powerOff), 'Power OFF', `${names(rest)}${covered.size ? ' (general)' : ''}`, 'power')
  if (day && s.carPark.generator && s.powerOn) push(stamp(day, s.powerOn), 'Car park generator ON', 'Multi-level car park', 'power')
  if (day && s.carPark.generator && s.powerOff && s.powerOn) push(endStamp(day, s.powerOn, s.powerOff), 'Car park generator OFF', 'Multi-level car park', 'power')

  const { start, end } = eventWindow(s)
  push(start, 'Event starts', `${s.title}${guestsText(s) ? ` - ${guestsText(s)} guests` : ''}`, 'event')
  push(end, 'Event ends', '', 'event')
  const td = tearDownStart(s)
  if (td) push(stamp(td.date, td.time), 'Tear-down starts', td.given ? '' : 'Immediately after the event', 'teardown')

  const order = { setup: 0, facility: 1, security: 2, power: 3, event: 4, teardown: 5 }
  rows.sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind])
  // the same line twice (e.g. a general window equal to an explicit one) is shown once
  const uniq = rows.filter((r, i) => i === 0 || !(rows[i - 1].at === r.at && rows[i - 1].what === r.what && rows[i - 1].detail === r.detail))
  const days = []
  for (const r of uniq) {
    const d = dateOfStamp(r.at)
    if (!days.length || days[days.length - 1].date !== d) days.push({ date: d, rows: [] })
    days[days.length - 1].rows.push(r)
  }
  return days
}

/** Per space: its power windows by day (for the power table). */
export function powerTable(s) {
  const day = mainDay(s)
  const out = []
  for (const sp of s.spaces) {
    const wins = s.power.filter((p) => p.spaces.includes(sp) && p.date && p.on && p.off).map((p) => ({ date: p.date, on: p.on, off: p.off }))
    if (day && s.powerOn && s.powerOff && !wins.some((w) => w.date === day)) wins.push({ date: day, on: s.powerOn, off: s.powerOff, general: true })
    wins.sort((a, b) => (a.date + a.on).localeCompare(b.date + b.on))
    out.push({ space: spaceLabel(sp), wins })
  }
  return out
}

/** The run sheet as plain text, rich HTML (pastes as tables into Outlook) and a full printable page. */
export function buildRunSheet(s, issues = []) {
  const summary = summaryLines(s)
  const days = buildTimeline(s)
  const power = powerTable(s)
  const open = issues.filter((i) => i.level !== 'info')
  const title = `RUN SHEET - ${String(s.title || 'Event').toUpperCase()}`

  const winText = (w) => `${fmtDay(w.date)} ${tm(w.on)} - ${tm(w.off)}${w.general ? ' (general)' : ''}`
  const text = [
    title, '',
    ...summary.map(([k, v]) => `${k}: ${v}`), '',
    ...days.flatMap((d) => [longDate(d.date).toUpperCase(), ...d.rows.map((r) => `  ${r.time ? tm(r.time) : '--:--'}  ${r.what}${r.detail ? ` - ${r.detail}` : ''}`), '']),
    ...(power.length ? ['POWER BY SPACE', ...power.map((p) => `  ${p.space}: ${p.wins.map(winText).join('; ') || 'no power time given'}`), ''] : []),
    ...(open.length ? ['STILL TO CONFIRM', ...open.map((i) => `  - ${i.text}`), ''] : []),
    ...(str(s.notes).trim() ? ['NOTES', s.notes.trim(), ''] : []),
  ].join('\n').trim()

  const cell = 'border:1px solid #333;padding:4px 8px;font-family:Calibri,Arial,sans-serif;font-size:11pt;vertical-align:top;'
  const bar = (t, c = '#1F4E8C') => `<tr><td colspan="3" style="${cell}background:${c};color:#fff;font-weight:bold;">${esc(t)}</td></tr>`
  const tbl = (inner) => `<table style="border-collapse:collapse;margin:0 0 14px 0;" cellspacing="0" cellpadding="0">${inner}</table>`
  const sumHtml = tbl(
    bar(title) + summary.map(([k, v]) => `<tr><td style="${cell}font-weight:bold;background:#DCE6F1;color:#1F3864;">${esc(k)}</td><td colspan="2" style="${cell}">${esc(v)}</td></tr>`).join('')
  )
  const dayHtml = days.map((d) =>
    tbl(bar(longDate(d.date), '#C55A11') + d.rows.map((r) => `<tr><td style="${cell}white-space:nowrap;font-weight:bold;">${esc(r.time ? tm(r.time) : 'time not given')}</td><td style="${cell}font-weight:bold;">${esc(r.what)}</td><td style="${cell}">${esc(r.detail)}</td></tr>`).join(''))
  ).join('')
  const powerHtml = power.length
    ? tbl(bar('POWER BY SPACE', '#375623') + power.map((p) => `<tr><td style="${cell}font-weight:bold;">${esc(p.space)}</td><td colspan="2" style="${cell}">${p.wins.length ? p.wins.map((w) => esc(winText(w))).join('<br>') : 'no power time given'}</td></tr>`).join(''))
    : ''
  const openHtml = open.length ? tbl(bar('STILL TO CONFIRM', '#C00000') + open.map((i) => `<tr><td colspan="3" style="${cell}">${esc(i.text)}</td></tr>`).join('')) : ''
  const notesHtml = str(s.notes).trim() ? `<p style="font-family:Calibri,Arial,sans-serif;font-size:11pt;"><b>Notes:</b> ${esc(s.notes.trim()).replace(/\n/g, '<br>')}</p>` : ''
  const html = `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;">${sumHtml}${dayHtml}${powerHtml}${openHtml}${notesHtml}</div>`

  // a standalone page for printing / saving as PDF: opened in its own window, so the app's menus are not on the paper
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>` +
    `<style>body{margin:24px;color:#111}table{width:100%;max-width:900px}@media print{body{margin:8mm}table{page-break-inside:auto}tr{page-break-inside:avoid}}</style></head>` +
    `<body>${html}</body></html>`
  return { title, text, html, page, summary, days, power }
}
