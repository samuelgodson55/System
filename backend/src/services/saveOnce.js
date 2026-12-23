/**
 * Book a stock save (kit or single item) at most once per (user, requestId).
 *
 * The browser keeps the same requestId until it gets a definite answer, so a retry after a dropped connection lands here.
 * The id is claimed in the SAME transaction as the save: a refused or failed save leaves nothing behind, a second request
 * arriving meanwhile waits for the first to finish, and it still works after a server restart.
 * Must run inside withTransaction(), before any other lock is taken.
 */
import { createHash } from 'node:crypto'
import { HttpError } from './kits.js'

const validId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(v)
/** Same content, same text, whatever order the keys arrived in. */
const canonical = (v) =>
  Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
      : JSON.stringify(v ?? null)
// kit saves answer { parent, children } or { transactions }; a single-item save is its row (plus _ids when a return was split)
const linesOf = (r) => r?._ids || [r, r?.parent, ...(r?.children || []), ...(r?.transactions || [])].map((t) => t?.id).filter(Boolean)

export async function saveOnce(client, { userKey, requestId, content }, fn) {
  if (!validId(requestId)) return fn() // a screen loaded before this existed
  const fingerprint = createHash('sha256').update(canonical(content)).digest('hex')
  await client.query(`DELETE FROM kit_save_requests WHERE created_at < NOW() - INTERVAL '1 day'`)
  const claim = await client.query(
    'INSERT INTO kit_save_requests (user_key, request_id, fingerprint) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
    [userKey, requestId, fingerprint]
  )
  if (!claim.rowCount) {
    const { rows: [seen] } = await client.query(
      'SELECT fingerprint, response FROM kit_save_requests WHERE user_key = $1 AND request_id = $2 FOR UPDATE',
      [userKey, requestId]
    )
    const ids = linesOf(seen.response)
    const { rows: [left] } = await client.query('SELECT COUNT(*)::int AS n FROM transactions WHERE id = ANY($1::uuid[])', [ids])
    if (left.n === ids.length) {
      if (seen.fingerprint !== fingerprint) {
        throw new HttpError(409, 'Your earlier attempt was saved. Check the history before entering this again.')
      }
      return seen.response
    }
    // the earlier entry has since been undone or deleted: this is a new save
    await client.query('UPDATE kit_save_requests SET fingerprint = $3 WHERE user_key = $1 AND request_id = $2', [userKey, requestId, fingerprint])
  }
  const result = await fn()
  await client.query(
    'UPDATE kit_save_requests SET response = $3::jsonb, created_at = NOW() WHERE user_key = $1 AND request_id = $2',
    [userKey, requestId, JSON.stringify(result)]
  )
  return result
}
