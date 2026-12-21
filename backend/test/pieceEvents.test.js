import test from 'node:test'
import assert from 'node:assert/strict'
import { recordPieceEvents } from '../src/services/kits.js'

// a fake client that records the SQL it was given; `failOn` makes the matching statement throw
const recorder = (failOn) => {
  const calls = []
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql, params })
      if (failOn && failOn.test(sql)) throw new Error('relation "kit_piece_events" does not exist')
      return { rows: [] }
    },
  }
}
const comps = [{ id: 'a', quantity_per_kit: 2 }, { id: 'b', quantity_per_kit: 1 }]

test('recordPieceEvents writes one row per piece in ONE insert, inside a savepoint', async () => {
  const c = recorder()
  await recordPieceEvents(c, 'kit-1', { kind: 'opened', reason: 'issue', sets: 3, comps, performedBy: 'Ada' })
  assert.equal(c.calls.length, 3)
  assert.match(c.calls[0].sql, /^SAVEPOINT/)
  assert.match(c.calls[1].sql, /INSERT INTO kit_piece_events/)
  assert.match(c.calls[2].sql, /^RELEASE SAVEPOINT/)
  assert.deepEqual(c.calls[1].params, ['kit-1', 'opened', 'issue', 3, 'Ada', ['a', 'b'], [2, 1], null])
})

test('recordPieceEvents follows an administrator\'s back-dated entry (same setting the ledger trigger uses)', async () => {
  const c = recorder()
  await recordPieceEvents(c, 'kit-1', { kind: 'repacked', reason: 'manual', sets: 1, comps })
  assert.match(c.calls[1].sql, /current_setting\('app\.effective_at', true\)/)
  assert.equal(c.calls[1].params[4], null) // nobody recorded: stored as NULL, not the text "undefined"
})

test('recordPieceEvents does nothing when no set was opened / formed or there are no pieces', async () => {
  for (const args of [{ sets: 0, comps }, { sets: -1, comps }, { sets: 1, comps: [] }, { sets: 1, comps: undefined }, { sets: undefined, comps }]) {
    const c = recorder()
    await recordPieceEvents(c, 'kit-1', { kind: 'opened', reason: 'issue', ...args })
    assert.equal(c.calls.length, 0)
  }
})

test('a failing history write never stops the stock movement: it is rolled back to the savepoint and not thrown', async () => {
  const c = recorder(/INSERT INTO kit_piece_events/)
  const logged = []
  const orig = console.error
  console.error = (...a) => logged.push(a.join(' '))
  try {
    await assert.doesNotReject(recordPieceEvents(c, 'kit-1', { kind: 'opened', reason: 'issue', sets: 1, comps }))
  } finally {
    console.error = orig
  }
  assert.match(c.calls.at(-1).sql, /^ROLLBACK TO SAVEPOINT/)
  assert.equal(logged.length, 1)
  assert.match(logged[0], /stock was still updated/)
})
