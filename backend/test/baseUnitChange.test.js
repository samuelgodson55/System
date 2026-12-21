/**
 * Changing an item's base unit after it has stock history (services/baseUnitChange.js).
 *
 * The first block needs no database. The second runs against a REAL PostgreSQL and is skipped unless TEST_DATABASE_URL points at
 * a database whose name contains "test" (same convention as recoveredPartsDb.test.js). It only writes rows of its own (a site,
 * three units, items) and removes them afterwards.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { planScale, rescaleFactor, readRatio, determinedFor, NeedsRatio, DryRun, MAX_RATIO } from '../src/services/baseUnitChange.js'
import { makeUnitsEpochGuard, makeGate, UNITS_CHANGED, readEpoch } from '../src/services/unitsEpoch.js'

// ---------------------------------------------------------------------------------------------------------------- pure
test('readRatio accepts either direction and refuses nonsense', () => {
  assert.deepEqual(readRatio({ oldPerNew: '48' }), { oldPerNew: 48, newPerOld: null })
  assert.deepEqual(readRatio({ newPerOld: 4 }), { oldPerNew: null, newPerOld: 4 })
  assert.deepEqual(readRatio({}), { oldPerNew: null, newPerOld: null })
  for (const bad of [0, -3, 'abc', NaN]) assert.throws(() => readRatio({ oldPerNew: bad }), /greater than 0/)
})

test('planScale: nothing known and nothing given asks for the conversion', () => {
  assert.throws(() => planScale({}), NeedsRatio)
  try { planScale({}) } catch (e) { assert.equal(e.status, 400); assert.equal(e.needsRatio, true) }
})

test('planScale: a typed ratio becomes an exact multiplier', () => {
  // 1 pack = 48 pieces, item counted in pieces, switching to packs: new = old / 48
  assert.deepEqual(pick(planScale({ oldPerNew: 48 })), { ratio: 48, num: '1', den: '48' })
  // 1 pack = 48 pieces stated the other way round: new = old * ... (48 new per old would be the opposite), so 4 new per old -> x4
  assert.deepEqual(pick(planScale({ newPerOld: 4 })), { ratio: 0.25, num: '4', den: '1' })
  // 0.0208333333 old per new is really "48 new per old": kept exact
  assert.deepEqual(pick(planScale({ oldPerNew: 0.0208333333 })), { ratio: 0.0208333333, num: '48', den: '1' })
})

test('planScale: what the item already says wins, and a contradicting entry is refused', () => {
  assert.deepEqual(pick(planScale({ determined: { kind: 'upb', value: '48.0000' } })), { ratio: 1 / 48, num: '48.0000', den: '1' })
  assert.deepEqual(pick(planScale({ determined: { kind: 'factor', value: '24.0000000000' } })), { ratio: 24, num: '1', den: '24.0000000000' })
  // a rounded 1/48 stored as a plain factor is recognised as "48 per"
  assert.deepEqual(pick(planScale({ determined: { kind: 'factor', value: '0.0208333333' } })), { ratio: 0.0208333333, num: '48', den: '1' })
  // an entry that agrees (within display rounding) is fine; one that does not is a 409
  assert.doesNotThrow(() => planScale({ determined: { kind: 'factor', value: '24' }, oldPerNew: 24.0001 }))
  assert.throws(() => planScale({ determined: { kind: 'factor', value: '24' }, oldPerNew: 12 }), (e) => e.status === 409)
})

test('planScale: the two directions must agree, and the size is bounded', () => {
  assert.throws(() => planScale({ oldPerNew: 48, newPerOld: 3 }), /do not match/)
  assert.doesNotThrow(() => planScale({ oldPerNew: 4, newPerOld: 0.25 }))
  assert.throws(() => planScale({ oldPerNew: MAX_RATIO * 2 }), /out of range/)
  assert.throws(() => planScale({ oldPerNew: 1e-9 }), /out of range/)
})

test('determinedFor only trusts a unit default when the item is counted in the system base unit', () => {
  assert.equal(determinedFor(null, true), null)
  assert.deepEqual(determinedFor({ units_per_base: '48', conversion_factor: '0.02', unit_default: '9' }, false), { kind: 'upb', value: '48' })
  assert.deepEqual(determinedFor({ units_per_base: null, conversion_factor: '12', unit_default: '9' }, false), { kind: 'factor', value: '12' })
  assert.deepEqual(determinedFor({ units_per_base: null, conversion_factor: null, unit_default: '9' }, true), { kind: 'factor', value: '9' })
  assert.equal(determinedFor({ units_per_base: null, conversion_factor: null, unit_default: '9' }, false), null)
})

test('rescaleFactor keeps fractions of the base exact and refuses what cannot be stored', () => {
  // the old base unit (factor 1) after switching to a pack of 48: 1 piece = 1/48 pack, "48 per pack"
  assert.deepEqual(rescaleFactor({ fOld: 1, scale: 1 / 48 }), { conversion_factor: 0.0208333333, units_per_base: 48 })
  // a carton of 10 packs stays a plain factor when the base becomes the piece (x48)
  assert.deepEqual(rescaleFactor({ fOld: 10, scale: 48 }), { conversion_factor: 480, units_per_base: null })
  // a unit that already was "N per base" keeps its inverse through another conversion: 48 per pack, new base = carton of 6 packs
  assert.deepEqual(rescaleFactor({ fOld: 1 / 48, upbOld: 48, scale: 1 / 6 }), { conversion_factor: roundTo(1 / 288), units_per_base: 288 })
  // a factor that cannot keep 6 significant digits in 10 decimals would quietly change what past entries mean: refused
  assert.throws(() => rescaleFactor({ fOld: 1.5e-4, scale: 1e-6, name: 'Dust' }), /Dust could not be converted exactly/)
  // ... while one that fits exactly is fine
  assert.deepEqual(rescaleFactor({ fOld: 1e-4, scale: 1e-6 }), { conversion_factor: 1e-10, units_per_base: null })
})


// ------------------------------------------------------------------------------ the "units version" guard (no database)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fakeReq = (method, path, headers = {}) => ({ method, path, get: (h) => headers[h.toLowerCase()] })
const fakeRes = () => { const r = { code: null, body: null, status(c) { r.code = c; return r }, json(b) { r.body = b; return r }, once() {} }; return r }
const SITE = '11111111-2222-4333-8444-555555555555'
async function pass(guard, req) { const res = fakeRes(); let next = 0; await guard(req, res, () => { next++ }); return { next, res } }

test('guard: changes carrying the current version go through, stale ones are refused with a code the screen understands', async () => {
  const guard = makeUnitsEpochGuard({ readEpoch: async () => '7', gate: makeGate() })
  assert.equal((await pass(guard, fakeReq('POST', '/faults', { 'x-units-epoch': '7' }))).next, 1)
  const stale = await pass(guard, fakeReq('POST', '/faults', { 'x-units-epoch': '6' }))
  assert.equal(stale.next, 0)
  assert.equal(stale.res.code, 409)
  assert.equal(stale.res.body.code, UNITS_CHANGED)
  assert.match(stale.res.body.error, /changed how an item is counted/)
  for (const m of ['PUT', 'PATCH', 'DELETE']) assert.equal((await pass(guard, fakeReq(m, '/items/x', { 'x-units-epoch': '1' }))).res.code, 409)
})

test('guard: reads, older clients (no header), sign-in and the conversion itself are never held back', async () => {
  const guard = makeUnitsEpochGuard({ readEpoch: async () => '7', gate: makeGate() })
  const stale = { 'x-units-epoch': '1' }
  assert.equal((await pass(guard, fakeReq('GET', '/items', stale))).next, 1)
  assert.equal((await pass(guard, fakeReq('POST', '/transactions', {}))).next, 1, 'no header = an older browser: unaffected')
  assert.equal((await pass(guard, fakeReq('POST', '/auth/login', stale))).next, 1)
  assert.equal((await pass(guard, fakeReq('POST', '/items/abc-123/change-base-unit', stale))).next, 1)
  assert.equal((await pass(guard, fakeReq('POST', '/items/abc-123/change-base-unit/', stale))).next, 1)
  assert.equal((await pass(guard, fakeReq('POST', '/items/abc-123/other', stale))).res.code, 409, 'only the exact conversion route is exempt')
})

test('guard: a failing check lets the request through (a safety net must never stop the work)', async () => {
  const quiet = console.error; console.error = () => {}
  try {
    const guard = makeUnitsEpochGuard({ readEpoch: async () => { throw new Error('db down') }, gate: makeGate() })
    assert.equal((await pass(guard, fakeReq('POST', '/faults', { 'x-units-epoch': '3' }))).next, 1)
  } finally { console.error = quiet }
})

test('gate: a conversion waits for changes already running, and changes arriving meanwhile are re-checked afterwards', async () => {
  let epoch = '2'
  const g = makeGate()
  const guard = makeUnitsEpochGuard({ readEpoch: async () => epoch, gate: g })
  const order = []
  const mkRes = () => { const r = fakeRes(); const l = {}; r.once = (e, f) => { l[e] = f }; r.fire = (e) => l[e]?.(); return r }
  const send = async (label) => {
    const res = mkRes(); let nexted = false
    await guard(fakeReq('POST', '/faults', { 'x-units-epoch': '2' }), res, () => { nexted = true })
    order.push(`${label}:${nexted ? 'through' : res.code}`)
    return { res, nexted }
  }
  const first = await send('A') // passed the check, still running (its response has not finished)
  assert.equal(first.nexted, true)
  let converted = false
  const conversion = g.runExclusively(async () => { order.push('convert'); epoch = '3'; converted = true })
  await sleep(50)
  assert.equal(converted, false, 'the conversion must wait for A to finish')
  const late = send('B') // arrives while the conversion is waiting its turn: held at the gate
  await sleep(50)
  assert.equal(order.includes('B:through') || order.includes('B:409'), false, 'B must wait at the gate')
  first.res.fire('finish') // A completes
  await conversion
  assert.equal((await late).nexted, false)
  assert.deepEqual(order, ['A:through', 'convert', 'B:409'], 'A in the old unit, then the conversion, then B refused')
  const after = mkRes(); let ok = false
  await guard(fakeReq('POST', '/faults', { 'x-units-epoch': '3' }), after, () => { ok = true })
  assert.equal(ok, true, 'a screen that reloaded is fine')
})

test('gate: finish and close both release a request exactly once; a refused request releases at once; a hung change cannot hold a conversion forever', async () => {
  const g = makeGate()
  const guard = makeUnitsEpochGuard({ readEpoch: async () => '1', gate: g })
  const res = fakeRes(); const l = {}; res.once = (e, f) => { l[e] = f }
  await guard(fakeReq('POST', '/x', { 'x-units-epoch': '1' }), res, () => {})
  assert.equal(g.inFlight, 1)
  l.finish(); l.close()
  assert.equal(g.inFlight, 0, 'released once, not twice')
  const stale = fakeRes(); stale.once = () => {}
  await guard(fakeReq('POST', '/x', { 'x-units-epoch': '0' }), stale, () => {})
  assert.equal(g.inFlight, 0)
  const hung = fakeRes(); hung.once = () => {}
  await guard(fakeReq('POST', '/x', { 'x-units-epoch': '1' }), hung, () => {})
  let ran = false
  await g.runExclusively(async () => { ran = true }, { drainMs: 60 })
  assert.equal(ran, true)
  assert.equal(g.closed, false, 'the gate is open again afterwards')
})

test('gate: two conversions never run at the same time', async () => {
  const g = makeGate(); const log = []
  const run = (n) => g.runExclusively(async () => { log.push(`start${n}`); await sleep(40); log.push(`end${n}`) })
  await Promise.all([run(1), run(2), run(3)])
  assert.deepEqual(log, ['start1', 'end1', 'start2', 'end2', 'start3', 'end3'])
})

test('gate: a conversion that throws still reopens the gate', async () => {
  const g = makeGate()
  await assert.rejects(g.runExclusively(async () => { throw new Error('boom') }))
  assert.equal(g.closed, false)
  await g.enter(); assert.equal(g.inFlight, 1) // would hang forever if the gate stayed closed
})

test('importing the conversion code never creates the database pool (tests set DATABASE_URL after imports)', () => {
  for (const f of ['baseUnitChange.js', 'unitsEpoch.js', 'siteLocks.js']) {
    const src = readFileSync(new URL(`../src/services/${f}`, import.meta.url), 'utf8')
    assert.equal(/^import .*db\/pool\.js/m.test(src), false, `${f} must not import the pool statically`)
  }
})

function pick({ ratio, num, den }) { return { ratio, num, den } }
function roundTo(n) { return Math.round(n * 1e10) / 1e10 }

// ------------------------------------------------------------------------------------------------------------ database
const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, withTransaction, B, itemsSvc
let siteId, otherSiteId, pieceId, packId, cartonId, boxId, createdBase
const stamp = Date.now()
let n = 0

before(async () => {
  if (!enabled) return
  process.env.DATABASE_URL = URL_
  ;({ pool, query, withTransaction } = await import('../src/db/pool.js'))
  B = await import('../src/services/baseUnitChange.js')
  itemsSvc = await import('../src/services/itemUnits.js')
  siteId = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`BU site ${stamp}`])).rows[0].id
  otherSiteId = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`BU other site ${stamp}`])).rows[0].id
  // the system base unit ("Piece"): use the one that exists, or make one for the length of this test
  const base = await query(`SELECT id FROM units WHERE is_base LIMIT 1`)
  if (base.rows.length) pieceId = base.rows[0].id
  else {
    pieceId = (await query(`INSERT INTO units (name, abbreviation, conversion_factor, is_base) VALUES ($1,$2,1,TRUE) RETURNING id`, [`BU Piece ${stamp}`, `bp${stamp % 1000}`])).rows[0].id
    createdBase = true
  }
  const mk = async (name, abbr, f) => (await query(`INSERT INTO units (name, abbreviation, conversion_factor) VALUES ($1,$2,$3) RETURNING id`, [`${name} ${stamp}`, `${abbr}${stamp % 1000}`, f])).rows[0].id
  packId = await mk('BU Pack', 'bk', 12) // the unit's OWN default (12) deliberately differs from what the items below say (48)
  cartonId = await mk('BU Carton', 'bc', 100)
  boxId = await mk('BU Box', 'bx', 7)
})

after(async () => {
  if (!enabled) return
  const ids = `SELECT id FROM items WHERE site_id = ANY($1::uuid[])`
  const sites = [siteId, otherSiteId]
  await query(`DELETE FROM stock_count_lines WHERE count_id IN (SELECT id FROM stock_counts WHERE site_id = ANY($1::uuid[]))`, [sites])
  await query(`DELETE FROM stock_counts WHERE site_id = ANY($1::uuid[])`, [sites])
  await query(`DELETE FROM item_faults WHERE item_id IN (${ids})`, [sites])
  await query(`DELETE FROM transactions WHERE item_id IN (${ids})`, [sites])
  await query(`DELETE FROM items WHERE site_id = ANY($1::uuid[])`, [sites])
  await query(`DELETE FROM units WHERE id = ANY($1::uuid[])`, [[packId, cartonId, boxId, ...(createdBase ? [pieceId] : [])]])
  await query(`DELETE FROM sites WHERE id = ANY($1::uuid[])`, [sites])
  await pool.end()
})

const num = (v) => Number(v)
const close = (a, b, eps = 1e-8) => assert.ok(Math.abs(Number(a) - Number(b)) <= eps, `${a} is not ${b}`)

/** A reusable item counted in pieces that also offers packs (1 pack = 48 pieces) and has a bit of every kind of history. */
async function makeItem({ type = 'reusable', site = siteId, base = pieceId } = {}) {
  const item = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, base_unit_id, item_type, site_id)
     VALUES ($1,$2,'BU test',176,24,$3,$4,$5) RETURNING id`,
    [`BU-${stamp}-${++n}`, `Base unit test ${stamp} ${n}`, base, type, site]
  )).rows[0].id
  await query(`INSERT INTO item_units (item_id, unit_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [item, pieceId])
  await query(`INSERT INTO item_units (item_id, unit_id, conversion_factor) VALUES ($1,$2,48)`, [item, packId])
  const t = (type_, qty, uq, unit, extra = {}) => query(
    `INSERT INTO transactions (item_id, type, quantity, unit_id, unit_quantity, recipient, department, source, performed_by, assessment)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'tester',$9::jsonb) RETURNING id`,
    [item, type_, qty, unit, uq, extra.recipient || null, extra.department || null, extra.source || null, extra.assessment ? JSON.stringify(extra.assessment) : null]
  )
  const receipt = (await t('receive', 100, 100, pieceId, { assessment: { reuse: 60, dispose: 12 }, source: 'department', department: 'Plumbing' })).rows[0].id
  await t('receive', 96, 2, packId) // two packs
  await t('issue', 30, 30, null, { recipient: 'Sam', department: 'Ops' }) // a line with NO unit: it meant "the base unit"
  await t('return', 10, 10, pieceId, { recipient: 'Sam', department: 'Ops' })
  await query(
    `INSERT INTO item_faults (item_id, description, usability, quantity_affected, stock_held, stock_returned, kind)
     VALUES ($1,'cracked','unusable',4,4,1,'fault')`, [item]
  )
  return { id: item, receipt }
}

