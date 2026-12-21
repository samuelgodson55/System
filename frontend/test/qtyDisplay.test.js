import test from 'node:test'
import assert from 'node:assert/strict'
import { describeQty, describeEntered, countableEquivalent, finestUnit } from '../src/utils/qtyDisplay.js'

const units = [
  { id: 'pk', abbreviation: 'pk', isBase: false },
  { id: 'pc', abbreviation: 'pc', isBase: false },
]
const tissue = { id: 't', baseUnitId: 'pk', unitsPerBase: { pc: 48 } }
const tx = (type, unitId, unitQuantity, quantity) => ({ type, unitId, unitQuantity, quantity })

test('pieces under a pack show the whole pieces with the pack figure in brackets', () => {
  assert.equal(describeQty(10 / 48, tissue, units), '10 pc (0.2083 pk)')
  assert.equal(describeQty(2 + 10 / 48, tissue, units), '2 pk 10 pc (2.2083 pk)')
  assert.equal(describeQty(3, tissue, units), '3 pk')
})

test('items with no smaller unit, and kits, stay plain', () => {
  assert.equal(describeQty(2.5, { baseUnitId: 'pk' }, units), '2.5 pk')
  assert.equal(describeQty(3, { itemType: 'kit' }, units), '3 sets')
})

test('issued is shown in the units it was recorded in', () => {
  assert.equal(describeEntered([tx('issue', 'pc', 10, 10 / 48)], tissue, units), '10 pc (0.2083 pk)')
  assert.equal(describeEntered([tx('issue', 'pk', 2, 2)], tissue, units), '2 pk')
  assert.equal(describeEntered([tx('issue', 'pk', 2, 2), tx('issue', 'pc', 10, 10 / 48)], tissue, units), '2 pk + 10 pc (2.2083 pk)')
  assert.equal(describeEntered([], tissue, units), '0 pk')
})

test('an item counted in the system base unit does not print its unit twice', () => {
  const pieces = [{ id: 'p', abbreviation: 'pc', isBase: true }, { id: 'ctn', abbreviation: 'ctn', isBase: false }]
  const pens = { baseUnitId: 'p' }
  assert.equal(describeEntered([tx('issue', 'p', 5, 5)], pens, pieces), '5 pcs')
  assert.equal(describeEntered([tx('issue', 'ctn', 2, 24)], pens, pieces), '2 ctn (24 pcs)')
  assert.equal(describeEntered([tx('issue', null, 3, 3)], pens, pieces), '3 pcs')
})

test('countable equivalent reads stock as packs and pieces', () => {
  assert.equal(countableEquivalent(19.625, tissue, units), '19 pk 30 pc')
  assert.equal(countableEquivalent(2 / 48, tissue, units), '2 pc')
  assert.equal(countableEquivalent(-10 / 48, tissue, units), '-10 pc')
  assert.equal(countableEquivalent(10 / 48, tissue, units, { signed: true }), '+10 pc')
  assert.equal(countableEquivalent(3, tissue, units), '') // whole packs: nothing to add
  assert.equal(countableEquivalent(0, tissue, units), '')
  assert.equal(countableEquivalent(1.5, { baseUnitId: 'pk' }, units), '')
  assert.equal(countableEquivalent(2, { itemType: 'kit' }, units), '')
  assert.equal(countableEquivalent(0.3333, tissue, units), '16 pc')
})

test('an older item that only has a 1/N factor is read the same way', () => {
  const legacy = { id: 'l', baseUnitId: 'pk', unitFactors: { pk: 1, pc: 0.020833 } }
  assert.equal(finestUnit(legacy, units)?.n, 48)
  assert.equal(countableEquivalent(19.625, legacy, units), '19 pk 30 pc')
})
