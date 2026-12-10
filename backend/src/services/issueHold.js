/**
 * Issue hold – stock that must not be handed out (e.g. recovered parts waiting for a disposal request).
 *
 * Effective hold of an item = items.issue_hold, else its category's issue_hold, else not held:
 *   NULL  follow the category   TRUE  held   FALSE  released (issuable even if the category is held)
 *
 * Only ISSUING is blocked. Receiving, returning (stock already out must always be able to come back),
 * editing, exports and reports are never affected. Every issue path (single, bulk, kit) calls
 * assertIssuable() / issueHoldFor() inside its transaction, so the rule lives on the server and a stale
 * browser tab can never get around it.
 */
import { HttpError } from './kits.js'

export const MAX_REASON = 300

/** Shared SQL: join the category and expose the effective hold. Use as `FROM items i ${HOLD_JOIN}`. */
export const HOLD_JOIN = 'LEFT JOIN categories hc ON lower(hc.name) = lower(btrim(i.category))'
export const HOLD_COLUMNS = `COALESCE(i.issue_hold, hc.issue_hold, FALSE) AS issue_held,
         hc.issue_hold AS cat_issue_hold, hc.issue_hold_reason AS cat_issue_hold_reason`

/** What to show for one item row that has the HOLD_COLUMNS: { held, source, reason, mode, setBy, setAt }. */
export function describeHold(r) {
  const mode = r.issue_hold === true ? 'hold' : r.issue_hold === false ? 'release' : 'inherit'
  const held = !!r.issue_held
  let source = null
  let reason = null
  if (held) {
    source = r.issue_hold === true ? 'item' : 'category'
    reason = (source === 'item' ? r.issue_hold_reason : r.cat_issue_hold_reason) || null
  }
  return {
    held,
    source, // 'item' | 'category' | null
    reason,
    mode, // the item's own setting: 'inherit' (follow category) | 'hold' | 'release'
    categoryHeld: !!r.cat_issue_hold,
    // the item's own note / who / when (for a hold or for a release)
    note: mode === 'inherit' ? null : r.issue_hold_reason || null,
    setBy: mode === 'inherit' ? null : r.issue_hold_by || null,
    setAt: mode === 'inherit' ? null : r.issue_hold_at || null,
  }
}

export function holdMessage(name, hold) {
  const why = hold.reason ? ` (${hold.reason})` : ''
  return `“${name}” is on hold and cannot be issued${why}. It can be issued again once an administrator releases the hold.`
}

/** Map(itemId -> { name, held, reason }) for the given items (read inside the caller's transaction). */
export async function issueHoldFor(client, itemIds) {
  const ids = [...new Set(itemIds)].filter(Boolean)
  const out = new Map()
  if (!ids.length) return out
  const { rows } = await client.query(
    `SELECT i.id, i.name, i.issue_hold, i.issue_hold_reason,
            ${HOLD_COLUMNS}
     FROM items i ${HOLD_JOIN}
     WHERE i.id = ANY($1::uuid[])`,
    [ids]
  )
  for (const r of rows) out.set(r.id, { name: r.name, ...describeHold(r) })
  return out
}

/** Throws a 409 when the item is on hold. */
export async function assertIssuable(client, itemId) {
  const hold = (await issueHoldFor(client, [itemId])).get(itemId)
  if (hold?.held) throw new HttpError(409, holdMessage(hold.name, hold))
}

/** Trim and bound a reason typed by a person; '' → null. */
export function readReason(v) {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ')
  if (s.length > MAX_REASON) throw new HttpError(400, `The note must be ${MAX_REASON} characters or fewer`)
  return s || null
}
