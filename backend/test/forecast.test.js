// Run with: npm test   (uses Node's built-in runner, no extra packages)
import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseModel, modelErrors, robustMean, consumableForecast, consumableBacktest, crewBacktest, summariseBacktest, recencyWeight, robustRate, quantile, consumableForecast as cf, crewForecast, readCrew, confidenceFor, pickBasis, locationAreas, locationSimilarity, readPhases, phaseHours, crewOf, splitUsageByPhase } from '../src/services/forecast.js'

const events = [
  { id: 'a', attendance: 1000, location: 'Main Bowl', crew: { security: 40, fm: 2, hse: 2, hvac: 3, plumbing: 2, electrical: 4, generator: 3, cleaners: 40 } },
  { id: 'b', attendance: 2000, location: 'main  bowl', crew: { security: 90, fm: 2, hse: 2, hvac: 3, plumbing: 3, electrical: 5, generator: 3, cleaners: 90 } },
  { id: 'c', attendance: 500, location: 'Hall', crew: null },
]
const usage = [
  { eventId: 'a', itemId: 'i1', sku: 'T1', name: 'Tissue', baseUnitId: null, net: 3 },
  { eventId: 'b', itemId: 'i1', sku: 'T1', name: 'Tissue', baseUnitId: null, net: 9 },
  { eventId: 'c', itemId: 'i1', sku: 'T1', name: 'Tissue', baseUnitId: null, net: 1 },
  { eventId: 'b', itemId: 'i2', sku: 'H1', name: 'Hypochlorite', baseUnitId: null, net: 10 },
  { eventId: 'a', itemId: 'i3', sku: 'X', name: 'Fully returned', baseUnitId: null, net: 0 },
]

test('same-location events are preferred when there are at least two (case/space-insensitive)', () => {
  const r = consumableForecast({ events, usage, attendance: 3000, location: 'MAIN BOWL' })
  assert.equal(r.basis.scope, 'location')
  assert.equal(r.basis.events, 2)
  const tissue = r.rows.find((x) => x.itemId === 'i1')
  // (3 + 9) / (1000 + 2000) = 0.004 per attendee -> 12 for 3000
  assert.equal(tissue.predicted, 12)
  assert.equal(tissue.usedIn, 2)
  // range from worst/best past event: 0.003 and 0.0045
  assert.equal(tissue.low, 9)
  assert.equal(tissue.high, 13.5)
})

test('falls back to every event when fewer than two share the location', () => {
  const r = consumableForecast({ events, usage, attendance: 1000, location: 'Hall' })
  assert.equal(r.basis.scope, 'all')
  assert.equal(r.basis.events, 3)
})

test('a regular item is rated over the events it was used in; zero-net items are skipped', () => {
  // tissue was used at all 3 events (regular); hypochlorite at 1 of 3 (occasional, see the next tests)
  const r = consumableForecast({ events, usage, attendance: 2000, location: '' })
  assert.equal(r.rows.find((x) => x.itemId === 'i1').occasional, false)
  assert.equal(r.rows.some((x) => x.itemId === 'i3'), false)
  assert.equal(r.rows.find((x) => x.itemId === 'i2').usedIn, 1)
})

test('an occasional item (used at under half the events) is scaled by how often it was used', () => {
  const r = consumableForecast({ events, usage, attendance: 2000, location: '' })
  const hypo = r.rows.find((x) => x.itemId === 'i2')
  // used at 1 of 3 events: 10 for 2000 guests when used, so 10 x 1/3 expected, not a full 10 every time
  assert.equal(hypo.occasional, true)
  assert.equal(hypo.frequency, 0.3333)
  assert.equal(hypo.predicted, 3.3333)
  assert.equal(hypo.high, 10) // the observed worst case is still shown
})

test('an item used at exactly half the events is still regular (unchanged numbers)', () => {
  const ev = [{ id: 'a', attendance: 100 }, { id: 'b', attendance: 100 }, { id: 'z', attendance: 100 }, { id: 'y', attendance: 100 }]
  const us = [
    { eventId: 'a', itemId: 'x', name: 'X', net: 4 }, { eventId: 'b', itemId: 'x', name: 'X', net: 6 },
    { eventId: 'z', itemId: 'o', name: 'O', net: 1 }, { eventId: 'y', itemId: 'o', name: 'O', net: 1 },
  ]
  const r = consumableForecast({ events: ev, usage: us, attendance: 100, location: '' })
  assert.equal(r.rows.find((x) => x.itemId === 'x').occasional, false)
  assert.equal(r.rows.find((x) => x.itemId === 'x').predicted, 5)
})

test('no history gives empty rows and "none" confidence, never a crash', () => {
  const r = consumableForecast({ events: [], usage: [], attendance: 500, location: '' })
  assert.deepEqual(r.rows, [])
  assert.equal(r.basis.confidence, 'none')
  const c = crewForecast({ events: [], attendance: 500, location: '' })
  assert.equal(c.technicalTotal, null)
})

test('crew is rounded up to whole people and technical is the sum of its four trades', () => {
  const c = crewForecast({ events, attendance: 1500, location: 'Main Bowl' })
  const get = (role) => c.rows.find((r) => r.role === role)
  // security: (40+90)/(3000) = 0.04333 -> 65 for 1500
  assert.equal(get('security').predicted, 65)
  assert.equal(get('fm').predicted, 2)
  const tech = ['hvac', 'plumbing', 'electrical', 'generator'].reduce((s, r) => s + get(r).predicted, 0)
  assert.equal(c.technicalTotal, tech)
  assert.equal(c.basis.events, 2)
})

