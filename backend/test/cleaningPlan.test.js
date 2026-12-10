// Run with: npm test   (uses Node's built-in runner, no extra packages)
import test from 'node:test'
import assert from 'node:assert/strict'
import { computeCleaning, matchVenue, readPlan, slugify } from '../src/services/cleaningPlan.js'
import { WSC_CLEANING_PLAN } from '../src/services/cleaningPlanTemplate.js'

const plan = readPlan(WSC_CLEANING_PLAN).value
const ids = (...names) => names.map((n) => plan.locations.find((l) => l.name === n).id)
const zone = (r, n) => r.zones.find((z) => z.id === `zone-${n}`)

test('the built-in WSC plan is valid and keeps every post, location and shift', () => {
  const r = readPlan(WSC_CLEANING_PLAN)
  assert.equal(r.error, undefined)
  assert.equal(r.value.zones.length, 5)
  assert.equal(r.value.shifts.length, 2)
  // the plan only ever points at locations that exist
  assert.ok(computeCleaning(plan, []).unknown.length === 0)
})

test('with every location in use the result is exactly the figures printed in the cleaning plan (v1.0)', () => {
  const r = computeCleaning(plan, plan.locations.map((l) => l.id))
  // Section 1.2: managers 1/1 per zone, restroom attendants, area cleaners, zone totals
  assert.deepEqual(r.zones.map((z) => z.cleaners), [15, 34, 16, 18, 13])
  assert.deepEqual(r.zones.map((z) => z.attendants.total), [2, 10, 6, 6, 0])
  assert.deepEqual(r.zones.map((z) => z.areaCleaners), [13, 24, 10, 12, 13])
  assert.equal(r.totals.cleaners, 96)
  assert.equal(r.totals.areaCleaners, 72)
  assert.deepEqual(r.totals.attendants, { male: 12, female: 12, total: 24 }) // Appendix B
  assert.equal(r.totals.managers, 5)
  assert.equal(r.allShifts.cleaners, 192) // 96 on each of the two shifts
  assert.equal(r.allShifts.managers, 10)
  assert.equal(r.full.cleaners, 96)
  // 7 restroom posts in Appendix B
  assert.equal(r.totals.restrooms, 7)
})

test('nothing ticked means nobody is needed', () => {
  const r = computeCleaning(plan, [])
  assert.equal(r.totals.cleaners, 0)
  assert.equal(r.totals.managers, 0)
  assert.equal(r.zones.every((z) => !z.active), true)
  assert.equal(r.allShifts.cleaners, 0)
})

test('a zone manager is only counted for a zone that has a post in use', () => {
  const r = computeCleaning(plan, ids('Banquet Hall'))
  assert.equal(r.totals.managers, 1)
  assert.equal(zone(r, 2).active, true)
  assert.equal(zone(r, 1).active, false)
})

test('Banquet Hall alone: its hall post, the shared concessions and the shared restrooms', () => {
  const r = computeCleaning(plan, ids('Banquet Hall'))
  // Banquet Hall and lobby 4 + concessions 2 + restroom attendants 3M/3F
  assert.equal(r.totals.areaCleaners, 6)
  assert.deepEqual(r.totals.attendants, { male: 3, female: 3, total: 6 })
  assert.equal(r.totals.cleaners, 12)
})

test('a post shared by several locations is counted once, not once per location', () => {
  const both = computeCleaning(plan, ids('Banquet Hall', 'Exhibition Hall 1'))
  // 4 + 3 own posts, the shared concessions (2) and the shared restrooms (6) only once
  assert.equal(both.totals.cleaners, 4 + 3 + 2 + 6)
})

test('Cinema Halls are one team: its size follows how many halls are used (rounded up)', () => {
  const cinemaPost = (r) => zone(r, 3).posts.find((p) => p.id === 'z3-cinemas')
  assert.equal(cinemaPost(computeCleaning(plan, ids('Cinema 1'))).count, 1)
  assert.equal(cinemaPost(computeCleaning(plan, ids('Cinema 1', 'Cinema 2'))).count, 2)
  assert.equal(cinemaPost(computeCleaning(plan, ids('Cinema 1', 'Cinema 2', 'Cinema 3'))).count, 3)
  // the cinema restrooms are one block: fully staffed as soon as any hall is used
  assert.equal(computeCleaning(plan, ids('Cinema 2')).totals.attendants.total, 2)
})

test('the Main Bowl switches on posts in four zones', () => {
  const r = computeCleaning(plan, ids('Main Bowl'))
  assert.deepEqual(r.zones.filter((z) => z.active).map((z) => z.id), ['zone-1', 'zone-2', 'zone-3', 'zone-4'])
  assert.equal(zone(r, 1).cleaners, 6) // backstage 2 + stage 2 + centre seats 2
  assert.equal(zone(r, 2).cleaners, 8) // seating 4 + floor toilets at B (2M/2F)
  assert.equal(zone(r, 3).cleaners, 7) // bowl floor 1 + seating 2 + floor toilets at D (2M/2F)
  assert.equal(zone(r, 4).cleaners, 2) // 6th / 7th floor seating
})

test('every shift carries the same complement and shared teams are listed beside, never added in', () => {
  const r = computeCleaning(plan, ids('Banquet Hall'))
  assert.deepEqual(r.shifts.map((s) => [s.name, s.cleaners]), [['Day', 12], ['Night', 12]])
  assert.deepEqual(r.shifts[0].shared.map((t) => [t.name, t.count]), [['Roving restock cleaners', 4], ['Movers', 10]])
  assert.deepEqual(r.shifts[1].shared.map((t) => [t.name, t.count]), [['Movers', 6]]) // zero is left out
  assert.equal(r.totals.cleaners, 12)
})

