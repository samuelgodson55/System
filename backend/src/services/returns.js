/**
 * Returns of plain (non-kit) items and "return everything" for one person.
 *
 * Consumables can be returned too (e.g. a pack of gloves handed out by mistake and brought
 * back unopened). Because a consumable is normally used up, its "balance" is simply
 * issued − already returned for that person; the cap keeps the ledger honest but cannot know
 * what was actually consumed, so staff decide whether the goods are fit to go back on the shelf.
 *
 * Every function expects to run inside withTransaction().
 *
 * Source / event attribution
 * --------------------------
 * A return must reverse the *context* of the original issue(s) so that:
 *   - Event history shows the return (event_id is set)
 *   - Item history shows SOURCE = Event / Site correctly
 *
 * Client-supplied source/eventId are ignored for returns. We always allocate the
 * returned quantity against outstanding issue lines in FIFO order (oldest issue
 * first) and write one return row per distinct (source, event_id) bucket. That
 * keeps stock and event nets accurate without requiring the user to re-select
 * the event, and prevents accidental "site" returns when the stock was issued
 * under an event.
 */
import { HttpError, activeComponentCount, returnKitEverything } from './kits.js'
import { applyStockDelta, tidyQty, QTY_EPSILON } from './itemUnits.js'

const bad = (msg) => new HttpError(400, msg)

