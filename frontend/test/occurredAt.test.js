import test from 'node:test'
import assert from 'node:assert/strict'
import {
  momentToDate, momentError, occurredFields, suggestedMoment, addDaysStr, dateToMoment, isBackdated, MAX_BACKDATE_DAYS,
} from '../src/utils/occurredAt.js'

const NOW = new Date(2026, 11, 13, 8, 0, 0) // 13 Dec 2026, 08:00 on the machine's own clock

test('a chosen moment is read on the person\'s own clock and refuses dates that are not real', () => {
  const d = momentToDate({ date: '2026-12-12', time: '21:30' })
  assert.equal(d.getFullYear(), 2026); assert.equal(d.getMonth(), 11); assert.equal(d.getDate(), 12)
  assert.equal(d.getHours(), 21); assert.equal(d.getMinutes(), 30)
  for (const m of [null, {}, { date: '2026-02-31', time: '10:00' }, { date: '2026-12-12', time: '' }, { date: '12/12/2026', time: '10:00' }]) {
    assert.equal(momentToDate(m), null)
  }
})

test('nothing chosen is fine ("now"); a half-filled or impossible moment is flagged', () => {
  assert.equal(momentError(null, NOW), '')
  assert.match(momentError({ date: '', time: '20:00' }, NOW), /date/i)
  assert.match(momentError({ date: '2026-12-12', time: '' }, NOW), /time/i)
  assert.match(momentError({ date: '2026-02-31', time: '10:00' }, NOW), /valid/i)
})

test('not in the future, not older than the limit', () => {
  assert.match(momentError({ date: '2026-12-13', time: '09:30' }, NOW), /future/i)
  assert.equal(momentError({ date: '2026-12-12', time: '21:30' }, NOW), '')
  assert.equal(momentError({ date: '2026-12-13', time: '07:59' }, NOW), '')
  assert.match(momentError({ date: addDaysStr(-(MAX_BACKDATE_DAYS + 2), NOW), time: '10:00' }, NOW), /days ago/i)
})

test('the request carries an exact instant, and nothing at all for "now" or a bad moment', () => {
  const f = occurredFields({ date: '2026-12-12', time: '21:30' })
  assert.equal(new Date(f.occurredAt).getTime(), new Date(2026, 11, 12, 21, 30).getTime())
  assert.match(f.occurredAt, /Z$/) // an explicit offset: the server's own zone never matters
  assert.deepEqual(occurredFields(null), {})
  assert.deepEqual(occurredFields({ date: '2026-12-12', time: '' }), {})
})

test('the box opens on yesterday evening, and an existing line round-trips through it', () => {
  assert.deepEqual(suggestedMoment(NOW), { date: '2026-12-12', time: '20:00' })
  const m = dateToMoment(new Date(2026, 11, 12, 21, 30))
  assert.deepEqual(m, { date: '2026-12-12', time: '21:30' })
  assert.equal(dateToMoment('nonsense'), null)
})

test('a line counts as back-dated only when it was entered clearly later than it happened', () => {
  assert.equal(isBackdated({ createdAt: '2026-12-12T21:30:00Z', recordedAt: null }), false)
  assert.equal(isBackdated({ createdAt: '2026-12-12T21:30:00Z', recordedAt: '2026-12-12T21:30:20Z' }), false)
  assert.equal(isBackdated({ createdAt: '2026-12-12T21:30:00Z', recordedAt: '2026-12-13T08:00:00Z' }), true)
})
