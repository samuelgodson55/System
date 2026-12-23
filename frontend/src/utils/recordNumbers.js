/**
 * "Record event numbers": the pure rules behind the screen (no React, so they are easy to test).
 *
 * A record from the API is { attendance, crew, phases: { event?, setup?, teardown? } }.
 * A draft is the same thing as text boxes. Comparing two drafts says exactly what a save would change or remove.
 */
import { CREW_FIELDS, PHASES, phaseProblem } from './eventPlanner.js'

const TIMING = ['startDate', 'startTime', 'endDate', 'endTime']
export const LIMITS = { attendance: 1_000_000, crew: 10_000, days: 31, shifts: 93 }

const text = (v) => (v === undefined || v === null ? '' : String(v))
/** Days / shifts of 1 are the default and are not stored, so "1" and empty mean the same. */
const overOne = (v) => (text(v) === '1' ? '' : text(v))
const crewDraft = (crew) => Object.fromEntries(CREW_FIELDS.map((f) => [f.key, text(crew?.[f.key])]))

/** Keeps a box to digits. Anything else typed or pasted ("-5", "1.5", "abc") leaves the box as it was. */
export function wholeNumber(next, previous) {
  const v = String(next).replace(/[,\s]/g, '')
  return /^\d*$/.test(v) ? v : previous
}

export function draftFromRecord(rec) {
  const ev = rec?.phases?.event
  const draft = {
    attendance: text(rec?.attendance),
    crew: crewDraft(rec?.crew),
    event: { startTime: text(ev?.startTime), endTime: text(ev?.endTime), days: text(ev?.days), shifts: text(ev?.shifts) },
  }
  for (const { key } of PHASES) {
    const p = rec?.phases?.[key]
    draft[key] = {
      on: !!p,
      ...Object.fromEntries(TIMING.map((k) => [k, text(p?.[k])])),
      shifts: p?.shifts > 1 ? String(p.shifts) : '',
      crew: crewDraft(p?.crew),
    }
  }
  return draft
}

/** The draft as the body of PUT /planner/events/:id/actuals. */
export function payloadFromDraft(draft) {
  const phases = {}
  for (const { key } of PHASES) {
    const { on, crew, ...rest } = draft[key]
    if (on) phases[key] = { ...rest, crew }
  }
  return {
    attendance: draft.attendance,
    crew: draft.crew,
    phases: Object.keys(phases).length ? phases : null,
    eventTimes: Object.values(draft.event).some(Boolean) ? draft.event : null,
  }
}

export const EMPTY_PAYLOAD = Object.freeze({ attendance: null, crew: null, phases: null, eventTimes: null })

/** Every stored value of a draft as a flat list, in screen order. An empty value is one that will not be stored. */
function fields(draft) {
  const out = [{ id: 'attendance', label: 'Guests per day', value: draft.attendance }]
  const crew = (values, id, prefix) => {
    for (const f of CREW_FIELDS) out.push({ id: `${id}.${f.key}`, label: `${prefix}${f.label}`, value: values[f.key] })
  }
  crew(draft.crew, 'crew', '')
  out.push(
    { id: 'event.startTime', label: 'Event day start', value: draft.event.startTime },
    { id: 'event.endTime', label: 'Event day end', value: draft.event.endTime },
    { id: 'event.days', label: 'Days the event ran', value: overOne(draft.event.days) },
    { id: 'event.shifts', label: 'Shifts added up', value: overOne(draft.event.shifts) },
  )
  const names = { startDate: 'start date', startTime: 'start time', endDate: 'end date', endTime: 'end time' }
  for (const { key, short } of PHASES) {
    const p = draft[key]
    const stored = p.on
    for (const k of TIMING) out.push({ id: `${key}.${k}`, label: `${short} ${names[k]}`, value: stored ? p[k] : '' })
    const hasContent = TIMING.some((k) => p[k]) || Object.values(p.crew).some(Boolean)
    out.push({ id: `${key}.shifts`, label: `${short} shifts added up`, value: stored && hasContent ? overOne(p.shifts) : '' })
    crew(stored ? p.crew : crewDraft(null), `${key}.crew`, `${short}: `)
  }
  return out
}

/** What saving `draft` over `saved` would do: [{ id, label, from, to, removed }]. */
export function changesBetween(saved, draft) {
  const before = fields(saved)
  return fields(draft)
    .map((f, i) => ({ id: f.id, label: f.label, from: before[i].value, to: f.value }))
    .filter((c) => c.from !== c.to)
    .map((c) => ({ ...c, removed: c.to === '' }))
}

export const hasStoredValues = (draft) => fields(draft).some((f) => f.value !== '')

/** How many stored values a draft holds (used to say what "Delete record" will remove). */
export const storedCount = (draft) => fields(draft).filter((f) => f.value !== '').length

export const sameRecord = (a, b) => changesBetween(draftFromRecord(a), draftFromRecord(b)).length === 0

/**
 * Someone else saved the record while it was open here. Boxes this person did not touch take the newer value;
 * boxes they did change keep what they typed.
 */
export function rebaseDraft(oldSaved, newSaved, draft) {
  const merge = (was, now, mine) => {
    if (mine !== null && typeof mine === 'object') {
      return Object.fromEntries(Object.keys(mine).map((k) => [k, merge(was[k], now[k], mine[k])]))
    }
    return mine === was ? now : mine
  }
  return merge(oldSaved, newSaved, draft)
}

/** The first thing that stops a save, as a sentence, or ''. */
export function draftProblem(draft) {
  const over = (v, max) => v !== '' && Number(v) > max
  const outside = (v, max) => v !== '' && (Number(v) < 1 || Number(v) > max)
  if (over(draft.attendance, LIMITS.attendance)) return 'Guests per day must be 1,000,000 or less.'
  if ([draft.crew, ...PHASES.map(({ key }) => (draft[key].on ? draft[key].crew : {}))].some((c) => Object.values(c).some((v) => over(v, LIMITS.crew)))) {
    return 'Each crew number must be 10,000 or less.'
  }
  const { startTime, endTime, days, shifts } = draft.event
  if (!!startTime !== !!endTime) return 'Event day: enter both the start and end time, or leave them both empty.'
  if (outside(days, LIMITS.days)) return `Days the event ran must be from 1 to ${LIMITS.days}.`
  if (outside(shifts, LIMITS.shifts)) return `Event day: shifts must be from 1 to ${LIMITS.shifts}.`
  for (const { key, short } of PHASES) {
    const p = draft[key]
    if (!p.on) continue
    const problem = phaseProblem(p)
    if (problem) return `${short}: ${problem}`
    if (outside(p.shifts, LIMITS.shifts)) return `${short}: shifts must be from 1 to ${LIMITS.shifts}.`
  }
  return ''
}
