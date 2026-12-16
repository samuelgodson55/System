import test from 'node:test'
import assert from 'node:assert/strict'
import { buildKitIndex, matchItems } from '../src/utils/kitSearch.js'
import { tokenize } from '../src/utils/search.js'

const piece = (id, name, available = 1) => ({ id, name, quantityPerKit: 1, available, loose: 0, outstanding: 0 })
const kit = (id, name, components) => ({ id, name, sku: `K-${id}`, category: 'Tools', location: 'Shelf A', itemType: 'kit', components })
const drill = { id: 'd', name: 'Cordless Drill', sku: 'T-1', category: 'Tools', location: '', itemType: 'reusable', components: [] }

const items = [
  kit('k1', '10-piece KANIER Screwdriver Set', [
    piece('p1', '6 x 125 mm Slotted (Flathead) Screwdriver'),
    piece('p2', '5 x 75 mm Slotted (Flathead) Screwdriver'),
    piece('p3', 'Phillips Screwdriver'),
  ]),
  kit('k2', 'Socket Set', [piece('p4', '10 mm Socket'), piece('p5', 'Ratchet handle')]),
  drill,
]
const index = buildKitIndex(items)
const run = (q, pq = '') => matchItems(index, tokenize(q), tokenize(pq))

test('nothing typed: every item passes, nothing is opened', () => {
  const r = run('')
  assert.equal(r.size, 3)
  assert.deepEqual(r.get('k1').pieces, [])
  assert.equal(r.get('k1').pieceHits, 0)
})

test('a kit that matched by its own name is listed collapsed', () => {
  const r = run('screwdriver set')
  assert.equal(r.get('k1').own, true)
  assert.deepEqual(r.get('k1').pieces, [])
})

test('a kit listed only because of a piece shows just that piece', () => {
  const r = run('phillips')
  assert.equal(r.size, 1)
  assert.equal(r.get('k1').own, false)
  assert.deepEqual(r.get('k1').pieces.map((c) => c.id), ['p3'])
})

test('piece search lists only kits holding a matching piece, with those pieces, even when the kit name also matches', () => {
  const r = run('', 'screwdriver')
  assert.deepEqual([...r.keys()], ['k1'])
  assert.deepEqual(r.get('k1').pieces.map((c) => c.id), ['p1', 'p2', 'p3'])
  assert.equal(r.get('k1').pieceHits, 3)
})

test('piece search needs every word, in any order, ignoring capitals and accents', () => {
  const r = run('', 'FLATHEAD 125')
  assert.deepEqual(r.get('k1').pieces.map((c) => c.id), ['p1'])
  assert.equal(run('', 'zzz').size, 0)
})

test('piece search never lists plain items', () => {
  assert.equal(run('', 'drill').size, 0)
})

test('both boxes together narrow the list (AND)', () => {
  assert.deepEqual([...run('socket', 'mm').keys()], ['k2'])
  assert.equal(run('kanier', 'socket').size, 0)
})