const run = (item, args, { dry = false } = {}) => withTransaction(async (c) => {
  const s = await B.changeItemBaseUnit(c, { itemId: item.id, siteId, fromUnitId: pieceId, ...args })
  if (dry) throw new DryRun(s)
  return s
})
const state = async (item) => {
  const it = (await query(`SELECT quantity, reorder_level, base_unit_id FROM items WHERE id = $1`, [item.id])).rows[0]
  const tx = (await query(`SELECT id, type, quantity, unit_id, unit_quantity, assessment FROM transactions WHERE item_id = $1 ORDER BY created_at, id`, [item.id])).rows
  const fault = (await query(`SELECT quantity_affected, stock_held, stock_returned FROM item_faults WHERE item_id = $1`, [item.id])).rows[0]
  const units = Object.fromEntries((await query(`SELECT unit_id, conversion_factor, units_per_base FROM item_units WHERE item_id = $1`, [item.id])).rows.map((r) => [r.unit_id, r]))
  const out = (await query(
    `SELECT COALESCE(SUM(GREATEST(0, bal)), 0) AS o FROM (
       SELECT SUM(CASE WHEN type='issue' THEN quantity ELSE 0 END) - SUM(CASE WHEN type='return' THEN quantity ELSE 0 END) AS bal
       FROM transactions WHERE item_id = $1 AND recipient IS NOT NULL GROUP BY recipient, COALESCE(department,'')) x`, [item.id])).rows[0].o
  return { it, tx, fault, units, outstanding: num(out) }
}
/** every line still equals "what was typed x the unit's factor" (the rule the whole ledger lives by) */
async function assertLinesAgree(item) {
  const { rows } = await query(`SELECT * FROM items WHERE id = $1`, [item.id])
  const base = rows[0].base_unit_id
  const { units, tx } = await state(item)
  for (const t of tx) {
    const u = t.unit_id || base
    const row = units[u]
    const f = u === base ? 1 : row.units_per_base ? 1 / num(row.units_per_base) : num(row.conversion_factor)
    close(t.quantity, num(t.unit_quantity) * f, 5e-5 * f + 1e-6)
  }
}

