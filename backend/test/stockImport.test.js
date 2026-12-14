import test from 'node:test'
import assert from 'node:assert/strict'
import { planRows, summarise, readNumber, MAX_IMPORT_ROWS } from '../src/services/stockImport.js'
import { ACTIONS } from '../src/services/audit.js'

const PIECE = { id: 'u-piece', name: 'Piece', abbreviation: 'pc', is_base: true }
const PACK = { id: 'u-pack', name: 'Pack', abbreviation: 'pk', is_base: false }
const LITRE = { id: 'u-l', name: 'Litre', abbreviation: 'L', is_base: false }
const units = [PIECE, PACK, LITRE]

const item = (o) => ({ id: `id-${o.sku}`, item_type: 'consumable', base_unit_id: PIECE.id, unit_name: 'Piece', name: o.sku, ...o })
function ctx({ existing = [], names = {}, mode = 'skip' } = {}) {
  const existingBySku = new Map()
  for (const e of existing) {
    const k = e.sku.toLowerCase()
    existingBySku.set(k, [...(existingBySku.get(k) || []), item(e)])
  }
  return { units, existingBySku, existingNames: new Map(Object.entries(names)), mode }
}
const one = (row, c) => planRows([row], c || ctx())[0]

test('numbers: plain, thousands separators, blanks; everything else is refused', () => {
  assert.deepEqual(readNumber('12', 'Q'), { value: 12 })
  assert.deepEqual(readNumber(12.5, 'Q'), { value: 12.5 })
  assert.deepEqual(readNumber(' 1,200.5 ', 'Q'), { value: 1200.5 })
  assert.deepEqual(readNumber('1 000', 'Q'), { value: 1000 })
  assert.deepEqual(readNumber('', 'Q'), { value: null })
  assert.deepEqual(readNumber(null, 'Q'), { value: null })
  assert.deepEqual(readNumber('0', 'Q'), { value: 0 })
  assert.deepEqual(readNumber('1.00005', 'Q'), { value: 1.0001 })
  for (const bad of ['12 boxes', '1,5', '1e3', 'abc', '--1', '0x10', '1.2.3', NaN, Infinity]) {
    assert.ok(readNumber(bad, 'Q').error, `should refuse ${String(bad)}`)
  }
  assert.match(readNumber('-3', 'Quantity').error, /cannot be negative/)
  assert.match(readNumber(-3, 'Quantity').error, /cannot be negative/)
  assert.match(readNumber('1000000001', 'Quantity').error, /too large/)
})

test('a new item needs a name and a category; unit defaults to the base unit; type to consumable', () => {
  const ok = one({ row: 2, sku: 'A-1', name: ' Pen   Blue ', category: ' Stationery ', quantity: '10' })
  assert.equal(ok.status, 'create')
  assert.equal(ok.name, 'Pen Blue')
  assert.equal(ok.category, 'Stationery')
  assert.equal(ok.baseUnitId, PIECE.id)
  assert.equal(ok.type, 'consumable')
  assert.equal(ok.quantity, 10)
  assert.equal(ok.reorderLevel, 0)

  const bad = one({ row: 3, sku: 'A-2', name: '', category: '' })
  assert.equal(bad.status, 'error')
  assert.match(bad.message, /Name is required/)
  assert.match(bad.message, /Category is required/)
})

test('units match by name or abbreviation, any capitalisation; unknown units list the valid ones', () => {
  assert.equal(one({ sku: 'A', name: 'n', category: 'c', unit: 'PACK' }).baseUnitId, PACK.id)
  assert.equal(one({ sku: 'A', name: 'n', category: 'c', unit: 'pk' }).baseUnitId, PACK.id)
  assert.equal(one({ sku: 'A', name: 'n', category: 'c', unit: 'l' }).baseUnitId, LITRE.id)
  const r = one({ sku: 'A', name: 'n', category: 'c', unit: 'Barrel' })
  assert.equal(r.status, 'error')
  assert.match(r.message, /Unknown unit "Barrel".*Piece, Pack, Litre/)
})

test('kits and unknown types are refused; reusable is allowed', () => {
  assert.match(one({ sku: 'A', name: 'n', category: 'c', type: 'Kit' }).message, /Kits cannot be imported/)
  assert.match(one({ sku: 'A', name: 'n', category: 'c', type: 'gadget' }).message, /consumable or reusable/)
  assert.equal(one({ sku: 'A', name: 'n', category: 'c', type: 'Reusable' }).type, 'reusable')
})

