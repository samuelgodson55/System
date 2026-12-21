/**
 * Changing the unit an item is COUNTED IN (its "base unit") after it already has stock history.
 *
 * Why this is not a simple relabel: every quantity the system keeps for an item is a number of that item's base unit:
 * the stock in store, the reorder level, the quantity on every ledger line, the quantity of each fault / missing record
 * and the per-decision quantities of a recovered-parts receipt. Every per-item unit factor is "base units in ONE of this
 * unit". Swapping the base unit without converting all of it would silently change what the history says.
 *
 * What this does instead is a RE-DENOMINATION: the same physical stock and the same history, written in a new unit.
 * The person gives (or the item's own unit conversions already state) how many of the old base unit make ONE new one,
 * e.g. 1 Pack = 48 Piece. Then, in ONE database transaction and under the item's row lock:
 *   - items.quantity, items.reorder_level                         x (1 / ratio)
 *   - transactions.quantity (plain lines, not kit pieces)         x (1 / ratio)
 *   - item_faults.quantity_affected / stock_held / stock_returned x (1 / ratio)
 *   - transactions.assessment (recovered-parts decisions)         x (1 / ratio)
 *   - item_units: every unit factor is re-expressed against the new base unit, and the OLD base unit becomes an ordinary
 *     unit of the item (1 Piece = 1/48 Pack, kept as an exact "48 per pack")
 * What an operator typed (transactions.unit_id / unit_quantity, "5 cartons", "96 pieces") is never touched, so history
 * still reads the way it was entered. A line that had no unit (it meant "the base unit") is pinned to the old base unit so
 * it keeps meaning what it meant.
 *
 * The invariant that makes this safe is the one every booking already obeys:   quantity = unit_quantity x unit factor.
 * It is measured before and after, and the whole change is rolled back if it holds for fewer lines afterwards.
 *
 * Not offered for kits (counted in whole sets / pieces, with component lines that are not in the base unit) and refused
 * while a stock count that includes the item is open or being reviewed (the count holds the old numbers).
 *
 * Every function expects to run inside withTransaction().
 */
import { HttpError } from './kits.js'
import { roundQty, applyStockDelta } from './itemUnits.js'
import { lockUnitsAndCounts } from './siteLocks.js'
import { bumpEpoch } from './unitsEpoch.js'

/** How many of the old unit one new unit may be worth: wide enough for any real unit pair, narrow enough that no stored number overflows or rounds to nothing. */
export const MIN_RATIO = 1e-5
export const MAX_RATIO = 1e5
/** Quantity columns are NUMERIC(22,10): 12 integer digits. Stay far inside. */
export const MAX_SCALED = 1e11

/** Thrown after a complete, successful run when the caller only wanted to SEE the result: the transaction is rolled back. */
export class DryRun extends Error {
  constructor(summary) {
    super('dry run')
    this.summary = summary
  }
}

/** The new base unit has no known value for this item yet: the person has to say how many old units it holds. */
export class NeedsRatio extends HttpError {
  constructor(message) {
    super(400, message)
    this.needsRatio = true
  }
}

const pickNumber = (v, what) => {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, `${what} must be a number greater than 0`)
  return n
}

/** Reads the two ways of stating the ratio. oldPerNew: old units in ONE new unit. newPerOld: new units in ONE old unit. */
export function readRatio(body = {}) {
  return {
    oldPerNew: pickNumber(body.oldPerNew, 'The conversion'),
    newPerOld: pickNumber(body.newPerOld, 'The conversion'),
  }
}

/**
 * If 1/x is (within rounding dust) a whole number, that number: "1 piece = 0.0208333333 pack" is really "48 per pack".
 * Keeps converted quantities exact (288 pieces -> 6 packs, not 6.0000001).
 */
function wholeInverse(x) {
  if (!(x > 0) || x >= 1) return null
  const n = 1 / x
  const k = Math.round(n)
  return k >= 2 && Math.abs(n - k) <= 1e-4 ? k : null
}

/** A value usable as the exact "N per base unit" column (NUMERIC(14,4)): at most 4 decimals, between 1 and 1e9. */
function nicePerBase(x) {
  if (!Number.isFinite(x) || x <= 1 || x >= 1e9) return null
  const scaled = x * 1e4
  return Math.abs(scaled - Math.round(scaled)) <= 1e-6 * Math.max(1, scaled) ? Math.round(scaled) / 1e4 : null
}

