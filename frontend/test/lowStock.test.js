import test from 'node:test'
import assert from 'node:assert/strict'
import { isLowStock } from '../src/utils/lowStock.js'

test('no reorder level set (0) is never low, even at 0 in store', () => {
  assert.equal(isLowStock({ quantity: 0, reorderLevel: 0 }), false)
  assert.equal(isLowStock({ quantity: 5, reorderLevel: 0 }), false)
  assert.equal(isLowStock({ quantity: 0 }), false)
})
test('with a level set, at or below it is low', () => {
  assert.equal(isLowStock({ quantity: 3, reorderLevel: 3 }), true)
  assert.equal(isLowStock({ quantity: 0, reorderLevel: 2 }), true)
  assert.equal(isLowStock({ quantity: 4, reorderLevel: 3 }), false)
})
test('numbers arriving as text still work', () => {
  assert.equal(isLowStock({ quantity: '1', reorderLevel: '2' }), true)
})
