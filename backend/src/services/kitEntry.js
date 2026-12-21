/**
 * Which ledger rows make up one kit entry. Shared by "delete" (services/undo.js) and "change the date & time"
 * (services/effectiveTime.js), so both always act on the same whole entry and never on half of it.
 */

/** The note on the ledger-only line that closes a set once every piece of it is back (kits.js returnKit, db/repair-kit-sets.js). */
export const AUTO_CLOSE = /^Auto-closed/i // written by returnKit() / db/repair-kit-sets.js: a ledger-only line, no stock behind it


/**
 * The rows that belong to the same kit entry as `ids`.
 *   - a whole-kit issue / a return of sets: the set line and every piece line that points at it;
 *   - a return of sets can also have further set lines (one per source / event it is attributed to) and an
 *     "Auto-closed" line, all written in the same save: they are taken with it;
 *   - a piece return on its own (no set line) takes the "Auto-closed" line of its own save with it.
 * "Same save" = same item, person and real moment of entry (recorded_at when the line was back-dated or re-dated, else
 * created_at): two back-dated saves can share a created_at, never a recorded_at.
 * A piece issued / received / returned on its own is just that row. Plain items are never touched.
 * Returns { ids, folded } - `folded` = set lines that carry no stock of their own (further slices, auto-close).
 */
export async function expandKitEntry(client, ids) {
  const group = async (from) => {
    const { rows } = await client.query(
      `SELECT DISTINCT g.id
       FROM transactions t
       JOIN items i ON i.id = t.item_id AND i.item_type = 'kit'
       JOIN transactions g ON g.item_id = t.item_id
        AND (g.id = t.id OR g.id = t.parent_txn_id OR g.parent_txn_id = t.id
             OR (t.parent_txn_id IS NOT NULL AND g.parent_txn_id = t.parent_txn_id))
       WHERE t.id = ANY($1::uuid[])`,
      [from]
    )
    return rows.map((r) => r.id)
  }
  let all = new Set([...ids, ...(await group(ids))])

  // same save, same person: the other set lines of a return and the automatic closing line
  const { rows: save } = await client.query(
    `SELECT s.id, s.component_id, s.parent_txn_id, s.notes,
            EXISTS (SELECT 1 FROM transactions c WHERE c.parent_txn_id = s.id) AS has_children
     FROM transactions t
     JOIN items i ON i.id = t.item_id AND i.item_type = 'kit'
     JOIN transactions s ON s.item_id = t.item_id AND s.type = 'return'
      AND COALESCE(s.recorded_at, s.created_at) = COALESCE(t.recorded_at, t.created_at) AND s.performed_by = t.performed_by
      AND s.recipient IS NOT DISTINCT FROM t.recipient AND s.department IS NOT DISTINCT FROM t.department
     WHERE t.id = ANY($1::uuid[]) AND t.type = 'return'`,
    [[...all]]
  )
  const saveHasSetReturn = save.some((s) => !s.component_id && !s.parent_txn_id && s.has_children)
  const folded = new Set()
  for (const s of save) {
    if (s.component_id || s.parent_txn_id) continue
    if (AUTO_CLOSE.test(s.notes || '') || saveHasSetReturn) {
      all.add(s.id)
      folded.add(s.id)
    }
  }
  // a further set line was clicked: bring the entry it belongs to (and that entry's pieces)
  if (folded.size) all = new Set([...all, ...(await group([...all]))])
  return { ids: [...all], folded }
}