test('pieces -> packs: stock, ledger, faults, decisions and conversions all move together', opts, async () => {
  const item = await makeItem()
  const before = await state(item)
  const s = await run(item, { toUnitId: packId }) // no ratio typed: the item already says 1 pack = 48 pieces (NOT the unit default, 12)
  assert.equal(s.ratio, 48)
  assert.equal(s.ledgerLines, 4)
  assert.equal(s.faultRecords, 1)
  assert.equal(s.assessments, 1)

  const after = await state(item)
  assert.equal(after.it.base_unit_id, packId)
  close(after.it.quantity, 176 / 48)
  close(after.it.reorder_level, 24 / 48)
  before.tx.forEach((b, i) => {
    close(after.tx[i].quantity, num(b.quantity) / 48)
    assert.equal(num(after.tx[i].unit_quantity), num(b.unit_quantity), 'what the person typed is never changed')
  })
  assert.equal(after.tx[2].unit_id, pieceId, 'a line without a unit is pinned to the unit it meant')
  assert.equal(after.tx[1].unit_id, packId)
  close(after.tx[0].assessment.reuse, 60 / 48)
  close(after.tx[0].assessment.dispose, 12 / 48)
  close(after.fault.quantity_affected, 4 / 48)
  close(after.fault.stock_held, 4 / 48)
  close(after.fault.stock_returned, 1 / 48)
  close(after.outstanding, before.outstanding / 48)
  // units: pack is the base now; the old base is an ordinary unit worth exactly 1/48 pack
  assert.equal(after.units[packId].conversion_factor, null)
  assert.equal(num(after.units[pieceId].units_per_base), 48)
  close(after.units[pieceId].conversion_factor, 1 / 48, 1e-9)
  await assertLinesAgree(item)
})