test('length limits are reported, not truncated', () => {
  assert.match(one({ sku: 'S'.repeat(51), name: 'n', category: 'c' }).message, /SKU must be 50/)
  assert.match(one({ sku: 'A', name: 'n'.repeat(201), category: 'c' }).message, /Name must be 200/)
  assert.match(one({ sku: 'A', name: 'n', category: 'c'.repeat(101) }).message, /Category must be 100/)
  assert.match(one({ sku: 'A', name: 'n', category: 'c', location: 'l'.repeat(101) }).message, /Location must be 100/)
})

test('existing SKU (any capitalisation): skipped by default, left exactly as it is', () => {
  const c = ctx({ existing: [{ sku: 'STN-002', name: 'A4 Paper' }] })
  const r = one({ row: 5, sku: 'stn-002', name: 'Something else', category: 'Other', quantity: '99' }, c)
  assert.equal(r.status, 'skip')
  assert.equal(r.sku, 'STN-002')
  assert.equal(r.name, 'A4 Paper') // the file's name is ignored
  assert.equal(r.itemId, 'id-STN-002')
})

test('receive mode: adds stock to an existing item; no quantity means nothing to add; kits are refused', () => {
  const c = ctx({ mode: 'receive', existing: [{ sku: 'P-1' }, { sku: 'K-1', item_type: 'kit' }] })
  const add = one({ sku: 'P-1', quantity: '5' }, c)
  assert.equal(add.status, 'receive')
  assert.equal(add.quantity, 5)
  assert.equal(add.unitId, null) // base unit
  assert.equal(one({ sku: 'P-1', quantity: '' }, c).status, 'skip')
  assert.equal(one({ sku: 'P-1', quantity: '0' }, c).status, 'skip')
  assert.match(one({ sku: 'P-1', quantity: '-1' }, c).message, /cannot be negative/)
  assert.match(one({ sku: 'K-1', quantity: '1' }, c).message, /kit/)
  assert.equal(one({ sku: 'P-1', quantity: '2', unit: 'Pack' }, c).unitId, PACK.id)
  assert.equal(one({ sku: 'P-1', quantity: '2', unit: 'Piece' }, c).unitId, null)
  assert.match(one({ sku: 'P-1', quantity: '2', unit: 'Barrel' }, c).message, /Unknown unit/)
})

test('the same SKU twice in one file is an error on the later row', () => {
  const rows = planRows(
    [
      { row: 2, sku: 'A-1', name: 'a', category: 'c' },
      { row: 3, sku: 'a-1', name: 'b', category: 'c' },
    ],
    ctx()
  )
  assert.equal(rows[0].status, 'create')
  assert.equal(rows[1].status, 'error')
  assert.match(rows[1].message, /Same SKU as row 2/)
})

test('rows without a SKU: a name that already exists must bring its SKU (re-uploading must not duplicate items)', () => {
  const c = ctx({ names: { mop: 'CLN-003' } })
  const dupe = one({ row: 2, name: 'Mop', category: 'Cleaning' }, c)
  assert.equal(dupe.status, 'error')
  assert.match(dupe.message, /already exists \(SKU CLN-003\)/)

  const fresh = one({ row: 2, name: 'Bucket', category: 'Cleaning' }, c)
  assert.equal(fresh.status, 'create')
  assert.equal(fresh.sku, '')
  assert.match(fresh.message, /SKU will be generated/)

  const two = planRows([{ row: 2, name: 'Bucket', category: 'c' }, { row: 3, name: 'BUCKET', category: 'c' }], ctx())
  assert.equal(two[1].status, 'error')
  assert.match(two[1].message, /Same name as row 2/)
})

test('a new SKU whose name already exists is only a warning', () => {
  const r = one({ row: 2, sku: 'N-1', name: 'Mop', category: 'c' }, ctx({ names: { mop: 'CLN-003' } }))
  assert.equal(r.status, 'create')
  assert.equal(r.warnings.length, 1)
})

test('row numbers come from the file; without one they are counted from 2 (row 1 is the header)', () => {
  const rows = planRows([{ sku: 'A', name: 'a', category: 'c' }, { row: 40, sku: 'B', name: 'b', category: 'c' }], ctx())
  assert.deepEqual(rows.map((r) => r.row), [2, 40])
})

test('summary counts each outcome', () => {
  const c = ctx({ existing: [{ sku: 'E-1' }] })
  const plan = planRows(
    [{ sku: 'E-1' }, { sku: 'N-1', name: 'n', category: 'c' }, { sku: 'N-2', name: '', category: '' }],
    c
  )
  assert.deepEqual(summarise(plan), { total: 3, create: 1, receive: 0, skipped: 1, errors: 1 })
})

test('limits and the audit vocabulary are in place', () => {
  assert.equal(MAX_IMPORT_ROWS, 1000)
  assert.ok(ACTIONS['item.imported'])
  assert.equal(ACTIONS['item.imported'].category, 'items')
})