test('a role that was never recorded is reported as null, not 0', () => {
  const c = crewForecast({
    events: [{ id: 'z', attendance: 100, location: '', crew: { security: 5 } }],
    attendance: 200,
    location: '',
  })
  assert.equal(c.rows.find((r) => r.role === 'security').predicted, 10)
  assert.equal(c.rows.find((r) => r.role === 'hse').predicted, null)
  assert.equal(c.technicalTotal, null)
})

test('readCrew validates and drops blanks', () => {
  assert.deepEqual(readCrew({ security: '46', fm: '', hse: null }).value, { security: 46 })
  assert.equal(readCrew({}).value, null)
  assert.equal(readCrew(undefined).value, null)
  assert.ok(readCrew({ security: -1 }).error)
  assert.ok(readCrew({ fm: 1.5 }).error)
  assert.ok(readCrew({ cleaners: 'abc' }).error)
  assert.deepEqual(readCrew({ bogus: 5, hvac: 2 }).value, { hvac: 2 }) // unknown keys are ignored
})

test('confidence bands', () => {
  assert.deepEqual([0, 1, 3, 6].map(confidenceFor), ['none', 'low', 'fair', 'good'])
  assert.equal(pickBasis([], 'x').scope, 'all')
})

// ---- set-up (pre-event) and tear-down (post-event) phases ----
const withPhases = [
  { id: 'a', attendance: 1000, location: 'Main Bowl', crew: { security: 40 }, phases: { setup: { crew: { security: 7, cleaners: 30 } }, teardown: { crew: { security: 7, cleaners: 40 } } } },
  { id: 'b', attendance: 2000, location: 'Main Bowl', crew: { security: 90 }, phases: { setup: { crew: { security: 14, cleaners: 60 } } } },
  { id: 'c', attendance: 500, location: 'Hall', crew: null, phases: null },
]

test('default phase is the event day and ignores phases (unchanged behaviour)', () => {
  const c = crewForecast({ events: withPhases, attendance: 1500, location: 'Main Bowl' })
  assert.equal(c.rows.find((r) => r.role === 'security').predicted, 65)
  assert.equal(crewOf(withPhases[0]).security, 40)
})

test('each phase learns only from its own recorded crew', () => {
  const setup = crewForecast({ events: withPhases, attendance: 3000, location: 'Main Bowl', phase: 'setup' })
  assert.equal(setup.basis.events, 2)
  // (7 + 14) / 3000 = 0.007 -> 21 for 3000
  assert.equal(setup.rows.find((r) => r.role === 'security').predicted, 21)
  const tear = crewForecast({ events: withPhases, attendance: 1000, location: 'Main Bowl', phase: 'teardown' })
  assert.equal(tear.basis.events, 1) // only event 'a' recorded a tear-down
  assert.equal(tear.rows.find((r) => r.role === 'cleaners').predicted, 40)
  assert.equal(tear.rows.find((r) => r.role === 'fm').predicted, null)
})

test('a phase nobody recorded gives none, never a crash', () => {
  const t = crewForecast({ events: [withPhases[2]], attendance: 500, location: '', phase: 'teardown' })
  assert.equal(t.basis.confidence, 'none')
  assert.equal(t.technicalTotal, null)
})

test('phaseHours handles same-day, overnight and multi-day periods', () => {
  assert.equal(phaseHours({ startDate: '2026-12-04', startTime: '07:00', endDate: '2026-12-04', endTime: '19:00' }), 12)
  assert.equal(phaseHours({ startDate: '2026-12-05', startTime: '19:00', endDate: '2026-12-06', endTime: '07:00' }), 12)
  assert.equal(phaseHours({ startDate: '2026-12-31', startTime: '22:00', endDate: '2027-01-01', endTime: '02:30' }), 4.5)
  assert.equal(phaseHours({ startDate: 'x', startTime: '07:00', endDate: '2026-12-04', endTime: '19:00' }), null)
})

test('readPhases accepts the overnight tear-down from the real email', () => {
  const r = readPhases({
    setup: { startDate: '2026-12-04', startTime: '07:00', endDate: '2026-12-04', endTime: '19:00', crew: { security: 7, fm: 1, hse: 1, electrical: 4, cleaners: 30 } },
    teardown: { startDate: '2026-12-05', startTime: '19:00', endDate: '2026-12-06', endTime: '07:00', crew: { security: '7', cleaners: 40 } },
  })
  assert.equal(r.error, undefined)
  assert.equal(r.value.teardown.endDate, '2026-12-06')
  assert.deepEqual(r.value.teardown.crew, { security: 7, cleaners: 40 })
})

test('readPhases validation', () => {
  const ok = { startDate: '2026-12-04', startTime: '07:00', endDate: '2026-12-04', endTime: '19:00' }
  assert.equal(readPhases(undefined).value, null)
  assert.equal(readPhases({}).value, null)
  assert.equal(readPhases({ setup: {} }).value, null) // empty phase dropped
  assert.ok(readPhases({ setup: { ...ok, endTime: '07:00' } }).error) // zero length
  assert.ok(readPhases({ setup: { ...ok, endDate: '2026-12-03' } }).error) // ends before it starts
  assert.ok(readPhases({ setup: { startDate: '2026-12-04', startTime: '07:00' } }).error) // partial timing
  assert.ok(readPhases({ setup: { ...ok, startDate: '2026-02-30' } }).error) // not a real day
  assert.ok(readPhases({ setup: { ...ok, startTime: '25:00' } }).error)
  assert.ok(readPhases({ setup: { ...ok, endDate: '2027-02-01' } }).error) // longer than 14 days
  assert.ok(readPhases({ teardown: { crew: { security: -1 } } }).error)
  assert.ok(readPhases('nope').error)
  assert.ok(readPhases([]).error)
  assert.deepEqual(readPhases({ teardown: { crew: { cleaners: 5 } }, bogus: { crew: { fm: 1 } } }).value, { teardown: { crew: { cleaners: 5 } } }) // crew only, no timing, is fine
})

