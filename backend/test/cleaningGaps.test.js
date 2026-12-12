// Run with: npm test   (Node's built-in runner)
import test from 'node:test'
import assert from 'node:assert/strict'
import { computeCleaning, readPlan } from '../src/services/cleaningPlan.js'
import { WSC_CLEANING_PLAN } from '../src/services/cleaningPlanTemplate.js'
import { adjustTotals, analyseCoverage, estimateBlank, familyKey, locationLoad, readAdjustments } from '../src/services/cleaningGaps.js'
import { addEntry, analyseLapses, readEntry, readStore, serialiseStore } from '../src/services/plannerLog.js'

const plan = readPlan(WSC_CLEANING_PLAN).value
const id = (name) => plan.locations.find((l) => l.name === name).id
const ids = (...names) => names.map(id)

// A plan with a hall nobody wrote a post for, beside two staffed halls and an unrelated place with no peers.
const holey = readPlan({
  ...WSC_CLEANING_PLAN,
  locations: [...WSC_CLEANING_PLAN.locations, { id: 'exhibition-hall-3', name: 'Exhibition Hall 3' }, { id: 'sky-deck', name: 'Sky Deck' }],
}).value

test('families: numbered and lettered siblings share a family, unrelated places do not', () => {
  assert.equal(familyKey('Exhibition Hall 1'), familyKey('Exhibition Hall 2'))
  assert.equal(familyKey('Entrance B'), familyKey('Entrance D'))
  assert.equal(familyKey('Cinema 3'), 'cinema')
  assert.equal(familyKey('6th Floor'), familyKey('7th Floor'))
  assert.notEqual(familyKey('Banquet Hall'), familyKey('Exhibition Hall 1'))
  assert.equal(familyKey('B'), 'b') // nothing but a letter keeps its own name
  assert.equal(familyKey(''), '')
})

test('load: a shared post is split between the places that switch it on', () => {
  const load = locationLoad(plan)
  assert.equal(load.get(id('Exhibition Hall 1')).area, 3 + 2 / 3) // its own 3 plus a third of the 2 concession cleaners
  assert.ok(!locationLoad(holey).has('exhibition-hall-3'))
})

test('a blank place is estimated from its siblings (median, rounded up) and says so', () => {
  const e = estimateBlank(holey, 'exhibition-hall-3')
  assert.equal(e.area, 4) // median of halls 1 and 2 = 3.67 -> 4
  assert.equal(e.confidence, 'good') // two same-kind peers
  assert.deepEqual(e.basedOn.sort(), ['Exhibition Hall 1', 'Exhibition Hall 2'])
  assert.match(e.reason, /staffed/)
})

test('a blank place with no look-alike gets no invented number', () => {
  assert.equal(estimateBlank(holey, 'sky-deck'), null)
  const cov = analyseCoverage(holey, ['sky-deck'])
  assert.deepEqual(cov.blank, [{ id: 'sky-deck', name: 'Sky Deck', estimated: false }])
  assert.equal(cov.estimated.length, 0)
})

test('the looser tier: same last word, flagged as a rough estimate', () => {
  const p = readPlan({
    version: 1, name: 'P', shifts: [{ name: 'Day', start: '07:00', end: '19:00' }], sharedTeams: [],
    locations: [{ id: 'a', name: 'Actors Changing Room' }, { id: 'b', name: 'Troupe Changing Rooms' }, { id: 'c', name: 'Guest Changing Room' }],
    zones: [{ id: 'z', name: 'Z', managers: 1, posts: [{ id: 'p1', name: 'A', count: 1, locations: ['a'] }, { id: 'p2', name: 'B', count: 3, locations: ['b'] }] }],
  }).value
  const e = estimateBlank(p, 'c')
  assert.equal(e.area, 2)
  assert.equal(e.confidence, 'rough')
})

test('your screenshot: Main Bowl + Entrance D ticked leaves Entrance B unaccounted, and the planner says so', () => {
  const sel = ids('Main Bowl', 'Entrance D')
  const base = computeCleaning(plan, sel)
  assert.equal(base.totals.cleaners, 27) // 19 area + 8 attendants, as on the screen
  const cov = analyseCoverage(plan, sel, { base })
  const b = cov.implied.find((x) => x.id === id('Entrance B'))
  assert.ok(b, 'Entrance B is suggested')
  assert.equal(b.source, 'plan')
  assert.match(b.reason, /Entrance D is ticked/)
  assert.equal(b.addsCleaners, 2 + 2 + 1 + 2 + 1) // reception, 4th floor concessions, ramp, stairs, lifts
  // ... and the 6th/7th floor seating post is NOT mistaken for the 7th Floor space
  assert.ok(!cov.implied.some((x) => x.id === id('7th Floor')))
  // the plain answer is untouched
  assert.equal(base.totals.cleaners, computeCleaning(plan, sel).totals.cleaners)
})

