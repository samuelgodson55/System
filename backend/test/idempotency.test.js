import test from 'node:test'
import assert from 'node:assert/strict'
import { runOnce, forgetAll } from '../src/services/idempotency.js'

const ID = 'req-12345678'
test('a refused result is not remembered, so the same retry runs again', async () => {
  forgetAll()
  let n = 0
  const fn = async () => (++n === 1 ? { status: 400, error: 'nope' } : { id: 'ok' })
  assert.equal((await runOnce('u', ID, 'fp', fn)).result.error, 'nope')
  const second = await runOnce('u', ID, 'fp', fn)
  assert.equal(second.result.id, 'ok')
  assert.equal(second.replayed, false)
})

test('a booked result is replayed, not booked twice', async () => {
  forgetAll()
  let n = 0
  const fn = async () => ({ id: ++n })
  await runOnce('u', ID, 'fp', fn)
  const again = await runOnce('u', ID, 'fp', fn)
  assert.equal(again.replayed, true)
  assert.equal(n, 1)
})

test('forgetAll and stillValid stop stale results being replayed', async () => {
  forgetAll()
  let n = 0
  const fn = async () => ({ id: ++n })
  await runOnce('u', ID, 'fp', fn)
  const gone = await runOnce('u', ID, 'fp', fn, async () => false)
  assert.equal(gone.replayed, false)
  assert.equal(n, 2)
  forgetAll()
  assert.equal((await runOnce('u', ID, 'fp', fn)).replayed, false)
})