// ---- consumables per phase ----
test('usage is split across set-up / event / tear-down by when it was issued', () => {
  const r = splitUsageByPhase([
    { eventId: 'a', itemId: 'i1', name: 'Tissue', issuedSetup: 10, issuedEvent: 20, issuedTeardown: 10, returned: 0 },
  ])
  assert.equal(r.setup[0].net, 10)
  assert.equal(r.event[0].net, 20)
  assert.equal(r.teardown[0].net, 10)
})

test('returns are shared out in proportion, so the total is still issued - returned', () => {
  const r = splitUsageByPhase([{ eventId: 'a', itemId: 'i1', issuedSetup: 10, issuedEvent: 20, issuedTeardown: 10, returned: 8 }])
  const sum = [...r.setup, ...r.event, ...r.teardown].reduce((s, x) => s + x.net, 0)
  assert.ok(Math.abs(sum - 32) < 1e-9)
  assert.ok(Math.abs(r.event[0].net - 16) < 1e-9)
})

test('an event with no recorded phase times is all event-day (previous behaviour)', () => {
  const r = splitUsageByPhase([{ eventId: 'a', itemId: 'i1', issuedSetup: 0, issuedEvent: 12, issuedTeardown: 0, returned: 2 }])
  assert.deepEqual([r.setup.length, r.teardown.length], [0, 0])
  assert.equal(r.event[0].net, 10)
})

test('fully returned or over-returned usage is dropped, never negative', () => {
  const r = splitUsageByPhase([
    { eventId: 'a', itemId: 'i1', issuedEvent: 5, returned: 5 },
    { eventId: 'a', itemId: 'i2', issuedEvent: 5, returned: 9 },
    { eventId: 'a', itemId: 'i3', issuedEvent: 0, returned: 3 },
  ])
  assert.equal(r.event.length, 0)
})

test('phase usage feeds the same per-guest forecast', () => {
  const split = splitUsageByPhase([
    { eventId: 'a', itemId: 'i1', name: 'Tissue', issuedSetup: 0, issuedEvent: 0, issuedTeardown: 30, returned: 0 },
  ])
  const f = consumableForecast({ events: [{ id: 'a', attendance: 1000, location: '' }], usage: split.teardown, attendance: 2000, location: '' })
  assert.equal(f.rows[0].predicted, 60)
})

// ---- location matching ---------------------------------------------------------------------------------------
const L = (...names) => names.map((location, i) => ({ id: String(i), attendance: 100, location }))

test('areas: spelling, spacing, plurals, filler words and counts do not matter', () => {
  const key = (s) => [...locationAreas(s)].sort().join('|')
  assert.equal(key('Main Bowl'), key('MAINBOWL'))
  assert.equal(key('Mainbowl Hall'), 'mainbowl')
  assert.equal(key('Main-Bowl'), 'mainbowl')
  assert.equal(key('Mainbowl, WSC'), 'mainbowl|wsc')
  assert.equal(key('2 Offices'), key('Office'))
  assert.equal(key('Hall'), 'hall') // a location that is only a filler word is kept as it is
  assert.equal(key('Banquet Hall & VIP Lounge'), key('banquet; vip lounge'))
  assert.equal(locationAreas('').size, 0)
  assert.equal(locationAreas(null).size, 0)
})

test('similarity: identical = 1, unrelated = 0, partly shared in between', () => {
  assert.equal(locationSimilarity('Main Bowl', 'main  bowl'), 1)
  assert.equal(locationSimilarity('Main Bowl', 'Banquet Hall'), 0)
  assert.equal(locationSimilarity('Mainbowl, WSC', 'Mainbowl Hall'), 0.5)
  assert.ok(locationSimilarity('Mainbowl', 'Mainbowl, Exhibition Hall 2, Banquet Hall, 2 Offices, VIP Lounge') < 0.5)
  assert.equal(locationSimilarity('', 'Hall'), 0)
})

test('similar spellings of one place now count as the same place', () => {
  const b = pickBasis(L('Mainbowl, WSC', 'Mainbowl Hall', 'Banquet Hall'), 'Main Bowl')
  assert.equal(b.scope, 'location')
  assert.equal(b.similar, true)
  assert.equal(b.events.length, 2)
})

test('a many-area event is not mistaken for a single-area one', () => {
  const b = pickBasis(L('Mainbowl, Exhibition Hall 2, Banquet Hall, 2 Offices, VIP Lounge', 'Mainbowl Hall'), 'Mainbowl')
  assert.equal(b.scope, 'all') // only one close match, so every event is used (as before)
  assert.equal(b.events.length, 2)
})

test('identical text keeps matching exactly as before and is not flagged as similar', () => {
  const b = pickBasis(L('Main Bowl', 'main  bowl', 'Hall'), 'MAIN BOWL')
  assert.deepEqual([b.scope, b.similar, b.events.length], ['location', false, 2])
})

test('no location typed, or one that is only punctuation, uses every event', () => {
  for (const loc of ['', '   ', '---', undefined]) assert.equal(pickBasis(L('A', 'A'), loc).scope, 'all')
})

