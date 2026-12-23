/**
 * Event activation sheets: form shape, the "does this sheet make sense?" checks, the hand-off to the Event Planner and
 * the run sheet (what happens when, per day). Pure functions: no network, no state, nothing here writes anything.
 *
 * The sheet asks only for what the Event Planner's forecast uses: dates, times, guests, spaces, entrances, car park,
 * set-up and tear-down. Sheets saved by earlier versions may hold more (power, security, tables ...); those values are
 * carried along untouched when a sheet is saved, but are no longer asked for, checked or printed.
 *
 * The checks catch what is easy to get wrong: "6pm - 12pm" (noon or midnight?), a set-up after the event starts, a
 * tear-down dated before the event has ended. They never block saving.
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
  setupDate: '', setupEndDate: '', setupStart: '', setupEnd: '', overnightSetup: false,
  powerOn: '', powerOff: '', staffCall: '',
  power: [],
  security: { call: '', briefingDate: '', briefingTime: '', teams: [], other: '', layoutRequired: false, layoutSent: false },
  technical: { provider: '', vendor: '' },
  tables: { round: '', rect: '', seatsPerRound: '10' },
  chairs: { source: '', qty: '' },
  tearDown: { date: '', time: '', endTime: '', immediate: false },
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
  const one = planningGuests(s)
  return one === null ? '' : fmtNum(one)
}

/** The first day of the event (sheets saved earlier may name a separate main day). */
export const mainDay = (s) => s.mainDate || s.startDate || ''
/** The head count per day to plan for: the highest figure given. */
export const planningGuests = (s) => num(s.guestsMax) ?? num(s.guestsMin)
const lastDay = (s) => s.endDate || s.startDate || ''
/** The last day of set-up (the first one when only one is given). */
export const lastSetupDay = (s) => (s.setupEndDate && s.setupEndDate >= s.setupDate ? s.setupEndDate : s.setupDate) || ''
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
  const { end: evEnd } = eventWindow(s)
  const hhmm = (t) => tm(t) || t

  // --- what the forecast cannot do without
  if (!s.startDate) add('no-date', 'error', 'The event date is missing.')
  if (!s.startTime || !s.endTime) add('no-times', 'error', 'The event start and end times are missing.')
  if (planningGuests(s) === null) add('no-guests', 'error', 'The expected number of guests per day is missing.')
  if (!s.spaces.length && !str(s.otherSpaces).trim()) add('no-spaces', 'error', 'No event space is ticked, so the cleaning team cannot be worked out.')
  if (!s.entrances.length) add('no-entrances', 'warn', 'No entrance is ticked, so no entrance duty posts are counted.')

  // --- "12" on a paper sheet: noon or midnight?
  if (s.endTime === '12:00' && HM.test(s.startTime || '') && s.startTime >= '12:00') {
    add('event-noon', 'error', `The event is written as ${hhmm(s.startTime)} to 12:00, which is noon and BEFORE it starts. "12" on a sheet usually means midnight (00:00).`,
      withFix('Change the end to midnight (00:00)', (x) => ({ ...x, endTime: '00:00' })))
  }

  // --- set-up
  if (!s.setupDate) add('no-setup', 'info', 'No set-up date is given, so the forecast has no set-up team.')
  if (s.setupDate && s.startDate && lastSetupDay(s) > s.startDate) add('setup-late', 'error', `Set-up (to ${fmtDay(lastSetupDay(s))}) runs past the day the event starts (${fmtDay(s.startDate)}).`)
  if (s.setupDate && s.setupEndDate && s.setupEndDate < s.setupDate) add('setup-order', 'error', 'The last set-up day is before the first one.')
  if (s.setupDate && !s.overnightSetup && (!s.setupStart || !s.setupEnd)) add('setup-times', 'info', 'No set-up hours are given. 07:00 - 19:00 will be assumed.')

  // --- tear-down
  const td = tearDownStart(s)
  if (!s.tearDown.date && !s.tearDown.time && !s.tearDown.immediate) add('no-teardown', 'warn', 'No tear-down is given. Say when it starts, or tick "immediately after the event".')
  if (s.tearDown.date && s.tearDown.time && evEnd !== null) {
    const t = stamp(s.tearDown.date, s.tearDown.time)
    const lastEnd = lastDay(s) && lastDay(s) !== day ? endStamp(lastDay(s), s.startTime, s.endTime) : evEnd
    if (t !== null && lastEnd !== null && t < lastEnd) {
      add('teardown-early', 'error', `Tear-down is dated ${fmtDay(s.tearDown.date)} ${hhmm(s.tearDown.time)}, before the event has ended (${fmtDay(dateOfStamp(lastEnd))} ${hhmm(timeOfStamp(lastEnd))}).`,
        withFix(`Start tear-down at ${hhmm(timeOfStamp(lastEnd))} on ${fmtDay(dateOfStamp(lastEnd))}`, (x) => ({ ...x, tearDown: { ...x.tearDown, date: dateOfStamp(lastEnd), time: timeOfStamp(lastEnd) } })))
    }
  } else if (s.tearDown.immediate && td && !td.given) {
    add('teardown-derived', 'info', `"Immediately after" is taken as ${fmtDay(td.date)} at ${hhmm(td.time)}.`)
  }

  // --- the cleaning plan (only when the site has one)
  if (ctx.plan) {
    for (const x of mapToPlan(s, ctx.plan).missing) add(`plan-${x.key}`, 'info', `${x.label} is not in the cleaning plan, so no cleaning duty posts are counted for it.`)
  }

  if (ctx.today && day && lastDay(s) < ctx.today) add('past', 'info', `The event day (${fmtDay(day)}) has passed.`)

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
  if (!m.hasPlan) notes.push('The site has no cleaning plan yet, so the spaces were not ticked. They are in the venue text.')
  for (const x of m.missing) notes.push(`${x.label} is not in the cleaning plan, so it adds no cleaners.`)

  const phases = {}
  if (s.setupDate) {
    // day-and-night set-up: two shifts, and the period ends the morning after its last day
    const startTime = s.setupStart || '07:00'
    const endTime = s.setupEnd || (s.overnightSetup ? startTime : '19:00')
    const nextMorning = s.overnightSetup || endTime <= startTime
    phases.setup = {
      on: true, startDate: s.setupDate, startTime,
      endDate: nextMorning ? addDays(lastSetupDay(s), 1) : lastSetupDay(s), endTime,
      shiftsPerDay: s.overnightSetup ? 2 : 1,
    }
    if (!s.setupStart || (!s.setupEnd && !s.overnightSetup)) notes.push('Set-up hours were not all on the sheet: 07:00 - 19:00 was used for what was missing.')
  }
  const td = tearDownStart(s)
  if (td) {
    let endDate
    let endTime = s.tearDown?.endTime || ''
    if (endTime) endDate = endTime <= td.time ? addDays(td.date, 1) : td.date
    else {
      const to = stamp(td.date, td.time) + 12 * 60 // no end given: the usual 12 hours
      endDate = dateOfStamp(to)
      endTime = timeOfStamp(to)
      notes.push(`Tear-down is planned as 12 hours from ${fmtDay(td.date)} ${td.time}; the sheet does not say when it ends.`)
    }
    phases.teardown = { on: true, startDate: td.date, startTime: td.time, endDate, endTime, shiftsPerDay: 1 }
  }

  const venue = [...s.spaces.map(spaceLabel), ...(str(s.otherSpaces).trim() ? [str(s.otherSpaces).trim()] : [])].join(', ')
  return {
    form: {
      name: s.title, venue, date: day, endDate: lastDay(s) > day ? lastDay(s) : '', startTime: s.startTime, endTime: s.endTime,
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
  const dates = s.startDate && s.endDate && s.endDate !== s.startDate ? `${fmtDay(s.startDate)} to ${fmtDay(s.endDate)}` : fmtDay(s.startDate)
  add('Dates', dates)
  if (s.startTime || s.endTime) add('Event hours', [tm(s.startTime), tm(s.endTime)].filter(Boolean).join(' - ') + (s.endTime && s.startTime && s.endTime <= s.startTime && s.endTime !== '00:00' ? ' (ends next day)' : ''))
  add('Guests per day', guestsText(s))
  add('Car park', s.carPark.multilevel ? 'multi-level car park' : s.carPark.needed ? 'needed' : '')
  add('Spaces in use', [names(s.spaces), str(s.otherSpaces).trim()].filter(Boolean).join(', '))
  add('Entrances in use', s.entrances.join(', '))
  if (s.setupDate) {
    const last = lastSetupDay(s)
    add('Set-up', `${fmtDay(s.setupDate)}${last !== s.setupDate ? ` to ${fmtDay(last)}` : ''}${s.setupStart ? `, from ${tm(s.setupStart)}` : ''}${s.setupEnd ? ` to ${tm(s.setupEnd)}` : ''}${s.overnightSetup ? ' (day and night)' : ''}`)
  }
  const td = tearDownStart(s)
  if (td) add('Tear-down', `${fmtDay(td.date)} from ${tm(td.time)}${s.tearDown.endTime ? ` to ${tm(s.tearDown.endTime)}` : ''}${td.given ? '' : ' (straight after the event)'}`)
  return rows
}

/**
 * What happens, in time order, grouped by day: set-up, each event day, tear-down.
 * Each row is { at (minutes), time, what, detail, kind }.
 */
export function buildTimeline(s) {
  const rows = []
  const push = (at, what, detail, kind, timed = true) => { if (at !== null) rows.push({ at, time: timed ? timeOfStamp(at) : '', what, detail: detail || '', kind }) }

  if (s.setupDate) {
    const last = lastSetupDay(s)
    push(stamp(s.setupDate, s.setupStart || '00:00'), 'Set-up begins', [s.overnightSetup ? 'Day and night' : '', s.setupStart ? '' : 'start time not given'].filter(Boolean).join(' - '), 'setup', !!s.setupStart)
    if (s.setupEnd) {
      const e = stamp(last, s.setupEnd)
      push(e !== null && (s.overnightSetup || s.setupEnd <= (s.setupStart || '')) ? e + 1440 : e, 'Set-up ends', '', 'setup')
    }
  }

  const first = mainDay(s)
  for (let d = first, n = 0; d && d <= (lastDay(s) > first ? lastDay(s) : first) && n < 31; d = addDays(d, 1), n += 1) {
    push(stamp(d, s.startTime), 'Event starts', `${s.title}${guestsText(s) ? ` - ${guestsText(s)} guests` : ''}`, 'event')
    push(endStamp(d, s.startTime, s.endTime), 'Event ends', '', 'event')
  }
  const td = tearDownStart(s)
  if (td) push(stamp(td.date, td.time), 'Tear-down starts', td.given ? '' : 'Immediately after the event', 'teardown')

  const order = { setup: 0, event: 1, teardown: 2 }
  rows.sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind])
  const days = []
  for (const r of rows) {
    const d = dateOfStamp(r.at)
    if (!days.length || days[days.length - 1].date !== d) days.push({ date: d, rows: [] })
    days[days.length - 1].rows.push(r)
  }
  return days
}

