import test from 'node:test'
import { clockHours } from '../src/utils/eventPlanner.js'
import assert from 'node:assert/strict'
import { changesBetween, draftFromRecord, draftProblem, hasStoredValues, payloadFromDraft, rebaseDraft, sameRecord, wholeNumber } from '../src/utils/recordNumbers.js'
import { readCrew, readEventTimes, readPhases } from '../../backend/src/services/forecast.js'

const record = {
  attendance: 3500,
  crew: { security: 20, cleaners: 80, hvac: 0 },
  phases: {
    event: { startTime: '16:00', endTime: '02:00', days: 2, shifts: 4 },
    setup: { startDate: '2026-12-19', startTime: '07:00', endDate: '2026-12-19', endTime: '19:00', crew: { fm: 3 }, shifts: 2 },
    teardown: { crew: { cleaners: 10 } },
  },
}

/** What the server would store for a payload (its own validators). */
const stored = (p) => {
  const phases = { ...(readPhases(p.phases).value || {}) }
  const event = readEventTimes(p.eventTimes).value
  if (event) phases.event = event
  return { attendance: p.attendance === '' || p.attendance === null ? null : Number(p.attendance), crew: readCrew(p.crew).value || {}, phases }
}

test('opening and saving a record unchanged stores exactly the same thing', () => {
  assert.deepEqual(stored(payloadFromDraft(draftFromRecord(record))), record)
  assert.deepEqual(changesBetween(draftFromRecord(record), draftFromRecord(record)), [])
})

test('emptied boxes and unticked periods are reported as removals', () => {
  const saved = draftFromRecord(record)
  const draft = structuredClone(saved)
  draft.attendance = ''
  draft.crew.security = '25'
  draft.setup.on = false
  const changes = changesBetween(saved, draft)
  assert.deepEqual(changes.filter((c) => !c.removed).map((c) => c.id), ['crew.security'])
  assert.ok(changes.filter((c) => c.removed).map((c) => c.id).includes('attendance'))
  assert.ok(changes.some((c) => c.id === 'setup.crew.fm' && c.removed))
  assert.ok(!changes.some((c) => c.id.startsWith('teardown')))
})

test('zero is a value, and a ticked but empty period is not a change', () => {
  const saved = draftFromRecord(undefined)
  const draft = structuredClone(saved)
  draft.setup.on = true
  draft.event.days = '1'
  assert.deepEqual(changesBetween(saved, draft), [])
  assert.equal(hasStoredValues(draft), false)
  draft.crew.fm = '0'
  assert.equal(hasStoredValues(draft), true)
})

test("another person's save is kept unless this person changed the same box", () => {
  const old = draftFromRecord(record)
  const mine = structuredClone(old)
  mine.crew.cleaners = '90'
  const theirs = draftFromRecord({ ...record, attendance: 4000, crew: { ...record.crew, cleaners: 70 } })
  const merged = rebaseDraft(old, theirs, mine)
  assert.equal(merged.attendance, '4000')
  assert.equal(merged.crew.cleaners, '90')
  assert.equal(sameRecord(record, record), true)
  assert.equal(sameRecord(record, undefined), false)
})

test('number boxes and save checks', () => {
  assert.equal(wholeNumber('3,500', ''), '3500')
  for (const bad of ['-5', '1.5', 'abc']) assert.equal(wholeNumber(bad, '7'), '7')
  const d = draftFromRecord(record)
  assert.equal(draftProblem(d), '')
  d.event.endTime = ''
  assert.match(draftProblem(d), /both the start and end/)
  d.event.endTime = '02:00'
  d.event.days = '0'
  assert.match(draftProblem(d), /from 1 to 31/)
})

test('7 to 7 is 24 hours, accepted on screen and by the server', () => {
  assert.equal(clockHours('07:00', '07:00'), 24)
  assert.equal(clockHours('19:00', '19:00'), 24)
  const d = draftFromRecord(record)
  d.event.startTime = d.event.endTime = '07:00'
  assert.equal(draftProblem(d), '')
  assert.equal(readEventTimes(payloadFromDraft(d).eventTimes).error, undefined)
})
