// Run with: node --test test/
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDateText, parseDateText } from '../src/utils/dateInput.js'

test('format: the month is always spelled out', () => {
  assert.equal(formatDateText('2026-12-06'), '06-Dec-2026')
  assert.equal(formatDateText('2026-01-01T23:30:00.000Z'), '01-Jan-2026')
  assert.equal(formatDateText(''), '')
  assert.equal(formatDateText(null), '')
  assert.equal(formatDateText('2026-02-30'), '', 'not a real day')
  assert.equal(formatDateText('garbage'), '')
})

test('parse: the usual ways of writing a day-first date', () => {
  for (const t of ['06-Dec-2026', '6 dec 2026', '6 December 2026', '06/12/2026', '6.12.2026', '06-12-2026', '06122026', '6dec2026', ' 06 - Dec - 2026 ', '2026-12-06', '6 Sept 2026']) {
    const want = t.includes('Sept') ? '2026-09-06' : '2026-12-06'
    assert.equal(parseDateText(t), want, t)
  }
})

test('parse: impossible or ambiguous text is refused, never guessed', () => {
  for (const t of ['', '   ', '31-Feb-2026', '29-Feb-2027', '32-Jan-2026', '06-13-2026', '06-Foo-2026', '06-De-2026', '06-Dec', '12/2026', '06-Dec-26x', 'dd-mmm-yyyy', '06-Dec-1800', '06-Dec-2200']) {
    assert.equal(parseDateText(t), null, JSON.stringify(t))
  }
  assert.equal(parseDateText('29-Feb-2028'), '2028-02-29', 'a real leap day')
})

test('parse: a two-digit year only counts when the person has finished typing', () => {
  assert.equal(parseDateText('06/12/26'), '2026-12-06')
  assert.equal(parseDateText('06/12/26', { shortYear: false }), null)
  assert.equal(parseDateText('06/12/2026', { shortYear: false }), '2026-12-06')
})

test('format then parse round-trips every day of a leap year', () => {
  for (let i = 0; i < 366; i++) {
    const iso = new Date(Date.UTC(2028, 0, 1 + i)).toISOString().slice(0, 10)
    assert.equal(parseDateText(formatDateText(iso)), iso)
  }
})
