import test from 'node:test'
import assert from 'node:assert/strict'
import {
  resolvePieceFilter, pieceFilterLabel, matchesPieceFilter, removedPieceLabel, pieceEventTitle, pieceEventReason,
  PIECE_ALL, PIECE_WHOLE,
} from '../src/utils/kits.js'

const comps = [
  { id: 'a1', name: '6 x 125 mm Slotted (Flathead) Screwdriver' },
  { id: 'b2', name: '5 x 75 mm Slotted (Flathead) Screwdriver' },
]

test('resolvePieceFilter keeps valid choices', () => {
  assert.equal(resolvePieceFilter('all', comps), PIECE_ALL)
  assert.equal(resolvePieceFilter('whole', comps), PIECE_WHOLE)
  assert.equal(resolvePieceFilter('b2', comps), 'b2')
})

test('resolvePieceFilter falls back to all for anything it cannot trust', () => {
  assert.equal(resolvePieceFilter(undefined, comps), PIECE_ALL)
  assert.equal(resolvePieceFilter('', comps), PIECE_ALL)
  assert.equal(resolvePieceFilter('not-a-piece', comps), PIECE_ALL)
  assert.equal(resolvePieceFilter("'; DROP TABLE", comps), PIECE_ALL)
  assert.equal(resolvePieceFilter('a1', []), PIECE_ALL) // kit still loading
  assert.equal(resolvePieceFilter('a1', undefined), PIECE_ALL)
})

test('pieceFilterLabel', () => {
  assert.equal(pieceFilterLabel('all', comps), 'All pieces')
  assert.equal(pieceFilterLabel('whole', comps), 'Whole kit only')
  assert.equal(pieceFilterLabel('a1', comps), '6 x 125 mm Slotted (Flathead) Screwdriver')
  assert.equal(pieceFilterLabel('gone', comps), 'All pieces')
})

test('matchesPieceFilter', () => {
  const whole = { componentId: null }
  const a = { componentId: 'a1' }
  const b = { componentId: 'b2' }
  assert.ok(matchesPieceFilter(whole, 'all') && matchesPieceFilter(a, 'all'))
  assert.ok(matchesPieceFilter(whole, 'whole'))
  assert.ok(!matchesPieceFilter(a, 'whole'))
  assert.ok(matchesPieceFilter(a, 'a1'))
  assert.ok(!matchesPieceFilter(b, 'a1'))
  assert.ok(!matchesPieceFilter(whole, 'a1'))
})

// ---- pieces removed from the kit -------------------------------------------------------------

const removed = [{ id: 'z9', name: '3 x 75 mm Slotted (Flathead) Screwdriver' }]

test('resolvePieceFilter accepts a removed piece that still has history', () => {
  assert.equal(resolvePieceFilter('z9', comps, removed), 'z9')
  assert.equal(resolvePieceFilter('z9', comps), PIECE_ALL) // not told about it: still falls back
  assert.equal(resolvePieceFilter('z9', comps, []), PIECE_ALL)
  assert.equal(resolvePieceFilter('z9', comps, undefined), PIECE_ALL)
  assert.equal(resolvePieceFilter('nope', comps, removed), PIECE_ALL)
  assert.equal(resolvePieceFilter('b2', comps, removed), 'b2')
  assert.equal(resolvePieceFilter('whole', comps, removed), PIECE_WHOLE)
})

test('pieceFilterLabel names a removed piece and marks it', () => {
  assert.equal(pieceFilterLabel('z9', comps, removed), '3 x 75 mm Slotted (Flathead) Screwdriver (removed)')
  assert.equal(removedPieceLabel(removed[0]), '3 x 75 mm Slotted (Flathead) Screwdriver (removed)')
  assert.equal(pieceFilterLabel('z9', comps), 'All pieces')
  assert.equal(pieceFilterLabel('a1', comps, removed), '6 x 125 mm Slotted (Flathead) Screwdriver') // active piece unchanged
})

test('matchesPieceFilter works for a removed piece id (faults / ledger lines keep their componentId)', () => {
  assert.ok(matchesPieceFilter({ componentId: 'z9' }, 'z9'))
  assert.ok(!matchesPieceFilter({ componentId: 'a1' }, 'z9'))
})

// ---- opened / repacked events ----------------------------------------------------------------

test('pieceEventTitle: one piece', () => {
  assert.equal(pieceEventTitle({ kind: 'opened', sets: 1, quantity: 2, componentId: 'a1' }), '1 set opened · 2 became loose')
  assert.equal(pieceEventTitle({ kind: 'opened', sets: 3, quantity: 6, componentId: 'a1' }), '3 sets opened · 6 became loose')
  assert.equal(pieceEventTitle({ kind: 'repacked', sets: 1, quantity: 1, componentId: 'a1' }), 'Repacked into 1 set · 1 no longer loose')
})

test('pieceEventTitle: a whole operation', () => {
  assert.equal(pieceEventTitle({ kind: 'opened', sets: 1, componentId: null }), '1 set opened · its pieces became loose')
  assert.equal(pieceEventTitle({ kind: 'repacked', sets: 2, componentId: null }), 'Loose pieces repacked into 2 sets')
  assert.equal(pieceEventTitle({ kind: 'something-new', sets: 1 }), 'Set change') // never throws on unknown data
  assert.equal(pieceEventTitle(undefined), 'Set change')
})

test('pieceEventReason', () => {
  assert.equal(pieceEventReason({ reason: 'issue' }), 'to issue a piece')
  assert.equal(pieceEventReason({ reason: 'manual' }), 'with "Repack into sets"')
  assert.equal(pieceEventReason({ reason: null }), '')
  assert.equal(pieceEventReason({ reason: 'from-the-future' }), '')
  assert.equal(pieceEventReason(null), '')
})
