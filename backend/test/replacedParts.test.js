import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allocatePending } from '../src/services/replacedParts.js'

// receipts are passed NEWEST FIRST
const r = (id, qty, department) => ({ id, qty, department })

test('pending stock is made of the newest receipts (the oldest parts were disposed of first)', () => {
  const { batches, unrecorded } = allocatePending([r('c', 2, 'Gen'), r('b', 2, 'IT'), r('a', 4, 'Gen')], 5)
  assert.deepEqual(batches.map((b) => [b.id, b.remaining]), [['c', 2], ['b', 2], ['a', 1]])
  assert.equal(unrecorded, 0)
})

test('stock that no receipt explains is reported as unrecorded, not invented', () => {
  const { batches, unrecorded } = allocatePending([r('a', 2, 'Gen')], 5)
  assert.deepEqual(batches.map((b) => [b.id, b.remaining]), [['a', 2]])
  assert.equal(unrecorded, 3)
})

test('nothing on the shelf means nothing pending', () => {
  assert.deepEqual(allocatePending([r('a', 2, 'Gen')], 0), { batches: [], unrecorded: 0 })
})

test('fractional quantities do not leave rounding dust', () => {
  const { batches, unrecorded } = allocatePending([r('b', 1 / 48, 'Gen'), r('a', 1, 'Gen')], 1 / 48 + 1 / 3)
  assert.equal(batches.length, 2)
  assert.equal(unrecorded, 0)
})

test('a receipt bigger than what is left is only partly pending', () => {
  const { batches } = allocatePending([r('a', 10, 'Gen')], 3)
  assert.equal(batches[0].remaining, 3)
  assert.equal(batches[0].qty, 10)
})

import { splitByCondition } from '../src/services/replacedParts.js'

test('an assessment covers what is left, in order; the rest awaits assessment', () => {
  assert.deepEqual(splitByCondition(8, { reuse: 5, dispose: 3 }, {}), { reuse: 5, repair: 0, exchange: 0, dispose: 3, unassessed: 0 })
  assert.deepEqual(splitByCondition(6, { reuse: 5, dispose: 3 }, { reuse: 4 }), { reuse: 1, repair: 0, exchange: 0, dispose: 3, unassessed: 2 })
})

test('parts that left under an assessment are not counted again, and a smaller stock shrinks the assessment', () => {
  assert.equal(splitByCondition(2, { reuse: 5 }, {}).reuse, 2)
  assert.equal(splitByCondition(3, {}, {}).unassessed, 3)
})

import { receivedStamp } from '../src/services/replacedParts.js'

test('date received: blank leaves the date alone, a past day becomes noon UTC', () => {
  const now = new Date('2026-12-14T21:00:00Z')
  assert.equal(receivedStamp('', now), null)
  assert.equal(receivedStamp('2026-12-10', now), '2026-12-10T12:00:00.000Z')
})

test('date received: the person\'s own "today" is accepted even when UTC is still on the previous day', () => {
  const now = new Date('2026-12-14T23:30:00Z') // 00:30 on the 15th at UTC+1
  assert.equal(receivedStamp('2026-12-15', now), now.toISOString()) // capped at now, never in the future
})

test('date received: a stamp is never later than now; a day too far ahead or a bad date is refused', () => {
  const now = new Date('2026-12-14T08:00:00Z')
  assert.equal(receivedStamp('2026-12-14', now), now.toISOString())
  assert.throws(() => receivedStamp('2026-12-16', now), /future/)
  assert.throws(() => receivedStamp('2026-02-31', now), /YYYY-MM-DD/)
})

import { kitAssessmentFor, kitConditions } from '../src/services/replacedParts.js'

test('a kit receipt is assessed in whole sets / pieces and never beyond what came back', () => {
  assert.deepEqual(kitAssessmentFor(3, { split: { reuse: 2, dispose: 1 } }), { stored: { reuse: 2, dispose: 1 } })
  assert.deepEqual(kitAssessmentFor(3, { split: { reuse: 1 } }), { stored: { reuse: 1 } }) // the rest awaits assessment
  assert.match(kitAssessmentFor(3, { split: { reuse: 2, repair: 2 } }).error, /Only 3/)
  assert.match(kitAssessmentFor(3, { split: { reuse: 1.5 } }).error, /whole numbers/)
  assert.match(kitAssessmentFor(3, { split: { reuse: -1 } }).error, /whole numbers/)
})

test('one decision for a whole kit receipt, and "awaiting assessment" clears it', () => {
  assert.deepEqual(kitAssessmentFor(4, { condition: 'repair' }), { stored: { repair: 4 } })
  assert.deepEqual(kitAssessmentFor(4, { condition: 'unassessed' }), { stored: {} })
  assert.match(kitAssessmentFor(4, { condition: 'scrap' }).error, /condition/i)
  assert.match(kitAssessmentFor(4, {}).error, /condition/i)
})

test('what a kit receipt shows follows its stored assessment, and a later smaller quantity shrinks it', () => {
  assert.deepEqual(kitConditions(5, { reuse: 2, dispose: 1 }), { reuse: 2, repair: 0, exchange: 0, dispose: 1, unassessed: 2 })
  assert.deepEqual(kitConditions(2, { reuse: 2, dispose: 1 }), { reuse: 2, repair: 0, exchange: 0, dispose: 0, unassessed: 0 })
  assert.equal(kitConditions(3, null).unassessed, 3) // receipts made before assessment existed
})