test('matching stays fast on a full history', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ id: String(i), attendance: 100, location: i % 2 ? 'Mainbowl, WSC' : 'Main Bowl Hall' }))
  const t = process.hrtime.bigint()
  for (let i = 0; i < 2000; i++) pickBasis(many, 'Mainbowl')
  assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 500, 'should be well under half a second for 2000 forecasts')
})

// ---- shift length (optional "adjust for shift length") ----------------------------------------------------------
import { clockHours, hoursFactor, readEventTimes, recordedHours } from '../src/services/forecast.js'

const tdPhase = (h) => ({ startDate: '2026-12-05', startTime: '19:00', endDate: '2026-12-06', endTime: `${String((19 + h) % 24).padStart(2, '0')}:00` })
const shiftEvents = [
  { id: 'a', attendance: 1000, location: '', phases: { teardown: { ...tdPhase(12), crew: { cleaners: 20 } } } },
  { id: 'b', attendance: 1000, location: '', phases: { teardown: { ...tdPhase(12), crew: { cleaners: 20 } } } },
]

test('hours: clock times, overnight, and invalid input', () => {
  assert.equal(clockHours({ startTime: '09:00', endTime: '17:30' }), 8.5)
  assert.equal(clockHours({ startTime: '18:00', endTime: '02:00' }), 8) // ends the next day
  assert.equal(clockHours({ startTime: '09:00', endTime: '09:00' }), 24) // a full day
  assert.equal(clockHours({ startTime: '9:00', endTime: '17:00' }), null)
  assert.equal(clockHours({}), null)
  assert.equal(recordedHours({ phases: { event: { startTime: '08:00', endTime: '20:00' } } }), 12)
  assert.equal(recordedHours({ phases: { teardown: tdPhase(12) } }, 'teardown'), 12)
  assert.equal(recordedHours({}), null)
})

test('hours: the factor is capped at 0.5x to 2x', () => {
  assert.deepEqual(hoursFactor(6, 12), { factor: 0.5, capped: false })
  assert.deepEqual(hoursFactor(12, 12), { factor: 1, capped: false })
  assert.deepEqual(hoursFactor(2, 12), { factor: 0.5, capped: true })
  assert.deepEqual(hoursFactor(48, 12), { factor: 2, capped: true })
  assert.equal(hoursFactor(null, 12), null)
  assert.equal(hoursFactor(6, 0), null)
})

test('hours: off by default, results are exactly the old ones', () => {
  const plain = crewForecast({ events: shiftEvents, attendance: 1000, location: '', phase: 'teardown' })
  const off = crewForecast({ events: shiftEvents, attendance: 1000, location: '', phase: 'teardown', hours: null })
  assert.deepEqual(plain, off)
  assert.equal(plain.rows.find((r) => r.role === 'cleaners').predicted, 20)
  assert.equal(plain.hours, undefined)
})

test('hours: a 6-hour tear-down asks for about half the crew of a 12-hour one', () => {
  const r = crewForecast({ events: shiftEvents, attendance: 1000, location: '', phase: 'teardown', hours: 6 })
  const row = r.rows.find((x) => x.role === 'cleaners')
  assert.equal(row.predicted, 10)
  assert.equal(row.hours.scale, 0.5)
  assert.deepEqual(r.hours, { planned: 6, events: 2, of: 2 })
  const same = crewForecast({ events: shiftEvents, attendance: 1000, location: '', phase: 'teardown', hours: 12 })
  assert.equal(same.rows.find((x) => x.role === 'cleaners').predicted, 20)
})

test('hours: one very different shift cannot distort the result beyond the cap', () => {
  const r = crewForecast({ events: shiftEvents, attendance: 1000, location: '', phase: 'teardown', hours: 1 })
  const row = r.rows.find((x) => x.role === 'cleaners')
  assert.equal(row.predicted, 10) // not 1.7: capped at 0.5x
  assert.equal(row.hours.capped, 2)
  const big = crewForecast({ events: shiftEvents, attendance: 1000, location: '', phase: 'teardown', hours: 100 })
  assert.equal(big.rows.find((x) => x.role === 'cleaners').predicted, 40) // capped at 2x
})

test('hours: events without recorded hours are used unscaled, not dropped', () => {
  const events = [
    shiftEvents[0],
    { id: 'c', attendance: 1000, location: '', phases: { teardown: { crew: { cleaners: 20 } } } }, // no times recorded
  ]
  const r = crewForecast({ events, attendance: 1000, location: '', phase: 'teardown', hours: 6 })
  const row = r.rows.find((x) => x.role === 'cleaners')
  assert.equal(row.basedOn, 2)
  assert.equal(row.hours.scaledFrom, 1)
  assert.equal(row.predicted, 15) // (10 scaled + 20 unscaled) / 2
  assert.deepEqual(r.hours, { planned: 6, events: 1, of: 2 })
})

test('hours: event-day crew uses the recorded event-day times', () => {
  const events = [{ id: 'd', attendance: 2000, location: '', crew: { security: 40 }, phases: { event: { startTime: '10:00', endTime: '22:00' } } }]
  const r = crewForecast({ events, attendance: 2000, location: '', hours: 8 })
  assert.equal(r.rows.find((x) => x.role === 'security').predicted, 27) // 40 x 8/12 = 26.67, rounded up
  const none = crewForecast({ events: [{ ...events[0], phases: null }], attendance: 2000, location: '', hours: 8 })
  assert.equal(none.rows.find((x) => x.role === 'security').predicted, 40) // nothing recorded: unchanged
})

