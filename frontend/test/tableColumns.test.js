import test from 'node:test'
import assert from 'node:assert/strict'
import { keepShown, keepShownObjects, keyMap } from '../src/utils/tableColumns.js'

const keyOf = keyMap({ Department: 'dept', Notes: 'notes' })
const show = (k) => k !== 'dept'

test('a switched-off column is dropped from headers and every row', () => {
  const r = keepShown(['Item', 'Department', 'Notes'], [['a', 'x', 'n'], ['b', 'y', 'm']], keyOf, show)
  assert.deepEqual(r.headers, ['Item', 'Notes'])
  assert.deepEqual(r.rows, [['a', 'n'], ['b', 'm']])
})

test('columns with no switch are always kept; nothing hidden = unchanged', () => {
  const all = () => true
  const r = keepShown(['Item', 'Department'], [['a', 'x']], keyOf, all)
  assert.deepEqual(r.headers, ['Item', 'Department'])
  assert.deepEqual(keepShown(['SKU'], [['1']], keyOf, () => false).headers, ['SKU'])
})

test('object rows follow the same rule and keep their order', () => {
  const out = keepShownObjects([{ Item: 'a', Department: 'x', Notes: 'n' }], keyOf, show)
  assert.deepEqual(out, [{ Item: 'a', Notes: 'n' }])
  assert.deepEqual(keepShownObjects([], keyOf, show), [])
})