const plain = (n) => {
  // a plain decimal a numeric column accepts (String(1e-7) is "1e-7", which is also fine for numeric input)
  return String(n)
}

/**
 * The multiplier applied to every old quantity: new = old * num / den, kept as text so the database does the arithmetic
 * exactly. `determined` is what the item already says about the new unit ({ kind: 'upb' | 'factor', value }), or null.
 * Returns { ratio, num, den } where ratio = old units in ONE new unit.
 */
export function planScale({ determined = null, oldPerNew = null, newPerOld = null, labels = { from: 'the old unit', to: 'the new unit' } }) {
  if (oldPerNew !== null && newPerOld !== null && Math.abs(oldPerNew * newPerOld - 1) > 0.005) {
    throw new HttpError(400, 'The two conversions entered do not match each other. Enter only one of them.')
  }
  const given = oldPerNew !== null ? oldPerNew : newPerOld !== null ? 1 / newPerOld : null
  let num
  let den
  let ratio
  if (determined) {
    if (determined.kind === 'upb') {
      num = plain(determined.value)
      den = '1'
      ratio = 1 / Number(determined.value)
    } else {
      ratio = Number(determined.value)
      const whole = wholeInverse(ratio)
      if (whole) { num = String(whole); den = '1' } else { num = '1'; den = plain(determined.value) }
    }
    if (given !== null && Math.abs(given - ratio) / ratio > 0.005) {
      throw new HttpError(
        409,
        `For this item 1 ${labels.to} is already set up as ${plain(roundQty(ratio))} ${labels.from}. ` +
          'Leave the conversion as it is: past entries recorded in that unit were converted with it.'
      )
    }
  } else {
    if (given === null) {
      throw new NeedsRatio(`Enter how many ${labels.from} are in one ${labels.to}, so every past quantity can be converted.`)
    }
    ratio = given
    if (oldPerNew !== null) {
      const whole = wholeInverse(oldPerNew)
      if (whole) { num = String(whole); den = '1' } else { num = '1'; den = plain(oldPerNew) }
    } else {
      num = plain(newPerOld)
      den = '1'
    }
  }
  if (!(ratio >= MIN_RATIO && ratio <= MAX_RATIO)) {
    throw new HttpError(400, `That conversion is out of range: one ${labels.to} must be worth between ${MIN_RATIO} and ${MAX_RATIO.toLocaleString('en-US')} ${labels.from}.`)
  }
  return { ratio, num, den, scale: Number(num) / Number(den) }
}

/** What the item already says about the new unit, or null when it says nothing usable. */
export function determinedFor(row, oldBaseIsSystem) {
  if (!row) return null
  if (row.units_per_base != null && Number(row.units_per_base) > 0) return { kind: 'upb', value: row.units_per_base }
  if (row.conversion_factor != null && Number(row.conversion_factor) > 0) return { kind: 'factor', value: row.conversion_factor }
  // no per-item factor: the unit's own default is only meaningful when the item is counted in the system base unit
  if (oldBaseIsSystem && Number(row.unit_default) > 0) return { kind: 'factor', value: row.unit_default }
  return null
}

/**
 * The factor columns an item's unit gets once the item is counted in the new base unit.
 * fOld = base units (old) in ONE of this unit; `scale` converts old base units into new ones. Returns
 * { conversion_factor, units_per_base } with the exact inverse kept for units that are a fraction of the base.
 */
export function rescaleFactor({ fOld, upbOld, scale, name = 'a unit' }) {
  const fNew = fOld * scale
  let upb = null
  if (fNew < 1) {
    const candidate = upbOld != null && Number(upbOld) > 0 ? Number(upbOld) / scale : 1 / fNew
    upb = nicePerBase(candidate)
  }
  if (upb !== null) return { conversion_factor: roundQty(1 / upb), units_per_base: upb }
  const stored = roundQty(fNew)
  // a factor that cannot be stored to 6 significant digits would quietly change what past entries mean
  if (!(stored > 0) || Math.abs(stored - fNew) / fNew > 1e-6 || fNew >= 1e11) {
    throw new HttpError(
      400,
      `${name} could not be converted exactly with that conversion (it would be ${fNew}). Choose a conversion that keeps the units closer in size.`
    )
  }
  return { conversion_factor: stored, units_per_base: null }
}