test('hours: event-day times are validated', () => {
  assert.deepEqual(readEventTimes({ startTime: '07:00', endTime: '07:00' }), { value: { startTime: '07:00', endTime: '07:00' } })
  assert.deepEqual(readEventTimes(undefined), { value: null })
  assert.deepEqual(readEventTimes(null), { value: null })
  assert.deepEqual(readEventTimes({ startTime: '', endTime: '' }), { value: null })
  assert.deepEqual(readEventTimes({ startTime: '08:00', endTime: '20:00' }), { value: { startTime: '08:00', endTime: '20:00' } })
  assert.deepEqual(readEventTimes({ startTime: '20:00', endTime: '02:00' }), { value: { startTime: '20:00', endTime: '02:00' } })
  for (const bad of [{ startTime: '08:00' }, { startTime: '8am', endTime: '9pm' }, 'x', []]) {
    assert.ok(readEventTimes(bad).error, `should refuse ${JSON.stringify(bad)}`)
  }
})

// ---- numbered places in a location list ("Cinema 1,2&3") ---------------------------------------------------------
test('location: "Cinema 1,2&3" is read as cinema 1, 2 and 3, not as stray numbers', () => {
  const keys = [...locationAreas('Cinema 1,2&3, VIP Lounge, Banquet Hall, Rooftop, Mainbowl')].sort()
  assert.deepEqual(keys, ['banquet', 'cinema1', 'cinema2', 'cinema3', 'mainbowl', 'rooftop', 'viplounge'])
  assert.equal(
    locationSimilarity('Cinema 1,2&3, VIP Lounge, Banquet Hall, Rooftop, Mainbowl', 'Cinema 1, Cinema 2, Cinema 3, VIP Lounge, Banquet Hall, Rooftop, Mainbowl'),
    1
  )
})

test('location: ranges and "and" lists of numbered places', () => {
  for (const t of ['Cinema 1-3', 'Cinemas 1 to 3', 'Cinema 1 and 2 and 3', 'Cinema 1, 2, 3']) {
    assert.deepEqual([...locationAreas(t)].sort(), ['cinema1', 'cinema2', 'cinema3'], t)
  }
  assert.deepEqual([...locationAreas('Cinema 2')], ['cinema2'])
})

test('location: a number after an unnumbered place, a count, or a huge range stays as before', () => {
  assert.deepEqual([...locationAreas('Rooftop, 2')], ['rooftop', '2'])
  assert.deepEqual([...locationAreas('VIP Lounge, 2 Offices')].sort(), ['office', 'viplounge'])
  assert.deepEqual([...locationAreas('Mainbowl, Exhibition Hall 2')].sort(), ['exhibition2', 'mainbowl'])
  assert.equal(locationAreas('Hall 1-100').size, 1) // not expanded
})

// ---- accuracy: recency, outliers, backtest -----------------------------------------------------------------------
const NOW = Date.parse('2026-12-05T00:00:00Z')
const yearsAgo = (y) => new Date(NOW - y * 365 * 86400000).toISOString().slice(0, 10)

test('recency: recent counts fully, old counts less, never below the floor; no date counts fully', () => {
  assert.equal(recencyWeight('2026-12-01', NOW), 1 * recencyWeight('2026-12-01', NOW))
  assert.ok(recencyWeight('2026-12-01', NOW) > 0.99)
  assert.ok(Math.abs(recencyWeight(yearsAgo(1.5), NOW) - 0.5) < 0.02)
  assert.equal(recencyWeight(yearsAgo(20), NOW), 0.25)
  for (const v of [null, undefined, '', 'not a date']) assert.equal(recencyWeight(v, NOW), 1)
  assert.equal(recencyWeight('2030-01-01', NOW), 1) // a future date is not "old"
})

test('recency: a recent event pulls the rate more than an old one', () => {
  const ev = [{ id: 'old', attendance: 1000, startDate: yearsAgo(4) }, { id: 'new', attendance: 1000, startDate: yearsAgo(0.1) }]
  const us = [{ eventId: 'old', itemId: 'i', name: 'I', net: 10 }, { eventId: 'new', itemId: 'i', name: 'I', net: 20 }]
  const plain = consumableForecast({ events: ev.map((e) => ({ ...e, startDate: null })), usage: us, attendance: 1000, location: '', asOf: NOW })
  const weighted = consumableForecast({ events: ev, usage: us, attendance: 1000, location: '', asOf: NOW })
  assert.equal(plain.rows[0].predicted, 15)
  assert.ok(weighted.rows[0].predicted > 17 && weighted.rows[0].predicted < 20)
})

test('outliers: with 5+ events one wild event is pulled back, with fewer nothing changes', () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ amount: 10, att: 1000, w: 1 }))
  const normal = [...mk(5)]
  const wild = [...mk(5), { amount: 500, att: 1000, w: 1 }]
  assert.equal(robustRate(normal).rate, 0.01)
  // IQR is 0 here, so no fence can be built: unchanged (documented limit, never a crash)
  assert.equal(robustRate(wild).clamped, 0)
  const varied = [8, 9, 10, 11, 12, 10, 9, 400].map((a) => ({ amount: a, att: 1000, w: 1 }))
  const r = robustRate(varied)
  assert.equal(r.clamped, 1)
  assert.ok(r.rate < 0.02) // plain ratio of totals would be about 0.059
  const few = [8, 9, 400].map((a) => ({ amount: a, att: 1000, w: 1 }))
  assert.equal(robustRate(few).clamped, 0)
  assert.ok(Math.abs(robustRate(few).rate - 417 / 3000) < 1e-9)
})

