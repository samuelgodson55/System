// Run with: node --test test/   (Node's built-in runner)
import test from 'node:test'
import assert from 'node:assert/strict'
import { slugify, uniqueId, venueFromLocations, cleanersFor, breakdownLines, toDraft, fromDraft, fullUseHeads, withoutLocation, draftProblems } from '../src/utils/cleaningPlan.js'
import { buildEmail } from '../src/utils/eventPlanner.js'

const plan = {
  version: 1, name: 'P', shifts: [{ name: 'Day', start: '07:00', end: '19:00' }, { name: 'Night', start: '19:00', end: '07:00' }], sharedTeams: [{ name: 'Movers', perShift: [10, 6] }],
  locations: [{ id: 'bowl', name: 'Main Bowl' }, { id: 'hall', name: 'Banquet Hall' }, { id: 'cin-1', name: 'Cinema 1' }],
  zones: [
    { id: 'z1', name: 'Zone 1', managers: 1, posts: [{ id: 'p1', name: 'Stage', count: 2, locations: ['bowl'] }, { id: 'p2', name: 'Toilets', restroom: true, male: 1, female: 1, locations: ['bowl', 'hall'] }] },
    { id: 'z2', name: 'Zone 2', managers: 2, posts: [{ id: 'p3', name: 'Hall', count: 4, locations: ['hall'], share: true }] },
  ],
}
const calc = {
  totals: { cleaners: 8, managers: 2 }, allShifts: { count: 2, cleaners: 16 },
  shifts: [{ name: 'Day', start: '07:00', end: '19:00' }, { name: 'Night', start: '19:00', end: '07:00' }],
  zones: [
    { id: 'z1', name: 'Zone 1', active: true, areaCleaners: 2, attendants: { total: 2 }, cleaners: 4 },
    { id: 'z2', name: 'Zone 2', active: true, areaCleaners: 4, attendants: { total: 0 }, cleaners: 4 },
    { id: 'z3', name: 'Zone 3', active: false, areaCleaners: 0, attendants: { total: 0 }, cleaners: 0 },
  ],
}

test('ids: slugify and uniqueId produce what the server accepts, and never repeat', () => {
  assert.equal(slugify('Main Bowl'), 'main-bowl')
  assert.equal(slugify('  Mr. Biggs / Corridors! '), 'mr-biggs-corridors')
  assert.equal(uniqueId('Main Bowl', []), 'main-bowl')
  assert.equal(uniqueId('Main Bowl', ['main-bowl', 'main-bowl-2']), 'main-bowl-3')
  assert.equal(uniqueId('!!!', [], 'zone'), 'zone')
  assert.match(uniqueId('a'.repeat(60), ['a'.repeat(40)]), /^[a-z0-9][a-z0-9-]{0,39}$/)
})

test('venue text follows the ticks in the plan order', () => {
  assert.equal(venueFromLocations(plan, ['hall', 'bowl']), 'Main Bowl, Banquet Hall')
  assert.equal(venueFromLocations(plan, []), '')
  assert.equal(venueFromLocations(null, ['x']), '')
})

test('the number for Cleaners: one shift or all shifts', () => {
  assert.equal(cleanersFor(calc, 'shift'), 8)
  assert.equal(cleanersFor(calc, 'all'), 16)
  assert.equal(cleanersFor(null, 'shift'), 0)
})

test('e-mail breakdown lines: per shift, all shifts, zones in use only, managers', () => {
  const one = breakdownLines(calc, 'shift')
  assert.equal(one[0], '8 per shift, each shift staffed the same (Day 07:00–19:00, Night 19:00–07:00)')
  assert.equal(one[1], 'Zone 1: 4 (2 area cleaners + 2 restroom attendants)')
  assert.equal(one[2], 'Zone 2: 4 (4 area cleaners)')
  assert.equal(one[3], '2 zone managers per shift, one for each zone in use')
  assert.equal(one.length, 4) // the unused Zone 3 is left out
  assert.match(breakdownLines(calc, 'all')[0], /^16 in total: 8 on each of 2 shifts/)
  assert.deepEqual(breakdownLines({ totals: { cleaners: 0 } }), [])
  assert.deepEqual(breakdownLines(null), [])
})

