import test from 'node:test'
import assert from 'node:assert/strict'
import { stockCountTable } from '../src/utils/stockCount.js'

const count = { blind: false, status: 'submitted' }
const line = (o) => ({ sku: 'A', name: 'Tissue', category: 'Cleaning', unit: 'pk', systemQty: 19.625, counted: 19.5, variance: -0.125, reason: '', note: '', countedBy: 'S', ...o })
const eq = (l, q, { signed } = {}) => (l.packs ? `${q < 0 ? '-' : signed ? '+' : ''}${Math.abs(q) * 48} pc` : '')

test('without an equivalent function the file is exactly as before', () => {
  const t = stockCountTable(count, [line({})], {})
  assert.deepEqual(t.headers, ['SKU', 'Item', 'Category', 'Unit', 'System Qty', 'Counted Qty', 'Difference', 'Reason', 'Notes', 'Counted By'])
})

test('packs-and-pieces columns sit beside each quantity when an item has them', () => {
  const t = stockCountTable(count, [line({ packs: true }), line({ name: 'Pens' })], {}, eq)
  assert.deepEqual(t.headers.slice(4, 10), ['System Qty', 'System (packs & pieces)', 'Counted Qty', 'Counted (packs & pieces)', 'Difference', 'Difference (packs & pieces)'])
  assert.equal(t.objects[0]['Difference (packs & pieces)'], '-6 pc')
  assert.equal(t.objects[1]['System (packs & pieces)'], '') // an item with no smaller unit stays blank
})

test('no extra column when no item has a smaller unit; a blank count sheet shows no system figures', () => {
  assert.equal(stockCountTable(count, [line({})], {}, eq).headers.includes('System (packs & pieces)'), false)
  const sheet = stockCountTable({ blind: true, status: 'open' }, [line({ packs: true, counted: null })], {}, eq)
  assert.equal(sheet.headers.some((h) => /System|Difference/.test(h)), false)
})
