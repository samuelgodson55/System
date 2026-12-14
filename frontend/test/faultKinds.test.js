import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KINDS, isLost, kindLabel, resolutionsFor, resolutionLabel, isReturned, faultTarget, openSummaryText } from '../src/utils/faultKinds.js'

test('three kinds, with labels', () => {
  assert.deepEqual(KINDS.map((k) => k.value), ['fault', 'missing', 'unaccounted'])
  assert.equal(kindLabel('missing'), 'Missing')
  assert.equal(kindLabel(undefined), 'Fault') // records from before kinds existed
})

test('lost kinds offer return options, faults offer repair options', () => {
  assert.deepEqual(resolutionsFor('fault').map(([v]) => v), ['repaired', 'replaced', 'written_off', 'no_fault'])
  assert.deepEqual(resolutionsFor('missing').map(([v]) => v), ['found', 'replaced', 'written_off', 'no_fault'])
  assert.deepEqual(resolutionsFor('unaccounted'), resolutionsFor('missing'))
  assert.ok(isLost('missing') && isLost('unaccounted') && !isLost('fault'))
})

test('the same stored value reads differently for a fault and a missing item', () => {
  assert.equal(resolutionLabel('replaced', 'fault'), 'Replaced')
  assert.equal(resolutionLabel('replaced', 'missing'), 'Replaced and returned')
  assert.equal(resolutionLabel('found', 'missing'), 'Found and returned')
  assert.equal(resolutionLabel('no_fault', 'missing'), 'Recorded in error')
  assert.equal(resolutionLabel('no_fault'), 'No fault found')
  assert.equal(resolutionLabel(null, 'missing'), '')
})

test('returned means found or replaced', () => {
  assert.ok(isReturned('found') && isReturned('replaced'))
  assert.ok(!isReturned('written_off') && !isReturned(null))
})

test('target name includes the kit piece', () => {
  assert.equal(faultTarget({ itemName: '80-in-1 Kit', componentName: 'Ratchet' }), '80-in-1 Kit › Ratchet')
  assert.equal(faultTarget({ itemName: 'Drill' }), 'Drill')
})

test('open summary text', () => {
  assert.equal(openSummaryText({ faults: 1, missing: 2, unaccounted: 1 }), '1 fault, 2 missing, 1 unaccounted')
  assert.equal(openSummaryText({ faults: 0, missing: 0, unaccounted: 0 }), '')
  assert.equal(openSummaryText(undefined), '')
})
