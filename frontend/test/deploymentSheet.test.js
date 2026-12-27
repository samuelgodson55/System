// Run with: npm test   (Node's built-in runner)
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { breakdownRecords, eventDates, lastDayFor, buildDeploymentDays, buildDeployment, deploymentTable, rosterTable, gapsTable, nameLines, prettyDate, deploymentBlurb, NAME_LINES_MAX } from '../src/utils/deploymentSheet.js'

// Real answers from the backend (see the note inside the file for how it was made)
const F = JSON.parse(readFileSync(new URL('./fixtures/deploymentCalcs.json', import.meta.url), 'utf8'))
const event = { name: 'Gala Night', date: '2026-12-12', venue: 'Main Bowl', startTime: '15:00', endTime: '22:00', attendance: 3000 }
const sumCol = (t, col, kind) => t.rows.reduce((s, r, i) => (t.rowKinds[i] === kind ? s + (Number(r[col]) || 0) : s), 0)

test('your screenshot: 13 duty posts, 27 per shift, 54 across two shifts, every post says where it is', () => {
  const m = buildDeployment({ calc: F.screenshotPlain, plan: F.plan, event })
  assert.equal(m.posts.length, 13)
  assert.deepEqual(m.totals.perShift, [27, 27])
  assert.equal(m.totals.allShifts, 54)
  assert.equal(m.totals.managersPerShift, 4)
  assert.equal(m.reconciled, true)
  assert.deepEqual(m.locations, ['Main Bowl', 'Entrance D'])
  const stage = m.posts.find((p) => p.name === 'Main Bowl Stage')
  assert.equal(stage.where, 'Main Bowl')
  assert.deepEqual(stage.perShift, [2, 2])
  assert.equal(m.posts.find((p) => p.name.startsWith('Entrance D lobby')).where, 'Entrance D')
  assert.equal(m.posts.filter((p) => p.kind === 'restroom').reduce((s, p) => s + p.male + p.female, 0) / 1, 8)
})

test('totals are added up from the rows and match the planner figure with every adjustment on', () => {
  const m = buildDeployment({ calc: F.screenshotAdjusted, plan: F.plan, event })
  assert.deepEqual(F.screenshotAdjusted.adjusted.perShift.map((s) => s.cleaners), [34, 30])
  assert.deepEqual(m.totals.perShift, [34, 30]) // 27 + 3 allowance + 4 roving on days
  assert.equal(m.reconciled, true)
  assert.equal(m.posts.find((p) => p.kind === 'allowance').perShift[0], 3)
  assert.deepEqual(m.posts.find((p) => p.kind === 'team').perShift, [4, 0])
  assert.match(m.filters.join('|'), /Includes: .*10% allowance \(\+3\).*Roving restock cleaners \(4 \/ 0\)/)
})

test('a mismatch is flagged, never hidden', () => {
  const bad = JSON.parse(JSON.stringify(F.screenshotPlain))
  bad.adjusted.perShift[0].cleaners = 99
  const m = buildDeployment({ calc: bad, plan: F.plan, event })
  assert.equal(m.reconciled, false)
  assert.match(m.filters.join('|'), /Check: the rows add up differently/)
})

test('with every location in use the sheet is the printed plan: 96 per shift, 192 in all, 24 attendants', () => {
  const m = buildDeployment({ calc: F.fullBuilding, plan: F.plan, event })
  assert.deepEqual(m.totals.perShift, [96, 96])
  assert.equal(m.totals.allShifts, 192)
  assert.equal(m.totals.managersPerShift, 5)
  assert.equal(m.posts.filter((p) => p.kind === 'restroom').reduce((s, p) => s + p.male, 0), 12)
  assert.equal(m.gaps.suggestions.length, 0)
})

test('estimated areas appear as flagged rows, and disappear (but are still disclosed) when switched off', () => {
  const on = buildDeployment({ calc: F.estimated, plan: F.holeyPlan, event })
  const row = on.posts.find((p) => p.kind === 'estimate')
  assert.equal(row.name, 'Exhibition Hall 3 (estimate)')
  assert.equal(row.perShift[0], 6)
  assert.equal(on.reconciled, true)
  assert.equal(on.gaps.estimated[0].included, true)
  const off = buildDeployment({ calc: F.estimatedOff, plan: F.holeyPlan, event })
  assert.ok(!off.posts.some((p) => p.kind === 'estimate'))
  assert.equal(off.reconciled, true)
  assert.equal(off.gaps.estimated[0].included, false)
  assert.ok(off.totals.perShift[0] < on.totals.perShift[0])
  const g = gapsTable(off)
  assert.equal(g.sections[0].rows[0][4], 'No (switched off)')
})

