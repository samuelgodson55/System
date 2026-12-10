import test from 'node:test'
import assert from 'node:assert/strict'
import { lineVariance, reasonProblem, readCountedQty, defaultName, summarise, REASONS } from '../src/services/stockCounts.js'

test('variance is counted minus system and null until counted', () => {
  assert.equal(lineVariance({ counted_qty: null, system_qty: 5 }), null)
  assert.equal(lineVariance({ counted_qty: '8', system_qty: '10' }), -2)
  assert.equal(lineVariance({ counted_qty: '10.0000000001', system_qty: '10' }), 0)
  assert.equal(lineVariance({ counted_qty: '2.5', system_qty: '2' }), 0.5)
})

test('a difference needs a reason that agrees with its direction', () => {
  assert.equal(reasonProblem(0, null, null), '')
  assert.equal(reasonProblem(null, null, null), '')
  assert.match(reasonProblem(-3, null, null), /choose a reason/)
  assert.match(reasonProblem(-3, 'found', null), /cannot explain a shortage/)
  assert.match(reasonProblem(3, 'lost', null), /cannot explain a surplus/)
  assert.match(reasonProblem(3, 'nonsense', null), /unknown/)
  assert.match(reasonProblem(-1, 'other', '  '), /note/)
  assert.equal(reasonProblem(-1, 'other', 'broke in transit'), '')
  assert.equal(reasonProblem(-1, 'lost', null), '')
  assert.equal(reasonProblem(4, 'unit_error', null), '')
})

test('counted quantity must be a non-negative number', () => {
  assert.equal(readCountedQty('12'), 12)
  assert.equal(readCountedQty(0), 0)
  assert.equal(readCountedQty(' 2.5 '), 2.5)
  for (const v of ['', null, 'abc', -1, NaN, 1e12, true, [], {}, '0x10', '1e3', '-2', '.', ' ']) assert.throws(() => readCountedQty(v))
})

test('default name uses the month of the count date', () => {
  assert.equal(defaultName('2026-11-30'), 'Stock count – November 2026')
})

test('summary groups differences by reason', () => {
  const s = summarise([
    { variance: 0 }, { variance: null },
    { variance: -2, reason: 'lost' }, { variance: -1, reason: 'lost' }, { variance: 4, reason: 'found' },
  ])
  assert.equal(s.matched, 1)
  assert.equal(s.shortageLines, 2)
  assert.equal(s.surplusLines, 1)
  assert.deepEqual(s.byReason.find((r) => r.reason === 'lost'), { reason: 'lost', lines: 2, net: -3 })
  assert.ok(Object.keys(REASONS).includes('other'))
})
