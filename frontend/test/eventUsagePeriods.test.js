import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitUsageByPeriod } from '../src/utils/eventUsagePeriods.js'

const issue = (q, eventPhase = null, extra = {}) => ({ type: 'issue', quantity: q, eventPhase, ...extra })
const ret = (q, eventPhase = null) => ({ type: 'return', quantity: q, eventPhase })

test('stock issued per period is reported per period', () => {
  assert.deepEqual(splitUsageByPeriod([issue(2, 'setup'), issue(10, 'event'), issue(3, 'teardown'), issue(1, 'event')]), { setup: 2, event: 11, teardown: 3, none: 0 })
})

test('a return comes off the period it gave back', () => {
  assert.deepEqual(splitUsageByPeriod([issue(10, 'event'), issue(4, 'teardown'), ret(3, 'event')]), { setup: 0, event: 7, teardown: 4, none: 0 })
})

test('lines without a period are "not stated", never guessed', () => {
  assert.deepEqual(splitUsageByPeriod([issue(5), issue(2, 'event'), ret(1)]), { setup: 0, event: 2, teardown: 0, none: 4 })
})

test('an untagged return of tagged stock is shared out, nothing goes negative, periods add up to the net', () => {
  const r = splitUsageByPeriod([issue(6, 'event'), issue(2, 'teardown'), ret(4)])
  assert.deepEqual(r, { setup: 0, event: 3, teardown: 1, none: 0 })
  assert.equal(r.event + r.teardown, 8 - 4)
})

test('a tagged return larger than its period issued spills proportionally', () => {
  const r = splitUsageByPeriod([issue(2, 'setup'), issue(6, 'event'), ret(4, 'setup')])
  assert.equal(r.setup, 0)
  assert.equal(r.event, 4) // 8 issued - 4 returned in total
})

test('decimals stay tidy and kit piece lines of a whole-kit issue are not counted twice', () => {
  assert.deepEqual(splitUsageByPeriod([issue(1.1, 'event'), issue(2.2, 'event'), issue(5, 'event', { parentTxnId: 'x' })]), { setup: 0, event: 3.3, teardown: 0, none: 0 })
  assert.deepEqual(splitUsageByPeriod([]), { setup: 0, event: 0, teardown: 0, none: 0 })
})
