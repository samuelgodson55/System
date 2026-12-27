/** Requested vs issued: the pure rules (no database). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requestStatus, readRequestBody, compareRequests, storedList } from '../src/services/stockRequests.js'

const A = '11111111-1111-1111-1111-111111111111'
const B = '22222222-2222-2222-2222-222222222222'
const U = '33333333-3333-3333-3333-333333333333'

test('status moves from pending to ok, close, full and over', () => {
  assert.deepEqual([0, 7, 7.9, 8, 9.99, 10, 10.5].map((n) => requestStatus(10, n, 80)), ['pending', 'ok', 'ok', 'close', 'close', 'full', 'over'])
})

test('rounding dust from pieces of a pack is not a shortfall or an excess', () => {
  assert.equal(requestStatus(1, 48 * 0.0208333333), 'full')
  assert.equal(requestStatus(1, 1.0000000016), 'full')
})

test('a list is validated: duplicates, bad quantities and bad warning levels are refused', () => {
  assert.ok(readRequestBody({ lines: [{ itemId: A, unitQuantity: 2 }] }).value)
  assert.match(readRequestBody({ lines: [{ itemId: A, unitQuantity: 2 }, { itemId: A, unitQuantity: 1 }] }).error, /already on the list/)
  for (const q of [0, -1, 0.00001, 'x', 1e12]) assert.match(readRequestBody({ lines: [{ itemId: A, unitQuantity: q }] }).error, /greater than 0/)
  assert.match(readRequestBody({ lines: [], warnAt: 0 }).error, /warning level/)
  assert.match(readRequestBody({ lines: 'no' }).error, /missing/)
})

test('compares in the requested unit, nets returns and reports unrequested items', () => {
  const list = storedList({ lines: [{ itemId: A, unitId: U, unitQuantity: 2 }] })
  const { rows, extras, summary } = compareRequests(
    list,
    new Map([[A, { name: 'Tissue' }], [B, { name: 'Bleach' }]]),
    new Map([[`${A}:${U}`, 12]]),
    new Map([[A, { issued: 30, returned: 6, pieces: 0 }], [B, { issued: 3, returned: 0, pieces: 0 }]])
  )
  assert.equal(rows[0].requested, 24)
  assert.equal(rows[0].net, 24)
  assert.equal(rows[0].status, 'full')
  assert.deepEqual(extras.map((e) => e.name), ['Bleach'])
  assert.equal(summary.unrequested, 1)
})

test('an amount that can no longer be converted is flagged, never shown as fine', () => {
  const list = storedList({ lines: [{ itemId: A, unitId: U, unitQuantity: 2 }, { itemId: B, unitQuantity: 1, itemName: 'Old thing' }] })
  const { rows } = compareRequests(list, new Map([[A, { name: 'Tissue' }]]), new Map(), new Map())
  assert.deepEqual(rows.map((r) => [r.name, r.status, r.problem]), [['Tissue', 'unknown', 'unit'], ['Old thing', 'unknown', 'item']])
})

test('with no list nothing is reported', () => {
  const out = compareRequests(storedList(null), new Map(), new Map(), new Map([[A, { issued: 5, returned: 0, pieces: 0 }]]))
  assert.deepEqual([out.rows.length, out.extras.length], [0, 0])
})
