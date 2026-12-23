// Run with: node --test test/   (Node's built-in runner)
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emptySheet, toForm, toPayload, checkSheet, mapToPlan, plannerHandoff, buildTimeline, buildRunSheet, 
  tearDownStart, stamp, summaryLines,
} from '../src/utils/activationSheet.js'
import { WSC_PLAN } from './fixtures/wscPlan.js'

// The Livespot sheet exactly as it was filled in on paper, with "6pm - 12pm" typed as 12:00 and tear-down as "11th".
const livespotAsWritten = () => ({
  ...emptySheet(),
  reference: 'Q21', title: 'Livespot dinner and after party', eventType: 'Dinner and after party',
  startDate: '2026-12-10', endDate: '2026-12-11', mainDate: '2026-12-11', startTime: '18:00', endTime: '12:00',
  guestsMin: '700', guestsMax: '1000', cars: '300', carPark: { needed: true, multilevel: true, generator: true },
  spaces: ['exhibition-1', 'exhibition-2', 'vip-lounge'], entrances: ['A', 'B'],
  contactName: 'Ife / Somto', contactPhone: '07056660893',
  setupDate: '2026-12-09', overnightSetup: true, powerOn: '16:00', powerOff: '00:00', staffCall: '14:00',
  power: [
    { date: '2026-12-10', spaces: ['exhibition-1'], on: '11:00', off: '19:00' },
    { date: '2026-12-11', spaces: ['exhibition-1', 'exhibition-2'], on: '16:00', off: '00:00' },
    { date: '2026-12-11', spaces: ['vip-lounge'], on: '16:00', off: '00:00' },
  ],
  security: { call: '16:00', briefingDate: '2026-12-10', briefingTime: '12:00', teams: ['bouncers', 'mobile-police', 'lastma'], other: '', layoutRequired: true, layoutSent: false },
  technical: { provider: 'third-party', vendor: '' },
  tables: { round: '50', rect: '', seatsPerRound: '10' }, chairs: { source: '', qty: '' },
  tearDown: { date: '2026-12-11', time: '00:00', immediate: true },
  authorisedBy: 'Ella', authorisedDate: '2026-12-08', authorisedTime: '21:46',
})
const ids = (issues) => issues.map((i) => i.id)
const apply = (s, issue) => issue.fix.apply(s)

// The concert request: two event days, three days of day-and-night set-up, tear-down on the Monday.
const concert = () => ({
  ...emptySheet(), title: 'AG Greatest Showman Concert', reference: 'R1',
  startDate: '2026-12-26', endDate: '2026-12-27', startTime: '16:00', endTime: '00:00', guestsMax: '3000',
  spaces: ['main-bowl', 'vip-lounge', 'rooftop-terrace'], entrances: ['B'],
  setupDate: '2026-12-23', setupEndDate: '2026-12-25', setupStart: '19:00', setupEnd: '19:00', overnightSetup: true,
  tearDown: { date: '2026-12-28', time: '02:00', endTime: '09:00', immediate: false },
})

test('a complete sheet is quiet', () => {
  assert.deepEqual(ids(checkSheet(concert(), { plan: WSC_PLAN, today: '2026-12-23' }).filter((i) => i.level !== 'info')), [])
})

test('a tear-down dated before the event is caught and fixed (21 December instead of 28)', () => {
  const s = { ...concert(), tearDown: { date: '2026-12-21', time: '02:00', endTime: '09:00', immediate: false } }
  const bad = checkSheet(s).find((i) => i.id === 'teardown-early')
  assert.ok(bad)
  assert.deepEqual([apply(s, bad).tearDown.date, apply(s, bad).tearDown.time], ['2026-12-28', '00:00'])
})

test('noon typed for midnight is caught and fixed; set-up running into the event is an error', () => {
  const s = { ...concert(), endTime: '12:00' }
  assert.equal(apply(s, checkSheet(s).find((i) => i.id === 'event-noon')).endTime, '00:00')
  assert.ok(ids(checkSheet({ ...concert(), setupEndDate: '2026-12-27' })).includes('setup-late'))
})

test('the basics are required, and an empty sheet does not crash', () => {
  const g = ids(checkSheet(emptySheet(), { plan: WSC_PLAN }))
  for (const k of ['no-date', 'no-times', 'no-guests', 'no-spaces', 'no-entrances']) assert.ok(g.includes(k), k)
  assert.doesNotThrow(() => buildRunSheet(emptySheet()))
  assert.doesNotThrow(() => plannerHandoff(emptySheet(), null))
})

