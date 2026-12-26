import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listDue, readDueDate } from '../src/services/dueDates.js'

const issue = (id, quantity, due, extra = {}) => ({ id, type: 'issue', quantity, due_date: due, item_id: 'i', component_id: null, recipient: 'Sam', department: 'Gen', item_name: 'Vacuum', item_type: 'kit', ...extra })
const list = (rows) => listDue({ query: async () => ({ rows }) }, { siteId: 's', today: '2026-12-26' })

test('returns settle the oldest issue first; only what is left is reminded about', async () => {
  const r = await list([issue('a', 2, '2026-12-20'), issue('b', 3, '2026-12-28'), issue('r', 3, null, { type: 'return' })])
  assert.deepEqual(r.lines.map((l) => [l.quantity, l.days]), [[2, 2]])
  assert.deepEqual([r.overdue, r.dueSoon], [0, 1])
})

test('overdue, today, later and undated are told apart', async () => {
  const r = await list([issue('a', 1, '2026-12-25'), issue('b', 1, '2026-12-26'), issue('c', 1, '2027-01-30'), issue('d', 1, null)])
  assert.deepEqual(r.lines.map((l) => l.days), [-1, 0, 35])
  assert.deepEqual([r.overdue, r.dueSoon], [1, 1])
})

test('the date is optional and checked', () => {
  assert.equal(readDueDate('', new Date('2026-12-26')), null)
  assert.equal(readDueDate('2026-12-30', new Date('2026-12-26')), '2026-12-30')
  for (const bad of ['2026-02-30', 'soon', '2026-12-01', '2031-01-01']) assert.throws(() => readDueDate(bad, new Date('2026-12-26')))
})

test('consumables are left out by the query, and a missing piece of a returned set is still reminded about', async () => {
  let sql = ''
  await listDue({ query: async (q) => { sql = q; return { rows: [] } } }, { siteId: 's', today: '2026-12-26' })
  assert.match(sql, /item_type <> 'consumable'/)

  const set = issue('set', 1, '2026-12-25')
  const piece = issue('p', 2, null, { component_id: 'c', parent_txn_id: 'set', piece: 'Nozzle' })
  const out = await list([set, piece])
  assert.deepEqual(out.lines.map((l) => [l.quantity, l.pieces]), [[1, []]])
  const short = await list([set, piece, issue('r1', 1, null, { type: 'return' }), issue('r2', 1, null, { type: 'return', component_id: 'c' })])
  assert.deepEqual(short.lines.map((l) => [l.quantity, l.pieces, l.ids]), [[0, [{ name: 'Nozzle', quantity: 1 }], ['p', 'set']]])
})