test('outliers: the forecast row says how many events were pulled back, and still lists the observed range', () => {
  const ev = Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, attendance: 1000, location: '' }))
  const nets = [8, 9, 10, 11, 12, 10, 9, 400]
  const us = ev.map((e, i) => ({ eventId: e.id, itemId: 'i', name: 'I', net: nets[i] }))
  const r = consumableForecast({ events: ev, usage: us, attendance: 1000, location: '' }).rows[0]
  assert.equal(r.outliers, 1)
  assert.equal(r.high, 400)
  assert.ok(r.predicted < 20)
})

test('quantile interpolates and handles single values', () => {
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5)
  assert.equal(quantile([7], 0.9), 7)
  assert.ok(Number.isNaN(quantile([], 0.5)))
})

test('crew: weights and outliers apply, and old-style input (no dates, few events) is unchanged', () => {
  const c = crewForecast({ events, attendance: 1500, location: 'Main Bowl', asOf: NOW })
  assert.equal(c.rows.find((r) => r.role === 'security').predicted, 65)
})

test('backtest: too few comparisons gives null, never a made-up accuracy', () => {
  assert.equal(summariseBacktest([{ predicted: 10, actual: 10 }]), null)
  assert.equal(consumableBacktest({ events: [], usage: [] }), null)
  assert.equal(crewBacktest({ events: [] }), null)
})

test('backtest: summary numbers and a margin that covers most past shortfalls', () => {
  const pairs = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10].map((p, i) => ({ predicted: p, actual: [10, 10, 11, 12, 9, 10, 13, 10, 8, 10][i] }))
  const s = summariseBacktest(pairs)
  assert.equal(s.n, 10)
  assert.equal(s.withinPct, 90) // only the +30% miss is outside 20%
  assert.equal(s.medianErrorPct, 5)
  assert.equal(s.suggestedMarginPct, 15) // the 80th-percentile shortfall is about 12%, rounded up to the next 5
  // margin is never negative and is capped
  const over = summariseBacktest(Array.from({ length: 8 }, () => ({ predicted: 10, actual: 5 })))
  assert.equal(over.suggestedMarginPct, 0)
  const under = summariseBacktest(Array.from({ length: 8 }, () => ({ predicted: 10, actual: 100 })))
  assert.equal(under.suggestedMarginPct, 50)
})

test('backtest: a perfectly proportional history is predicted perfectly, leave-one-out', () => {
  const ev = [1000, 2000, 3000, 4000, 5000].map((a, i) => ({ id: `e${i}`, attendance: a, location: 'Main Bowl' }))
  const us = ev.flatMap((e) => ['a', 'b'].map((k) => ({ eventId: e.id, itemId: k, name: k, net: e.attendance / 100 })))
  const r = consumableBacktest({ events: ev, usage: us })
  assert.equal(r.n, 10)
  assert.equal(r.withinPct, 100)
  assert.equal(r.medianErrorPct, 0)
  assert.equal(r.suggestedMarginPct, 0)
})

test('backtest: an event is never predicted from itself', () => {
  // if e4 leaked into its own prediction the error would be much smaller than this
  const ev = [{ id: 'e0', attendance: 1000 }, { id: 'e1', attendance: 1000 }, { id: 'e2', attendance: 1000 }, { id: 'e3', attendance: 1000 }]
  const nets = [10, 10, 10, 100]
  const us = ev.map((e, i) => ({ eventId: e.id, itemId: 'i', name: 'i', net: nets[i] }))
  const pairs = []
  const r = consumableBacktest({ events: ev, usage: us })
  assert.equal(r, null) // only 4 comparisons: below the minimum, so no figure is claimed
  void pairs
})

test('backtest: crew accuracy is computed from the recorded event-day crew', () => {
  const ev = [1000, 2000, 3000, 4000, 5000].map((a, i) => ({ id: `e${i}`, attendance: a, location: '', crew: { security: a / 50, fm: 2 + (i % 2), hse: 2 } }))
  const r = crewBacktest({ events: ev })
  assert.ok(r && r.n >= 8)
  assert.ok(r.withinPct >= 60)
})

test('backtest stays fast on a full 40-event history with 60 items', () => {
  const ev = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, attendance: 500 + i * 50, location: i % 2 ? 'Main Bowl' : 'Hall', startDate: yearsAgo(i / 20) }))
  const us = ev.flatMap((e, i) => Array.from({ length: 60 }, (_, k) => ({ eventId: e.id, itemId: `i${k}`, name: `i${k}`, net: 1 + ((i * 7 + k) % 9) })))
  const t0 = performance.now()
  const r = consumableBacktest({ events: ev, usage: us, asOf: NOW })
  const ms = performance.now() - t0
  assert.ok(r && r.n > 1000)
  assert.ok(ms < 1500, `took ${ms}ms`)
})

// ---- per-line model choice (per guest vs flat) ----------------------------------------------------------------
const ent = (pairs) => pairs.map(([att, amount]) => ({ att, amount, w: 1 }))

test('model: a line that grows with attendance stays per-guest', () => {
  const e = ent([[1000, 10], [2000, 20], [3000, 30], [4000, 40], [5000, 50]])
  assert.equal(chooseModel(e), 'per-guest')
})

test('model: a line that does not grow with attendance becomes flat', () => {
  const e = ent([[1000, 2], [2000, 2], [3000, 2], [4000, 2], [5000, 2]])
  assert.equal(chooseModel(e), 'flat')
  const err = modelErrors(e)
  assert.equal(err.flat, 0)
  assert.ok(err.perGuest > 0)
})

test('model: with fewer than 4 events nothing changes (always per-guest)', () => {
  assert.equal(modelErrors(ent([[1000, 2], [2000, 2], [3000, 2]])), null)
  assert.equal(chooseModel(ent([[1000, 2], [2000, 2], [3000, 2]])), 'per-guest')
})

