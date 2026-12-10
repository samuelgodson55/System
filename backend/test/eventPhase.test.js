import test from 'node:test'
import assert from 'node:assert/strict'
import { readEventPhase, EVENT_PHASES } from '../src/services/eventPhase.js'
import { splitUsageByPhase } from '../src/services/forecast.js'

test('period: blank means "not stated" (null)', () => {
  for (const v of [undefined, null, '']) assert.deepEqual(readEventPhase(v), { value: null })
})

test('period: the three known values pass through', () => {
  for (const v of EVENT_PHASES) assert.deepEqual(readEventPhase(v), { value: v })
})

test('period: anything else is refused, not silently changed', () => {
  for (const v of ['Setup', 'teardown ', 'night', 0, 1, true, {}, [], ['setup']]) {
    assert.ok(readEventPhase(v).error, `should refuse ${JSON.stringify(v)}`)
  }
})

test('tagged issues split exactly like before: totals stay issued - returned', () => {
  // 10 set-up + 20 event + 10 tear-down issued (as the planner's SQL buckets them), 8 returned
  const out = splitUsageByPhase([
    { eventId: 'e', itemId: 'i', sku: 's', name: 'Cups', baseUnitId: null, issuedSetup: 10, issuedEvent: 20, issuedTeardown: 10, returned: 8 },
  ])
  const net = (k) => out[k].reduce((s, r) => s + r.net, 0)
  assert.equal(Math.round(net('setup') * 1e6) / 1e6, 8)
  assert.equal(Math.round(net('event') * 1e6) / 1e6, 16)
  assert.equal(Math.round(net('teardown') * 1e6) / 1e6, 8)
})

test('a return that names its period comes off that period only', () => {
  const out = splitUsageByPhase([
    { eventId: 'e', itemId: 'i', sku: 's', name: 'Cups', baseUnitId: null,
      issuedSetup: 10, issuedEvent: 20, issuedTeardown: 10, returned: 0, returnedSetup: 8, returnedEvent: 0, returnedTeardown: 0 },
  ])
  const net = (k) => out[k].reduce((s, r) => s + r.net, 0)
  assert.equal(net('setup'), 2)
  assert.equal(net('event'), 20)
  assert.equal(net('teardown'), 10)
})

test('tagged and untagged returns together still total issued - returned', () => {
  const out = splitUsageByPhase([
    { eventId: 'e', itemId: 'i', sku: 's', name: 'Cups', baseUnitId: null,
      issuedSetup: 10, issuedEvent: 20, issuedTeardown: 10, returned: 8, returnedSetup: 4, returnedEvent: 0, returnedTeardown: 0 },
  ])
  const sum = Object.values(out).flat().reduce((s, r) => s + r.net, 0)
  assert.ok(Math.abs(sum - (40 - 12)) < 1e-9)
})

test('a tagged return larger than its period issued never loses or invents stock', () => {
  const out = splitUsageByPhase([
    { eventId: 'e', itemId: 'i', sku: 's', name: 'Cups', baseUnitId: null,
      issuedSetup: 5, issuedEvent: 20, issuedTeardown: 0, returned: 0, returnedSetup: 9, returnedEvent: 0, returnedTeardown: 0 },
  ])
  const sum = Object.values(out).flat().reduce((s, r) => s + r.net, 0)
  assert.ok(Math.abs(sum - (25 - 9)) < 1e-9)
  assert.equal(out.setup.length, 0)
})

test('returns with no period fields behave exactly as before', () => {
  const out = splitUsageByPhase([
    { eventId: 'e', itemId: 'i', sku: 's', name: 'Cups', baseUnitId: null, issuedSetup: 10, issuedEvent: 20, issuedTeardown: 10, returned: 8 },
  ])
  const net = (k) => Math.round(out[k].reduce((s, r) => s + r.net, 0) * 1e6) / 1e6
  assert.deepEqual([net('setup'), net('event'), net('teardown')], [8, 16, 8])
})
