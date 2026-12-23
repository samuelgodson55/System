import { test } from 'node:test'
import assert from 'node:assert/strict'
import { kitUndoIds } from '../src/utils/kitUndo.js'

test('each kind of kit save gives the right ids', () => {
  assert.deepEqual(kitUndoIds({ parent: { id: 'p' }, children: [{ id: 'a' }] }), ['p'])
  assert.deepEqual(kitUndoIds({ parent: null, children: [{ id: 'a' }, { id: 'b' }] }), ['a', 'b'])
  assert.deepEqual(kitUndoIds({ transactions: [{ id: 't' }] }), ['t'])
})

test('no Undo when it could not work', () => {
  assert.equal(kitUndoIds({ parent: { id: 'p' }, children: [] }), null)
  assert.equal(kitUndoIds(undefined), null)
  assert.equal(kitUndoIds({ transactions: Array.from({ length: 201 }, (_, i) => ({ id: i + 1 })) }), null)
})