test('nothing is suggested for a complete selection', () => {
  const all = plan.locations.map((l) => l.id)
  const cov = analyseCoverage(plan, all)
  assert.equal(cov.implied.length, 0)
  assert.equal(cov.blank.length, 0)
  const adj = adjustTotals(plan, computeCleaning(plan, all), cov)
  assert.equal(adj.cleaners, 96)
  assert.equal(adj.allShifts, 192)
  assert.equal(adj.changed, false)
})

test('history: places that past events used alongside these are suggested, once there are enough events', () => {
  const sel = ids('Main Bowl')
  const venue = (v) => ({ venue: v })
  const past = [venue('Main Bowl, VIP Lounge'), venue('Mainbowl, VIP Lounge, Banquet Hall'), venue('Main Bowl & VIP Lounge'), venue('Main Bowl'), venue('Cinema 1')]
  const cov = analyseCoverage(plan, sel, { history: past })
  const v = cov.implied.find((x) => x.id === id('VIP Lounge'))
  assert.equal(v.source, 'history')
  assert.match(v.reason, /3 of 4/)
  assert.ok(!cov.implied.some((x) => x.id === id('Banquet Hall'))) // 1 of 4: a coincidence, not a rule
  // two events are not enough to call anything a pattern
  assert.equal(analyseCoverage(plan, sel, { history: past.slice(0, 2) }).implied.filter((x) => x.source === 'history').length, 0)
})

test('lapses feed back: a place earlier plans left out twice is suggested', () => {
  const cov = analyseCoverage(plan, ids('Main Bowl'), { missed: [{ id: id('Entrance B'), name: 'Entrance B', count: 2 }, { id: id('Entrance D'), name: 'Entrance D', count: 1 }] })
  assert.deepEqual(cov.implied.map((x) => x.id), [id('Entrance B')])
  assert.equal(cov.implied[0].source, 'lapses')
})

test('two signals for one place raise the confidence and keep both reasons', () => {
  const sel = ids('Main Bowl', 'Entrance D')
  const past = Array.from({ length: 4 }, () => ({ venue: 'Main Bowl, Entrance B, Entrance D' }))
  const b = analyseCoverage(plan, sel, { history: past }).implied.find((x) => x.id === id('Entrance B'))
  assert.equal(b.source, 'plan')
  assert.equal(b.also.length, 1)
  assert.equal(b.confidence, 'good')
})

test('adjusted totals: estimates are added, labelled, and can be switched off', () => {
  const sel = ['exhibition-hall-1', 'exhibition-hall-3']
  const base = computeCleaning(holey, sel)
  const cov = analyseCoverage(holey, sel, { base })
  assert.equal(cov.estimated.length, 1)
  const on = adjustTotals(holey, base, cov, { estimates: true })
  const off = adjustTotals(holey, base, cov, { estimates: false })
  assert.equal(off.cleaners, base.totals.cleaners)
  assert.equal(on.cleaners, base.totals.cleaners + cov.estimated[0].cleaners)
  assert.equal(on.parts.estimated, cov.estimated[0].cleaners)
  assert.equal(on.allShifts, on.cleaners * 2)
  assert.equal(on.managers, base.totals.managers) // managers are never invented
})

test('adjusted totals: a team makes shifts differ, the number for one shift is the busiest, all-shifts is the sum', () => {
  const sel = ids('Main Bowl', 'Entrance D')
  const base = computeCleaning(plan, sel)
  const cov = analyseCoverage(plan, sel, { base })
  const roving = plan.sharedTeams.findIndex((t) => t.name === 'Roving restock cleaners')
  const a = adjustTotals(plan, base, cov, { teams: [roving] })
  assert.deepEqual(a.perShift.map((s) => s.cleaners), [31, 27]) // 4 on days, 0 at night
  assert.equal(a.cleaners, 31)
  assert.equal(a.allShifts, 58)
  assert.equal(a.parts.teams[0].name, 'Roving restock cleaners')
})

test('adjusted totals: uplift rounds up, applies to people not to teams, and is bounded', () => {
  const sel = ids('Main Bowl', 'Entrance D')
  const base = computeCleaning(plan, sel)
  const cov = analyseCoverage(plan, sel, { base })
  const roving = plan.sharedTeams.findIndex((t) => t.name === 'Roving restock cleaners')
  const a = adjustTotals(plan, base, cov, { uplift: 10, teams: [roving] })
  assert.equal(a.parts.uplift, 3) // 27 * 1.1 = 29.7 -> 30
  assert.deepEqual(a.perShift.map((s) => s.cleaners), [34, 30])
  assert.equal(adjustTotals(plan, base, cov, { uplift: 999 }).options.uplift, 50)
  assert.equal(adjustTotals(plan, base, cov, { uplift: -5 }).options.uplift, 0)
  assert.deepEqual(adjustTotals(plan, base, cov, { teams: [99, -1, 1.5, 0, 0] }).options.teams, [0]) // unknown and repeated teams ignored
})

