import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requestStatus, projectIssue, batchTotals, sortByUrgency, inRequestUnit } from '../src/utils/stockRequests.js'
import { requestStatus as serverStatus } from '../../backend/src/services/stockRequests.js'

test('the screen and the server agree on every status', () => {
  for (const requested of [1, 3, 9, 24, 0.5]) {
    for (let n = 0; n <= requested * 1.5; n += requested / 48) {
      for (const warnAt of [50, 80, 100]) assert.equal(requestStatus(requested, n, warnAt), serverStatus(requested, n, warnAt))
    }
  }
})

test('projecting an issue warns before it is made', () => {
  const row = { requested: 24, net: 18 }
  assert.equal(projectIssue(row, 0, 80).status, 'ok')
  assert.equal(projectIssue(row, 2, 80).status, 'close')
  assert.equal(projectIssue(row, 6, 80).status, 'full')
  assert.deepEqual(projectIssue(row, 10, 80), { status: 'over', after: 28, over: 4 })
})

test('batch lines for the same item are added together', () => {
  assert.deepEqual([...batchTotals([{ itemId: 'a', base: 2 }, { itemId: 'a', base: 3 }, { itemId: 'b', base: NaN }])], [['a', 5], ['b', 0]])
})

test('most urgent lines come first and amounts read in the requested unit', () => {
  assert.deepEqual(sortByUrgency([{ name: 'a', status: 'ok' }, { name: 'b', status: 'over' }, { name: 'c', status: 'close' }]).map((r) => r.name), ['b', 'c', 'a'])
  assert.equal(inRequestUnit(24, { unitId: 'c', factor: 12 }, { itemType: 'consumable' }, [{ id: 'c', abbreviation: 'ctn' }]), '2 ctn')
})
