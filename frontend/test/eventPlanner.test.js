// Run with: node --test test/   (Node's built-in runner)
import test from 'node:test'
import assert from 'node:assert/strict'
import { consumableHint, accuracyLine } from '../src/utils/eventPlanner.js'

test('hint: regular per-guest line', () => {
  assert.equal(consumableHint({ model: 'per-guest', low: 9, high: 13.5, usedIn: 2, outOf: 2 }), 'typically 9–14 · used at 2 of 2 past events')
})

test('hint: flat, occasional and outlier notes', () => {
  const h = consumableHint({ model: 'flat', low: 5, high: 6, usedIn: 1, outOf: 4, occasional: true, outliers: 2 })
  assert.match(h, /usually 5–6 whatever the attendance/)
  assert.match(h, /occasional/)
  assert.match(h, /2 unusual past events down-weighted/)
})

test('accuracy line: shown only with a figure', () => {
  assert.equal(accuracyLine('Manpower', null), '')
  assert.equal(accuracyLine('Manpower', { n: 0 }), '')
  assert.match(accuracyLine('Manpower', { n: 15, withinPct: 82, medianErrorPct: 8 }), /82% .* within 20% .* miss 8%, from 15 comparisons/)
})

import { stockCheck, shortageText, eventsMissingNumbers } from '../src/utils/eventPlanner.js'

const inv = [
  { id: 'a', name: 'Tissue', sku: 'T1', quantity: '100' },
  { id: 'b', name: 'Bags', sku: 'B1', quantity: 5 },
  { id: 'c', name: 'Soap', sku: '', quantity: 0 },
]

test('stock check: enough stock is ok, a shortage says by how much', () => {
  const r = stockCheck([[{ itemId: 'a', qty: '60' }, { itemId: 'b', qty: '8' }]], inv)
  assert.equal(r.shortCount, 1)
  assert.deepEqual(r.byItem.get('a'), { itemId: 'a', name: 'Tissue', sku: 'T1', needed: 60, available: 100, short: 0, status: 'ok' })
  assert.equal(r.byItem.get('b').short, 3)
  assert.equal(r.rows[0].itemId, 'b', 'short items come first')
})

test('stock check: the same item in several periods is added up before comparing', () => {
  const r = stockCheck([[{ itemId: 'a', qty: '60' }], [{ itemId: 'a', qty: '50' }]], inv)
  assert.equal(r.byItem.get('a').needed, 110)
  assert.equal(r.byItem.get('a').short, 10)
})

test('stock check: hand-typed lines, empty quantities and unknown items are handled, decimals stay exact', () => {
  const r = stockCheck([[{ qty: '5' }, { itemId: 'a', qty: '' }, { itemId: 'a', qty: '0' }, { itemId: 'zzz', qty: '2' }, { itemId: 'c', qty: '0.1' }, { itemId: 'c', qty: '0.2' }]], inv)
  assert.equal(r.rows.length, 2)
  assert.equal(r.byItem.get('zzz').status, 'unknown')
  assert.equal(r.shortCount, 1)
  assert.equal(r.byItem.get('c').needed, 0.3)
  assert.equal(r.byItem.get('c').short, 0.3)
  assert.deepEqual(stockCheck(null, null), { rows: [], byItem: new Map(), shortCount: 0 })
})

test('shortage text lists only what is short, with the event name and units', () => {
  const r = stockCheck([[{ itemId: 'a', qty: '120' }, { itemId: 'b', qty: '4' }, { itemId: 'c', qty: '2' }]], inv)
  const t = shortageText(r.rows, { eventName: 'Expo', unitOf: (id) => (id === 'a' ? 'pcs' : '') })
  assert.equal(t, 'Stock to order for Expo\n- Soap: need 2, have 0, short 2\n- Tissue (T1): need 120 pcs, have 100 pcs, short 20 pcs')
  assert.equal(shortageText(stockCheck([[{ itemId: 'a', qty: '1' }]], inv).rows), '')
})

test('events missing numbers: only past events without a recorded attendance', () => {
  const evs = [
    { id: '1', status: 'completed' },
    { id: '2', status: 'active' },
    { id: '3', status: 'upcoming' },
    { id: '4', status: 'completed' },
  ]
  const missing = eventsMissingNumbers(evs, { 1: { attendance: 500 }, 4: { attendance: 0 } })
  assert.deepEqual(missing.map((e) => e.id), ['2', '4'])
})