test('request options: valid ones are read, bad ones refused', () => {
  assert.deepEqual(readAdjustments({}, 2).value, { estimates: true, teams: [], uplift: 0 })
  assert.deepEqual(readAdjustments({ estimates: '0', teams: '0,1', uplift: '15' }, 2).value, { estimates: false, teams: [0, 1], uplift: 15 })
  for (const q of [{ estimates: '2' }, { teams: '5' }, { teams: 'a' }, { teams: '0,1,2,3,4,5,6,7,8,9,10' }, { uplift: '51' }, { uplift: '-1' }, { uplift: '1.5' }]) {
    assert.ok(readAdjustments(q, 2).error, JSON.stringify(q))
  }
})

// ---- the plan log -----------------------------------------------------------------------------------------------

const EV = '11111111-1111-4111-8111-111111111111'
const good = { eventId: EV, name: 'Gala', date: '2026-12-12', venue: 'Main Bowl', areas: ['main-bowl'], cleaners: 27, attendance: 3000, basis: 'shift', uplift: 0 }

test('log entry validation: good input passes, unknown fields are dropped, bad input is refused with a reason', () => {
  assert.deepEqual(readEntry({ ...good, junk: 1 }).value, good)
  for (const [patch, re] of [[{ name: '' }, /name/], [{ date: '12/12/2026' }, /date/], [{ eventId: 'nope' }, /event/], [{ areas: ['Bad Id'] }, /locations/], [{ cleaners: -1 }, /Cleaners/], [{ cleaners: 1.5 }, /Cleaners/], [{ attendance: 'x' }, /Attendance/], [{ uplift: 80 }, /uplift/]]) {
    assert.match(readEntry({ ...good, ...patch }).error, re)
  }
  assert.ok(readEntry(null).error)
  assert.equal(readEntry({ ...good, basis: 'weird' }).value.basis, 'manual')
})

test('log store: round-trips, replaces the same event, stays bounded, and refuses to treat junk as empty', () => {
  let entries = []
  entries = addEntry(entries, good, { id: 'a' })
  entries = addEntry(entries, { ...good, cleaners: 30 }, { id: 'b' }) // same event: replaced, not duplicated
  assert.equal(entries.length, 1)
  assert.equal(entries[0].cleaners, 30)
  for (let i = 0; i < 80; i++) entries = addEntry(entries, { ...good, eventId: null, name: `E${i}` }, { id: `x${i}` })
  assert.equal(entries.length, 60)
  const back = readStore(serialiseStore(entries))
  assert.equal(back.ok, true)
  assert.equal(back.entries.length, 60)
  assert.equal(readStore(null).ok, true)
  assert.equal(readStore('not json').ok, false)
  assert.equal(readStore('{"entries":5}').ok, false)
  // an entry this version cannot read is skipped, the rest survive
  const mixed = readStore(JSON.stringify({ entries: [{ id: 'k', savedAt: 't', ...good }, { id: 'z', savedAt: 't', name: '' }] }))
  assert.equal(mixed.entries.length, 1)
})

test('lapses: planned vs recorded, a suggested uplift only with enough evidence, and the places that were left out', () => {
  const mk = (n, cleaners) => ({ id: `i${n}`, savedAt: 't', ...good, eventId: `${n}`.padStart(8, '0') + EV.slice(8), name: `E${n}`, cleaners, areas: ['main-bowl'] })
  const entries = [mk(1, 27), mk(2, 27), mk(3, 27), mk(4, 27)]
  const evs = new Map(entries.map((e, i) => [e.eventId, { location: i < 3 ? 'Main Bowl, Entrance B' : 'Main Bowl', cleaners: 33 }]))
  const r = analyseLapses(entries, evs, plan)
  assert.equal(r.rows[0].diff, 6)
  assert.equal(r.rows[0].pct, 22.2)
  assert.equal(r.summary.compared, 4)
  assert.equal(r.summary.suggestedUpliftPct, 20) // mean 22.2 -> nearest 5
  assert.equal(r.summary.within10Pct, 0)
  assert.deepEqual(r.oftenLeftOut, [{ id: 'entrance-b', name: 'Entrance B', count: 3 }])
  // two compared plans are not a pattern
  assert.equal(analyseLapses(entries.slice(0, 2), evs, plan).summary.suggestedUpliftPct, 0)
  // plans that ran long are reported, never turned into a smaller team
  const over = analyseLapses(entries, new Map(entries.map((e) => [e.eventId, { location: '', cleaners: 20 }])), plan)
  assert.equal(over.summary.suggestedUpliftPct, 0)
  assert.ok(over.summary.ranOverPct >= 25)
})

