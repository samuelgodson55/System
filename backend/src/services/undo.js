/**
 * Taking ledger lines back out again, and putting their effect on stock right.
 *
 * Used by
 *   - "Undo" on the confirmation notice after an issue / receive / return (POST /transactions/undo), and
 *   - the administrator's "delete this ledger line" (DELETE /transactions/:id).
 * Both go through the same checks, so stock can never end up different from what the history says.
 *
 * What may be taken back:
 *   - plain (non-kit) lines and kit lines. "Undo" and the administrator's delete treat a kit entry the same way.
 *     A kit entry is made of several rows (the set + one row per piece) plus the kit's own counters (complete
 *     sets on the shelf + loose pieces per piece). Deleting any row of an entry removes the whole entry, and the
 *     pieces go back where they came from (see reverseKitStock). Kit entries this module cannot reverse with
 *     certainty are refused, as before.
 *   - an issue only while the person has not returned any of it yet (the returns would be left with
 *     nothing they were returned from);
 *   - a receipt / return only while the stock it added is still on the shelf (otherwise stock would go
 *     below zero).
 *   - for "Undo" only: by the person who recorded it (or an administrator) and within UNDO_WINDOW_SECONDS, and a kit
 *     entry only while the kit still lists the contents it had when the entry was made.
 *
 * Everything is all-or-nothing and runs inside withTransaction(). Locks are taken in the same order as
 * everywhere else (items by id, then their ledger lines) so concurrent requests cannot deadlock.
 */
import { HttpError, setSets, setLooseMany, retirePieceEvents } from './kits.js'
import { expandKitEntry, AUTO_CLOSE } from './kitEntry.js'
import { applyStockDelta, roundQty, tidyQty, QTY_EPSILON } from './itemUnits.js'
import { returnableBalance } from './returns.js'
import { linkedToRegister, LINKED_MESSAGE } from './faultStock.js'

/** How long after saving a line "Undo" is still accepted (the screen offers it for a few seconds only). */
export const UNDO_WINDOW_SECONDS = 5 * 60
export const MAX_UNDO_LINES = 200

const NOT_FOUND = 'That entry no longer exists – it may already have been undone'
const KIT_REFUSED = 'Kit transactions cannot be deleted – record a correcting transaction instead'
const CHANGED = 'The contents of this kit have changed since, so it can’t be undone – record a correcting entry instead'
const CHANGED_DELETE = 'The contents of this kit have changed since, so this entry can’t be deleted – record a correcting entry instead'
const wholeQty = (n) => Math.round(Number(n))

