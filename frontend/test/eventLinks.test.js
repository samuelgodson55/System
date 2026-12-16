import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eventStockPath, dashboardEvents, stockStamp } from '../src/utils/eventLinks.js'

test('event link opens the event page at its stock section', () => {
  assert.equal(eventStockPath('abc-123'), '/events/abc-123#stock-used')
  assert.equal(eventStockPath('a b/c'), '/events/a%20b%2Fc#stock-used')
})

test('dashboard events: active first, then upcoming by start date; completed are left out', () => {
  const list = [
    { id: 1, name: 'B', status: 'upcoming', startDate: '2026-12-20' },
    { id: 2, name: 'Old', status: 'completed', startDate: '2026-01-01' },
    { id: 3, name: 'A', status: 'upcoming', startDate: '2026-12-18' },
    { id: 4, name: 'Live', status: 'active', startDate: '2026-12-30' },
    { id: 5, name: 'Undated', status: 'upcoming' },
  ]
  const copy = JSON.parse(JSON.stringify(list))
  assert.deepEqual(dashboardEvents(list).map((e) => e.id), [4, 3, 1, 5])
  assert.deepEqual(list, copy, 'input is not mutated')
  assert.deepEqual(dashboardEvents(undefined), [])
})

test('stock stamp changes when quantities cancel out or a reorder level is edited', () => {
  const base = [{ quantity: 10, reorderLevel: 2 }, { quantity: 4, reorderLevel: 1 }]
  const moved = [{ quantity: 5, reorderLevel: 2 }, { quantity: 9, reorderLevel: 1 }] // same total stock
  const edited = [{ quantity: 10, reorderLevel: 20 }, { quantity: 4, reorderLevel: 1 }]
  assert.notEqual(stockStamp(base), stockStamp(moved))
  assert.notEqual(stockStamp(base), stockStamp(edited))
  assert.equal(stockStamp(base), stockStamp(base.map((i) => ({ ...i }))))
})