test('suggestions that are not ticked are listed but never counted', () => {
  const m = buildDeployment({ calc: F.screenshotPlain, plan: F.plan, event })
  assert.equal(m.gaps.suggestions[0].name, 'Entrance B')
  assert.equal(m.gaps.suggestions[0].addsCleaners, 8)
  assert.equal(m.totals.perShift[0], 27)
  assert.match(m.filters.join('|'), /Not ticked but probably in use: Entrance B \(\+8\)/)
  const g = gapsTable(m)
  assert.equal(g.sections.length, 1)
  assert.equal(g.sections[0].rows[0][1], 8)
})

test('printable table: zone rows carry subtotals, post rows carry names lines, totals close the sheet', () => {
  const m = buildDeployment({ calc: F.screenshotPlain, plan: F.plan, event })
  const t = deploymentTable(m)
  assert.deepEqual(t.headers, ['Zone / duty post', 'Where', 'Type', 'Day', 'Night', 'M', 'F', 'Names (Day)', 'Names (Night)'])
  assert.equal(t.rows.length, t.rowKinds.length)
  t.rows.forEach((r) => assert.equal(r.length, t.headers.length))
  // the zone subtotals add up to the grand total row
  const zones = sumCol(t, 3, 'group')
  const grand = t.rows.find((r) => r[0] === 'Total cleaners')
  assert.equal(grand[3], 27)
  assert.equal(grand[4], 27)
  assert.equal(grand[5], 4) // male attendants
  assert.equal(grand[6], 4)
  assert.ok(zones >= 27) // zone subtotals + total (+ managers row)
  const stage = t.rows.find((r) => r[0] === 'Main Bowl Stage')
  assert.equal(stage[1], 'Main Bowl')
  assert.equal(stage[2], 'Area cleaning')
  assert.equal(stage[7], '1. ____________\n2. ____________')
  const mgr = t.rows.find((r) => r[0] === 'Zone 1 manager')
  assert.equal(mgr[2], 'Zone manager')
  assert.equal(t.highlights, null) // nothing estimated or added: the plain look
})

test('printable table: estimates, allowance and teams are coloured and explained', () => {
  const t = deploymentTable(buildDeployment({ calc: F.screenshotAdjusted, plan: F.plan, event }))
  assert.deepEqual(t.highlights.legend.map((l) => l.tone), ['warn', 'info'])
  const i = t.rows.findIndex((r) => String(r[0]).startsWith('Reserve cleaners'))
  assert.equal(t.highlights.rows[i], 'warn')
  assert.equal(t.rows[t.rows.findIndex((r) => r[0] === 'Roving restock cleaners')][8], '-') // nobody at night: a dash, not a blank
})

test('names: blank mode leaves the columns empty to type into', () => {
  const t = deploymentTable(buildDeployment({ calc: F.screenshotPlain, plan: F.plan, event }), { names: 'blank' })
  assert.equal(t.rows.find((r) => r[0] === 'Main Bowl Stage')[7], '')
})

test('roster: one row per person per shift, roles split by sex for restrooms, Name left blank', () => {
  const m = buildDeployment({ calc: F.screenshotPlain, plan: F.plan, event })
  const r = rosterTable(m)
  assert.deepEqual(r.headers, ['Zone', 'Duty post', 'Location in use', 'Role', 'Shift', 'Shift hours', 'Slot', 'Name'])
  const people = 27 + 4 // cleaners + zone managers, per shift
  assert.equal(r.records.length, people * 2)
  assert.equal(r.records.filter((x) => x.Shift === 'Day').length, people)
  assert.equal(r.records.filter((x) => x.Role === 'Restroom attendant (M)' && x.Shift === 'Day').length, 4)
  assert.equal(r.records.filter((x) => x.Role === 'Restroom attendant (F)' && x.Shift === 'Night').length, 4)
  assert.equal(r.records.filter((x) => x.Role === 'Zone manager' && x.Shift === 'Day').length, 4)
  assert.ok(r.records.every((x) => x.Name === ''))
  assert.equal(r.records.find((x) => x.Shift === 'Night')['Shift hours'], '19:00–07:00')
  r.rows.forEach((row) => assert.equal(row.length, r.headers.length))
})

test('roster rows match the printable counts exactly, with teams that work one shift only', () => {
  const m = buildDeployment({ calc: F.screenshotAdjusted, plan: F.plan, event })
  const r = rosterTable(m)
  const cleanersDay = r.records.filter((x) => x.Shift === 'Day' && x.Role !== 'Zone manager').length
  const cleanersNight = r.records.filter((x) => x.Shift === 'Night' && x.Role !== 'Zone manager').length
  assert.equal(cleanersDay, 34)
  assert.equal(cleanersNight, 30)
  assert.equal(r.records.filter((x) => x.Role === 'Roving restock cleaners').length, 4)
})

test('the builder keeps wording exactly as typed (the writers store it as text, see the workbook tests)', () => {
  const m = buildDeployment({ calc: F.screenshotPlain, plan: F.plan, event: { ...event, name: '=HYPERLINK("x")' } })
  assert.equal(m.eventName, '=HYPERLINK("x")')
  assert.match(m.fileBase, /^Cleaning_deployment_/)
})