test('buildEmail: the plan breakdown sits under CLEANERS on the event day only, and without it nothing changes', () => {
  const base = { eventName: 'Gala', venue: 'Main Bowl', date: '2026-12-12', startTime: '10:00', endTime: '22:00', crew: { cleaners: 8 } }
  const plain = buildEmail(base)
  assert.deepEqual(buildEmail({ ...base, cleanersDetail: [] }), plain) // identical to before when not used
  const withPlan = buildEmail({ ...base, cleanersDetail: ['Zone 1: 4 (2 area cleaners + 2 restroom attendants)', '  '] })
  const cleaners = withPlan.groups.find((g) => g.label === 'CLEANERS')
  assert.deepEqual(cleaners.lines, ['8 cleaners for the event venues', 'Zone 1: 4 (2 area cleaners + 2 restroom attendants)'])
  assert.match(withPlan.text, /Zone 1: 4 \(2 area cleaners/)
  assert.match(withPlan.html, /Zone 1: 4/)
  // set-up / tear-down tables never get it
  const phased = buildEmail({ ...base, cleanersDetail: ['DETAIL'], phases: { setup: { on: true, startDate: '2026-12-11', startTime: '07:00', endDate: '2026-12-11', endTime: '19:00', crew: { cleaners: 3 } } } })
  assert.equal(phased.tables.find((t) => t.key === 'setup').groups.find((g) => g.label === 'CLEANERS').lines.join('|'), '3 cleaners')
  // no cleaners number, no detail (it would hang from nothing)
  assert.equal(buildEmail({ ...base, crew: { security: 2 }, cleanersDetail: ['DETAIL'] }).text.includes('DETAIL'), false)
  // the text is escaped in the HTML
  assert.ok(buildEmail({ ...base, cleanersDetail: ['<b>x</b>'] }).html.includes('&lt;b&gt;x&lt;/b&gt;'))
})

test('draft round trip: numbers become text for editing and numbers again for saving', () => {
  const d = toDraft(plan)
  assert.equal(d.zones[0].posts[0].count, '2')
  assert.equal(d.zones[0].posts[1].male, '1')
  assert.equal(d.sharedTeams[0].perShift[1], '6')
  d.zones[0].posts[0].count = '5'
  const out = fromDraft(d)
  assert.equal(out.zones[0].posts[0].count, 5)
  assert.equal(out.zones[0].managers, 1)
  assert.equal(out.zones[0].posts[1].male, 1)
  assert.equal('count' in out.zones[0].posts[1], false)
  assert.equal(out.zones[1].posts[0].share, true)
  assert.deepEqual(out.sharedTeams[0].perShift, [10, 6])
  assert.equal(plan.zones[0].posts[0].count, 2) // the original is untouched
  d.zones[0].posts[0].count = ''
  assert.equal(fromDraft(d).zones[0].posts[0].count, '') // an emptied box stays empty so the server refuses it
})

test('editor helpers: running total, removing a location, problems', () => {
  assert.deepEqual(fullUseHeads(toDraft(plan)), { cleaners: 2 + 2 + 4, attendants: 2, posts: 3 })
  const d = withoutLocation(toDraft(plan), 'hall')
  assert.deepEqual(d.locations.map((l) => l.id), ['bowl', 'cin-1'])
  assert.deepEqual(d.zones[0].posts[1].locations, ['bowl'])
  assert.deepEqual(d.zones[1].posts[0].locations, [])
  const probs = draftProblems(d)
  assert.equal(probs.length, 1)
  assert.match(probs[0], /Zone 2: Hall needs at least one location/)
  assert.deepEqual(draftProblems(toDraft(plan)), [])
  assert.match(draftProblems({ locations: [], zones: [] })[0], /at least one location/)
})

// ---- gap-filling: adjusted figures ----------------------------------------------------------------------------

import { adjustmentLines } from '../src/utils/cleaningPlan.js'

const adjCalc = {
  ...calc,
  shifts: [{ name: 'Day', start: '07:00', end: '19:00' }, { name: 'Night', start: '19:00', end: '07:00' }],
  coverage: { estimated: [{ name: 'Exhibition Hall 3' }] },
  adjusted: {
    cleaners: 14, allShifts: 26, perShift: [{ name: 'Day', cleaners: 14 }, { name: 'Night', cleaners: 12 }], managers: 2, changed: true,
    options: { estimates: true, teams: [0], uplift: 10 },
    parts: { plan: 8, estimated: 3, uplift: 1, teams: [{ index: 0, name: 'Roving restock cleaners', perShift: [2, 0] }] },
  },
}

test('cleanersFor: uses the adjusted figure when the server sent one, the plain totals otherwise', () => {
  assert.equal(cleanersFor(adjCalc, 'shift'), 14)
  assert.equal(cleanersFor(adjCalc, 'all'), 26)
  assert.equal(cleanersFor(calc, 'shift'), 8) // an older answer: exactly as before
  assert.equal(cleanersFor(calc, 'all'), 16)
  assert.equal(cleanersFor(null, 'shift'), 0)
  assert.equal(cleanersFor({ ...calc, adjusted: { cleaners: 'x' } }, 'shift'), 8) // junk is ignored, not shown
})

test('adjustmentLines: says what each part of the adjusted figure is, and nothing when nothing changed', () => {
  const lines = adjustmentLines(adjCalc)
  assert.equal(lines.length, 3)
  assert.match(lines[0], /\+3 estimated for Exhibition Hall 3/)
  assert.match(lines[1], /\+1 \(10%\)/)
  assert.match(lines[2], /Roving restock cleaners/)
  assert.deepEqual(adjustmentLines(calc), [])
  assert.deepEqual(adjustmentLines({ ...adjCalc, adjusted: { ...adjCalc.adjusted, changed: false } }), [])
})

test('breakdownLines: unchanged without adjustments; with them it names each shift and adds the parts', () => {
  const before = breakdownLines(calc, 'shift')
  assert.deepEqual(breakdownLines({ ...calc, adjusted: { ...adjCalc.adjusted, changed: false } }, 'shift'), before)
  const shift = breakdownLines(adjCalc, 'shift')
  assert.match(shift[0], /14 on the busiest shift: Day 14, Night 12/)
  const all = breakdownLines(adjCalc, 'all')
  assert.match(all[0], /26 in total across 2 shifts/)
  assert.ok(shift.some((l) => /estimated for Exhibition Hall 3/.test(l)))
})