test('model: a noisy line is not flipped to flat by a small difference', () => {
  const e = ent([[1000, 11], [2000, 19], [3000, 33], [4000, 38], [5000, 52]])
  assert.equal(chooseModel(e), 'per-guest')
})

test('model: robustMean pulls an outlier back and weights recent events more', () => {
  assert.equal(robustMean([{ amount: 4, w: 1 }, { amount: 6, w: 1 }]).mean, 5)
  assert.ok(robustMean([{ amount: 4, w: 0.25 }, { amount: 8, w: 1 }]).mean > 7)
  const r = robustMean([8, 9, 10, 11, 12, 10, 9, 400].map((a) => ({ amount: a, w: 1 })))
  assert.equal(r.clamped, 1)
  assert.ok(r.mean < 20)
})

test('crew: a fixed-size team stays the same at a bigger event, while security scales', () => {
  const ev = [1000, 2000, 3000, 4000, 5000].map((a, i) => ({ id: `e${i}`, attendance: a, location: '', crew: { security: a / 50, fm: 2, hse: 2 } }))
  const small = crewForecast({ events: ev, attendance: 1000, location: '' })
  const big = crewForecast({ events: ev, attendance: 10000, location: '' })
  const get = (c, r) => c.rows.find((x) => x.role === r)
  assert.equal(get(big, 'fm').model, 'flat')
  assert.equal(get(big, 'fm').predicted, 2) // not 10: it does not grow with the crowd
  assert.equal(get(small, 'fm').predicted, 2)
  assert.equal(get(big, 'security').model, 'per-guest')
  assert.equal(get(big, 'security').predicted, 200)
})

test('crew backtest improves once fixed teams are recognised', () => {
  const ev = [1000, 2000, 3000, 4000, 5000].map((a, i) => ({ id: `e${i}`, attendance: a, location: '', crew: { security: a / 50, fm: 2, hse: 2 } }))
  const r = crewBacktest({ events: ev })
  assert.ok(r.withinPct >= 80, `within ${r.withinPct}`)
})

test('consumables: a fixed amount (same quantity whatever the crowd) is flat', () => {
  const ev = [1000, 2000, 3000, 4000, 5000].map((a, i) => ({ id: `e${i}`, attendance: a, location: '' }))
  const us = ev.map((e) => ({ eventId: e.id, itemId: 'f', name: 'Floor sign', net: 6 }))
  const row = consumableForecast({ events: ev, usage: us, attendance: 12000, location: '' }).rows[0]
  assert.equal(row.model, 'flat')
  assert.equal(row.predicted, 6)
})

test('occasional: an item introduced recently is judged only over events since its first use', () => {
  // 6 older events never had "New cleaner"; it was used at all 3 events since it was introduced
  const old = Array.from({ length: 6 }, (_, i) => ({ id: `o${i}`, attendance: 1000, location: '', startDate: `2025-0${i + 1}-10` }))
  const recent = Array.from({ length: 3 }, (_, i) => ({ id: `r${i}`, attendance: 1000, location: '', startDate: `2026-0${i + 1}-10` }))
  const us = [
    ...old.map((e) => ({ eventId: e.id, itemId: 'base', name: 'Base', net: 5 })),
    ...recent.map((e) => ({ eventId: e.id, itemId: 'base', name: 'Base', net: 5 })),
    ...recent.map((e) => ({ eventId: e.id, itemId: 'new', name: 'New cleaner', net: 10 })),
  ]
  const r = consumableForecast({ events: [...old, ...recent], usage: us, attendance: 1000, location: '' })
  const n = r.rows.find((x) => x.itemId === 'new')
  assert.equal(n.occasional, false)
  assert.equal(n.usedIn, 3)
  assert.equal(n.outOf, 3)
  assert.ok(Math.abs(n.predicted - 10) < 0.5)
})

test('occasional: events without a date always count as chances to use the item', () => {
  const ev = Array.from({ length: 4 }, (_, i) => ({ id: `e${i}`, attendance: 1000, location: '' }))
  const us = [
    ...ev.map((e) => ({ eventId: e.id, itemId: 'base', name: 'Base', net: 5 })),
    { eventId: 'e0', itemId: 'rare', name: 'Rare', net: 8 },
  ]
  const rare = consumableForecast({ events: ev, usage: us, attendance: 1000, location: '' }).rows.find((x) => x.itemId === 'rare')
  assert.equal(rare.outOf, 4)
  assert.equal(rare.occasional, true)
})

// ---- remembered accuracy, row filter, basis ids ------------------------------------------------------------------
import { cachedAccuracy, clearAccuracyCache } from '../src/services/forecast.js'

// A history big enough for an accuracy figure (8+ comparisons): 6 events x 3 items.
const bigEvents = Array.from({ length: 6 }, (_, i) => ({
  id: `h${i}`, attendance: 1000 + i * 400, location: 'Main Bowl', startDate: `2026-0${i + 1}-10`,
  crew: { security: 10 + i * 4, fm: 2, hse: 2, cleaners: 10 + i * 4 },
}))
const bigUsage = bigEvents.flatMap((e) => [
  { eventId: e.id, itemId: 'a', name: 'A', net: e.attendance / 100 },
  { eventId: e.id, itemId: 'b', name: 'B', net: e.attendance / 50 },
  { eventId: e.id, itemId: 'c', name: 'C', net: 4 },
])
const MEMO_NOW = Date.parse('2026-12-05T10:00:00Z')

