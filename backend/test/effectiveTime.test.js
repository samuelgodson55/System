import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMoment, readOccurredAt, formatMoment, balanceKeys, MAX_BACKDATE_DAYS } from '../src/services/effectiveTime.js'
import { HttpError } from '../src/services/kits.js'
import { mapTxn } from '../src/services/mappers.js'
import { SQL } from '../src/db/schema.js'
import { ACTIONS } from '../src/services/audit.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8')
const NOW = new Date('2026-12-13T08:00:00Z')
const admin = { role: 'admin' }
const refused = (fn, status) => assert.throws(fn, (e) => e instanceof HttpError && e.status === status)

test('only an administrator may set the date and time of an entry', () => {
  for (const role of ['staff', 'manager', undefined]) refused(() => readOccurredAt('2026-12-12T21:30:00Z', { role }, NOW), 403)
  assert.equal(readOccurredAt('2026-12-12T21:30:00Z', admin, NOW).toISOString(), '2026-12-12T21:30:00.000Z')
})

test('nothing asked for means "now": no change for existing behaviour', () => {
  for (const v of [undefined, null, '']) assert.equal(readOccurredAt(v, { role: 'staff' }, NOW), null)
  assert.equal(readOccurredAt('2026-12-13T07:59:30Z', admin, NOW), null) // within a minute of now
})

test('the moment must be a real ISO time with an explicit offset', () => {
  for (const v of ['garbage', '2026-12-12', '2026-12-12T21:30:00', '12/12/2026 21:30', 5, {}, '2026-13-40T10:00:00Z']) {
    refused(() => parseMoment(v, admin, NOW), 400)
  }
  assert.ok(parseMoment('2026-12-12T21:30:00+01:00', admin, NOW))
  assert.ok(parseMoment('2026-12-12T21:30:00.123Z', admin, NOW))
})

test('never in the future (a slightly fast clock is tolerated) and never beyond the back-date limit', () => {
  refused(() => parseMoment('2026-12-13T09:00:00Z', admin, NOW), 400)
  assert.ok(parseMoment('2026-12-13T08:01:00Z', admin, NOW).getTime() <= NOW.getTime()) // clamped to now
  const limit = new Date(NOW.getTime() - MAX_BACKDATE_DAYS * 86400000)
  assert.ok(parseMoment(new Date(limit.getTime() + 60000).toISOString(), admin, NOW))
  refused(() => parseMoment(new Date(limit.getTime() - 60000).toISOString(), admin, NOW), 400)
})

test('formatMoment shows the viewer\'s own clock, and falls back to UTC for an unknown zone', () => {
  const d = new Date('2026-12-12T21:30:00Z')
  assert.match(formatMoment(d, 'Africa/Lagos'), /12 Dec 2026, 22:30/)
  assert.match(formatMoment(d, 'Not/AZone'), /21:30 UTC/)
  assert.match(formatMoment(d), /21:30 UTC/)
})

test('balanceKeys groups issue / return lines by item + person + department + kit piece', () => {
  const rows = [
    { type: 'issue', item_id: 'i1', recipient: 'A', department: 'X', component_id: null },
    { type: 'return', item_id: 'i1', recipient: 'A', department: 'X', component_id: null },
    { type: 'issue', item_id: 'i1', recipient: 'A', department: null, component_id: null },
    { type: 'issue', item_id: 'i1', recipient: 'A', department: 'X', component_id: 'c1' },
    { type: 'receive', item_id: 'i1', recipient: null, department: null, component_id: null },
  ]
  assert.equal(balanceKeys(rows).length, 3)
})

test('the ledger line API exposes the real entry time (null for ordinary lines)', () => {
  const base = { id: 'x', item_id: 'i', type: 'issue', quantity: '1', unit_quantity: '1', created_at: '2026-12-12T21:30:00Z' }
  assert.equal(mapTxn(base).recordedAt, null)
  assert.equal(mapTxn({ ...base, recorded_at: '2026-12-13T08:00:00Z' }).recordedAt, '2026-12-13T08:00:00Z')
})

test('schema: additive column + trigger, safe to run again', () => {
  assert.match(SQL, /ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMPTZ;/)
  assert.match(SQL, /CREATE OR REPLACE FUNCTION transactions_effective_time\(\)/)
  assert.match(SQL, /IF NOT EXISTS \(SELECT 1 FROM pg_trigger WHERE tgname = 'transactions_effective_time_ins'/)
  assert.match(SQL, /current_setting\('app\.effective_at', true\)/)
  assert.doesNotMatch(SQL, /DROP COLUMN|DROP TRIGGER transactions_effective/)
})

test('every route that writes stock accepts the chosen time, and Undo counts from the real entry time', () => {
  const src = read('routes/transactions.js')
  assert.equal((src.match(/withTransaction\(stamped\(/g) || []).length, 4) // single, kit, return-batch, bulk
  assert.match(src, /b\.occurredAt \?\? null\]\),/) // a retry with a different time is not a replay
  assert.match(read('services/undo.js'), /COALESCE\(t\.recorded_at, t\.created_at\)/)
  assert.ok(ACTIONS['ledger.backdated'] && ACTIONS['ledger.retimed'])
})
