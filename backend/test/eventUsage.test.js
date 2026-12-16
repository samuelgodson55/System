import test from 'node:test'
import assert from 'node:assert/strict'
import { usageSql, mapUsage } from '../src/services/eventUsage.js'

const row = (o) => ({ item_id: 'i1', component_id: null, component_name: null, type: 'issue', event_phase: null, unit_id: 'u1',
  quantity: '10', unit_quantity: '10', entries: '1', last_at: '2026-12-01T10:00:00Z', ...o })

test('usage SQL: leaves out per-piece kit lines, counts only issues and returns, stays inside the site', () => {
  const sql = usageSql(true)
  assert.match(sql, /parent_txn_id IS NULL/)
  assert.match(sql, /type IN \('issue', 'return'\)/)
  assert.match(sql, /e\.site_id = \$2/)
  assert.doesNotMatch(sql, /LIMIT/i, 'a row cap would bring back silently wrong totals')
  assert.match(sql, /GROUP BY .*t\.event_phase/s)
})

test('usage SQL without the period column treats every line as "not stated" and still runs', () => {
  const sql = usageSql(false)
  assert.match(sql, /NULL::text AS event_phase/)
  assert.doesNotMatch(sql, /t\.event_phase/)
})

test('rows of one item are merged; issue and return entry counts add up exactly', () => {
  const out = mapUsage([
    row({ type: 'issue', quantity: '30', unit_quantity: '30', entries: '12' }),
    row({ type: 'issue', event_phase: 'setup', unit_id: 'u2', quantity: '24', unit_quantity: '1', entries: '3' }),
    row({ type: 'return', quantity: '5', unit_quantity: '5', entries: '2' }),
  ])
  assert.equal(out.rows.length, 1)
  assert.equal(out.issueEntries, 15)
  assert.equal(out.returnEntries, 2)
  assert.equal(out.rows[0].lines.length, 3)
  assert.deepEqual(out.rows[0].lines.find((l) => l.eventPhase === 'setup'), { type: 'issue', eventPhase: 'setup', unitId: 'u2', quantity: 24, unitQuantity: 1 })
})

test('a kit set and one of its pieces are separate entries, newest activity first', () => {
  const out = mapUsage([
    row({ item_id: 'kit', last_at: '2026-12-01T09:00:00Z' }),
    row({ item_id: 'kit', component_id: 'c1', component_name: 'Driver', last_at: '2026-12-02T09:00:00Z' }),
  ])
  assert.deepEqual(out.rows.map((r) => r.componentId), ['c1', null])
  assert.equal(out.rows[0].componentName, 'Driver')
})

test('rounding dust is dropped and an event with no lines gives an empty, valid answer', () => {
  assert.equal(mapUsage([row({ quantity: '0.9999999984' })]).rows[0].lines[0].quantity, 1)
  assert.deepEqual(mapUsage([]), { rows: [], issueEntries: 0, returnEntries: 0 })
})