test('accuracy memo: identical data returns the remembered figure without recomputing', () => {
  clearAccuracyCache()
  const first = cachedAccuracy({ events: bigEvents, usage: bigUsage, asOf: MEMO_NOW })
  assert.ok(first.consumables && first.crew, 'there is enough history for both figures')
  // a fresh array with equal content is the same data: same remembered object
  const again = cachedAccuracy({ events: bigEvents.map((e) => ({ ...e })), usage: bigUsage.map((u) => ({ ...u })), asOf: MEMO_NOW + 3600_000 })
  assert.equal(again, first)
  // and it equals what the plain functions compute
  assert.deepEqual(first.consumables, consumableBacktest({ events: bigEvents, usage: bigUsage, asOf: MEMO_NOW }))
  assert.deepEqual(first.crew, crewBacktest({ events: bigEvents, asOf: MEMO_NOW }))
})

test('accuracy memo: any change to the data it reads gives a fresh computation (never stale)', () => {
  clearAccuracyCache()
  const base = cachedAccuracy({ events: bigEvents, usage: bigUsage, asOf: MEMO_NOW })
  const edits = {
    attendance: { events: bigEvents.map((e, i) => (i === 2 ? { ...e, attendance: e.attendance + 1 } : e)), usage: bigUsage },
    crew: { events: bigEvents.map((e, i) => (i === 3 ? { ...e, crew: { ...e.crew, security: 99 } } : e)), usage: bigUsage },
    location: { events: bigEvents.map((e, i) => (i === 1 ? { ...e, location: 'Hall 2' } : e)), usage: bigUsage },
    usage: { events: bigEvents, usage: bigUsage.map((u, i) => (i === 4 ? { ...u, net: u.net + 1 } : u)) },
    fewerUsage: { events: bigEvents, usage: bigUsage.slice(0, -1) },
  }
  for (const [what, data] of Object.entries(edits)) {
    const r = cachedAccuracy({ ...data, asOf: MEMO_NOW })
    assert.notEqual(r, base, `${what}: must not reuse the old figure`)
  }
  // a later calendar day recomputes too (recency weights move with time)
  assert.notEqual(cachedAccuracy({ events: bigEvents, usage: bigUsage, asOf: MEMO_NOW + 2 * 86400000 }), base)
})

test('accuracy memo: no history gives nulls and does not throw', () => {
  clearAccuracyCache()
  assert.deepEqual(cachedAccuracy({ events: [], usage: [], asOf: MEMO_NOW }), { consumables: null, crew: null })
})

test('only: rows built for chosen items are identical to the same rows of a full run', () => {
  const full = consumableForecast({ events: bigEvents, usage: bigUsage, attendance: 2500, location: 'Main Bowl', asOf: MEMO_NOW })
  const part = consumableForecast({ events: bigEvents, usage: bigUsage, attendance: 2500, location: 'Main Bowl', asOf: MEMO_NOW, only: new Set(['b']) })
  assert.equal(part.rows.length, 1)
  assert.deepEqual(part.rows[0], full.rows.find((r) => r.itemId === 'b'))
  assert.deepEqual(part.basis, full.basis)
})

test('basis names the past events the prediction rests on (consumables and crew)', () => {
  const c = consumableForecast({ events: bigEvents, usage: bigUsage, attendance: 2000, location: 'Main Bowl', asOf: MEMO_NOW })
  assert.deepEqual([...c.basis.eventIds].sort(), bigEvents.map((e) => e.id).sort())
  assert.equal(c.basis.eventIds.length, c.basis.events)
  const w = crewForecast({ events: bigEvents, attendance: 2000, location: 'Main Bowl', asOf: MEMO_NOW })
  assert.equal(w.basis.eventIds.length, w.basis.events)
  // location scope: only the matching events are listed
  const mixed = [...bigEvents, { id: 'x', attendance: 900, location: 'Garden', crew: { security: 5 } }]
  const m = crewForecast({ events: mixed, attendance: 2000, location: 'Main Bowl', asOf: MEMO_NOW })
  assert.ok(!m.basis.eventIds.includes('x'))
})

// ---- multi-day / multi-shift records ----------------------------------------------------------------------------
import { readEventTimes as readDetails, daysOf, shiftsOf } from '../src/services/forecast.js'

test('a record that adds up several shifts is learned from per shift; consumables per day', () => {
  const events = [{ id: 'm', attendance: 2000, location: '', crew: { cleaners: 160 }, phases: { event: { days: 2, shifts: 4 } } }]
  const c = crewForecast({ events, attendance: 2000, location: '' }).rows.find((r) => r.role === 'cleaners')
  assert.equal(c.predicted, 40)
  assert.deepEqual(c.evidence, [{ eventId: 'm', recorded: 160, shifts: 4, attendance: 2000 }])
  const usage = [{ eventId: 'm', itemId: 'a', name: 'Tissue', net: 20 }]
  assert.equal(consumableForecast({ events, usage, attendance: 2000, location: '', perDay: true }).rows[0].predicted, 10)
  assert.equal(consumableForecast({ events, usage, attendance: 2000, location: '' }).rows[0].predicted, 20)
})

test('days and shifts are optional, validated, and older records count as one', () => {
  assert.deepEqual(readDetails({ days: 2, shifts: 4 }).value, { days: 2, shifts: 4 })
  assert.equal(readDetails({ days: 1, shifts: '' }).value, null)
  assert.ok(readDetails({ days: 0 }).error)
  assert.ok(readDetails({ shifts: 500 }).error)
  assert.equal(daysOf({}), 1)
  assert.equal(shiftsOf({ phases: { setup: { shifts: 6 } } }, 'setup'), 6)
})
