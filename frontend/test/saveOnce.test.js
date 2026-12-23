import { test } from 'node:test'
import assert from 'node:assert/strict'
import { saveOnce } from '../src/utils/saveOnce.js'

const fail = (status) => async () => { throw Object.assign(new Error('no'), { status }) }
const ids = []
const ok = async (id) => { ids.push(id); return 'saved' }
const attempt = (slot, status, now) => saveOnce(slot, 'x', (id) => { ids.push(id); return fail(status)() }, now).catch(() => {})

test('the id is kept while the outcome is unknown, then replaced', async () => {
  ids.length = 0
  await attempt('a') // no answer
  await attempt('a', 502)
  await saveOnce('a', 'x', ok)
  await saveOnce('a', 'x', ok)
  assert.equal(new Set(ids.slice(0, 3)).size, 1)
  assert.notEqual(ids[3], ids[2])
})

test('a refusal or an old attempt gets a new id', async () => {
  ids.length = 0
  await attempt('b', 400)
  await attempt('b', undefined, 1000)
  await saveOnce('b', 'x', ok, 1000 + 16 * 60 * 1000)
  assert.equal(new Set(ids).size, 3)
})

test('a second save started while the first is on its way gets its own id', async () => {
  ids.length = 0
  let release
  const first = saveOnce('c', '5', (id) => { ids.push(id); return new Promise((r) => { release = r }) })
  await saveOnce('c', '3', ok)
  release()
  await first
  assert.notEqual(ids[0], ids[1])
})
