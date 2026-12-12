// Run with: node --test test/   (Node's built-in runner)
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emptySheet, toForm, toPayload, checkSheet, countLevels, mapToPlan, plannerHandoff, buildTimeline, buildRunSheet, powerTable,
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

test('the Livespot sheet as written: every lapse found on reading it is caught', () => {
  const issues = checkSheet(livespotAsWritten(), { plan: WSC_PLAN, today: '2026-12-10' })
  const got = ids(issues)
  assert.ok(got.includes('event-noon'), '6pm - 12pm')
  assert.ok(got.includes('teardown-early'), 'tear-down at 00:00 on the 11th is before the event')
  assert.ok(got.includes('no-parking-staff'), '300 cars, no parking attendants')
  assert.ok(got.includes('no-chairs'), '50 tables, no chairs')
  assert.ok(got.includes('seats'), '50 tables x 10 = 500 seats for 700-1000')
  assert.ok(got.includes('short-notice'), 'authorised the day before set-up')
  assert.ok(got.includes('no-vendor'), 'third party named nowhere')
  assert.ok(got.includes('layout'), 'diagram required, not sent')
  assert.ok(got.includes('plan-entrance-a'), 'Entrance A has no cleaning posts')
  assert.ok(!got.includes('plan-exhibition-1'))
  const c = countLevels(issues)
  assert.ok(c.error >= 2 && c.warn >= 6)
  // errors first
  assert.deepEqual(issues.map((i) => i.level), [...issues.map((i) => i.level)].sort((a, b) => ({ error: 0, warn: 1, info: 2 })[a] - ({ error: 0, warn: 1, info: 2 })[b]))
})

test('the suggested fixes really fix it', () => {
  let s = livespotAsWritten()
  s = apply(s, checkSheet(s).find((i) => i.id === 'event-noon'))
  assert.equal(s.endTime, '00:00')
  assert.ok(!ids(checkSheet(s)).includes('event-noon'))
  // after the end is midnight the tear-down "11th 00:00" is flagged and the fix moves it to the 12th
  const bad = checkSheet(s).find((i) => i.id === 'teardown-early')
  assert.ok(bad)
  s = apply(s, bad)
  assert.deepEqual([s.tearDown.date, s.tearDown.time], ['2026-12-12', '00:00'])
  assert.ok(!ids(checkSheet(s)).includes('teardown-early'))
  s = apply(s, checkSheet(s).find((i) => i.id === 'no-parking-staff'))
  assert.ok(s.security.teams.includes('parking-attendants'))
  assert.ok(!ids(checkSheet(s)).includes('no-parking-staff'))
})

test('a well-formed sheet is quiet', () => {
  let s = livespotAsWritten()
  s = { ...s, endTime: '00:00', tearDown: { date: '2026-12-12', time: '00:00', immediate: true }, security: { ...s.security, teams: [...s.security.teams, 'parking-attendants'], layoutSent: true },
    technical: { provider: 'zmirage', vendor: '' }, chairs: { source: 'ours', qty: '1000' }, tables: { round: '100', rect: '', seatsPerRound: '10' }, authorisedDate: '2026-12-05',
    setupStart: '19:00', setupEnd: '07:00' }
  const bad = checkSheet(s).filter((i) => i.level !== 'info')
  assert.deepEqual(ids(bad), [])
})

test('midnight is read as the end of the evening, not before it starts', () => {
  const s = { ...livespotAsWritten(), endTime: '00:00' }
  const w = stamp('2026-12-11', '18:00')
  assert.equal(buildTimeline(s).flatMap((d) => d.rows).find((r) => r.what === 'Event ends').at, stamp('2026-12-12', '00:00'))
  assert.ok(w < stamp('2026-12-12', '00:00'))
  assert.deepEqual(tearDownStart({ ...s, tearDown: { date: '', time: '', immediate: true } }), { date: '2026-12-12', time: '00:00', given: false })
})

