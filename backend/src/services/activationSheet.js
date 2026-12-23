/**
 * Event activation sheets: the form the event team sends to Facility Management before an event (dates, spaces in use,
 * entrances, power windows, security, call times, tables ...). Pure functions, no database and no network.
 *
 * `readSheet` turns whatever the browser sent into a clean, bounded sheet or an error message. It is deliberately
 * forgiving about content (a half-filled sheet can be saved and finished later) and strict about shape: unknown keys
 * are dropped, text is trimmed and length-limited, dates must be real calendar dates, times must be HH:MM, numbers must
 * be whole and in range. Whether the sheet makes SENSE (power off before the event ends, no chairs for 50 tables ...)
 * is judged on the screen, not here, so a sheet with problems can still be saved.
 */

export const LIMITS = { sheets: 200, power: 40, text: 200, notes: 1500, count: 1_000_000 }

/** The spaces a sheet can tick. Keys are stable: they are what is stored (labels can change without touching saved sheets). */
export const SPACE_KEYS = [
  'cinema-1', 'cinema-2', 'cinema-3', 'exhibition-1', 'exhibition-2', 'main-bowl', 'rooftop-terrace', 'vip-lounge', 'banquet-hall',
]
export const ENTRANCE_KEYS = ['A', 'B', 'C', 'D']
export const SECURITY_TEAM_KEYS = ['bouncers', 'mobile-police', 'lastma', 'parking-attendants']
export const PROVIDERS = ['', 'zmirage', 'third-party']
export const CHAIR_SOURCES = ['', 'ours', 'third-party']

const YMD = /^\d{4}-\d{2}-\d{2}$/
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/

