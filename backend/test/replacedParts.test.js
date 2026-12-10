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