/**
 * SQL for "this value, converted": rounded to the columns' 10 decimals, but a result within rounding dust (QTY_EPSILON, 1e-6)
 * of a whole number is that whole number. Stock is stored as 5.0208333333 for "5 packs and 1 piece"; times 48 that is
 * 240.9999999984, and it has to come out as 241 pieces. (Only for results of 1 or more, so a genuinely tiny quantity is never
 * flattened to 0.) A real quantity is never that close to a whole number without being it: stock sits on a grid of at least 1e-4.
 */
const converted = (expr) =>
  `CASE WHEN ROUND(${expr}) >= 1 AND ABS((${expr}) - ROUND(${expr})) <= 0.000001 THEN ROUND(${expr}) ELSE ROUND(${expr}, 10) END`
const SCALED = (col) => converted(`${col} * $2::numeric / $3::numeric`)

/** "1 Pack = 48 Piece" */
const sentence = (to, ratio, from) => `1 ${to} = ${roundQty(ratio)} ${from}`

/**
 * How many ledger lines of the item break   quantity = entered quantity x unit factor   (units that are no longer offered
 * for the item cannot be judged and are left out). Measured with the item's CURRENT base unit and factors.
 */
async function brokenLines(client, itemId) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS n
     FROM transactions t
     JOIN items i ON i.id = t.item_id
     LEFT JOIN units u ON u.id = t.unit_id
     LEFT JOIN item_units iu ON iu.item_id = t.item_id AND iu.unit_id = t.unit_id
     CROSS JOIN LATERAL (
       SELECT CASE
         WHEN t.unit_id IS NULL OR t.unit_id = i.base_unit_id THEN 1::numeric
         WHEN iu.units_per_base IS NOT NULL AND iu.units_per_base > 0 THEN 1 / iu.units_per_base
         ELSE COALESCE(iu.conversion_factor, u.conversion_factor)
       END AS f
     ) x
     WHERE t.item_id = $1 AND t.component_id IS NULL
       AND (t.unit_id IS NULL OR t.unit_id = i.base_unit_id OR iu.unit_id IS NOT NULL)
       AND ABS(t.quantity - t.unit_quantity * x.f) > 5e-5 * x.f + 1e-6 * ABS(t.quantity) + 1e-9`,
    [itemId]
  )
  return rows[0].n
}

/**
 * Convert one item to a new base unit (see the top of this file). Returns a summary of what changed.
 * @param opts { itemId, siteId, fromUnitId, toUnitId, oldPerNew?, newPerOld? }  fromUnitId is the base unit the person saw:
 *             if the item has been changed since, nothing is converted.
 */
export async function changeItemBaseUnit(client, { itemId, siteId, fromUnitId, toUnitId, oldPerNew = null, newPerOld = null }) {
  // 0) a stock count being started right now would copy the old numbers: take the same site lock it takes (always before any row lock)
  await lockUnitsAndCounts(client, siteId)

  // 1) lock the item, like every other writer, so no booking can run half-way through the conversion
  const itemRes = await client.query(
    `SELECT i.id, i.sku, i.name, i.item_type, i.quantity, i.reorder_level, i.base_unit_id,
            bu.name AS from_name, bu.abbreviation AS from_abbr, bu.is_base AS from_is_base
     FROM items i LEFT JOIN units bu ON bu.id = i.base_unit_id
     WHERE i.id = $1 AND i.site_id = $2 FOR UPDATE OF i`,
    [itemId, siteId]
  )
  const item = itemRes.rows[0]
  if (!item) throw new HttpError(404, 'Item not found')
  if (!item.base_unit_id) throw new HttpError(409, 'This item has no unit it is counted in yet. Edit the item and choose one.')
  if (item.base_unit_id !== fromUnitId) {
    throw new HttpError(409, 'This item was changed by someone else while you were looking at it. Close this window, reopen the item and try again.')
  }
  if (item.item_type === 'kit') {
    throw new HttpError(409, 'Kits are counted in whole sets and pieces, so they have no base unit to convert.')
  }
  if (toUnitId === item.base_unit_id) throw new HttpError(400, 'The item is already counted in that unit.')
  const toRes = await client.query('SELECT id, name, abbreviation FROM units WHERE id = $1', [toUnitId])
  const to = toRes.rows[0]
  if (!to) throw new HttpError(400, 'That unit no longer exists.')

  // 2) a stock count holds the old numbers (system quantity, counted quantity): finish it first
  const counting = await client.query(
    `SELECT c.name FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id
     WHERE l.item_id = $1 AND c.status IN ('open', 'submitted') LIMIT 1`,
    [itemId]
  )
  if (counting.rows.length) {
    throw new HttpError(409, `A stock count (“${counting.rows[0].name}”) is in progress and includes this item. Approve or cancel it first, then change the unit.`)
  }

  // 3) what the item says about its units RIGHT NOW (read before anything is added: a unit the item never offered says nothing
  //    about this item, whatever its system-wide default is)
  const { rows: existing } = await client.query(
    `SELECT iu.unit_id, iu.conversion_factor::text AS conversion_factor, iu.units_per_base::text AS units_per_base,
            u.conversion_factor::text AS unit_default, u.name
     FROM item_units iu JOIN units u ON u.id = iu.unit_id WHERE iu.item_id = $1`,
    [itemId]
  )

  // 4) the conversion: what the item already says about the new unit, or what the person entered
  const labels = { from: item.from_name, to: to.name }
  const toRow = existing.find((r) => r.unit_id === toUnitId)
  const plan = planScale({ determined: determinedFor(toRow, !!item.from_is_base), oldPerNew, newPerOld, labels })

  // entries already recorded in the new unit must agree with the conversion, or history would contradict itself
  const clash = await client.query(
    `SELECT COUNT(*)::int AS n FROM transactions
     WHERE item_id = $1 AND component_id IS NULL AND unit_id = $2
       AND ABS(quantity - unit_quantity * $3::numeric) > 5e-5 * $3::numeric + 1e-6 * ABS(quantity) + 1e-9`,
    [itemId, toUnitId, plan.ratio]
  )
  if (clash.rows[0].n > 0) {
    throw new HttpError(
      409,
      `${clash.rows[0].n} past ${clash.rows[0].n === 1 ? 'entry' : 'entries'} recorded in ${to.name} do not match ${sentence(to.name, plan.ratio, item.from_name)}, so the unit cannot be switched safely. ` +
        'Check this item’s unit conversions first.'
    )
  }

  // nothing may grow past what the columns hold
  const biggest = await client.query(
    `SELECT GREATEST(
              (SELECT COALESCE(MAX(quantity), 0) FROM transactions WHERE item_id = $1 AND component_id IS NULL),
              (SELECT quantity FROM items WHERE id = $1),
              (SELECT reorder_level FROM items WHERE id = $1)
            )::float8 AS m`,
    [itemId]
  )
  if (biggest.rows[0].m * plan.scale >= MAX_SCALED) {
    throw new HttpError(400, `Counted in ${to.name} the quantities would become too large to store. Choose a larger unit.`)
  }

  const before = { quantity: Number(item.quantity), reorderLevel: Number(item.reorder_level) }
  const brokenBefore = await brokenLines(client, itemId)

  // 5) the unit factors, worked out from the old state (written below with the rest). Both the old and the new base unit
  //    must be part of the item's unit list: the old one stays, as an ordinary unit, because past entries use it.
  const unitRows = [...existing]
  for (const [id, name] of [[item.base_unit_id, item.from_name], [toUnitId, to.name]]) {
    if (!unitRows.some((r) => r.unit_id === id)) unitRows.push({ unit_id: id, conversion_factor: null, units_per_base: null, unit_default: '1', name })
  }
  await client.query(
    `INSERT INTO item_units (item_id, unit_id) SELECT $1, u FROM unnest($2::uuid[]) AS u ON CONFLICT DO NOTHING`,
    [itemId, [item.base_unit_id, toUnitId]]
  )
  const factorUpdates = []
  for (const r of unitRows) {
    if (r.unit_id === toUnitId) {
      factorUpdates.push({ unitId: r.unit_id, conversion_factor: null, units_per_base: null })
      continue
    }
    const upbOld = r.units_per_base != null && Number(r.units_per_base) > 0 ? Number(r.units_per_base) : null
    const fOld = r.unit_id === item.base_unit_id ? 1 : upbOld ? 1 / upbOld : Number(r.conversion_factor ?? r.unit_default)
    const out = rescaleFactor({ fOld, upbOld: r.unit_id === item.base_unit_id ? null : upbOld, scale: plan.scale, name: r.name })
    factorUpdates.push({ unitId: r.unit_id, ...out })
  }

  // 6) the numbers, all with the same exact multiplier
  const lines = await client.query(
    `UPDATE transactions
        SET quantity = ${SCALED('quantity')},
            unit_id = COALESCE(unit_id, $4::uuid)
      WHERE item_id = $1 AND component_id IS NULL`,
    [itemId, plan.num, plan.den, item.base_unit_id]
  )
  const assessments = await client.query(
    `UPDATE transactions t
        SET assessment = COALESCE((
              SELECT jsonb_object_agg(e.key, CASE WHEN jsonb_typeof(e.value) = 'number'
                                                  THEN to_jsonb(${SCALED("(e.value #>> '{}')::numeric")})
                                                  ELSE e.value END)
              FROM jsonb_each(t.assessment) AS e), '{}'::jsonb)
      WHERE t.item_id = $1 AND t.component_id IS NULL AND t.assessment IS NOT NULL AND jsonb_typeof(t.assessment) = 'object'`,
    [itemId, plan.num, plan.den]
  )
  const faults = await client.query(
    `UPDATE item_faults
        SET quantity_affected = GREATEST(${SCALED('quantity_affected')}, 0.0000000001),
            stock_held = ${SCALED('stock_held')},
            stock_returned = ${SCALED('stock_returned')}
      WHERE item_id = $1 AND component_id IS NULL`,
    [itemId, plan.num, plan.den]
  )
  await client.query(
    `UPDATE items
        SET quantity = ${SCALED('quantity')},
            reorder_level = ${SCALED('reorder_level')},
            base_unit_id = $4, updated_at = NOW()
      WHERE id = $1`,
    [itemId, plan.num, plan.den, toUnitId]
  )
  for (const u of factorUpdates) {
    await client.query('UPDATE item_units SET conversion_factor = $3, units_per_base = $4 WHERE item_id = $1 AND unit_id = $2', [
      itemId, u.unitId, u.conversion_factor, u.units_per_base,
    ])
  }

  // 7) land the stock exactly on the new unit's grid (5 packs and 1 piece = 5.0208333333, never 5.0208333329)
  const after = { quantity: await applyStockDelta(client, itemId, 0) }
  const afterItem = await client.query('SELECT reorder_level FROM items WHERE id = $1', [itemId])
  after.reorderLevel = Number(afterItem.rows[0].reorder_level)

  // 8) the self-check: no line may disagree with its unit more than before. Any doubt rolls everything back.
  const brokenAfter = await brokenLines(client, itemId)
  if (brokenAfter > brokenBefore) {
    console.error('base unit change aborted: ledger lines disagree with their units', { itemId, brokenBefore, brokenAfter })
    throw new HttpError(500, 'The conversion did not pass its own consistency check, so nothing was changed. Please contact support.')
  }

  // every screen loaded before this moment is now showing the old unit: they will be asked to reload before their next change
  const epoch = await bumpEpoch(client)

  return {
    item: { id: item.id, sku: item.sku, name: item.name },
    from: { id: item.base_unit_id, name: item.from_name, abbreviation: item.from_abbr },
    to: { id: to.id, name: to.name, abbreviation: to.abbreviation },
    ratio: roundQty(plan.ratio),
    sentence: sentence(to.name, plan.ratio, item.from_name),
    quantity: { before: before.quantity, after: after.quantity },
    reorderLevel: { before: before.reorderLevel, after: after.reorderLevel },
    ledgerLines: lines.rowCount,
    faultRecords: faults.rowCount,
    assessments: assessments.rowCount,
    units: factorUpdates.length,
    epoch,
  }
}
