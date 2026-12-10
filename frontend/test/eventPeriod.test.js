import { test } from 'node:test'
import assert from 'node:assert/strict'
import { suggestPeriod, localNow } from '../src/utils/eventPeriod.js'

const ev = (extra = {}) => ({ startDate: '2026-12-06', endDate: '2026-12-06', ...extra })

test('dates only: before / on / after', () => {
  assert.equal(suggestPeriod(ev(), '2026-12-05T10:00'), 'setup')
  assert.equal(suggestPeriod(ev(), '2026-12-06T10:00'), 'event')
  assert.equal(suggestPeriod(ev(), '2026-12-07T10:00'), 'teardown')
})

test('multi-day event stays event day on every day of it', () => {
  const e = ev({ endDate: '2026-12-08' })
  for (const d of ['06', '07', '08']) assert.equal(suggestPeriod(e, `2026-12-${d}T12:00`), 'event')
})

test('no / bad dates give no suggestion', () => {
  assert.equal(suggestPeriod({}, '2026-12-06T10:00'), null)
  assert.equal(suggestPeriod(undefined, '2026-12-06T10:00'), null)
  assert.equal(suggestPeriod({ startDate: 'soon' }, '2026-12-06T10:00'), null)
})

test('an end date before the start is ignored (treated as a one-day event)', () => {
  assert.equal(suggestPeriod({ startDate: '2026-12-06', endDate: '2026-12-01' }, '2026-12-06T10:00'), 'event')
})

test('event-day times: morning before doors = set-up, after close = tear-down', () => {
  const e = ev({ times: { event: { startTime: '18:00', endTime: '22:00' } } })
  assert.equal(suggestPeriod(e, '2026-12-06T09:00'), 'setup')
  assert.equal(suggestPeriod(e, '2026-12-06T19:00'), 'event')
  assert.equal(suggestPeriod(e, '2026-12-06T23:00'), 'teardown')
})

test('event finishing after midnight is still the event until it closes', () => {
  const e = ev({ times: { event: { startTime: '20:00', endTime: '02:00' } } })
  assert.equal(suggestPeriod(e, '2026-12-06T21:00'), 'event')
  assert.equal(suggestPeriod(e, '2026-12-07T01:00'), 'event') // next calendar day, but inside the event
  assert.equal(suggestPeriod(e, '2026-12-07T03:00'), 'teardown')
})

test('recorded set-up / tear-down windows win, matching the planner rule', () => {
  const e = ev({
    times: {
      setup: { startDate: '2026-12-05', startTime: '08:00', endDate: '2026-12-05', endTime: '17:00' },
      teardown: { startDate: '2026-12-06', startTime: '22:00', endDate: '2026-12-07', endTime: '04:00' },
      event: { startTime: '18:00', endTime: '22:00' },
    },
  })
  assert.equal(suggestPeriod(e, '2026-12-05T12:00'), 'setup')
  assert.equal(suggestPeriod(e, '2026-12-06T07:00'), 'event') // set-up already ended, doors not yet open: not guessed as set-up
  assert.equal(suggestPeriod(e, '2026-12-06T20:00'), 'event')
  assert.equal(suggestPeriod(e, '2026-12-06T22:30'), 'teardown')
  assert.equal(suggestPeriod(e, '2026-12-07T02:00'), 'teardown')
})

test('set-up that runs over the event morning is honoured', () => {
  const e = ev({ times: { setup: { startDate: '2026-12-06', startTime: '06:00', endDate: '2026-12-06', endTime: '12:00' } } })
  assert.equal(suggestPeriod(e, '2026-12-06T09:00'), 'setup')
  assert.equal(suggestPeriod(e, '2026-12-06T13:00'), 'event')
})

test('malformed recorded times are ignored safely', () => {
  const e = ev({ times: { setup: { startDate: '2026-12-05', startTime: 'x', endDate: '2026-12-05', endTime: '' }, event: { startTime: '9', endTime: '' } } })
  assert.equal(suggestPeriod(e, '2026-12-06T10:00'), 'event')
})

test('localNow has the expected shape', () => {
  assert.match(localNow(new Date(2026, 11, 6, 9, 5)), /^2026-12-06T09:05$/)
})