test('the sheet maps to the cleaning plan; what the plan lacks is reported, not hidden', () => {
  const m = mapToPlan(livespotAsWritten(), WSC_PLAN)
  assert.deepEqual(m.ids.sort(), ['car-park', 'entrance-b', 'exhibition-hall-1', 'exhibition-hall-2', 'vip-lounge'])
  assert.deepEqual(m.missing.map((x) => x.label), ['Entrance A'])
  assert.deepEqual(mapToPlan(livespotAsWritten(), null), { ids: [], matched: [], missing: [], hasPlan: false })
})

test('planner hand-off carries the days, the shifts and the tear-down hours', () => {
  const h = plannerHandoff(concert(), WSC_PLAN)
  assert.deepEqual([h.form.date, h.form.endDate, h.form.attendance], ['2026-12-26', '2026-12-27', '3000'])
  assert.deepEqual(h.phases.setup, { on: true, startDate: '2026-12-23', startTime: '19:00', endDate: '2026-12-26', endTime: '19:00', shiftsPerDay: 2 })
  assert.deepEqual(h.phases.teardown, { on: true, startDate: '2026-12-28', startTime: '02:00', endDate: '2026-12-28', endTime: '09:00', shiftsPerDay: 1 })
})

test('form <-> server shape: blanks stay null, and details saved by an earlier version are kept', () => {
  const old = toForm({ title: 'X', guestsMax: 5, cars: 300, security: { call: '16:00', teams: ['bouncers'] }, tables: { round: 3, rect: null, seatsPerRound: 8 }, notes: 'side door' })
  const p = toPayload(old)
  assert.deepEqual([p.guestsMax, p.cars, p.tables.round, p.security.call, p.notes], [5, 300, 3, '16:00', 'side door'])
  assert.equal(toPayload(emptySheet()).guestsMax, null)
})

test('run sheet: every event day is listed, and user text is escaped', () => {
  const days = buildTimeline(concert())
  assert.equal(days.flatMap((d) => d.rows).filter((r) => r.what === 'Event starts').length, 2)
  const s = { ...concert(), title: 'Gala <script>alert(1)</script>' }
  const r = buildRunSheet(s, checkSheet(s))
  assert.ok(!r.html.includes('<script>'))
  assert.ok(summaryLines(s).some(([k, v]) => k === 'Guests per day' && v === '3,000'))
})

test('your sheet: Multi-level car park ticked (Car park needed not ticked), Main Bowl, Entrances C and D', () => {
  const s = {
    ...emptySheet(), spaces: ['main-bowl'], entrances: ['C', 'D'], cars: '1000',
    carPark: { needed: false, multilevel: true, generator: true },
  }
  const m = mapToPlan(s, WSC_PLAN)
  assert.ok(m.ids.includes('car-park'), 'the car park is carried into the planner')
  assert.ok(m.ids.includes('main-bowl') && m.ids.includes('entrance-d'))
  assert.deepEqual(m.missing.map((x) => x.label), ['Entrance C']) // the plan has no Entrance C: said out loud, not hidden
  const h = plannerHandoff(s, WSC_PLAN)
  assert.ok(h.form.areas.includes('car-park'))
  assert.ok(h.notes.some((n) => /Entrance C is not in the cleaning plan/.test(n)))
})

test('the car park is only mapped when the sheet asks for one', () => {
  const none = { ...emptySheet(), spaces: ['main-bowl'], carPark: { needed: false, multilevel: false, generator: true } }
  assert.ok(!mapToPlan(none, WSC_PLAN).ids.includes('car-park'))
  const plain = { ...none, carPark: { needed: true, multilevel: false, generator: false } }
  assert.ok(mapToPlan(plain, WSC_PLAN).ids.includes('car-park')) // unchanged behaviour
})

test('hand-off: areas the sheet asks for that the plan lacks go to the planner to be sized from similar areas', () => {
  const s = { ...emptySheet(), spaces: ['main-bowl'], entrances: ['C', 'D'], carPark: { needed: false, multilevel: true, generator: false } }
  assert.deepEqual(plannerHandoff(s, WSC_PLAN).form.requested, ['Entrance C'])
  assert.deepEqual(plannerHandoff(s, null).form.requested, []) // no plan: nothing to compare with, the spaces stay in the venue text
  assert.deepEqual(plannerHandoff({ ...s, entrances: ['D'] }, WSC_PLAN).form.requested, [])
})
