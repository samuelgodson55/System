import test from 'node:test'
import assert from 'node:assert/strict'
import { readDestination, negativePlaces } from '../src/services/reassign.js'

const EV = '11111111-1111-4111-8111-111111111111'
const EV2 = '22222222-2222-4222-8222-222222222222'

test('destination: site or event only, an event needs its id', () => {
  assert.deepEqual(readDestination({ source: 'site' }), { source: 'site', eventId: null, keepPhase: true, eventPhase: null })
  assert.equal(readDestination({ source: 'event', eventId: EV }).eventId, EV)
  assert.throws(() => readDestination({ source: 'event' }), /Select the event/)
  assert.throws(() => readDestination({ source: 'vendor' }), /Choose where/)
  assert.throws(() => readDestination(null), /Choose where/)
  assert.throws(() => readDestination({ source: 'event', eventId: EV, eventPhase: 'later' }), /Period/)
})

test('destination: the period is kept unless it is stated; a site issue has none', () => {
  assert.equal(readDestination({ source: 'event', eventId: EV }).keepPhase, true)
  const cleared = readDestination({ source: 'event', eventId: EV, eventPhase: '' })
  assert.equal(cleared.keepPhase, false)
  assert.equal(cleared.eventPhase, null)
  assert.equal(readDestination({ source: 'event', eventId: EV, eventPhase: 'setup' }).eventPhase, 'setup')
  assert.equal(readDestination({ source: 'site', eventPhase: 'setup' }).eventPhase, null)
})

const line = (id, type, qty, event = null, who = 'Sam') => ({
  id, item_id: 'i1', type, quantity: qty, event_id: event, recipient: who, department: null, component_id: null,
})

test('moving an issue with nothing returned is fine', () => {
  const rows = [line('a', 'issue', 10)]
  assert.deepEqual(negativePlaces(rows, new Map([['a', EV]])), [])
})

test('moving an issue away from where a return was booked is refused', () => {
  const rows = [line('a', 'issue', 10), line('r', 'return', 4)]
  const bad = negativePlaces(rows, new Map([['a', EV]]))
  assert.equal(bad.length, 1)
  assert.equal(bad[0].recipient, 'Sam')
})

test('moving the issue and its return together is fine', () => {
  const rows = [line('a', 'issue', 10), line('r', 'return', 4)]
  assert.deepEqual(negativePlaces(rows, new Map([['a', EV], ['r', EV]])), [])
})

test('moving an event issue to another event with its return is fine, alone it is refused', () => {
  const rows = [line('a', 'issue', 10, EV), line('r', 'return', 10, EV)]
  assert.deepEqual(negativePlaces(rows, new Map([['a', EV2], ['r', EV2]])), [])
  assert.equal(negativePlaces(rows, new Map([['a', EV2]])).length, 1)
})

test('data that was already out of balance is not blamed on the move', () => {
  const rows = [line('a', 'issue', 5), line('r', 'return', 8, EV)] // EV already negative before
  assert.deepEqual(negativePlaces(rows, new Map([['a', EV]])), [])
})

test('other people and other pieces are separate', () => {
  const rows = [line('a', 'issue', 10, null, 'Sam'), line('r', 'return', 4, null, 'Ola')]
  assert.deepEqual(negativePlaces(rows, new Map([['a', EV]])), [])
})
