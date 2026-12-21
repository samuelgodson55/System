/**
 * Reissuing recovered kits and kit pieces, checked against a REAL PostgreSQL (see recoveredPartsDb.test.js for how to run it).
 * Skipped unless TEST_DATABASE_URL is set to a database whose name contains "test". Only writes rows of its own (a new site and a
 * new category, removed afterwards).
 *
 * The rules are the ones that govern reissuing ordinary recovered stock: only parts assessed as reusable go out, oldest receipts first,
 * a hold on the item stops it, a bad line rejects the whole request, and every line is tied to the receipt and decision it used.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, withTransaction, R, K
let siteId
const category = `Kit reissue test ${Date.now()}`
let n = 0

before(async () => {
  if (!enabled) return
  process.env.DATABASE_URL = URL_
  ;({ pool, query, withTransaction } = await import('../src/db/pool.js'))
  R = await import('../src/services/replacedParts.js')
  K = await import('../src/services/kits.js')
  siteId = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`Kit reissue site ${Date.now()}`])).rows[0].id
  await query(`INSERT INTO categories (name, track_returns) VALUES ($1, TRUE)`, [category])
})

after(async () => {
  if (!enabled) return
  const ids = `SELECT id FROM items WHERE site_id = $1`
  await query(`DELETE FROM kit_piece_events WHERE kit_id IN (${ids})`, [siteId])
  await query(`DELETE FROM transactions WHERE item_id IN (${ids})`, [siteId])
  await query(`DELETE FROM items WHERE site_id = $1`, [siteId])
  await query(`DELETE FROM categories WHERE name = $1`, [category])
  await query(`DELETE FROM sites WHERE id = $1`, [siteId])
  await pool.end()
})

// a kit of `sets` complete sets; each set holds 2 spanners and the store also has 3 loose ones
const makeKit = async (sets = 0, loose = 3) => {
  const k = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, $4, 0, 'kit', $5) RETURNING id, name`,
    [`KRI-${Date.now()}-${++n}`, `Reissue kit RK${Date.now()}x${n}x end`, category, sets, siteId])).rows[0]
  const c = (await query(`INSERT INTO kit_components (kit_id, name, quantity_per_kit, loose_quantity) VALUES ($1, 'Spanner', 2, $2) RETURNING id`, [k.id, loose])).rows[0]
  return { ...k, componentId: c.id }
}
const receive = async (kit, qty, { piece = false, at = null } = {}) => (await query(
  `INSERT INTO transactions (item_id, component_id, type, quantity, unit_quantity, source, department, performed_by, created_at)
   VALUES ($1, $2, 'receive', $3, $3, 'department', 'Plumbing', 'tester', COALESCE($4::timestamptz, NOW())) RETURNING id`, [kit.id, piece ? kit.componentId : null, qty, at])).rows[0].id
const assess = (lines) => withTransaction((c) => R.assessKitReceipts(c, { siteId, lines }))
const reissue = (lines, extra = {}) => withTransaction((c) => R.reissueKits(c, { siteId, lines, recipient: 'Sam', department: 'Gen', performedBy: 'tester', ...extra }))
const row = async (kit, id) => (await R.kitReceipts({ query }, { siteId, search: kit.name, limit: 50 })).entries.find((e) => e.id === id)
const state = async (kit) => ({
  sets: Number((await query('SELECT quantity FROM items WHERE id = $1', [kit.id])).rows[0].quantity),
  loose: Number((await query('SELECT loose_quantity FROM kit_components WHERE id = $1', [kit.componentId])).rows[0].loose_quantity),
  txns: Number((await query('SELECT COUNT(*) AS n FROM transactions WHERE item_id = $1', [kit.id])).rows[0].n),
})
const refusal = async (fn) => {
  try { await fn() } catch (e) { return [e.message, ...(e.extra?.lineErrors || []).map((x) => x.message)].join(' | ') }
  assert.fail('expected the request to be refused')
}

test('complete sets: only reusable ones go out, oldest receipt first, each line tied to its receipt', opts, async () => {
  const kit = await makeKit(5)
  const r1 = await receive(kit, 3, { at: '2026-12-01T10:00:00Z' })
  const r2 = await receive(kit, 2, { at: '2026-12-05T10:00:00Z' })
  assert.match(await refusal(() => reissue([{ itemId: kit.id, quantity: 1 }])), /assessed as reusable/i) // nothing assessed yet
  assert.deepEqual(await state(kit), { sets: 5, loose: 3, txns: 2 }, 'a refusal writes nothing')

  await assess([{ receiptId: r1, split: { reuse: 2, dispose: 1 } }, { receiptId: r2, condition: 'reuse' }])
  const out = await reissue([{ itemId: kit.id, quantity: 3 }], { reference: 'WO-7' })
  assert.equal(out.lines[0].unit, 'sets')
  assert.equal(out.lines[0].newStock, 2)
  assert.equal((await state(kit)).sets, 2)

  // oldest first: 2 sets from the first receipt, 1 from the second; one kit line per receipt plus one line per piece
  const parents = (await query(
    `SELECT quantity, source, recipient, department, reference, source_txn_id, from_condition FROM transactions
     WHERE item_id = $1 AND type = 'issue' AND component_id IS NULL ORDER BY source_txn_id = $2 DESC`, [kit.id, r1])).rows
  assert.deepEqual(parents.map((p) => [Number(p.quantity), p.source, p.recipient, p.department, p.reference, p.from_condition]),
    [[2, 'reissued', 'Sam', 'Gen', 'WO-7', 'reuse'], [1, 'reissued', 'Sam', 'Gen', 'WO-7', 'reuse']])
  assert.deepEqual(parents.map((p) => p.source_txn_id), [r1, r2])
  const kids = (await query(`SELECT quantity, parent_txn_id, source_txn_id FROM transactions WHERE item_id = $1 AND component_id IS NOT NULL AND type = 'issue' ORDER BY quantity DESC`, [kit.id])).rows
  assert.deepEqual(kids.map((k) => Number(k.quantity)), [4, 2], 'one line per piece: 2 spanners x each set')
  assert.ok(kids.every((k) => k.parent_txn_id && !k.source_txn_id))

  // what each record shows afterwards
  const a = await row(kit, r1)
  assert.deepEqual([a.conditions, a.reissued, a.remaining], [{ dispose: 1 }, 2, 1])
  const b = await row(kit, r2)
  assert.deepEqual([b.conditions, b.reissued, b.remaining], [{ reuse: 1 }, 1, 1])

  // 1 reusable set left, 2 in store: asking for 2 is refused and nothing moves
  const before = await state(kit)
  assert.match(await refusal(() => reissue([{ itemId: kit.id, quantity: 2 }])), /Only 1 set is assessed as reusable/)
  assert.deepEqual(await state(kit), before)
})

test('loose pieces come from the piece receipts; a set is opened only when loose pieces run out', opts, async () => {
  const kit = await makeKit(2) // 2 sets x 2 spanners + 3 loose = 7 in store
  const rp = await receive(kit, 4, { piece: true })
  await assess([{ receiptId: rp, condition: 'reuse' }])
  assert.match(await refusal(() => reissue([{ itemId: kit.id, componentId: kit.componentId, quantity: 5 }])), /Only 4 pcs are assessed as reusable/)
  const out = await reissue([{ itemId: kit.id, componentId: kit.componentId, quantity: 4 }])
  assert.equal(out.setsOpened, 1)
  assert.equal(out.lines[0].unit, 'pcs')
  // 3 loose + 1 set opened (2 more) - 4 issued = 1 loose, 1 complete set left
  assert.deepEqual(await state(kit), { sets: 1, loose: 1, txns: 2 })
  const line = (await query(`SELECT quantity, component_id, parent_txn_id, source, source_txn_id, from_condition FROM transactions WHERE item_id = $1 AND type = 'issue'`, [kit.id])).rows[0]
  assert.deepEqual([Number(line.quantity), line.component_id, line.parent_txn_id, line.source, line.source_txn_id, line.from_condition], [4, kit.componentId, null, 'reissued', rp, 'reuse'])
  assert.equal((await query(`SELECT COUNT(*)::int AS n FROM kit_piece_events WHERE kit_id = $1 AND kind = 'opened'`, [kit.id])).rows[0].n, 1)
  const r = await row(kit, rp)
  assert.deepEqual([r.conditions, r.reissued], [{}, 4])
})

test('a bad line rejects the whole request, a hold on the kit stops it, and parts assessed for something else never go out', opts, async () => {
  const kit = await makeKit(4)
  const r = await receive(kit, 4)
  await assess([{ receiptId: r, split: { reuse: 1, repair: 1, exchange: 1, dispose: 1 } }])
  const before = await state(kit)
  const lines = [{ itemId: kit.id, quantity: 1 }, { itemId: kit.id, quantity: 1 }]
  assert.match(await refusal(() => reissue(lines)), /Only 0 sets are assessed as reusable/, 'the second line has nothing reusable left')
  assert.deepEqual(await state(kit), before, 'the good first line was not saved either')

  await query(`UPDATE items SET issue_hold = TRUE WHERE id = $1`, [kit.id])
  assert.match(await refusal(() => reissue([{ itemId: kit.id, quantity: 1 }])), /on hold/)
  await query(`UPDATE items SET issue_hold = NULL WHERE id = $1`, [kit.id])
  assert.equal((await reissue([{ itemId: kit.id, quantity: 1 }])).count, 1)

  assert.match(await refusal(() => reissue([{ itemId: kit.id, quantity: 1.5 }])), /whole number/)
  assert.match(await refusal(() => reissue([{ itemId: kit.id, quantity: 1 }], { recipient: '' })), /Recipient is required/)
  assert.match(await refusal(() => reissue([{ itemId: kit.id, componentId: '00000000-0000-4000-8000-000000000000', quantity: 1 }])), /does not belong/)
})

test('a kit of another site, or a plain item, cannot be reissued from here', opts, async () => {
  const kit = await makeKit(1)
  const other = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`Other kit site ${Date.now()}`])).rows[0].id
  try {
    const msg = await refusal(() => withTransaction((c) => R.reissueKits(c, { siteId: other, lines: [{ itemId: kit.id, quantity: 1 }], recipient: 'Sam', performedBy: 'tester' })))
    assert.match(msg, /not found/i)
  } finally {
    await query(`DELETE FROM sites WHERE id = $1`, [other])
  }
  const plain = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, 'Plain', $2, 3, 0, 'consumable', $3) RETURNING id`, [`KRP-${Date.now()}`, category, siteId])).rows[0]
  assert.match(await refusal(() => reissue([{ itemId: plain.id, quantity: 1 }])), /not a kit/)
})

test('assessing again after a reissue keeps what already left, and the filters and counts agree with the rows', opts, async () => {
  const kit = await makeKit(3)
  const r = await receive(kit, 3)
  await assess([{ receiptId: r, split: { reuse: 2, dispose: 1 } }])
  await reissue([{ itemId: kit.id, quantity: 2 }])
  // the manager now marks what is left as for repair: the two sets that left stay "reusable", they are not turned into repairs
  await assess([{ receiptId: r, condition: 'repair' }])
  const after = await row(kit, r)
  assert.deepEqual([after.conditions, after.reissued], [{ repair: 1 }, 2])
  assert.deepEqual((await query(`SELECT assessment FROM transactions WHERE id = $1`, [r])).rows[0].assessment, { reuse: 2, repair: 1 })
  assert.match(await refusal(() => reissue([{ itemId: kit.id, quantity: 1 }])), /Only 0 sets are assessed as reusable/)
  assert.match(await refusal(() => assess([{ receiptId: r, split: { repair: 2 } }])), /still here/, 'only what is left can be assessed')

  const count = async (condition) => (await R.kitReceipts({ query }, { siteId, search: kit.name, condition })).total
  assert.deepEqual([await count('reuse'), await count('repair'), await count('dispose'), await count('unassessed')], [0, 1, 0, 0])
})

test('a reissued kit can be returned like any issue; the return restores stock and the register is untouched', opts, async () => {
  const kit = await makeKit(2, 0) // no loose pieces, so nothing is repacked into an extra set on the way back
  const r = await receive(kit, 2)
  await assess([{ receiptId: r, condition: 'reuse' }])
  await reissue([{ itemId: kit.id, quantity: 2 }])
  assert.equal((await state(kit)).sets, 0)
  const back = await withTransaction((c) => K.returnKit(c, { itemId: kit.id, sets: 2, recipient: 'Sam', department: 'Gen', performedBy: 'tester' }))
  assert.equal(back.complete, true)
  assert.equal((await state(kit)).sets, 2)
  // returned sets are ordinary stock again; the decision they left under stays used up, so they are not reissued twice from the record
  assert.match(await refusal(() => reissue([{ itemId: kit.id, quantity: 1 }])), /Only 0 sets are assessed as reusable/)
  const ret = (await query(`SELECT source FROM transactions WHERE item_id = $1 AND type = 'return' AND component_id IS NULL`, [kit.id])).rows
  assert.deepEqual(ret.map((x) => x.source), ['reissued'])
})

test('history lists reissued kits and pieces once, in sets and pieces, never the per-piece lines of a whole-set issue', opts, async () => {
  const kit = await makeKit(3)
  const rs = await receive(kit, 2)
  const rp = await receive(kit, 3, { piece: true })
  await assess([{ receiptId: rs, condition: 'reuse' }, { receiptId: rp, condition: 'reuse' }])
  await reissue([{ itemId: kit.id, quantity: 2 }, { itemId: kit.id, componentId: kit.componentId, quantity: 3 }])
  const h = await R.clearedHistory({ query }, { siteId, search: kit.name, kind: 'reissued' })
  assert.equal(h.total, 2)
  assert.deepEqual(h.entries.map((e) => [e.itemName.endsWith(kit.name) ? e.itemName.replace(kit.name, 'KIT') : e.itemName, e.quantity, e.unit, e.recipient]).sort(),
    [['KIT', 2, 'sets', 'Sam'], ['Spanner – KIT', 3, 'pcs', 'Sam']])
})

test('reissuing kits does not change the stock register, its figures or the menu badge', opts, async () => {
  const kit = await makeKit(2)
  const r = await receive(kit, 2)
  await assess([{ receiptId: r, condition: 'reuse' }])
  const figures = async () => JSON.stringify([(await R.pendingRegister({ query }, { siteId })).summary, await R.pendingSummary({ query }, siteId)])
  const before = await figures()
  await reissue([{ itemId: kit.id, quantity: 1 }])
  assert.equal(await figures(), before)
})

test('two simultaneous reissues cannot take more than is assessed as reusable', opts, async () => {
  const kit = await makeKit(6)
  const r = await receive(kit, 6)
  await assess([{ receiptId: r, split: { reuse: 3 } }])
  const go = () => reissue([{ itemId: kit.id, quantity: 2 }]).then(() => 'ok', () => 'refused')
  const results = await Promise.all([go(), go(), go()])
  assert.deepEqual(results.sort(), ['ok', 'refused', 'refused'])
  assert.equal((await state(kit)).sets, 4)
})
