/**
 * Stock side of the faults / missing / unaccounted register (only used when the person ticks the box).
 *
 *   take stock off  ->  'issue'   line, source 'faulty' | 'missing' | 'unaccounted'   (no recipient)
 *   add it back     ->  'receive' line, source 'restocked'                            (no recipient)
 *
 * Ordinary ledger lines, the same way recovered parts are disposed of: stock still equals receipts - issues + returns,
 * and because there is no recipient nobody ever shows as "holding" it. Each line carries `fault_id`, so it can only be
 * corrected from the register (otherwise the record and the stock number could drift apart).
 *
 * Every function expects to run inside withTransaction().
 */
import { HttpError, lockKit, autoRepack, activeComponentCount } from './kits.js'
import { applyStockDelta, stockGrid, roundQty, tidyQty, QTY_EPSILON } from './itemUnits.js'

export const OUT_SOURCES = ['faulty', 'missing', 'unaccounted']
export const BACK_SOURCE = 'restocked'
export const FAULT_SOURCES = [...OUT_SOURCES, BACK_SOURCE]
const NOTE_WORD = { faulty: 'Faulty', missing: 'Missing', unaccounted: 'Unaccounted', restocked: 'Back in stock' }

/** The register keeps 4 decimals; anything this close is the same quantity. */
export const SAME_QTY = 1e-4

/**
 * A register quantity has 4 decimals, but stock of a pack-counted item has more (1 piece = 1/48 pack). Put a quantity
 * that is within 4-decimal rounding of a whole number of the smallest unit exactly onto it.
 */
export function snapQty(qty, grid) {
  const v = Number(qty)
  if (!grid) return roundQty(v)
  const n = Math.round(v / grid) * grid
  return roundQty(n > 0 && Math.abs(v - n) <= SAME_QTY / 2 + QTY_EPSILON ? n : v)
}

/**
 * How one close splits the stock a record holds off the shelf.
 *   held     stock this record currently keeps out       returned  quantity being closed now
 *   partial  whether part of the record stays open       addBack   the box was ticked
 * -> { added, closedHeld, openHeld }
 */
export function splitHeld({ held, returned, partial, addBack, grid = null }) {
  const h = roundQty(held)
  let covered = h
  if (partial) covered = returned >= h - SAME_QTY ? h : Math.min(h, snapQty(returned, grid))
  return {
    added: addBack ? covered : 0,
    closedHeld: addBack ? 0 : covered,
    openHeld: partial ? roundQty(h - covered) : 0,
  }
}

/** Lock the item and work out which kind of stock the record is about. */
async function target(client, f) {
  const { rows } = await client.query(
    'SELECT id, quantity, item_type, base_unit_id FROM items WHERE id = $1 FOR UPDATE', [f.item_id])
  const item = rows[0]
  if (!item) throw new HttpError(404, 'Item not found')
  if (f.component_id) {
    const kit = await lockKit(client, item.id)
    const comp = kit.comps.find((c) => c.id === f.component_id)
    if (!comp) throw new HttpError(409, 'That piece is no longer part of the kit, so its stock can’t be changed from here')
    return { item: kit.item, comps: kit.comps, comp }
  }
  const sets = item.item_type === 'kit' && (await activeComponentCount(client, item.id)) > 0
  return { item, sets }
}

const whole = (q) => {
  if (Math.abs(q - Math.round(q)) > QTY_EPSILON) {
    throw new HttpError(400, 'Kit sets and pieces are counted in whole numbers')
  }
  return Math.round(q)
}

async function writeLine(client, f, { item, comp }, { type, source, qty, performedBy }) {
  // kit lines carry no unit (sets / pieces); plain items are recorded in their own base unit
  const unitId = item.item_type === 'kit' ? null : item.base_unit_id
  const note = `${NOTE_WORD[source]}: ${f.description}`
  await client.query(
    `INSERT INTO transactions
       (item_id, type, quantity, unit_id, unit_quantity, source, notes, performed_by, component_id, fault_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [item.id, type, qty, unitId, Math.round(qty * 10000) / 10000, source, note.slice(0, 2000), performedBy,
      comp?.id || null, f.id])
}

async function setLoose(client, itemId, compId, loose) {
  await client.query('UPDATE kit_components SET loose_quantity = $1 WHERE id = $2', [loose, compId])
  await client.query('UPDATE items SET updated_at = NOW() WHERE id = $1', [itemId])
}

/** Remove `quantity` of the record's item / piece from the shelf. Returns the exact quantity taken. */
export async function takeOut(client, f, quantity, performedBy) {
  const t = await target(client, f)
  const source = f.kind === 'missing' || f.kind === 'unaccounted' ? f.kind : 'faulty'
  let qty
  if (t.comp) {
    qty = whole(Number(quantity))
    const inStore = Number(t.item.quantity) * t.comp.quantity_per_kit + t.comp.loose_quantity
    if (qty > inStore) throw new HttpError(400, `Only ${inStore} of “${t.comp.name}” in store, so ${qty} can’t be taken off stock`)
    // same as on the shelf: loose pieces go first, then complete sets are opened
    const short = qty - t.comp.loose_quantity
    const open = short > 0 ? Math.ceil(short / t.comp.quantity_per_kit) : 0
    if (open) await client.query('UPDATE items SET quantity = quantity - $1 WHERE id = $2', [open, t.item.id])
    for (const c of t.comps) {
      const loose = c.loose_quantity + open * c.quantity_per_kit - (c.id === t.comp.id ? qty : 0)
      if (loose !== c.loose_quantity) await setLoose(client, t.item.id, c.id, loose)
    }
    await client.query('UPDATE items SET updated_at = NOW() WHERE id = $1', [t.item.id])
  } else {
    qty = t.item.item_type === 'kit' ? whole(Number(quantity)) : snapQty(quantity, await stockGrid(client, t.item.id))
    const have = Number(t.item.quantity)
    if (qty > have + QTY_EPSILON) {
      throw new HttpError(400, `Only ${tidyQty(have)} in store, so ${tidyQty(qty)} can’t be taken off stock. Untick the box if it was already issued out or counted off.`)
    }
    qty = Math.min(qty, have)
    await applyStockDelta(client, t.item.id, -qty, { clampAtZero: true })
  }
  await writeLine(client, f, t, { type: 'issue', source, qty, performedBy })
  return qty
}

/** Put `quantity` back on the shelf (never more than the record took off; the caller guarantees that). */
export async function putBack(client, f, quantity, performedBy) {
  const t = await target(client, f)
  let qty
  if (t.comp) {
    qty = whole(Number(quantity))
    await setLoose(client, t.item.id, t.comp.id, t.comp.loose_quantity + qty)
    await autoRepack(client, t.item.id)
  } else {
    qty = t.item.item_type === 'kit' ? whole(Number(quantity)) : roundQty(quantity)
    await applyStockDelta(client, t.item.id, qty)
  }
  await writeLine(client, f, t, { type: 'receive', source: BACK_SOURCE, qty, performedBy })
  return qty
}

/** Is this ledger line still tied to a register record? (A deleted record releases its lines.) */
export async function linkedToRegister(client, faultIds) {
  const ids = faultIds.filter(Boolean)
  if (!ids.length) return false
  const { rows } = await client.query('SELECT 1 FROM item_faults WHERE id = ANY($1::uuid[]) LIMIT 1', [ids])
  return rows.length > 0
}

export const LINKED_MESSAGE = 'This entry was made from Faults & Missing. Change it there (Return or Reopen), so the record and the stock stay in step.'
