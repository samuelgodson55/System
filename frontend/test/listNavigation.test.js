import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstEnabled, jumpIndex, stepIndex } from '../src/utils/listNavigation.js'

const blocked = (...rows) => (i) => rows.includes(i)

test('down and up move one row and wrap around', () => {
  assert.equal(stepIndex(0, 1, 3), 1)
  assert.equal(stepIndex(2, 1, 3), 0)
  assert.equal(stepIndex(0, -1, 3), 2)
})

test('rows that cannot be chosen are skipped', () => {
  assert.equal(firstEnabled(3, blocked(0)), 1)
  assert.equal(stepIndex(0, 1, 3, blocked(1)), 2)
  assert.equal(stepIndex(0, -1, 3, blocked(2)), 1)
})

test('nothing to choose gives -1', () => {
  assert.equal(firstEnabled(0), -1)
  assert.equal(stepIndex(-1, 1, 0), -1)
  assert.equal(stepIndex(-1, 1, 2, blocked(0, 1)), -1)
})

test('page keys stop at the ends instead of wrapping', () => {
  assert.equal(jumpIndex(0, 5, 12), 5)
  assert.equal(jumpIndex(10, 5, 12), 11)
  assert.equal(jumpIndex(2, -5, 12), 0)
  assert.equal(jumpIndex(0, 5, 4, blocked(3)), 2)
})
