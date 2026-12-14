import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KINDS, ALL_RESOLUTIONS, RESOLUTIONS_BY_KIND, isKind, isLost, isReturn, resolutionAllowed, planReturn } from '../src/services/faultKinds.js'

test('there are exactly three kinds and unknown ones are refused', () => {
  assert.deepEqual(KINDS, ['fault', 'missing', 'unaccounted'])
  assert.ok(isKind('missing'))
  assert.ok(!isKind('stolen'))
  assert.ok(!isKind(undefined))
})

test('only missing and unaccounted count as lost', () => {
  assert.ok(isLost('missing') && isLost('unaccounted'))
  assert.ok(!isLost('fault'))
})

test('a fault can be repaired but a missing item cannot; a missing item can be found but a fault cannot', () => {
  assert.ok(resolutionAllowed('fault', 'repaired'))
  assert.ok(!resolutionAllowed('missing', 'repaired'))
  assert.ok(resolutionAllowed('missing', 'found'))
  assert.ok(resolutionAllowed('unaccounted', 'found'))
  assert.ok(!resolutionAllowed('fault', 'found'))
  assert.ok(!resolutionAllowed('nonsense', 'found'))
})

test('every resolution the API allows is one the database CHECK accepts', () => {
  for (const list of Object.values(RESOLUTIONS_BY_KIND)) for (const r of list) assert.ok(ALL_RESOLUTIONS.includes(r), r)
})

test('found and replaced mean the pieces are back; written off does not', () => {
  assert.ok(isReturn('found') && isReturn('replaced'))
  assert.ok(!isReturn('written_off') && !isReturn('no_fault'))
})

test('no quantity given returns everything', () => {
  assert.deepEqual(planReturn('missing', 5), { returned: 5, remaining: 0, partial: false })
  assert.deepEqual(planReturn('missing', 5, ''), { returned: 5, remaining: 0, partial: false })
  assert.deepEqual(planReturn('missing', 5, null), { returned: 5, remaining: 0, partial: false })
})

test('a part return leaves the rest outstanding', () => {
  assert.deepEqual(planReturn('missing', 5, 2), { returned: 2, remaining: 3, partial: true })
  assert.deepEqual(planReturn('unaccounted', '5', '2'), { returned: 2, remaining: 3, partial: true })
})

test('returning exactly the recorded quantity is a full return, even with decimal dust', () => {
  assert.equal(planReturn('missing', 5, 5).partial, false)
  assert.equal(planReturn('missing', 0.3, 0.1 + 0.2).partial, false)
})

test('fractions are handled without rounding errors', () => {
  assert.deepEqual(planReturn('missing', 1, 0.3), { returned: 0.3, remaining: 0.7, partial: true })
})

test('more than recorded, zero, negative and non-numbers are refused', () => {
  for (const bad of [6, 0, -1, 'abc', NaN, 0.00001]) assert.ok(planReturn('missing', 5, bad).error, String(bad))
})

test('a fault is closed whole: partial resolution is refused, full is fine', () => {
  assert.ok(planReturn('fault', 5, 2).error)
  assert.equal(planReturn('fault', 5, 5).partial, false)
  assert.equal(planReturn('fault', 5).partial, false)
})

import { canAddBack } from '../src/services/faultKinds.js'
import { splitHeld, snapQty, OUT_SOURCES } from '../src/services/faultStock.js'

test('stock is added back only when the record took it off and it was not written off', () => {
  assert.equal(canAddBack('fault', 'repaired', 2), true)
  assert.equal(canAddBack('missing', 'found', 2), true)
  assert.equal(canAddBack('fault', 'written_off', 2), false)
  assert.equal(canAddBack('missing', 'found', 0), false)
  assert.equal(canAddBack('missing', 'repaired', 2), false)
})

test('a partial return splits the held stock without creating or losing any', () => {
  assert.deepEqual(splitHeld({ held: 5, returned: 2, partial: true, addBack: true }), { added: 2, closedHeld: 0, openHeld: 3 })
  assert.deepEqual(splitHeld({ held: 5, returned: 2, partial: true, addBack: false }), { added: 0, closedHeld: 2, openHeld: 3 })
  assert.deepEqual(splitHeld({ held: 5, returned: 5, partial: false, addBack: true }), { added: 5, closedHeld: 0, openHeld: 0 })
  assert.equal(snapQty(0.0208, 1 / 48), Math.round((1 / 48) * 1e10) / 1e10)
  assert.deepEqual(OUT_SOURCES, ['faulty', 'missing', 'unaccounted'])
})
