/**
 * Replay protection for bulk requests.
 *
 * A double-click, a flaky connection or an impatient retry must never book the same batch twice.
 * The browser sends a random `requestId` with each batch. While a batch is running, a second
 * request with the same id is refused; once it has finished, a repeat with the SAME content gets
 * the original result back instead of being booked again. A repeat whose content has changed is
 * treated as a new batch. Failed requests are forgotten, so they can simply be retried: that includes a
 * request that was REFUSED (a thrown error, or a result carrying `{ status >= 400, error }`), because nothing was
 * booked and the reason for the refusal may be gone by the time the person tries again.
 *
 * A remembered result is also dropped when it no longer describes anything real: after a backup restore
 * (`forgetAll`) or when the caller's `stillValid(result)` says the thing it points at is gone.
 *
 * Kept in memory (the API is a single process): after a restart a retry is treated as new, which is
 * the same behaviour as before this existed. Entries expire after 15 minutes.
 */
const TTL_MS = 15 * 60 * 1000
const MAX_ENTRIES = 2000
const entries = new Map() // key -> { state: 'running' | 'done', fingerprint, result, at }

function sweep() {
  const now = Date.now()
  for (const [k, v] of entries) if (now - v.at > TTL_MS) entries.delete(k)
  // hard cap: drop the oldest first
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value)
}

const validId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(v)

/** A result that only reports a refusal. Nothing was booked, so it must never be replayed. */
const isRefusal = (r) => !!r && typeof r === 'object' && typeof r.error === 'string' && Number(r.status) >= 400

/** Forget every remembered request. A restored backup rewinds the database, so earlier results no longer hold. */
export function forgetAll() {
  entries.clear()
}

/**
 * Run `fn` at most once per (user, requestId, content). Returns { result, replayed }.
 * Throws { status: 409 } when the same request is still running.
 * `stillValid(result)` (optional) is asked before a finished result is replayed; when it says no (or throws), the
 * remembered result is dropped and the request runs again as a new one.
 */
export async function runOnce(userKey, requestId, fingerprint, fn, stillValid) {
  if (!validId(requestId)) return { result: await fn(), replayed: false }
  sweep()
  const key = `${userKey}:${requestId}`
  const hit = entries.get(key)
  if (hit && hit.fingerprint === fingerprint) {
    if (hit.state === 'done') {
      let valid = true
      if (stillValid) {
        try { valid = !!(await stillValid(hit.result)) } catch { valid = false }
      }
      if (valid) return { result: hit.result, replayed: true }
      if (entries.get(key) === hit) entries.delete(key)
      return runOnce(userKey, requestId, fingerprint, fn, stillValid)
    }
    const err = new Error('This batch is already being saved – please wait a moment')
    err.status = 409
    throw err
  }
  const entry = { state: 'running', fingerprint, result: null, at: Date.now() }
  entries.set(key, entry)
  try {
    const result = await fn()
    if (isRefusal(result)) {
      // a refusal is an answer, not a booking: tell the caller, but let the next attempt run for real
      if (entries.get(key) === entry) entries.delete(key)
      return { result, replayed: false }
    }
    entry.state = 'done'
    entry.result = result
    entry.at = Date.now()
    return { result, replayed: false }
  } catch (e) {
    if (entries.get(key) === entry) entries.delete(key)
    throw e
  }
}