test('names lines: caps long lists, dashes for nobody, tolerates junk', () => {
  assert.equal(nameLines(0), '-')
  assert.equal(nameLines(undefined), '-')
  assert.equal(nameLines('x'), '-')
  assert.equal(nameLines(-3), '-')
  assert.equal(nameLines(1), '1. ____________')
  const big = nameLines(NAME_LINES_MAX + 5).split('\n')
  assert.equal(big.length, NAME_LINES_MAX + 1)
  assert.equal(big.at(-1), '+5 more')
})

test('dates are formatted by hand, junk is passed through', () => {
  assert.equal(prettyDate('2026-12-12'), '12 Dec 2026')
  assert.equal(prettyDate('2026-01-05T00:00:00.000Z'), '5 Jan 2026')
  assert.equal(prettyDate('soon'), 'soon')
  assert.equal(prettyDate(null), '')
  assert.equal(prettyDate('2026-13-01'), '2026-13-01')
})

test('nothing to hand out gives null, and older answers (no adjusted / coverage / plan) still work', () => {
  assert.equal(buildDeployment(), null)
  assert.equal(buildDeployment({ calc: null }), null)
  assert.equal(buildDeployment({ calc: { zones: [], shifts: [{ name: 'Day', start: '07:00', end: '19:00' }], totals: { cleaners: 0 } } }), null)
  const old = { ...F.screenshotPlain }
  delete old.adjusted
  delete old.coverage
  const m = buildDeployment({ calc: old, event: {} }) // no plan: "Where" is simply empty
  assert.deepEqual(m.totals.perShift, [27, 27])
  assert.equal(m.reconciled, true)
  assert.equal(m.posts[0].where, '')
  assert.equal(m.title, 'Cleaning deployment')
  assert.doesNotThrow(() => { deploymentTable(m); rosterTable(m); gapsTable(m) })
})

test('summary tiles and sentence', () => {
  const m = buildDeployment({ calc: F.screenshotAdjusted, plan: F.plan, event })
  const s = Object.fromEntries(m.summary.map((x) => [x.label, x.value]))
  assert.equal(s['Cleaners per shift (busiest)'], 34)
  assert.equal(s['Across all 2 shifts'], 64)
  assert.equal(s['Zone managers per shift'], 4)
  assert.equal(s['Expected attendance'], '3,000')
  assert.equal(s['Event date and hours'], '12 Dec 2026, 15:00–22:00')
  assert.equal(deploymentBlurb(m), '34 cleaners on the busiest shift across 15 duty posts')
})

test('speed: building every view for the full building takes a few milliseconds', () => {
  const t = performance.now()
  for (let i = 0; i < 50; i++) {
    const m = buildDeployment({ calc: F.fullBuilding, plan: F.plan, event })
    deploymentTable(m); rosterTable(m); gapsTable(m)
  }
  assert.ok((performance.now() - t) / 50 < 25)
})

test('multi-day events: one dated sheet per day with the same staffing', () => {
  assert.deepEqual(eventDates('2026-12-26', '2026-12-27'), ['2026-12-26', '2026-12-27'])
  assert.deepEqual(eventDates('2026-12-31', '2027-01-01'), ['2026-12-31', '2027-01-01'])
  assert.deepEqual(eventDates('2026-12-26', ''), ['2026-12-26'])
  assert.deepEqual(eventDates('', '2026-12-27'), [])
  assert.equal(lastDayFor('2026-12-26', '2026-12-27'), '2026-12-27')
  assert.equal(lastDayFor('2026-12-26', '2026-12-26'), '')
  assert.equal(lastDayFor('2026-12-26', null, 3), '2026-12-28')
  const days = buildDeploymentDays({ calc: F.screenshotPlain, plan: F.plan, event }, ['2026-12-26', '2026-12-27'])
  assert.deepEqual(days.map((m) => m.date), ['26 Dec 2026', '27 Dec 2026'])
  assert.deepEqual(days[0].totals, days[1].totals)
  assert.equal(rosterTable(days[1], { dated: true }).records[0].Date, '27 Dec 2026')
})

test('names can be left out: same headcounts, no Names columns', () => {
  const m = buildDeployment({ calc: F.screenshotAdjusted, plan: F.plan, event })
  const full = deploymentTable(m)
  const bare = deploymentTable(m, { names: 'none' })
  assert.deepEqual(bare.headers, full.headers.slice(0, -m.shifts.length))
  assert.deepEqual(bare.rows, full.rows.map((r) => r.slice(0, bare.headers.length)))
  const records = breakdownRecords(m)
  assert.equal(records.length, bare.rows.length)
  assert.ok(!Object.keys(records[0]).some((k) => k.startsWith('Name')))
})

test('a very long booking does not fill Last day', () => {
  assert.equal(lastDayFor('2026-01-01', '2026-12-31'), '')
  assert.equal(lastDayFor('2026-12-01', '2026-12-31'), '2026-12-31')
})
