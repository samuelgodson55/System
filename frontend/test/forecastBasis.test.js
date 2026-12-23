// Run with: node --test test/   (Node's built-in runner)
import test from 'node:test'
import assert from 'node:assert/strict'
import { consumableReason, crewReason, crewRows, eventDays, periodDays, roleFigure, working } from '../src/utils/forecastBasis.js'
import { buildEmail } from '../src/utils/eventPlanner.js'

test('days: event days are inclusive; the morning a night shift ends is not a day', () => {
  assert.equal(eventDays('2026-12-26', '2026-12-27'), 2)
  assert.equal(eventDays('2026-12-26', ''), 1)
  assert.equal(periodDays({ startDate: '2026-12-23', startTime: '19:00', endDate: '2026-12-26', endTime: '19:00' }), 3)
  assert.equal(periodDays({ startDate: '2026-12-28', startTime: '02:00', endDate: '2026-12-28', endTime: '09:00' }), 1)
})

test('figures: (day + night) x days, with an empty night box meaning the same as day', () => {
  assert.equal(roleFigure('55', '70', { days: 2, shiftsPerDay: 2 }).total, 250)
  assert.equal(roleFigure('2', '', { days: 2, shiftsPerDay: 2 }).total, 8)
  assert.equal(roleFigure('10', '0', { days: 3, shiftsPerDay: 2 }).total, 30)
  assert.equal(working(roleFigure('39', '', { days: 2 })), '39 × 2 days')
})

test('the request as sent for the concert is reproduced from per-shift figures', () => {
  const two = { days: 2, shiftsPerDay: 2 }
  const event = crewRows({ fm: '2', hse: '2', firstaid: '1', electrical: '12', cleaners: '55' }, { cleaners: '70' }, two)
  assert.deepEqual(event.map((r) => r.total), [8, 8, 4, 48, 250])
  const mail = buildEmail({
    eventName: 'Concert', date: '2026-12-26', endDate: '2026-12-27', startTime: '16:00', endTime: '00:00',
    crew: { security: '39', cleaners: '55' }, shift: { days: 2, shiftsPerDay: 1, night: {} },
    phases: {
      setup: { on: true, startDate: '2026-12-23', startTime: '19:00', endDate: '2026-12-26', endTime: '19:00', crew: { security: '10', cleaners: '35' }, shift: { days: 3, shiftsPerDay: 2, night: {} } },
      teardown: { on: true, startDate: '2026-12-28', startTime: '02:00', endDate: '2026-12-28', endTime: '09:00', crew: { security: '10', cleaners: '50' }, shift: { days: 1, shiftsPerDay: 1 } },
    },
  })
  assert.match(mail.text, /Saturday, December 26, 2026 to Sunday, December 27, 2026/)
  assert.match(mail.text, /78 \(39 per shift × 2 days\)/)
  assert.match(mail.text, /60 \(10 day \+ 10 night × 3 days\)/)
  assert.match(mail.text, /210 cleaners \(35 day \+ 35 night × 3 days\)/)
  assert.match(mail.text, /December 23, 2026 to Friday, December 25, 2026/)
  assert.match(mail.text, /50 cleaners\n/)
})

test('reasons: a number with nothing behind it is flagged; a note or matching history supports it', () => {
  const figure = roleFigure('20', '', {})
  const historyRow = { predicted: 20, per100: 1, basedOn: 1, model: 'per-guest', evidence: [{ eventId: 'e', recorded: 40, shifts: 2, attendance: 2000 }] }
  const history = [{ id: 'e', name: 'Expo' }]
  assert.equal(crewReason({ figure, historyRow: null }).supported, false)
  const ok = crewReason({ figure, historyRow, history })
  assert.equal(ok.supported, true)
  assert.match(ok.text, /Expo: 40 over 2 shifts for 2,000 guests/)
  const changed = crewReason({ figure: roleFigure('30', '', {}), historyRow, history })
  assert.equal(changed.supported, false)
  assert.equal(crewReason({ figure: roleFigure('30', '', {}), historyRow, history, note: '2 per gate' }).supported, true)
})

test('reasons: consumables show guests, days and margin', () => {
  const row = { per100: 0.5, predicted: 15, usedIn: 2, outOf: 2, evidence: [] }
  const r = consumableReason({ row, qty: '33', days: 2, guests: 3000, margin: 10 })
  assert.equal(r.supported, true)
  assert.match(r.text, /0.5 per 100 guests × 3,000 guests × 2 days, plus 10% margin = 33/)
  assert.equal(consumableReason({ row: null, qty: '18', days: 2, guests: 1, margin: 0 }).supported, false)
})

test('email: the basis table is appended only when given, and escaped', () => {
  const base = { eventName: 'X', date: '2026-12-26', crew: { security: 2 } }
  assert.ok(!buildEmail(base).text.includes('BASIS OF FIGURES'))
  const m = buildEmail({ ...base, basis: [{ period: 'Event day', item: 'Security', total: 2, working: '', reason: '<b>gates</b>' }] })
  assert.match(m.text, /BASIS OF FIGURES/)
  assert.ok(m.html.includes('&lt;b&gt;gates&lt;/b&gt;'))
})

test('a role with nobody at night says so instead of "+ 0 night"', () => {
  assert.equal(working(roleFigure('39', '0', { days: 2, shiftsPerDay: 2 })), '39 day shift only × 2 days')
})

import { planReason } from '../src/utils/forecastBasis.js'

test('cleaning plan reason reads the adjusted per-shift number, not the list of shifts', () => {
  const calc = { zones: [{ active: true, name: 'Zone 1 — Stage', cleaners: 6 }], totals: { cleaners: 6 }, adjusted: { cleaners: 10, perShift: [{ cleaners: 10 }, { cleaners: 6 }] } }
  assert.equal(planReason(calc), 'Cleaning plan, duty post by duty post for the spaces in use: 10 per shift (Zone 1 6)')
})
