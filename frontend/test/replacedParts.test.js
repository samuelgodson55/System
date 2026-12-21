import test from 'node:test'
import assert from 'node:assert/strict'
import { actionable, kitReissuable } from '../src/utils/replacedParts.js'

test('reissue needs parts assessed as reusable; other actions may also take unassessed parts', () => {
  const c = { reuse: 2, unassessed: 3, dispose: 4 }
  assert.equal(actionable('reissued', c), 2)
  assert.equal(actionable('disposed', c), 7)
  assert.equal(actionable('exchanged', c), 3)
})


test('a kit record can be reissued only up to what is reusable, the sets in store, and never while the kit is on hold', () => {
  const set = { isPiece: false, inStore: 2, conditions: { reuse: 3, dispose: 1 } }
  assert.equal(kitReissuable(set), 2) // 3 reusable, but only 2 complete sets in store
  assert.equal(kitReissuable({ ...set, inStore: 5 }), 3)
  assert.equal(kitReissuable({ ...set, itemHold: true }), 0)
  assert.equal(kitReissuable({ isPiece: false, inStore: 4, conditions: { unassessed: 2, repair: 2 } }), 0) // nothing assessed as reusable
  assert.equal(kitReissuable({ isPiece: true, inStore: 1, conditions: { reuse: 4 } }), 4) // a piece may open a set; the server checks the stock
  assert.equal(kitReissuable(undefined), 0)
})