test('power versus the event', () => {
  const s = { ...livespotAsWritten(), endTime: '00:00' }
  assert.ok(!ids(checkSheet(s)).includes('power-late'))
  assert.ok(ids(checkSheet({ ...s, powerOn: '18:30' })).includes('power-late'))
  assert.ok(ids(checkSheet({ ...s, powerOff: '23:00' })).includes('power-early'))
  assert.ok(ids(checkSheet({ ...s, powerOff: '12:00' })).includes('power-noon'))
  assert.ok(ids(checkSheet({ ...s, staffCall: '18:30' })).includes('staff-late'))
  assert.ok(ids(checkSheet({ ...s, staffCall: '17:00' })).includes('staff-after-power'))
})

test('power windows: noon trap, unticked space, overlap, same on/off', () => {
  const s = { ...livespotAsWritten(), endTime: '00:00' }
  const withWin = (w) => checkSheet({ ...s, power: [...s.power, w] })
  assert.ok(ids(withWin({ date: '2026-12-11', spaces: ['cinema-1'], on: '16:00', off: '20:00' })).includes('window-unticked-3-cinema-1'))
  assert.ok(ids(withWin({ date: '2026-12-11', spaces: ['vip-lounge'], on: '20:00', off: '23:00' })).some((x) => x.startsWith('window-overlap')))
  assert.ok(ids(withWin({ date: '2026-12-11', spaces: ['vip-lounge'], on: '20:00', off: '20:00' })).includes('window-same-3'))
  assert.ok(ids(withWin({ date: '2026-12-10', spaces: ['exhibition-2'], on: '14:00', off: '12:00' })).includes('window-noon-3'))
  assert.ok(ids(withWin({ date: '2026-12-10', spaces: [], on: '14:00', off: '15:00' })).includes('window-nospace-3'))
})

test('security order: briefing must come before the call time; call before the event', () => {
  const s = { ...livespotAsWritten(), endTime: '00:00' }
  assert.ok(!ids(checkSheet(s)).includes('briefing-late'))
  assert.ok(ids(checkSheet({ ...s, security: { ...s.security, briefingDate: '2026-12-11', briefingTime: '17:00' } })).includes('briefing-late'))
  assert.ok(ids(checkSheet({ ...s, security: { ...s.security, call: '19:00' } })).includes('sec-call-late'))
})

test('authorisation: after the work starts is an error, plenty of notice is fine', () => {
  const s = { ...livespotAsWritten(), endTime: '00:00' }
  assert.ok(ids(checkSheet({ ...s, authorisedDate: '2026-12-09' })).includes('short-notice'))
  assert.ok(ids(checkSheet({ ...s, authorisedDate: '2026-12-10' })).includes('auth-after'))
  assert.ok(!ids(checkSheet({ ...s, authorisedDate: '2026-12-01' })).some((x) => x === 'short-notice' || x === 'auth-after'))
  assert.ok(ids(checkSheet({ ...s, authorisedBy: '' })).includes('unauthorised'))
})