/** issued − returned of an item (whole-item lines only) for one recipient + department. */
export async function returnableBalance(client, itemId, recipient, department) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN type = 'issue' THEN quantity ELSE 0 END), 0)
          - COALESCE(SUM(CASE WHEN type = 'return' THEN quantity ELSE 0 END), 0) AS outstanding
     FROM transactions
     WHERE item_id = $1 AND recipient = $2 AND component_id IS NULL
       AND COALESCE(department, '') = $3`,
    [itemId, recipient, department || '']
  )
  return tidyQty(rows[0]?.outstanding || 0)
}

/**
 * Build FIFO open-issue buckets for (item, recipient, department).
 * Each bucket is { source, eventId, openQty } and the list is ordered oldest-first.
 * Open qty is computed by walking issues then returns in time order so partial returns
 * against mixed site/event issues are attributed correctly.
 */
export async function openIssueBuckets(client, itemId, recipient, department, componentId = null) {
  const { rows } = await client.query(
    `SELECT type, quantity, source, event_id, created_at
     FROM transactions
     WHERE item_id = $1 AND recipient = $2
       AND COALESCE(department, '') = $3
       AND (($4::uuid IS NULL AND component_id IS NULL) OR component_id = $4)
     ORDER BY created_at ASC, id ASC`,
    [itemId, recipient, department || '', componentId]
  )

  // Running open lots: [{ source, eventId, qty }]
  const lots = []
  for (const r of rows) {
    const q = Number(r.quantity) || 0
    if (r.type === 'issue') {
      lots.push({
        source: r.source || 'site',
        eventId: r.event_id || null,
        qty: q,
      })
    } else if (r.type === 'return') {
      let left = q
      while (left > QTY_EPSILON && lots.length) {
        const lot = lots[0]
        const take = Math.min(lot.qty, left)
        lot.qty = tidyQty(lot.qty - take)
        left = tidyQty(left - take)
        if (lot.qty <= QTY_EPSILON) lots.shift()
      }
    }
  }

  // Merge adjacent identical (source, eventId) for cleaner return rows
  const buckets = []
  for (const lot of lots) {
    if (lot.qty <= QTY_EPSILON) continue
    const last = buckets[buckets.length - 1]
    if (
      last &&
      last.source === lot.source &&
      (last.eventId || null) === (lot.eventId || null)
    ) {
      last.openQty = tidyQty(last.openQty + lot.qty)
    } else {
      buckets.push({
        source: lot.source || 'site',
        eventId: lot.eventId || null,
        openQty: tidyQty(lot.qty),
      })
    }
  }
  return buckets
}

/**
 * Allocate `qty` against openIssueBuckets (FIFO). Returns one or more
 * { quantity, source, eventId } slices that sum to min(qty, total open).
 */
export function allocateReturnQty(buckets, qty) {
  let left = tidyQty(qty)
  const slices = []
  for (const b of buckets) {
    if (left <= QTY_EPSILON) break
    const take = tidyQty(Math.min(b.openQty, left))
    if (take <= QTY_EPSILON) continue
    slices.push({
      quantity: take,
      source: b.eventId ? 'event' : (b.source || 'site'),
      eventId: b.eventId || null,
    })
    left = tidyQty(left - take)
  }
  return slices
}

/**
 * Resolve source + eventId for a return when the client did not supply them.
 * Uses FIFO open-issue buckets. If everything is under one context, returns a single slice;
 * if mixed, returns multiple slices so each event gets its return recorded.
 */
export async function resolveReturnAttribution(client, itemId, recipient, department, qty, componentId = null) {
  const buckets = await openIssueBuckets(client, itemId, recipient, department, componentId)
  const slices = allocateReturnQty(buckets, qty)
  if (!slices.length) {
    // Nothing open attributed – fall back to site so stock still comes back
    return [{ quantity: tidyQty(qty), source: 'site', eventId: null }]
  }
  const allocated = tidyQty(slices.reduce((s, x) => s + x.quantity, 0))
  const remainder = tidyQty(qty - allocated)
  if (remainder > QTY_EPSILON) {
    // Should not happen if returnableBalance was checked, but keep ledger consistent
    slices.push({ quantity: remainder, source: 'site', eventId: null })
  }
  return slices
}

/**
 * Return several items from one person in a single transaction: either all of them are booked
 * back or none are.
 *
 * `lines` = [{ itemId, quantity?, reason? }] (or just `itemIds`). With no quantity, everything the
 * person still has of that item comes back. A consumable must name its quantity, so that used-up
 * stock is never put back on the shelf by accident. A kit always comes back in full here; partial
 * sets and single pieces use the kit return.
 *
 * Each item's return is attributed to the original issue source(s)/event(s) via FIFO.
 */
export async function returnEverything(client, p) {
  const recipient = String(p.recipient || '').trim()
  if (!recipient) throw bad('Recipient is required for returns')
  const department = String(p.department || '').trim()
  const wanted = new Map((p.lines || (p.itemIds || []).map((itemId) => ({ itemId }))).map((l) => [l.itemId, l]))
  if (p.lines && wanted.size !== p.lines.length) throw bad('An item is listed more than once')
  const ids = [...wanted.keys()].sort() // fixed order → no deadlocks between requests
  if (!ids.length) throw bad('Select at least one item to return')
  if (ids.length > 100) throw bad('Too many items in one return (max 100)')

  const returned = []
  const skipped = []
  const written = [] // every ledger line written (lets a retried request be recognised)
  const undoIds = [] // what "Undo" needs: plain lines, and one line of each kit entry
  let undoable = true
  for (const itemId of ids) {
    const { rows } = await client.query(
      'SELECT id, name, quantity, item_type FROM items WHERE id = $1 FOR UPDATE',
      [itemId]
    )
    const item = rows[0]
    if (!item) throw new HttpError(404, 'An item in the list no longer exists')
    const line = wanted.get(itemId)
    const asked = line.quantity === undefined || line.quantity === null || line.quantity === '' ? null : tidyQty(line.quantity)
    if (asked !== null && !(asked > QTY_EPSILON)) throw bad(`"${item.name}": quantity must be greater than 0`)
    if (item.item_type === 'consumable' && asked === null) {
      throw bad(`"${item.name}" is a consumable – enter the exact quantity coming back`)
    }
    const notes = [line.reason ? `Reason: ${line.reason}` : '', p.notes || ''].filter(Boolean).join(' · ') || null

    if (item.item_type === 'kit' && (await activeComponentCount(client, itemId)) > 0) {
      if (asked !== null) throw bad(`"${item.name}" is a kit – use its own return screen for part of it`)
      const res = await returnKitEverything(client, {
        itemId, recipient, department, notes: p.notes, performedBy: p.performedBy,
      })
      if (!res) skipped.push({ itemId, itemName: item.name })
      else {
        const { parent, children = [] } = res
        written.push(...[parent, ...children].filter(Boolean).map((t) => t.id))
        // sets booked with no piece physically back cannot be reversed (same rule as a single kit return)
        if (parent && !children.length) undoable = false
        else undoIds.push(...(parent ? [parent.id] : children.map((t) => t.id)))
        returned.push({ itemId, itemName: item.name, kind: 'kit', sets: res.sets, pieces: res.pieces, missing: res.missing, autoRepacked: res.autoRepacked })
      }
      continue
    }

    const balance = await returnableBalance(client, itemId, recipient, department)
    if (!(balance > QTY_EPSILON)) {
      skipped.push({ itemId, itemName: item.name })
      continue
    }
    if (asked !== null && asked > balance + QTY_EPSILON) {
      throw bad(`"${item.name}": only ${balance} can come back from ${recipient}`)
    }
    const qty = asked === null ? balance : Math.min(asked, balance)
    await applyStockDelta(client, itemId, qty)

    const slices = await resolveReturnAttribution(client, itemId, recipient, department, qty)
    for (const slice of slices) {
      const { rows: [row] } = await client.query(
        `INSERT INTO transactions
         (item_id, type, quantity, unit_quantity, source, event_id, recipient, department, notes, performed_by)
         VALUES ($1,'return',$2,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [
          itemId,
          slice.quantity,
          slice.source,
          slice.eventId,
          recipient,
          department || null,
          notes,
          p.performedBy || 'Unknown',
        ]
      )
      written.push(row.id)
      undoIds.push(row.id)
    }
    returned.push({ itemId, itemName: item.name, kind: 'item', quantity: qty })
  }

  if (!returned.length) {
    throw new HttpError(409, `Nothing is outstanding for ${recipient} any more – refresh the list`)
  }
  return {
    returned,
    skipped,
    undoIds: undoable && undoIds.length <= 200 ? undoIds : null, // Undo takes at most 200 lines
    _ids: written,
  }
}
