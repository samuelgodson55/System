import test from 'node:test'
import assert from 'node:assert/strict'
import { actionable } from '../src/utils/replacedParts.js'

test('reissue needs parts assessed as reusable; other actions may also take unassessed parts', () => {
  const c = { reuse: 2, unassessed: 3, dispose: 4 }
  assert.equal(actionable('reissued', c), 2)
  assert.equal(actionable('disposed', c), 7)
  assert.equal(actionable('exchanged', c), 3)
})