/** The run sheet as plain text, rich HTML (pastes as tables into Outlook) and a full printable page. */
export function buildRunSheet(s, issues = []) {
  const summary = summaryLines(s)
  const days = buildTimeline(s)
  const open = issues.filter((i) => i.level !== 'info')
  const title = `RUN SHEET - ${String(s.title || 'Event').toUpperCase()}`

  const text = [
    title, '',
    ...summary.map(([k, v]) => `${k}: ${v}`), '',
    ...days.flatMap((d) => [longDate(d.date).toUpperCase(), ...d.rows.map((r) => `  ${r.time ? tm(r.time) : '--:--'}  ${r.what}${r.detail ? ` - ${r.detail}` : ''}`), '']),
    ...(open.length ? ['STILL TO CONFIRM', ...open.map((i) => `  - ${i.text}`), ''] : []),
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
  const openHtml = open.length ? tbl(bar('STILL TO CONFIRM', '#C00000') + open.map((i) => `<tr><td colspan="3" style="${cell}">${esc(i.text)}</td></tr>`).join('')) : ''
  const html = `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;">${sumHtml}${dayHtml}${openHtml}</div>`

  // a standalone page for printing / saving as PDF: opened in its own window, so the app's menus are not on the paper
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>` +
    `<style>body{margin:24px;color:#111}table{width:100%;max-width:900px}@media print{body{margin:8mm}table{page-break-inside:auto}tr{page-break-inside:avoid}}</style></head>` +
    `<body>${html}</body></html>`
  return { title, text, html, page, summary, days }
}