test('lapses: plans without recorded numbers are waiting, plans without an event are unlinked, none of it throws', () => {
  const entries = [{ id: 'a', savedAt: 't', ...good }, { id: 'b', savedAt: 't', ...good, eventId: null, name: 'Loose' }]
  const r = analyseLapses(entries, new Map([[EV, { location: 'x', cleaners: null }]]), plan)
  assert.deepEqual(r.rows.map((x) => x.status), ['waiting', 'unlinked'])
  assert.equal(r.summary.compared, 0)
  assert.equal(r.summary.meanPct, null)
  assert.doesNotThrow(() => analyseLapses([], new Map(), null))
})

test('speed: the coverage analysis for a full plan with a 60-event history stays well under 50 ms', () => {
  const past = Array.from({ length: 60 }, (_, i) => ({ venue: i % 2 ? 'Main Bowl, Entrance B, VIP Floors' : 'Cinema 1, Cinema 2, Banquet Hall' }))
  const sel = ids('Main Bowl', 'Entrance D')
  analyseCoverage(plan, sel, { history: past }) // warm the venue-text cache
  const t = performance.now()
  for (let i = 0; i < 20; i++) analyseCoverage(plan, sel, { history: past })
  assert.ok((performance.now() - t) / 20 < 50)
})

// ---- areas the event asks for that the plan has no location for --------------------------------------------------

import { readRequested, estimateFor } from '../src/services/cleaningGaps.js'

test('your sheet: Entrance C is not in the plan, so it is sized from Entrances B and D', () => {
  const sel = ids('Main Bowl', 'Entrance D')
  const base = computeCleaning(plan, sel)
  const cov = analyseCoverage(plan, sel, { base, requested: ['Entrance C'] })
  const c = cov.estimated.find((e) => e.name === 'Entrance C')
  assert.ok(c, 'Entrance C is estimated')
  assert.equal(c.source, 'sheet')
  assert.deepEqual(c.basedOn.sort(), ['Entrance B', 'Entrance D'])
  assert.equal(c.confidence, 'good')
  const load = locationLoad(plan)
  const want = Math.ceil((load.get('entrance-b').area + load.get('entrance-d').area) / 2 - 1e-9) // the median of two is their mean
  assert.equal(c.area, want)
  assert.equal(c.id, 'requested-entrancec')
  assert.ok(cov.blank.some((b) => b.name === 'Entrance C' && b.source === 'sheet' && b.estimated))
  // and it reaches the adjusted figure, labelled as an estimate, and switches off with the other estimates
  const on = adjustTotals(plan, base, cov, { estimates: true })
  assert.equal(on.cleaners, base.totals.cleaners + c.cleaners)
  assert.equal(on.parts.estimated, c.cleaners)
  assert.equal(adjustTotals(plan, base, cov, { estimates: false }).cleaners, base.totals.cleaners)
})

test('requested areas: already in the plan, repeated, or with nothing similar are handled honestly', () => {
  const sel = ids('Main Bowl')
  const base = computeCleaning(plan, sel)
  // a place the plan already has is not "missing", whatever its spelling
  assert.equal(analyseCoverage(plan, sel, { base, requested: ['entrance  b', 'ENTRANCE-D'] }).estimated.length, 0)
  // listed twice, counted once
  assert.equal(analyseCoverage(plan, sel, { base, requested: ['Entrance C', 'entrance c'] }).estimated.length, 1)
  // nothing like it in the plan: listed, no invented number
  const cov = analyseCoverage(plan, sel, { base, requested: ['Helipad'] })
  assert.equal(cov.estimated.length, 0)
  assert.deepEqual(cov.blank.filter((b) => b.source === 'sheet'), [{ id: 'requested-helipad', name: 'Helipad', estimated: false, source: 'sheet' }])
  // without the option the answer is exactly what it was
  assert.deepEqual(analyseCoverage(plan, sel, { base }), analyseCoverage(plan, sel, { base, requested: [] }))
  assert.equal(estimateFor(plan, '', null), null)
})

test('request option: names are read, junk refused', () => {
  assert.deepEqual(readRequested({}).value, [])
  assert.deepEqual(readRequested({ requested: 'Entrance C|Entrance A|Entrance C' }).value, ['Entrance C', 'Entrance A'])
  for (const bad of ['<script>', 'x'.repeat(61), 'a|b|c|d|e|f|g|h|i', 'Entrance C;DROP']) assert.ok(readRequested({ requested: bad }).error, bad)
})
