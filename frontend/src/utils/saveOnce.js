/**
 * Gives a save a requestId that stays the same until the server gives a definite answer, so trying again after a dropped
 * connection cannot book it twice (backend services/saveOnce.js). `slot` says which save this is, not what is in it:
 * if the person changes something before retrying, the server can still say the first attempt went through.
 * Saves run in the background, so a second one can start while the first is still on its way: it gets its own id.
 */
import { newRequestId } from './bulk.js'

const KEEP_MS = 15 * 60 * 1000 // after this a matching save is taken to be a new one
const ANSWERED = [400, 403, 404, 409, 422] // nothing is left in doubt
const memory = new Map() // used when the browser refuses sessionStorage

const read = (key) => {
  try { return JSON.parse(sessionStorage.getItem(key)) || memory.get(key) } catch { return memory.get(key) }
}
const write = (key, value) => {
  if (value) memory.set(key, value)
  else memory.delete(key)
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value))
    else sessionStorage.removeItem(key)
  } catch { /* storage unavailable */ }
}

const sending = new Set() // ids on their way right now

export async function saveOnce(slot, content, send, now = Date.now()) {
  const key = `save:${slot}`
  const waiting = () => (read(key) || []).filter((a) => now - a.at < KEEP_MS)
  // an unanswered earlier attempt: preferably the one with the same content
  const free = waiting().filter((a) => !sending.has(a.id))
  const id = (free.find((a) => a.content === content) || free[0])?.id || newRequestId()
  const keep = (attempt) => {
    const list = [...waiting().filter((a) => a.id !== id), ...(attempt ? [attempt] : [])]
    write(key, list.length ? list : null)
  }
  sending.add(id)
  keep({ id, content: free.find((a) => a.id === id)?.content ?? content, at: now })
  try {
    const result = await send(id)
    keep(null)
    return result
  } catch (e) {
    if (ANSWERED.includes(e.status)) keep(null)
    throw e
  } finally {
    sending.delete(id)
  }
}
