import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adoptEpoch, isUnitsChanged, UNITS_CHANGED_CODE } from '../src/utils/unitsEpoch.js'

test('adoptEpoch: our own conversion (exactly one more) keeps this screen current', () => {
  assert.deepEqual(adoptEpoch('4', '5'), { epoch: '5', reload: false })
  assert.deepEqual(adoptEpoch('0', 1), { epoch: '1', reload: false })
})

test('adoptEpoch: anything else means someone else converted too, so reload and keep the old version until then', () => {
  assert.deepEqual(adoptEpoch('4', '6'), { epoch: '4', reload: true })
  assert.deepEqual(adoptEpoch('4', '4'), { epoch: '4', reload: true })
  assert.deepEqual(adoptEpoch('4', 'abc'), { epoch: '4', reload: true })
})

test('adoptEpoch: with no version in use (older server) nothing is switched on', () => {
  assert.deepEqual(adoptEpoch(null, '5'), { epoch: null, reload: false })
  assert.deepEqual(adoptEpoch(undefined, '5'), { epoch: null, reload: false })
  assert.deepEqual(adoptEpoch('4', undefined), { epoch: '4', reload: false })
  assert.deepEqual(adoptEpoch(null, null), { epoch: null, reload: false })
})

test('isUnitsChanged only recognises the exact refusal', () => {
  assert.equal(isUnitsChanged(409, { code: UNITS_CHANGED_CODE }), true)
  assert.equal(isUnitsChanged(409, { code: 'OTHER' }), false)
  assert.equal(isUnitsChanged(400, { code: UNITS_CHANGED_CODE }), false)
  assert.equal(isUnitsChanged(409, undefined), false)
})