test('several days with no main day chosen is flagged; choosing one explains itself', () => {
  const s = { ...livespotAsWritten(), mainDate: '' }
  assert.ok(ids(checkSheet(s)).includes('main-day'))
  assert.ok(ids(checkSheet({ ...s, mainDate: '2026-12-11' })).includes('multi-day'))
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

test('planner hand-off: date, head count at the top of the range, set-up and tear-down', () => {
  const s = { ...livespotAsWritten(), endTime: '00:00', tearDown: { date: '', time: '', immediate: true }, setupStart: '19:00', setupEnd: '07:00' }
  const h = plannerHandoff(s, WSC_PLAN)
  assert.equal(h.form.date, '2026-12-11')
  assert.equal(h.form.attendance, '1000')
  assert.equal(h.form.source, 'Q21')
  assert.equal(h.form.venue, 'Exhibition 1, Exhibition 2, VIP Lounge')
  assert.deepEqual(h.phases.setup, { on: true, startDate: '2026-12-09', startTime: '19:00', endDate: '2026-12-10', endTime: '07:00' })
  assert.deepEqual(h.phases.teardown, { on: true, startDate: '2026-12-12', startTime: '00:00', endDate: '2026-12-12', endTime: '12:00' })
  assert.ok(h.notes.some((n) => /700 - 1,000/.test(n)))
  assert.ok(h.notes.some((n) => /Entrance A/.test(n)))
  // set-up with no times falls back to the usual day, and says so
  const g = plannerHandoff({ ...s, setupStart: '', setupEnd: '' }, WSC_PLAN)
  assert.deepEqual(g.phases.setup, { on: true, startDate: '2026-12-09', startTime: '07:00', endDate: '2026-12-09', endTime: '19:00' })
  assert.ok(g.notes.some((n) => /07:00 - 19:00/.test(n)))
  // no plan: nothing ticked, said plainly
  const n = plannerHandoff(s, null)
  assert.deepEqual(n.form.areas, [])
  assert.ok(n.notes.some((x) => /no cleaning plan/.test(x)))
})

test('form <-> server shape: blanks stay null (never 0), numbers come back as text', () => {
  const p = toPayload(livespotAsWritten())
  assert.equal(p.guestsMax, 1000)
  assert.equal(p.tables.rect, null)
  assert.equal(p.chairs.qty, null)
  assert.equal(p.eventId, null)
  const blank = toPayload(emptySheet())
  assert.equal(blank.guestsMin, null)
  assert.equal(blank.cars, null)
  const f = toForm({ title: 'X', guestsMax: 5, tables: { round: 3, rect: null, seatsPerRound: 8 }, chairs: { source: 'ours', qty: 20 } })
  assert.equal(f.guestsMax, '5')
  assert.equal(f.tables.round, '3')
  assert.equal(f.tables.rect, '')
  assert.equal(f.chairs.qty, '20')
  assert.equal(toForm({ title: 'old' }).tables.seatsPerRound, '10')
})

test('run sheet: days in order, power by space, general power only for spaces without their own window', () => {
  const s = { ...livespotAsWritten(), endTime: '00:00', tearDown: { date: '', time: '', immediate: true } }
  const days = buildTimeline(s)
  assert.deepEqual(days.map((d) => d.date), ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'])
  const d10 = days[1].rows.map((r) => `${r.time} ${r.what}`)
  assert.ok(d10.includes('11:00 Power ON'))
  assert.ok(d10.includes('12:00 Security briefing'))
  assert.ok(d10.includes('19:00 Power OFF'))
  const d11 = days[2].rows
  assert.equal(d11.filter((r) => r.what === 'Power ON').length, 2) // two explicit windows; both spaces covered so no extra "general" line
  assert.ok(d11.some((r) => r.what === 'Event starts' && r.time === '18:00'))
  assert.ok(days[3].rows.some((r) => r.what === 'Power OFF' && r.time === '00:00'))
  assert.ok(days[3].rows.some((r) => r.what === 'Tear-down starts'))
  const t = powerTable(s)
  assert.equal(t.find((x) => x.space === 'Exhibition 1').wins.length, 2)
  assert.equal(t.find((x) => x.space === 'VIP Lounge').wins.length, 1)
  // with no explicit windows the general times apply to every space in use
  const g = buildTimeline({ ...s, power: [] })
  assert.ok(g.flatMap((d) => d.rows).some((r) => r.what === 'Power ON' && r.detail.includes('Exhibition 2')))
})

test('run sheet output: text, HTML and page; user text is escaped, open items are listed', () => {
  const s = { ...livespotAsWritten(), title: 'Gala <script>alert(1)</script> & "co"', notes: 'Use <b>side</b> door' }
  const r = buildRunSheet(s, checkSheet(s))
  assert.match(r.text, /RUN SHEET - GALA/)
  assert.match(r.text, /STILL TO CONFIRM/)
  assert.ok(!r.html.includes('<script>'))
  assert.ok(!r.page.includes('<script>alert'))
  assert.match(r.html, /&lt;script&gt;/)
  assert.match(r.html, /&lt;b&gt;side&lt;\/b&gt;/)
  assert.match(r.page, /<!doctype html>/)
  assert.ok(summaryLines(s).some(([k, v]) => k === 'Guests expected' && v === '700 - 1,000'))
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