test('converting back restores the original numbers', opts, async () => {
  const item = await makeItem()
  const before = await state(item)
  await withTransaction((c) => B.changeItemBaseUnit(c, { itemId: item.id, siteId, fromUnitId: pieceId, toUnitId: packId }))
  // back to pieces: the piece row now says "48 per pack", so no ratio is needed
  const s = await withTransaction((c) => B.changeItemBaseUnit(c, { itemId: item.id, siteId, fromUnitId: packId, toUnitId: pieceId }))
  close(s.ratio, 1 / 48, 1e-9)
  const after = await state(item)
  close(after.it.quantity, before.it.quantity)
  close(after.it.reorder_level, before.it.reorder_level)
  before.tx.forEach((b, i) => close(after.tx[i].quantity, b.quantity))
  close(after.fault.quantity_affected, 4)
  close(after.tx[0].assessment.reuse, 60)
  close(after.outstanding, before.outstanding)
  assert.equal(after.it.base_unit_id, pieceId)
  close(after.units[packId].conversion_factor, 48)
  await assertLinesAgree(item)
})

test('a unit the item never offered needs a typed ratio, and its global default is NOT used', opts, async () => {
  const item = await makeItem()
  await assert.rejects(run(item, { toUnitId: cartonId }), (e) => e.needsRatio === true && e.status === 400)
  const before = await state(item)
  assert.equal(num(before.it.quantity), 176, 'a refused change leaves everything as it was')
  const s = await run(item, { toUnitId: cartonId, oldPerNew: 96 }) // 1 carton = 96 pieces (not the default 100)
  assert.equal(s.ratio, 96)
  const after = await state(item)
  close(after.it.quantity, 176 / 96)
  // pack (48 pieces) is now half a carton, piece is 1/96 carton: both exact
  close(after.units[packId].conversion_factor, 0.5)
  assert.equal(num(after.units[pieceId].units_per_base), 96)
  await assertLinesAgree(item)
})

