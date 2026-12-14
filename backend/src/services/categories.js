/**
 * Editable categories.
 *
 * items.category stays plain text (every query, export and SKU rule keeps using it); the
 * `categories` table is the managed list on top of it, so a category can be renamed, merged
 * into another one, or removed when nothing uses it.
 *
 * Case/spacing is ignored when comparing ("cleaning " = "Cleaning"). Every writer takes the same
 * advisory lock FIRST (before any row locks) so concurrent edits can never deadlock or create
 * duplicates.
 */
import { pool } from '../db/pool.js'
import { HttpError } from './kits.js'
import { readReason } from './issueHold.js'
import { isUuid } from '../middleware/validate.js'

const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('categories_write'))"

export const normCategory = (v) => String(v ?? '').trim().replace(/\s+/g, ' ')

function checkName(name) {
  if (!name) throw new HttpError(400, 'Category name is required')
  if (name.length > 100) throw new HttpError(400, 'Category must be 100 characters or fewer')
}

/** Add any category used by an item but missing from the list (also repairs a restored backup). */
export async function syncCategoriesFromItems() {
  // The list is almost always complete, so check with a plain read first: taking the write lock and
  // opening a transaction on every dropdown load (this runs on GET) was pure overhead.
  const { rows: missing } = await pool.query(
    `SELECT 1 FROM items i
     WHERE i.category IS NOT NULL AND btrim(i.category) <> ''
       AND NOT EXISTS (SELECT 1 FROM categories c WHERE lower(c.name) = lower(btrim(i.category)))
     LIMIT 1`
  )
  if (!missing.length) return
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(LOCK_SQL)
    await client.query(
      `INSERT INTO categories (name)
       SELECT DISTINCT ON (lower(btrim(i.category))) left(btrim(i.category), 100)
       FROM items i
       WHERE i.category IS NOT NULL AND btrim(i.category) <> ''
         AND NOT EXISTS (SELECT 1 FROM categories c WHERE lower(c.name) = lower(btrim(i.category)))
       ORDER BY lower(btrim(i.category)), btrim(i.category)
       ON CONFLICT DO NOTHING`
    )
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

/** Categories with how many items use each, A–Z (and whether the category is on issue hold). */
export async function listCategories(db = pool) {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.issue_hold, c.issue_hold_reason, c.issue_hold_by, c.issue_hold_at, c.track_returns,
            COALESCE(u.n, 0)::int AS item_count
     FROM categories c
     LEFT JOIN (
       SELECT lower(btrim(category)) AS k, COUNT(*) AS n FROM items GROUP BY 1
     ) u ON u.k = lower(c.name)
     ORDER BY lower(c.name), c.name`
  )
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    itemCount: r.item_count,
    trackReturns: !!r.track_returns, // recovered-parts register: items here are tracked by department and disposal
    issueHold: !!r.issue_hold,
    issueHoldReason: r.issue_hold ? r.issue_hold_reason || null : null,
    issueHoldBy: r.issue_hold ? r.issue_hold_by || null : null,
    issueHoldAt: r.issue_hold ? r.issue_hold_at || null : null,
  }))
}

/**
 * Put a whole category on issue hold, or lift it. New items saved in a held category are covered
 * automatically; an item can still be released on its own (see items.issue_hold). Nothing else changes.
 */
export async function setCategoryHold(client, id, held, rawReason, performedBy) {
  await client.query(LOCK_SQL)
  const reason = held ? readReason(rawReason) : null
  const { rows } = await client.query(
    `UPDATE categories SET issue_hold = $2, issue_hold_reason = $3, issue_hold_by = $4, issue_hold_at = NOW()
     WHERE id = $1 RETURNING id, name`,
    [id, !!held, reason, held ? performedBy || 'Unknown' : null]
  )
  if (!rows[0]) throw new HttpError(404, 'Category not found')
  return { id: rows[0].id, name: rows[0].name, issueHold: !!held, issueHoldReason: reason }
}

/**
 * Switch the recovered-parts register on or off for a category. Only decides whether the category's items appear in
 * the Recovered Parts register; stock, holds, SKUs and the ledger are never touched.
 */
export async function setCategoryTracking(client, id, tracked) {
  await client.query(LOCK_SQL)
  const { rows } = await client.query(
    'UPDATE categories SET track_returns = $2, updated_at = NOW() WHERE id = $1 RETURNING id, name',
    [id, !!tracked]
  )
  if (!rows[0]) throw new HttpError(404, 'Category not found')
  return { id: rows[0].id, name: rows[0].name, trackReturns: !!tracked }
}

/**
 * The category's canonical spelling for saving on an item, creating it if it is new.
 * Call inside the caller's transaction, before locking any item row.
 */
export async function ensureCategory(client, raw) {
  const name = normCategory(raw)
  if (!name) return name
  checkName(name)
  await client.query(LOCK_SQL)
  const hit = await client.query('SELECT name FROM categories WHERE lower(name) = lower($1)', [name])
  if (hit.rows[0]) return hit.rows[0].name
  // not listed yet: prefer the spelling items already use, otherwise the typed one
  const used = await client.query(
    `SELECT btrim(category) AS category FROM items
     WHERE lower(btrim(category)) = lower($1)
     GROUP BY btrim(category) ORDER BY COUNT(*) DESC LIMIT 1`,
    [name]
  )
  const spelling = used.rows[0]?.category || name
  await client.query('INSERT INTO categories (name) VALUES ($1) ON CONFLICT DO NOTHING', [spelling])
  return spelling
}

/** Create a category on its own (no item yet). Returns { created, category }. */
export async function createCategory(client, raw) {
  const name = normCategory(raw)
  checkName(name)
  await client.query(LOCK_SQL)
  const hit = await client.query('SELECT id, name FROM categories WHERE lower(name) = lower($1)', [name])
  if (hit.rows[0]) return { created: false, category: hit.rows[0] }
  const { rows } = await client.query('INSERT INTO categories (name) VALUES ($1) RETURNING id, name', [name])
  return { created: true, category: rows[0] }
}

/**
 * Rename a category: the list entry and every item that uses it change together (one
 * transaction). If the new name is already another category, the caller must pass merge=true;
 * the items then move into that category and this entry disappears.
 * Quantities, SKUs and the ledger are never touched.
 */
export async function renameCategory(client, id, rawName, { merge = false } = {}) {
  const name = normCategory(rawName)
  checkName(name)
  await client.query(LOCK_SQL)
  const cur = await client.query('SELECT id, name FROM categories WHERE id = $1 FOR UPDATE', [id])
  if (!cur.rows[0]) throw new HttpError(404, 'Category not found')
  const old = cur.rows[0].name

  const clash = await client.query(
    'SELECT id, name FROM categories WHERE lower(name) = lower($1) AND id <> $2',
    [name, id]
  )
  let final = name
  let merged = false
  if (clash.rows[0]) {
    if (!merge) {
      const err = new HttpError(409, `“${clash.rows[0].name}” already exists`)
      err.extra = { code: 'CATEGORY_EXISTS', existing: clash.rows[0] }
      throw err
    }
    final = clash.rows[0].name
    merged = true
    // Folding a category that is on issue hold into one that is not must not quietly make its items issuable:
    // the hold moves to the category they now belong to.
    await client.query(
      `UPDATE categories t SET issue_hold = TRUE, issue_hold_reason = o.issue_hold_reason,
              issue_hold_by = o.issue_hold_by, issue_hold_at = o.issue_hold_at
       FROM categories o WHERE o.id = $1 AND o.issue_hold AND t.id = $2 AND NOT t.issue_hold`,
      [id, clash.rows[0].id]
    )
    // Same for the recovered-parts register: its parts must not vanish from it because of a merge.
    await client.query(
      `UPDATE categories t SET track_returns = TRUE
       FROM categories o WHERE o.id = $1 AND o.track_returns AND t.id = $2 AND NOT t.track_returns`,
      [id, clash.rows[0].id]
    )
  }

  // updated_at is left alone on purpose: a rename is not a stock change
  const moved = await client.query(
    `UPDATE items SET category = $1
     WHERE lower(btrim(category)) = lower($2) AND category IS DISTINCT FROM $1`,
    [final, old]
  )
  if (merged) {
    await client.query('DELETE FROM categories WHERE id = $1', [id])
    return { id: clash.rows[0].id, name: final, merged: true, itemsUpdated: moved.rowCount }
  }
  await client.query('UPDATE categories SET name = $1, updated_at = NOW() WHERE id = $2', [final, id])
  return { id, name: final, merged: false, itemsUpdated: moved.rowCount }
}

/**
 * Fold several categories into one, all or nothing (call inside a transaction). Each follows the same rules as a
 * rename onto an existing name, so an issue hold or recovered-parts tracking is never lost.
 */
export async function mergeCategories(client, { intoId, fromIds } = {}) {
  const from = [...new Set(Array.isArray(fromIds) ? fromIds : [])].filter((id) => id !== intoId)
  if (!isUuid(intoId) || !from.length || !from.every(isUuid)) {
    throw new HttpError(400, 'Choose the category to keep and at least one to merge into it')
  }
  if (from.length > 100) throw new HttpError(400, 'Merge at most 100 categories at a time')
  await client.query(LOCK_SQL)
  const { rows } = await client.query('SELECT id, name FROM categories WHERE id = ANY($1::uuid[])', [[intoId, ...from]])
  if (rows.length !== from.length + 1) {
    throw new HttpError(404, 'One of these categories no longer exists. Refresh and try again.')
  }
  const names = new Map(rows.map((r) => [r.id, r.name]))
  const keep = names.get(intoId)
  let itemsUpdated = 0
  for (const id of from) {
    itemsUpdated += (await renameCategory(client, id, keep, { merge: true })).itemsUpdated
  }
  return { id: intoId, name: keep, merged: from.length, mergedNames: from.map((id) => names.get(id)), itemsUpdated }
}

/** Remove a category from the list. Refused while any item still uses it. */
export async function deleteCategory(client, id) {
  await client.query(LOCK_SQL)
  const cur = await client.query('SELECT id, name FROM categories WHERE id = $1 FOR UPDATE', [id])
  if (!cur.rows[0]) throw new HttpError(404, 'Category not found')
  const used = await client.query(
    'SELECT COUNT(*)::int AS n FROM items WHERE lower(btrim(category)) = lower($1)',
    [cur.rows[0].name]
  )
  if (used.rows[0].n > 0) {
    throw new HttpError(
      409,
      `${used.rows[0].n} item(s) still use “${cur.rows[0].name}”. Rename it, or move those items to another category first.`
    )
  }
  await client.query('DELETE FROM categories WHERE id = $1', [id])
}