const isDate = (s) => {
  if (!YMD.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}
const line = (v, max = LIMITS.text) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const block = (v, max = LIMITS.notes) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
const bad = (error) => ({ error })

/** '' stays '' (not filled in yet); anything else must pass `test`, otherwise `null` = invalid. */
const optional = (v, test) => {
  const s = String(v ?? '').trim()
  if (!s) return ''
  return test(s) ? s : null
}
const dateOf = (v) => optional(v, isDate)
const timeOf = (v) => optional(v, (s) => HM.test(s))
const whole = (v, max = LIMITS.count) => {
  if (v === '' || v === null || v === undefined) return { value: null }
  if (typeof v === 'boolean') return { value: undefined }
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 && n <= max ? { value: n } : { value: undefined }
}
const pick = (arr, allowed) => [...new Set((Array.isArray(arr) ? arr : []).map(String))].filter((k) => allowed.includes(k))
const bool = (v) => v === true

/**
 * @returns {{ value: object } | { error: string }}
 */
export function readSheet(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('The activation sheet is missing')
  const s = input

  const title = line(s.title, 120)
  if (!title) return bad('Give the sheet a name (the event, e.g. "Livespot dinner and after party")')

  const out = {
    reference: line(s.reference, 40),
    title,
    eventType: line(s.eventType, 80),
    eventId: null,
  }
  if (s.eventId !== null && s.eventId !== undefined && s.eventId !== '') {
    if (typeof s.eventId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.eventId)) return bad('The linked event is not valid')
    out.eventId = s.eventId.toLowerCase()
  }

  const dateFields = [
    ['startDate', 'The event start date'], ['endDate', 'The event end date'], ['mainDate', 'The day of the main event'],
    ['setupDate', 'The set-up date'], ['setupEndDate', 'The last set-up date'],
  ]
  for (const [k, label] of dateFields) {
    const v = dateOf(s[k])
    if (v === null) return bad(`${label} is not a real date`)
    out[k] = v
  }
  if (out.startDate && out.endDate && out.endDate < out.startDate) return bad('The event end date is before its start date')
  if (out.mainDate && out.startDate && out.mainDate < out.startDate) return bad('The main event day is before the event starts')
  if (out.mainDate && out.endDate && out.mainDate > out.endDate) return bad('The main event day is after the event ends')

  if (out.setupDate && out.setupEndDate && out.setupEndDate < out.setupDate) return bad('The last set-up day is before the first one')

  const timeFields = [
    ['startTime', 'The event start time'], ['endTime', 'The event end time'], ['powerOn', 'Power on'], ['powerOff', 'Power off'],
    ['staffCall', 'The facility staff call time'], ['setupStart', 'The set-up start time'], ['setupEnd', 'The set-up end time'],
  ]
  for (const [k, label] of timeFields) {
    const v = timeOf(s[k])
    if (v === null) return bad(`${label} must be a time (HH:MM, 24-hour)`)
    out[k] = v
  }
  out.overnightSetup = bool(s.overnightSetup)

  for (const [k, label] of [['guestsMin', 'Expected guests (lowest)'], ['guestsMax', 'Expected guests (highest)'], ['cars', 'Number of cars']]) {
    const r = whole(s[k])
    if (r.value === undefined) return bad(`${label} must be a whole number between 0 and ${LIMITS.count.toLocaleString('en')}`)
    out[k] = r.value
  }
  if (out.guestsMin !== null && out.guestsMax !== null && out.guestsMax < out.guestsMin) return bad('The highest guest number is lower than the lowest')

  const cp = s.carPark && typeof s.carPark === 'object' ? s.carPark : {}
  out.carPark = { needed: bool(cp.needed), multilevel: bool(cp.multilevel), generator: bool(cp.generator) }

  out.spaces = pick(s.spaces, SPACE_KEYS)
  out.otherSpaces = line(s.otherSpaces, 200)
  out.entrances = pick(s.entrances, ENTRANCE_KEYS)

  out.contactName = line(s.contactName, 80)
  out.contactPhone = line(s.contactPhone, 40)

  // power windows: "10th - Exhibition 1 - on 11:00 - off 19:00"
  if (s.power !== undefined && s.power !== null && !Array.isArray(s.power)) return bad('The power windows are not valid')
  const powerIn = Array.isArray(s.power) ? s.power : []
  if (powerIn.length > LIMITS.power) return bad(`Up to ${LIMITS.power} power windows can be added`)
  out.power = []
  for (const [i, p] of powerIn.entries()) {
    if (!p || typeof p !== 'object') return bad(`Power window ${i + 1} is not valid`)
    const date = dateOf(p.date)
    const on = timeOf(p.on)
    const off = timeOf(p.off)
    if (date === null) return bad(`Power window ${i + 1}: the date is not a real date`)
    if (on === null || off === null) return bad(`Power window ${i + 1}: the times must be HH:MM (24-hour)`)
    out.power.push({ date, spaces: pick(p.spaces, SPACE_KEYS), on, off })
  }

  const sec = s.security && typeof s.security === 'object' ? s.security : {}
  const briefingDate = dateOf(sec.briefingDate)
  const call = timeOf(sec.call)
  const briefingTime = timeOf(sec.briefingTime)
  if (briefingDate === null) return bad('The security briefing date is not a real date')
  if (call === null || briefingTime === null) return bad('The security call and briefing times must be HH:MM (24-hour)')
  out.security = {
    call, briefingDate, briefingTime,
    teams: pick(sec.teams, SECURITY_TEAM_KEYS),
    other: line(sec.other, 120),
    layoutRequired: bool(sec.layoutRequired),
    layoutSent: bool(sec.layoutSent),
  }

  const tech = s.technical && typeof s.technical === 'object' ? s.technical : {}
  const provider = String(tech.provider ?? '')
  if (!PROVIDERS.includes(provider)) return bad('The technical services provider is not valid')
  out.technical = { provider, vendor: line(tech.vendor, 120) }

  const tb = s.tables && typeof s.tables === 'object' ? s.tables : {}
  const round = whole(tb.round, 10_000)
  const rect = whole(tb.rect, 10_000)
  const seats = whole(tb.seatsPerRound, 100)
  if (round.value === undefined || rect.value === undefined) return bad('The table numbers must be whole numbers (up to 10,000)')
  if (seats.value === undefined) return bad('Seats per round table must be a whole number (up to 100)')
  out.tables = { round: round.value, rect: rect.value, seatsPerRound: seats.value }

  const ch = s.chairs && typeof s.chairs === 'object' ? s.chairs : {}
  const source = String(ch.source ?? '')
  const chairQty = whole(ch.qty, 100_000)
  if (!CHAIR_SOURCES.includes(source)) return bad('The chair source is not valid')
  if (chairQty.value === undefined) return bad('The number of chairs must be a whole number (up to 100,000)')
  out.chairs = { source, qty: chairQty.value }

  const td = s.tearDown && typeof s.tearDown === 'object' ? s.tearDown : {}
  const tdDate = dateOf(td.date)
  const tdTime = timeOf(td.time)
  if (tdDate === null) return bad('The tear-down date is not a real date')
  if (tdTime === null) return bad('The tear-down time must be HH:MM (24-hour)')
  const tdEnd = timeOf(td.endTime)
  if (tdEnd === null) return bad('The tear-down end time must be HH:MM (24-hour)')
  out.tearDown = { date: tdDate, time: tdTime, endTime: tdEnd, immediate: bool(td.immediate) }

  out.notes = block(s.notes)
  out.authorisedBy = line(s.authorisedBy, 80)
  const aDate = dateOf(s.authorisedDate)
  const aTime = timeOf(s.authorisedTime)
  if (aDate === null) return bad('The authorisation date is not a real date')
  if (aTime === null) return bad('The authorisation time must be HH:MM (24-hour)')
  out.authorisedDate = aDate
  out.authorisedTime = aTime

  return { value: out }
}

/**
 * The stored document for a site is { version, sheets: [ { id, createdAt, updatedAt, createdBy, ...sheet } ] }.
 * `rawSheets` is exactly what is stored (writes edit this list, so an entry this version cannot read is carried along
 * untouched instead of being lost); `sheets` is the cleaned, readable subset that the screen is given.
 * `unreadable` means the stored text is not a sheet document at all: it is then never overwritten.
 */
export function readStore(text) {
  if (text === undefined || text === null || text === '') return { rawSheets: [], sheets: [], unreadable: false }
  let parsed
  try { parsed = JSON.parse(text) } catch { return { rawSheets: [], sheets: [], unreadable: true } }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sheets)) return { rawSheets: [], sheets: [], unreadable: true }
  const sheets = []
  for (const raw of parsed.sheets) {
    const r = readSheet(raw)
    if (r.error || typeof raw?.id !== 'string') continue
    sheets.push({ id: raw.id, createdAt: raw.createdAt || null, updatedAt: raw.updatedAt || null, createdBy: line(raw.createdBy, 80), ...r.value })
  }
  return { rawSheets: parsed.sheets, sheets, unreadable: false }
}

export const serialiseStore = (rawSheets) => JSON.stringify({ version: 1, sheets: rawSheets })
