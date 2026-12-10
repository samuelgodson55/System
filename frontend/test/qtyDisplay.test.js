import test from 'node:test'
import assert from 'node:assert/strict'
import { describeQty, describeEntered } from '../src/utils/qtyDisplay.js'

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