test('the ratio can be typed either way round', opts, async () => {
  const a = await makeItem()
  const b = await makeItem()
  await run(a, { toUnitId: boxId, oldPerNew: 4 }) // 1 box = 4 pieces
  await run(b, { toUnitId: boxId, newPerOld: 0.25 }) // 0.25 box per piece: the same thing
  close((await state(a)).it.quantity, 44)
  close((await state(b)).it.quantity, 44)
})

test('moving to a SMALLER unit multiplies and stays exact', opts, async () => {
  // an item counted in packs that is received in pieces: 1 pack = 48 pieces, switch the count to pieces
  const item = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, base_unit_id, item_type, site_id)
     VALUES ($1,$2,'BU test',5.0208333333,2,$3,'consumable',$4) RETURNING id`,
    [`BU-${stamp}-${++n}`, `Smaller unit ${stamp}`, packId, siteId]
  )).rows[0].id
  await query(`INSERT INTO item_units (item_id, unit_id, units_per_base, conversion_factor) VALUES ($1,$2,48,0.0208333333)`, [item, pieceId])
  await query(`INSERT INTO transactions (item_id, type, quantity, unit_id, unit_quantity) VALUES ($1,'receive',6,$2,6), ($1,'issue',0.9791666667,$3,47)`, [item, packId, pieceId])
  const s = await withTransaction((c) => B.changeItemBaseUnit(c, { itemId: item, siteId, fromUnitId: packId, toUnitId: pieceId }))
  assert.equal(s.quantity.after, 241, '5 packs and 1 piece = 241 pieces, exactly')
  const lines = (await query(`SELECT quantity FROM transactions WHERE item_id = $1 ORDER BY quantity DESC`, [item])).rows.map((r) => num(r.quantity))
  assert.deepEqual(lines, [288, 47])
  const pack = (await query(`SELECT conversion_factor, units_per_base FROM item_units WHERE item_id = $1 AND unit_id = $2`, [item, packId])).rows[0]
  assert.equal(num(pack.conversion_factor), 48)
  assert.equal(pack.units_per_base, null)
})

test('a dry run reports the result and changes nothing', opts, async () => {
  const item = await makeItem()
  const before = await state(item)
  await assert.rejects(run(item, { toUnitId: packId }, { dry: true }), (e) => {
    assert.ok(e instanceof DryRun)
    assert.equal(e.summary.ledgerLines, 4)
    close(e.summary.quantity.after, 176 / 48)
    return true
  })
  assert.deepEqual(await state(item), before)
})

test('refused: same unit, stale screen, unknown unit, other site, kit', opts, async () => {
  const item = await makeItem()
  const before = await state(item)
  await assert.rejects(run(item, { toUnitId: pieceId }), (e) => e.status === 400 && /already counted/.test(e.message))
  await assert.rejects(run(item, { fromUnitId: packId, toUnitId: cartonId, oldPerNew: 2 }), (e) => e.status === 409 && /changed by someone else/.test(e.message))
  await assert.rejects(run(item, { toUnitId: '00000000-0000-4000-8000-000000000000', oldPerNew: 2 }), (e) => e.status === 400)
  await assert.rejects(
    withTransaction((c) => B.changeItemBaseUnit(c, { itemId: item.id, siteId: otherSiteId, fromUnitId: pieceId, toUnitId: packId })),
    (e) => e.status === 404
  )
  const kit = await makeItem({ type: 'kit' })
  await assert.rejects(run(kit, { toUnitId: packId }), (e) => e.status === 409 && /Kits/.test(e.message))
  assert.deepEqual(await state(item), before)
})

test('refused: a typed ratio that contradicts what the item already says', opts, async () => {
  const item = await makeItem()
  await assert.rejects(run(item, { toUnitId: packId, oldPerNew: 12 }), (e) => e.status === 409 && /already set up as 48/.test(e.message))
  assert.equal(num((await state(item)).it.quantity), 176)
})

test('refused: past entries in the new unit that disagree with the conversion', opts, async () => {
  const item = await makeItem()
  await query(`INSERT INTO transactions (item_id, type, quantity, unit_id, unit_quantity) VALUES ($1,'receive',10,$2,1)`, [item.id, boxId]) // "1 box" booked as 10 pieces
  await assert.rejects(run(item, { toUnitId: boxId, oldPerNew: 4 }), (e) => e.status === 409 && /do not match/.test(e.message))
  const s = await run(item, { toUnitId: boxId, oldPerNew: 10 }) // consistent with what was booked: allowed
  assert.equal(s.ratio, 10)
})

test('refused while a stock count that includes the item is open; allowed once it is closed', opts, async () => {
  const item = await makeItem()
  const c = (await query(`INSERT INTO stock_counts (site_id, name, count_date) VALUES ($1,'BU count',CURRENT_DATE) RETURNING id`, [siteId])).rows[0].id
  await query(`INSERT INTO stock_count_lines (count_id, item_id, item_name, system_qty) VALUES ($1,$2,'x',176)`, [c, item.id])
  await assert.rejects(run(item, { toUnitId: packId }), (e) => e.status === 409 && /stock count/.test(e.message))
  await query(`UPDATE stock_counts SET status = 'cancelled' WHERE id = $1`, [c])
  const s = await run(item, { toUnitId: packId })
  assert.equal(s.ratio, 48)
})

test('refused: quantities that would overflow the columns', opts, async () => {
  const item = await makeItem()
  await query(`UPDATE items SET quantity = 900000000 WHERE id = $1`, [item.id])
  // 1 piece = 0.00001 pack would multiply by 100,000 -> 9e13, far past what NUMERIC(22,10) holds
  await assert.rejects(run(item, { toUnitId: boxId, oldPerNew: 0.00001 }), (e) => e.status === 400 && /too large/.test(e.message))
})

test('a failure half-way rolls the whole conversion back', opts, async () => {
  const item = await makeItem()
  const before = await state(item)
  await assert.rejects(withTransaction(async (c) => {
    await B.changeItemBaseUnit(c, { itemId: item.id, siteId, fromUnitId: pieceId, toUnitId: packId })
    throw new Error('something later in the same request failed (e.g. the audit entry)')
  }))
  assert.deepEqual(await state(item), before)
})

test('after converting, the ordinary booking maths still works in the new unit', opts, async () => {
  const item = await makeItem()
  await run(item, { toUnitId: packId })
  // issue 7 pieces the way every booking does: resolve the factor, then move the stock
  const f = await itemsSvc.resolveUnitFactor({ query: (t, p) => query(t, p) }, item.id, pieceId)
  close(f, 1 / 48, 1e-9)
  await withTransaction(async (c) => {
    const left = await itemsSvc.applyStockDelta(c, item.id, -(7 * f))
    close(left, (176 - 7) / 48, 1e-9)
  })
  const g = await itemsSvc.resolveUnitFactor({ query: (t, p) => query(t, p) }, item.id, packId)
  assert.equal(g, 1)
})

test('the stock lands exactly on the grid of the smallest unit', opts, async () => {
  const item = await makeItem()
  await query(`UPDATE items SET quantity = 175 WHERE id = $1`, [item.id]) // 3 packs and 31 pieces
  const s = await run(item, { toUnitId: packId })
  close(s.quantity.after, 175 / 48)
  // 175 pieces = 175/48 packs: re-expressed in pieces it must be a whole number of pieces
  const stock = num((await state(item)).it.quantity)
  assert.ok(Math.abs(stock * 48 - Math.round(stock * 48)) < 1e-6)
})

test('an older item with no unit list at all can still be converted (the old unit is added back)', opts, async () => {
  const id = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, base_unit_id, item_type, site_id)
     VALUES ($1,$2,'BU test',30,6,$3,'consumable',$4) RETURNING id`,
    [`BU-${stamp}-${++n}`, `No unit list ${stamp}`, pieceId, siteId]
  )).rows[0].id
  await query(`INSERT INTO transactions (item_id, type, quantity, unit_id, unit_quantity) VALUES ($1,'receive',36,NULL,36), ($1,'issue',6,$2,6)`, [id, pieceId])
  assert.equal((await query(`SELECT COUNT(*)::int n FROM item_units WHERE item_id = $1`, [id])).rows[0].n, 0)
  await assert.rejects(run({ id }, { toUnitId: boxId }), (e) => e.needsRatio === true) // box's global default (7) is NOT assumed
  const s = await run({ id }, { toUnitId: boxId, oldPerNew: 6 })
  assert.equal(s.quantity.after, 5)
  const lines = (await query(`SELECT quantity, unit_id FROM transactions WHERE item_id = $1 ORDER BY quantity DESC`, [id])).rows
  assert.deepEqual(lines.map((r) => num(r.quantity)), [6, 1])
  assert.ok(lines.every((r) => r.unit_id === pieceId), 'the unit-less line now says what it always meant')
  const units = (await query(`SELECT unit_id, conversion_factor, units_per_base FROM item_units WHERE item_id = $1`, [id])).rows
  assert.equal(units.length, 2)
  assert.equal(num(units.find((u) => u.unit_id === pieceId).units_per_base), 6)
  await assertLinesAgree({ id })
})

