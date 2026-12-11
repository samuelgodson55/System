// Run with: npm test   (uses Node's built-in runner, no extra packages)
import test from 'node:test'
import assert from 'node:assert/strict'
import { readSheet, readStore, serialiseStore, LIMITS } from '../src/services/activationSheet.js'

// The sheet from the Livespot dinner and after party (10th-11th December 2026), as the form would send it.
const livespot = () => ({
  reference: 'Q21', title: 'Livespot dinner and after party', eventType: 'Dinner and after party',
  startDate: '2026-12-10', endDate: '2026-12-11', mainDate: '2026-12-11', startTime: '18:00', endTime: '00:00',
  guestsMin: 700, guestsMax: 1000, cars: 300, carPark: { needed: true, multilevel: true, generator: true },
  spaces: ['exhibition-1', 'exhibition-2', 'vip-lounge'], entrances: ['A', 'B'],
  contactName: 'Ife / Somto', contactPhone: '07056660893',
  setupDate: '2026-12-09', overnightSetup: true, powerOn: '16:00', powerOff: '00:00', staffCall: '14:00',
  power: [
    { date: '2026-12-10', spaces: ['exhibition-1'], on: '11:00', off: '19:00' },
    { date: '2026-12-11', spaces: ['exhibition-1', 'exhibition-2'], on: '16:00', off: '00:00' },
    { date: '2026-12-11', spaces: ['vip-lounge'], on: '16:00', off: '00:00' },
  ],
  security: { call: '16:00', briefingDate: '2026-12-10', briefingTime: '12:00', teams: ['bouncers', 'mobile-police', 'lastma'], layoutRequired: true, layoutSent: false },
  technical: { provider: 'third-party', vendor: '' },
  tables: { round: 50, rect: null, seatsPerRound: 10 }, chairs: { source: '', qty: null },
  tearDown: { date: '2026-12-11', time: '00:00', immediate: true },
  authorisedBy: 'Ella', authorisedDate: '2026-12-08', authorisedTime: '21:46',
})

test('a complete sheet is accepted and keeps its meaning', () => {
  const r = readSheet(livespot())
  assert.equal(r.error, undefined)
  assert.equal(r.value.guestsMax, 1000)
  assert.deepEqual(r.value.spaces, ['exhibition-1', 'exhibition-2', 'vip-lounge'])
  assert.equal(r.value.power.length, 3)
  assert.equal(r.value.security.teams.length, 3)
  assert.equal(r.value.tearDown.immediate, true)
})

test('a half-filled sheet can be saved: only the name is required', () => {
  const r = readSheet({ title: '  Draft   event ' })
  assert.equal(r.error, undefined)
  assert.equal(r.value.title, 'Draft event')
  assert.equal(r.value.startDate, '')
  assert.equal(r.value.guestsMax, null)
  assert.deepEqual(r.value.power, [])
  assert.deepEqual(readSheet({ title: '' }).error, 'Give the sheet a name (the event, e.g. "Livespot dinner and after party")')
  assert.ok(readSheet(null).error)
  assert.ok(readSheet([]).error)
})

test('dates and times must be real; "12pm" style text is refused rather than guessed', () => {
  const with_ = (patch) => readSheet({ ...livespot(), ...patch })
  assert.match(with_({ startDate: '2026-02-30' }).error, /real date/)
  assert.match(with_({ startTime: '6pm' }).error, /HH:MM/)
  assert.match(with_({ powerOff: '24:00' }).error, /HH:MM/)
  assert.match(with_({ endDate: '2026-12-09' }).error, /before its start/)
  assert.match(with_({ mainDate: '2026-12-12' }).error, /after the event ends/)
  assert.match(with_({ mainDate: '2026-12-01' }).error, /before the event starts/)
  assert.match(with_({ power: [{ date: '2026-12-10', on: '9', off: '10:00' }] }).error, /Power window 1/)
  assert.match(with_({ security: { call: '16:00', briefingDate: 'tomorrow' } }).error, /briefing date/)
})

test('numbers must be whole and in range; the guest range must be in order', () => {
  const with_ = (patch) => readSheet({ ...livespot(), ...patch })
  assert.match(with_({ guestsMax: 1.5 }).error, /whole number/)
  assert.match(with_({ cars: -1 }).error, /whole number/)
  assert.match(with_({ guestsMin: 'abc' }).error, /whole number/)
  assert.match(with_({ guestsMin: 900, guestsMax: 800 }).error, /lower than the lowest/)
  assert.match(with_({ guestsMax: LIMITS.count + 1 }).error, /whole number/)
  assert.match(with_({ tables: { round: 99999 } }).error, /table numbers/)
  assert.equal(with_({ guestsMin: '', guestsMax: '' }).value.guestsMax, null)
})

test('unknown keys and unknown choices are dropped, text is bounded, nothing executes', () => {
  const r = readSheet({
    ...livespot(), hacked: true, spaces: ['exhibition-1', 'the-moon', 'exhibition-1'], entrances: ['A', 'Z'],
    title: '<img src=x onerror=alert(1)>'.padEnd(500, 'x'), notes: 'a'.repeat(5000),
    security: { ...livespot().security, teams: ['bouncers', 'sniper'] },
  })
  assert.equal(r.error, undefined)
  assert.equal('hacked' in r.value, false)
  assert.deepEqual(r.value.spaces, ['exhibition-1'])
  assert.deepEqual(r.value.entrances, ['A'])
  assert.deepEqual(r.value.security.teams, ['bouncers'])
  assert.ok(r.value.title.length <= 120)
  assert.equal(r.value.notes.length, LIMITS.notes)
  assert.match(readSheet({ ...livespot(), technical: { provider: 'nobody' } }).error, /provider/)
  assert.match(readSheet({ ...livespot(), chairs: { source: 'borrowed' } }).error, /chair source/)
  assert.match(readSheet({ ...livespot(), eventId: 'not-a-uuid' }).error, /linked event/)
})

test('too many power windows are refused', () => {
  const power = Array.from({ length: LIMITS.power + 1 }, () => ({ date: '2026-12-10', spaces: [], on: '10:00', off: '11:00' }))
  assert.match(readSheet({ ...livespot(), power }).error, /Up to 40/)
  assert.match(readSheet({ ...livespot(), power: 'x' }).error, /not valid/)
})

test('the store: reads good sheets, skips damaged ones for display but keeps them for writing, never trusts garbage', () => {
  const good = { id: 'a1', createdAt: 't', updatedAt: 't', ...readSheet(livespot()).value }
  const damaged = { id: 'a2', title: '', startDate: 'nonsense' }
  const text = serialiseStore([good, damaged])
  const s = readStore(text)
  assert.equal(s.unreadable, false)
  assert.equal(s.sheets.length, 1)
  assert.equal(s.rawSheets.length, 2) // the damaged one is carried along, not lost
  assert.equal(readStore('').sheets.length, 0)
  assert.equal(readStore(undefined).unreadable, false)
  assert.equal(readStore('{not json').unreadable, true)
  assert.equal(readStore('{"sheets":"x"}').unreadable, true)
  assert.equal(readStore('[]').unreadable, true)
})