test('unknown ids are ignored and reported, duplicates counted once', () => {
  const [bh] = ids('Banquet Hall')
  const r = computeCleaning(plan, [bh, bh, 'nope'])
  assert.deepEqual(r.unknown, ['nope'])
  assert.deepEqual(r.selected, [bh])
  assert.equal(r.totals.cleaners, 12)
  assert.equal(computeCleaning(plan, undefined).totals.cleaners, 0)
})

// ---- validation -------------------------------------------------------------------------------------------------
const clone = () => JSON.parse(JSON.stringify(WSC_CLEANING_PLAN))
const refuses = (mutate, part) => {
  const p = clone()
  mutate(p)
  const r = readPlan(p)
  assert.ok(r.error, `expected an error containing "${part}"`)
  assert.match(r.error, new RegExp(part, 'i'))
}

test('validation refuses what cannot work, with a sentence that says why', () => {
  assert.ok(readPlan(null).error)
  assert.ok(readPlan([]).error)
  refuses((p) => { p.shifts = [] }, 'shift')
  refuses((p) => { p.shifts[0].start = '25:00' }, 'times')
  refuses((p) => { p.shifts[0].end = p.shifts[0].start }, 'same')
  refuses((p) => { p.locations = [] }, 'location')
  refuses((p) => { p.locations[1].id = p.locations[0].id }, 'twice')
  refuses((p) => { p.locations[1].name = p.locations[0].name.toUpperCase() }, 'two locations called')
  refuses((p) => { p.locations[0].id = 'Bad Id!' }, 'id is not valid')
  refuses((p) => { p.zones[0].posts[0].locations = ['no-such-place'] }, 'does not exist')
  refuses((p) => { p.zones[0].posts[0].locations = [] }, 'at least one location')
  refuses((p) => { p.zones[0].posts[0].count = -1 }, 'whole number')
  refuses((p) => { p.zones[0].posts[0].count = 1.5 }, 'whole number')
  refuses((p) => { p.zones[0].posts[0].count = '' }, 'whole number')
  refuses((p) => { p.zones[0].posts[1].id = p.zones[0].posts[0].id }, 'used twice')
  refuses((p) => { p.zones[0].managers = 99 }, 'managers')
  refuses((p) => { p.sharedTeams[0].perShift = [1] }, 'each of the 2 shifts')
  refuses((p) => { p.zones = [] }, 'zone')
})

test('validation keeps only known fields and trims names', () => {
  const p = clone()
  p.evil = '<script>'
  p.zones[0].posts[0].name = '   Journalist    Foyer  '
  p.zones[0].posts[0].extra = 1
  const r = readPlan(p)
  assert.equal(r.error, undefined)
  assert.equal(r.value.evil, undefined)
  assert.equal(r.value.zones[0].posts[0].name, 'Journalist Foyer')
  assert.equal(r.value.zones[0].posts[0].extra, undefined)
})

test('a restroom post needs attendants, not a cleaner count; "share" only applies to several locations', () => {
  const p = clone()
  const rr = p.zones[0].posts.find((x) => x.restroom)
  rr.male = 'x'
  assert.match(readPlan(p).error, /attendants/)
  const q = clone()
  q.zones[0].posts[0].share = true // a single location: share is meaningless and dropped
  assert.equal(readPlan(q).value.zones[0].posts[0].share, undefined)
})

test('a plan that is too large is refused', () => {
  const p = clone()
  p.locations = Array.from({ length: 151 }, (_, i) => ({ id: `l${i}`, name: `Place ${i}` }))
  p.zones = [{ id: 'z', name: 'Z', managers: 1, posts: [] }]
  assert.match(readPlan(p).error, /up to 150 locations/)
})

test('slugify makes ids the validator accepts', () => {
  assert.equal(slugify('Main Bowl'), 'main-bowl')
  assert.equal(slugify('  Mr. Biggs / Corridors! '), 'mr-biggs-corridors')
  assert.equal(slugify('Café 2'), 'cafe-2')
  assert.equal(slugify('!!!'), '')
})

// ---- venue text -> locations ----------------------------------------------------------------------------------------
const names = (venue) => matchVenue(plan, venue).map((id) => plan.locations.find((l) => l.id === id).name)

test('free-text venues are matched to locations the same tolerant way the planner matches past events', () => {
  assert.deepEqual(names('Main Bowl'), ['Main Bowl'])
  assert.deepEqual(names('Mainbowl Hall'), ['Main Bowl'])
  assert.deepEqual(names('Mainbowl, Exhibition Hall 2, Banquet Hall, 2 Offices, VIP Lounge'), ['Main Bowl', 'Banquet Hall', 'Exhibition Hall 2', 'VIP Lounge'])
  assert.deepEqual(names('Cinema 1,2&3'), ['Cinema 1', 'Cinema 2', 'Cinema 3'])
  assert.deepEqual(names('Cinema 1-3'), ['Cinema 1', 'Cinema 2', 'Cinema 3'])
  assert.deepEqual(names('Exhibition Hall 1'), ['Exhibition Hall 1']) // not Hall 2
  assert.deepEqual(names('Cinemas'), ['Cinema 1', 'Cinema 2', 'Cinema 3']) // a family written without numbers
  assert.deepEqual(names('Main Bowl, Exhibition Halls'), ['Main Bowl', 'Exhibition Hall 1', 'Exhibition Hall 2'])
  assert.deepEqual(names('Cinema 2, Exhibition Halls 1 & 2'), ['Exhibition Hall 1', 'Exhibition Hall 2', 'Cinema 2']) // numbered names are not widened
  assert.deepEqual(names('Banquet Hall'), ['Banquet Hall']) // a single place is never widened
  assert.deepEqual(names(''), [])
  assert.deepEqual(names('somewhere else entirely'), [])
})
