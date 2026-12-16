import test from 'node:test'
import assert from 'node:assert/strict'
import { setLooseMany, repackableSets } from '../src/services/kits.js'

// a fake client that records the SQL it was given
const recorder = () => {
  const calls = []
  return { calls, query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] } } }
}

test('setLooseMany writes every component in ONE statement and touches the kit once', async () => {
  const c = recorder()
  await setLooseMany(c, 'kit-1', [{ id: 'a', loose: 2 }, { id: 'b', loose: 0 }, { id: 'c', loose: 5 }])
  assert.equal(c.calls.length, 2)
  assert.deepEqual(c.calls[0].params, [['a', 'b', 'c'], [2, 0, 5], 'kit-1'])
  assert.match(c.calls[0].sql, /UPDATE kit_components/)
  assert.match(c.calls[1].sql, /UPDATE items SET updated_at/)
})

test('setLooseMany does nothing when nothing changed', async () => {
  const c = recorder()
  await setLooseMany(c, 'kit-1', [])
  assert.equal(c.calls.length, 0)
})

test('repackableSets is limited by the scarcest piece', () => {
  assert.equal(repackableSets([{ loose_quantity: 4, quantity_per_kit: 2 }, { loose_quantity: 1, quantity_per_kit: 1 }]), 1)
  assert.equal(repackableSets([{ loose_quantity: 1, quantity_per_kit: 2 }]), 0)
  assert.equal(repackableSets([]), 0)
})