test('an item counted in a non-system unit: its other units without a stored factor are never trusted from the global default', opts, async () => {
  const id = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, base_unit_id, item_type, site_id)
     VALUES ($1,$2,'BU test',10,0,$3,'consumable',$4) RETURNING id`,
    [`BU-${stamp}-${++n}`, `Litre-like ${stamp}`, boxId, siteId]
  )).rows[0].id
  await query(`INSERT INTO item_units (item_id, unit_id) VALUES ($1,$2), ($1,$3)`, [id, boxId, packId]) // pack: NO per-item factor (its global 12 means pieces, not boxes)
  await query(`INSERT INTO transactions (item_id, type, quantity, unit_id, unit_quantity) VALUES ($1,'receive',10,$2,10)`, [id, boxId])
  await assert.rejects(
    withTransaction((c) => B.changeItemBaseUnit(c, { itemId: id, siteId, fromUnitId: boxId, toUnitId: packId })),
    (e) => e.needsRatio === true
  )
  const s = await withTransaction((c) => B.changeItemBaseUnit(c, { itemId: id, siteId, fromUnitId: boxId, toUnitId: packId, oldPerNew: 5 }))
  assert.equal(s.quantity.after, 2)
})

test('the audit action used by the route is registered', opts, async () => {
  const { ACTIONS } = await import('../src/services/audit.js').then((m) => ({ ACTIONS: m.ACTIONS || m.AUDIT_ACTIONS || null }))
  const src = (await import('node:fs')).readFileSync(new URL('../src/services/audit.js', import.meta.url), 'utf8')
  assert.ok(src.includes("'item.base_unit_changed'"))
  void ACTIONS
})

// ------------------------------------------------------------------------------- a count being started at the same moment
const today = () => new Date().toISOString().slice(0, 10)

test('a count that starts while an item is being converted waits, then copies the NEW unit and numbers', opts, async () => {
  const sc = await import('../src/services/stockCounts.js')
  const item = await makeItem({ site: otherSiteId })
  const c1 = await pool.connect()
  const c2 = await pool.connect()
  try {
    await c1.query('BEGIN')
    await B.changeItemBaseUnit(c1, { itemId: item.id, siteId: otherSiteId, fromUnitId: pieceId, toUnitId: packId }) // not committed yet
    await c2.query('BEGIN')
    let started = false
    const counting = sc.startCount(c2, { siteId: otherSiteId, countDate: today(), blind: true, user: 'tester' }).then((id) => { started = true; return id })
    await sleep(400)
    assert.equal(started, false, 'the count must wait for the conversion to finish')
    await c1.query('COMMIT')
    const countId = await counting
    await c2.query('COMMIT')
    const line = (await query(`SELECT system_qty, unit FROM stock_count_lines WHERE count_id = $1 AND item_id = $2`, [countId, item.id])).rows[0]
    close(line.system_qty, 176 / 48)
    assert.equal(line.unit, (await query(`SELECT abbreviation FROM units WHERE id = $1`, [packId])).rows[0].abbreviation)
    await query(`UPDATE stock_counts SET status = 'cancelled' WHERE id = $1`, [countId])
  } finally {
    await c1.query('ROLLBACK').catch(() => {}); await c2.query('ROLLBACK').catch(() => {})
    c1.release(); c2.release()
  }
})

test('an item conversion that begins while a count is being started waits, then sees the count and refuses', opts, async () => {
  const sc = await import('../src/services/stockCounts.js')
  const item = await makeItem({ site: otherSiteId })
  const c2 = await pool.connect()
  let countId
  try {
    await c2.query('BEGIN')
    countId = await sc.startCount(c2, { siteId: otherSiteId, countDate: today(), blind: true, user: 'tester' }) // not committed yet
    let settled = false
    const converting = withTransaction((c) => B.changeItemBaseUnit(c, { itemId: item.id, siteId: otherSiteId, fromUnitId: pieceId, toUnitId: packId }))
      .then(() => { settled = true }, (e) => { settled = true; throw e })
    converting.catch(() => {}) // observed below
    await sleep(400)
    assert.equal(settled, false, 'the conversion must wait for the count to be created')
    await c2.query('COMMIT')
    await assert.rejects(converting, (e) => e.status === 409 && /stock count/.test(e.message))
    assert.equal(num((await state(item)).it.quantity), 176, 'nothing was converted')
  } finally {
    await c2.query('ROLLBACK').catch(() => {})
    c2.release()
    if (countId) await query(`UPDATE stock_counts SET status = 'cancelled' WHERE id = $1`, [countId])
  }
})

test('the units version goes up by exactly one per conversion, and never for a preview or a refusal', opts, async () => {
  const item = await makeItem()
  const v0 = Number(await readEpoch(pool))
  await assert.rejects(run(item, { toUnitId: packId }, { dry: true }), DryRun) // preview
  await assert.rejects(run(item, { toUnitId: cartonId }), (e) => e.needsRatio) // refused
  await assert.rejects(run(item, { toUnitId: boxId, oldPerNew: 1e-9 })) // refused
  assert.equal(Number(await readEpoch(pool)), v0, 'nothing happened, so nothing moved')
  const s = await run(item, { toUnitId: packId })
  assert.equal(Number(s.epoch), v0 + 1)
  assert.equal(Number(await readEpoch(pool)), v0 + 1)
  // a conversion rolled back after the fact does not leave a bumped version behind
  await assert.rejects(withTransaction(async (c) => {
    await B.changeItemBaseUnit(c, { itemId: item.id, siteId, fromUnitId: packId, toUnitId: pieceId })
    throw new Error('later failure')
  }))
  assert.equal(Number(await readEpoch(pool)), v0 + 1)
})