/** What one recipient still has of one piece (issued - returned). */
async function pieceBalance(client, itemId, componentId, recipient, department) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN type = 'issue' THEN quantity ELSE 0 END), 0)
          - COALESCE(SUM(CASE WHEN type = 'return' THEN quantity ELSE 0 END), 0) AS bal
     FROM transactions
     WHERE item_id = $1 AND component_id = $2 AND recipient = $3 AND COALESCE(department, '') = $4`,
    [itemId, componentId, recipient, department || '']
  )
  return Number(rows[0].bal)
}

/**
 * Put a kit's counters right after entry rows were taken out of its ledger.
 *
 * The kit is kept as `quantity` complete sets + `loose_quantity` pieces per piece (pieces in store = sets x per-set
 * + loose). Every piece line carries its own effect on the pieces in store: an issue took them out, a return or a
 * receipt brought them in. Reversing a line is therefore the opposite piece movement; the pieces are then put
 * back into sets or taken out of sets exactly as the shelf would do it:
 *   - not enough loose pieces to take out: complete sets are opened (and the pieces they hold become loose);
 *   - pieces came back: whenever every piece has a full set's worth loose, they snap back together into sets.
 * A set-level receipt (sets received as sets) carries no piece lines, so it takes complete sets off the shelf.
 * A kit that lists no contents has no piece lines at all: reversing its issue or return just moves the sets back.
 * Refused when the stock in store is no longer enough (it has been issued out since).
 *
 * `lines` = the kit's removed rows, each with `kind` ('piece' | 'set-receive' | other = no stock of its own).
 * The "set opened" / "repacked" notes of those entries go too, to the extent sets really were closed / reopened (retirePieceEvents).
 */
async function reverseKitStock(client, item, lines, action) {
  const { rows: comps } = await client.query(
    `SELECT * FROM kit_components WHERE kit_id = $1 AND is_active ORDER BY position, name FOR UPDATE`,
    [item.id]
  )
  const byId = new Map(comps.map((c) => [c.id, c]))
  // piece movements recorded against other contents cannot be reversed reliably by anyone. Whole sets received as sets
  // carry no pieces, so an administrator may still delete those.
  if (action === 'delete' && lines.some((t) => t.contents_changed && t.kind !== 'set-receive')) {
    throw new HttpError(409, CHANGED_DELETE)
  }
  // "Undo" promises to put things back exactly, so it refuses when the kit's contents were edited in between
  if (action === 'undo') {
    if (lines.some((t) => t.kind === 'piece' && !byId.has(t.component_id))) throw new HttpError(409, CHANGED)
    for (const set of lines.filter((t) => t.kind === 'set' && t.type === 'issue')) {
      const pieces = new Map(lines.filter((t) => t.parent_txn_id === set.id).map((t) => [t.component_id, wholeQty(t.quantity)]))
      if (comps.some((c) => pieces.get(c.id) !== wholeQty(set.quantity) * c.quantity_per_kit)) throw new HttpError(409, CHANGED)
    }
  }
  const move = new Map() // piece -> pieces going back into store (negative: leaving it)
  let setsMove = 0
  for (const t of lines) {
    // pieces are counted in whole numbers; a set line can be a fraction on a kit with no listed contents (1.4)
    const q = t.kind === 'piece' ? wholeQty(t.quantity) : Number(t.quantity)
    if (t.kind === 'piece') {
      const c = byId.get(t.component_id)
      if (!c) continue // a piece that is no longer part of the kit has no counter to correct
      move.set(c.id, (move.get(c.id) || 0) + (t.type === 'issue' ? q : -q))
    } else if (t.kind === 'set-receive') {
      setsMove -= q
    } else if (t.kind === 'set-plain') {
      setsMove += t.type === 'issue' ? q : -q
    }
  }

  const negative = new HttpError(
    409,
    action === 'undo'
      ? 'Some of this stock has already been issued, so it can no longer be undone.'
      : 'Deleting this entry would make the stock negative – some of it has since been issued, so delete those entries first'
  )
  const startSets = Number(item.quantity)
  let sets = tidyQty(startSets + setsMove)
  if (sets < 0) throw negative

  const loose = new Map(comps.map((c) => [c.id, c.loose_quantity + (move.get(c.id) || 0)]))
  let open = 0 // sets opened to take pieces out (the reverse of a "repacked" note)
  let closed = 0 // sets formed from pieces that came back (the reverse of an "opened" note)
  for (const c of comps) {
    const l = loose.get(c.id)
    if (l < 0) open = Math.max(open, Math.ceil(-l / c.quantity_per_kit))
  }
  if (open) {
    if (open > sets) throw negative
    sets -= open
    for (const c of comps) loose.set(c.id, loose.get(c.id) + open * c.quantity_per_kit)
  } else if ([...move.values()].some((v) => v > 0) && comps.length) {
    const n = Math.min(...comps.map((c) => Math.floor(loose.get(c.id) / c.quantity_per_kit)))
    if (n > 0) {
      closed = n
      sets += n
      for (const c of comps) loose.set(c.id, loose.get(c.id) - n * c.quantity_per_kit)
    }
  }

  await setLooseMany(client, item.id, comps
    .filter((c) => loose.get(c.id) !== c.loose_quantity)
    .map((c) => ({ id: c.id, loose: loose.get(c.id) })))
  if (sets !== startSets) await setSets(client, item.id, roundQty(sets - startSets))
  // the "set opened" / "repacked" notes of the deleted entries describe things that no longer happened: take back as many as the
  // shelf actually went back by (a set that stays open for another entry keeps its note)
  await retirePieceEvents(client, item.id, { kind: 'opened', sets: closed, lines })
  await retirePieceEvents(client, item.id, { kind: 'repacked', sets: open, lines })
  await client.query('UPDATE items SET updated_at = NOW() WHERE id = $1', [item.id]) // screens that watch it reload
}

/**
 * @param client   pg client inside a transaction
 * @param ids      ledger line ids (uuids, already validated)
 * @param opts     { siteId, action: 'undo' | 'delete', actor?: { name, role } }
 *                 `actor` is required for 'undo' (ownership + time window are checked)
 * @returns        { count, itemIds }
 */
export async function reverseLedgerLines(client, ids, { siteId, action = 'undo', actor = null }) {
  const requested = [...new Set(ids)]
  if (!requested.length) throw new HttpError(400, 'Nothing to undo')
  const isAdmin = actor?.role === 'admin'

  // 1) lock the items first (id order), then the ledger lines, then read the lines fresh
  const peek = await client.query('SELECT DISTINCT item_id FROM transactions WHERE id = ANY($1::uuid[])', [requested])
  const itemIds = peek.rows.map((r) => r.item_id).sort()
  if (!itemIds.length) throw new HttpError(404, NOT_FOUND)
  const itemRes = await client.query(
    'SELECT id, quantity, item_type, site_id FROM items WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [itemIds]
  )
  const items = new Map(itemRes.rows.map((r) => [r.id, r]))

  // a kit row goes together with the whole kit entry it belongs to, so half an entry is never removed (decided under
  // the item lock, so no other writer can add to the entry meanwhile). Plain items: exactly the lines asked for.
  let unique = requested
  let folded = new Set()
  const mayReverseKits = action === 'undo' || (action === 'delete' && isAdmin)
  if (mayReverseKits && itemRes.rows.some((i) => i.item_type === 'kit' && i.site_id === siteId)) {
    const entry = await expandKitEntry(client, requested)
    unique = entry.ids
    folded = entry.folded
  }
  const asked = new Set(requested)

  const { rows } = await client.query(
    `SELECT t.*, t.created_at::text AS created_at_exact, (COALESCE(t.recorded_at, t.created_at) >= NOW() - ($2::int * INTERVAL '1 second')) AS in_window,
       EXISTS (SELECT 1 FROM items i WHERE i.id = t.item_id
               AND i.kit_contents_changed_at > COALESCE(t.recorded_at, t.created_at)) AS contents_changed
     FROM transactions t WHERE t.id = ANY($1::uuid[]) ORDER BY t.id FOR UPDATE`,
    [unique, UNDO_WINDOW_SECONDS]
  )
  if (rows.length !== unique.length) throw new HttpError(404, NOT_FOUND)

  // 2) every line must be allowed
  const inEntry = new Set(unique)
  const hasPieces = new Set(rows.filter((t) => t.parent_txn_id && inEntry.has(t.parent_txn_id)).map((t) => t.parent_txn_id))
  let sawKit = false
  // kits that list no contents (a vacuum cleaner saved as "Kit"): their issues and returns are plain counts of sets
  const { rows: listed } = await client.query(
    'SELECT DISTINCT kit_id FROM kit_components WHERE kit_id = ANY($1::uuid[]) AND is_active',
    [itemIds]
  )
  const hasContents = new Set(listed.map((r) => r.kit_id))
  for (const t of rows) {
    const item = items.get(t.item_id)
    // a ledger line belongs to its item's site; one from another site does not exist as far as this request is concerned
    if (!item || item.site_id !== siteId) throw new HttpError(404, NOT_FOUND)
    if (item.item_type === 'kit' || t.component_id || t.parent_txn_id) {
      // ownership and the time window for "Undo" are checked below, on every line of the entry
      if (!mayReverseKits) throw new HttpError(400, KIT_REFUSED)
      if (item.item_type !== 'kit') throw new HttpError(400, KIT_REFUSED)
      sawKit = true
      if (t.component_id) t.kind = 'piece' // moves the pieces in store (issue out, return / receipt in)
      else if (hasPieces.has(t.id)) t.kind = 'set' // the set line of an entry: its pieces carry the stock
      else if (folded.has(t.id)) t.kind = 'set-closer' // a further set line / the automatic closing line: ledger only
      else if (t.type === 'receive' && !t.parent_txn_id) t.kind = 'set-receive' // complete sets received as sets
      else if (t.type === 'return' && AUTO_CLOSE.test(t.notes || '')) t.kind = 'set-closer'
      // no contents now and none edited since: the line moved exactly its own quantity of sets
      else if (!hasContents.has(t.item_id) && !t.contents_changed && (t.type === 'issue' || t.type === 'return')) t.kind = 'set-plain'
      else if (t.contents_changed) throw new HttpError(409, action === 'undo' ? CHANGED : CHANGED_DELETE)
      else throw new HttpError(400, KIT_REFUSED) // a set line whose stock effect cannot be told: correct it with a new entry
    }
    if (action === 'undo') {
      if (!isAdmin && t.performed_by !== actor?.name) throw new HttpError(403, 'Only the person who recorded this can undo it')
      if (!t.in_window) throw new HttpError(409, 'It is too late to undo this – record a correcting entry instead')
      if (t.contents_changed) throw new HttpError(409, CHANGED)
    }
  }
  if (sawKit && rows.every((t) => t.kind === 'set-closer')) {
    throw new HttpError(409, 'This line closes a set automatically once all its pieces are back. Delete the piece returns it belongs to instead.')
  }

  // lines made from Faults & Missing are corrected there, or the record and the stock number would disagree
  if (await linkedToRegister(client, rows.map((t) => t.fault_id))) throw new HttpError(409, LINKED_MESSAGE)

  // recovered parts: do not remove a line that later records were made from (a repair that has come back, a receipt
  // whose parts were reissued / disposed of), or those records would point at nothing
  const dependents = await client.query(
    'SELECT 1 FROM transactions WHERE source_txn_id = ANY($1::uuid[]) AND NOT (id = ANY($1::uuid[])) LIMIT 1',
    [unique]
  )
  if (dependents.rows.length) {
    throw new HttpError(409, 'Parts from this entry have since been reissued, repaired, exchanged or disposed of. Delete those later entries first.')
  }

  // kits: when pieces were returned afterwards and the set was closed for them automatically, that closing line
  // depends on the entries before it - take the newest first (the closing line goes together with its own return)
  if (sawKit) {
    const keys = new Map()
    for (const t of rows) {
      if (t.kind !== 'piece' || !t.recipient || (t.type !== 'issue' && t.type !== 'return')) continue
      const key = `${t.item_id}\u0000${t.recipient}\u0000${t.department || ''}`
      const at = new Date(t.created_at).getTime()
      const k = keys.get(key)
      if (!k || at < k.at) keys.set(key, { t, at })
    }
    for (const { t } of keys.values()) {
      const later = await client.query(
        `SELECT 1 FROM transactions
         WHERE item_id = $1 AND component_id IS NULL AND parent_txn_id IS NULL AND type = 'return'
           AND notes ILIKE 'Auto-closed%' AND recipient = $2 AND COALESCE(department, '') = $3
           AND created_at >= $4 AND NOT (id = ANY($5::uuid[])) LIMIT 1`,
        [t.item_id, t.recipient, t.department || '', t.created_at, unique]
      )
      if (later.rows.length) {
        throw new HttpError(409, `Pieces of this set were returned afterwards and the set was closed automatically for ${t.recipient}. Delete the later entries first, newest first.`)
      }
    }
  }

  // 3) take the lines out and work out what that does to each plain item
  await client.query('DELETE FROM transactions WHERE id = ANY($1::uuid[])', [unique])

  const delta = new Map()
  for (const t of rows) {
    if (items.get(t.item_id).item_type === 'kit') continue // kits keep sets + loose pieces: put right below
    const q = Number(t.quantity)
    delta.set(t.item_id, roundQty((delta.get(t.item_id) || 0) + (t.type === 'issue' ? q : -q)))
  }

  // 4) the history that remains must still make sense
  //    a) an issue that was (partly) returned: the returns would have nothing to be returned from
  const people = new Map()
  for (const t of rows) {
    if (t.type === 'issue' && t.recipient && !t.component_id) people.set(`${t.item_id}\u0000${t.recipient}\u0000${t.department || ''}`, t)
  }
  const returnedAlready = (t) => new HttpError(
    409,
    action === 'undo'
      ? `${t.recipient} has already returned some of this, so it can no longer be undone. Undo or delete the matching return first.`
      : `${t.recipient} has already returned some of this issue. Delete the matching return entries first, then this one.`
  )
  for (const t of people.values()) {
    const left = await returnableBalance(client, t.item_id, t.recipient, t.department)
    if (left < -QTY_EPSILON) throw returnedAlready(t)
  }
  //    ... the same for every piece of a kit
  const peopleByPiece = new Map()
  for (const t of rows) {
    if (t.type === 'issue' && t.recipient && t.component_id) peopleByPiece.set(`${t.component_id}\u0000${t.recipient}\u0000${t.department || ''}`, t)
  }
  for (const t of peopleByPiece.values()) {
    const left = await pieceBalance(client, t.item_id, t.component_id, t.recipient, t.department)
    if (left < -QTY_EPSILON) throw returnedAlready(t)
  }
  //    b) stock that came in must still be there to take out again
  for (const [itemId, d] of delta) {
    if (tidyQty(Number(items.get(itemId).quantity) + d) < -QTY_EPSILON) {
      throw new HttpError(
        409,
        action === 'undo'
          ? 'Some of this stock has already been issued, so it can no longer be undone.'
          : 'Deleting this entry would make the stock negative'
      )
    }
  }

  // 5) put stock right (id order, like every other writer)
  for (const itemId of [...delta.keys()].sort()) {
    await applyStockDelta(client, itemId, delta.get(itemId), { clampAtZero: true })
  }
  const kitIds = [...new Set(rows.filter((t) => items.get(t.item_id).item_type === 'kit').map((t) => t.item_id))].sort()
  for (const kitId of kitIds) {
    await reverseKitStock(client, items.get(kitId), rows.filter((t) => t.item_id === kitId), action)
  }
  return {
    count: rows.length,
    itemIds: [...new Set([...delta.keys(), ...kitIds])],
    deletedIds: unique,
    extraIds: unique.filter((id) => !asked.has(id)), // lines that were not asked for but belong to the same kit entry
  }
}
