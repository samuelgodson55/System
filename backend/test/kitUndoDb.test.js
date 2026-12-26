/** "Undo" of kit entries (services/undo.js) against a REAL PostgreSQL; see kitDeleteDb.test.js for how to run it. */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, withTransaction, K, U
let siteId
const category = `Kit undo test ${Date.now()}`
const admin = { role: 'admin', name: 'tester' }
let n = 0

before(async () => {
  if (!enabled) return
  process.env.DATABASE_URL = URL_
  ;({ pool, query, withTransaction } = await import('../src/db/pool.js'))
  K = await import('../src/services/kits.js')
  U = await import('../src/services/undo.js')
  siteId = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`Kit delete site ${Date.now()}`])).rows[0].id
  await query(`INSERT INTO categories (name, track_returns) VALUES ($1, TRUE)`, [category])
})

after(async () => {
  if (!enabled) return
  const ids = `SELECT id FROM items WHERE site_id = $1`
  await query(`DELETE FROM kit_piece_events WHERE kit_id IN (${ids})`, [siteId])
  await query(`DELETE FROM transactions WHERE item_id IN (${ids})`, [siteId])
  await query(`DELETE FROM kit_components WHERE kit_id IN (${ids})`, [siteId])
  await query(`DELETE FROM items WHERE site_id = $1`, [siteId])
  await query(`DELETE FROM categories WHERE name = $1`, [category])
  await query(`DELETE FROM sites WHERE id = $1`, [siteId])
  await pool.end()
})

// a kit with `sets` complete sets; each set holds 2 spanners and 1 wrench; `loose` = [spanners, wrenches] on the shelf outside sets
const makeKit = async (sets = 3, loose = [0, 0]) => {
  const k = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, $4, 0, 'kit', $5) RETURNING id`,
    [`KDL-${Date.now()}-${++n}`, `Delete kit ${Date.now()}x${n}`, category, sets, siteId])).rows[0]
  const sp = (await query(`INSERT INTO kit_components (kit_id, name, quantity_per_kit, loose_quantity, position) VALUES ($1, 'Spanner', 2, $2, 0) RETURNING id`, [k.id, loose[0]])).rows[0]
  const wr = (await query(`INSERT INTO kit_components (kit_id, name, quantity_per_kit, loose_quantity, position) VALUES ($1, 'Wrench', 1, $2, 1) RETURNING id`, [k.id, loose[1]])).rows[0]
  return { id: k.id, sp: sp.id, wr: wr.id }
}
const state = async (kit) => ({
  sets: Number((await query('SELECT quantity FROM items WHERE id = $1', [kit.id])).rows[0].quantity),
  sp: Number((await query('SELECT loose_quantity FROM kit_components WHERE id = $1', [kit.sp])).rows[0].loose_quantity),
  wr: Number((await query('SELECT loose_quantity FROM kit_components WHERE id = $1', [kit.wr])).rows[0].loose_quantity),
  txns: Number((await query('SELECT COUNT(*) AS n FROM transactions WHERE item_id = $1', [kit.id])).rows[0].n),
})
const run = (fn) => withTransaction((c) => fn(c))
const issueWhole = (kit, sets, who = 'Sam') => run((c) => K.issueWholeKit(c, { itemId: kit.id, sets, recipient: who, department: 'Gen', performedBy: 'tester' }))
const issuePieces = (kit, lines, who = 'Sam') => run((c) => K.issuePieces(c, { itemId: kit.id, lines, recipient: who, department: 'Gen', performedBy: 'tester' }))
const returnKit = (kit, p, who = 'Sam') => run((c) => K.returnKit(c, { itemId: kit.id, recipient: who, department: 'Gen', performedBy: 'tester', ...p }))
const receive = (kit, lines) => run((c) => K.receivePieces(c, { itemId: kit.id, lines, source: 'vendor', performedBy: 'tester' }))
const remove = (id, actor = admin, action = 'delete') => run((c) => U.reverseLedgerLines(c, [id], { siteId, action, actor }))
const refused = async (fn) => {
  try { await fn() } catch (e) { return `${e.status} ${e.message}` }
  assert.fail('expected the request to be refused')
}
// a closing tick later than the one before it, so created_at differs between the saves of one test
const tick = () => new Promise((r) => setTimeout(r, 15))

const staff = { role: 'staff', name: 'tester' }
const undo = (ids, actor = staff) => run((c) => U.reverseLedgerLines(c, ids, { siteId, action: 'undo', actor }))
const ledger = async (kit) => (await query('SELECT id FROM transactions WHERE item_id = $1 ORDER BY id', [kit.id])).rows.map((r) => r.id)

test('whole kit issue: the recorder undoes it from the set line and everything is as before', opts, async () => {
  const kit = await makeKit()
  const before = await state(kit)
  const { parent } = await issueWhole(kit, 2)
  await undo([parent.id])
  assert.deepEqual(await state(kit), before)
  assert.deepEqual(await ledger(kit), [])
  assert.match(await refused(() => undo([parent.id])), /^404/) // a second press changes nothing
})

test('pieces issue: the opened set is closed again', opts, async () => {
  const kit = await makeKit()
  const before = await state(kit)
  const { transactions } = await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }])
  await undo(transactions.map((t) => t.id))
  assert.deepEqual(await state(kit), before)
  assert.deepEqual(await ledger(kit), [])
})

test('returns (whole set, and pieces that auto-close a set) are undone as one entry', opts, async () => {
  const kit = await makeKit()
  await issueWhole(kit, 1)
  const out = await state(kit)
  const lines = await ledger(kit)

  const whole = await returnKit(kit, { sets: 1 })
  await undo([whole.parent.id])
  assert.deepEqual(await state(kit), out)
  assert.deepEqual(await ledger(kit), lines)

  await tick()
  const pieces = await returnKit(kit, { lines: [{ componentId: kit.sp, quantity: 2 }, { componentId: kit.wr, quantity: 1 }] })
  await undo(pieces.children.map((t) => t.id))
  assert.deepEqual(await state(kit), out)
  assert.deepEqual(await ledger(kit), lines)
})

test('received pieces are taken off the shelf again', opts, async () => {
  const kit = await makeKit()
  const before = await state(kit)
  const { transactions } = await receive(kit, [{ componentId: kit.sp, quantity: 3 }])
  await undo(transactions.map((t) => t.id))
  assert.deepEqual(await state(kit), before)
})

test('refusals change nothing: someone else, too late, already returned, kit contents edited', opts, async () => {
  const kit = await makeKit()
  const { parent } = await issueWhole(kit, 1)
  const out = await state(kit)
  const lines = await ledger(kit)
  const same = async () => {
    assert.deepEqual(await state(kit), out)
    assert.deepEqual(await ledger(kit), lines)
  }
  assert.match(await refused(() => undo([parent.id], { role: 'staff', name: 'other' })), /^403/)
  await same()

  await query("UPDATE transactions SET created_at = NOW() - INTERVAL '1 hour' WHERE item_id = $1", [kit.id])
  assert.match(await refused(() => undo([parent.id])), /^409 It is too late/)
  await query('UPDATE transactions SET created_at = NOW() WHERE item_id = $1', [kit.id])
  await same()

  await query('UPDATE kit_components SET quantity_per_kit = quantity_per_kit + 1 WHERE id = $1', [kit.sp])
  assert.match(await refused(() => undo([parent.id])), /^409 The contents of this kit have changed/)
  await query('UPDATE kit_components SET quantity_per_kit = quantity_per_kit - 1 WHERE id = $1', [kit.sp])
  await same()

  await returnKit(kit, { sets: 1 })
  assert.match(await refused(() => undo([parent.id])), /^409/)
})

const edit = (kit, list) => run((c) => K.syncComponents(c, kit.id, list))
const contents = (kit, spanners, extra = []) => [
  { id: kit.sp, name: 'Spanner', quantityPerKit: spanners }, { id: kit.wr, name: 'Wrench', quantityPerKit: 1 }, ...extra,
]

test('undo is refused after the contents were edited, for returns and pieces too', opts, async () => {
  const returned = await makeKit()
  await issueWhole(returned, 1)
  const back = await returnKit(returned, { sets: 1 })
  const received = await makeKit()
  const got = await receive(received, [{ componentId: received.sp, quantity: 1 }])
  const pieces = await makeKit()
  const out = await issuePieces(pieces, [{ componentId: pieces.sp, quantity: 1 }])
  await tick()
  await edit(returned, contents(returned, 3))
  await edit(received, contents(received, 2, [{ name: 'Hammer', quantityPerKit: 1 }]))
  await edit(pieces, contents(pieces, 4))
  for (const [kit, ids] of [[returned, [back.parent.id]], [received, [got.transactions[0].id]], [pieces, [out.transactions[0].id]]]) {
    const was = await state(kit)
    assert.match(await refused(() => undo(ids)), /^409 The contents of this kit have changed/)
    assert.deepEqual(await state(kit), was)
  }
})

test('renaming a piece does not block undo', opts, async () => {
  const kit = await makeKit()
  const { parent } = await issueWhole(kit, 1)
  await run((c) => K.syncComponents(c, kit.id, [{ id: kit.sp, name: 'Big spanner', quantityPerKit: 2 }, { id: kit.wr, name: 'Wrench', quantityPerKit: 1 }]))
  await undo([parent.id])
  assert.equal((await state(kit)).sets, 3)
})

test('no "set opened" note is left behind when two issues from one opened set are undone', opts, async () => {
  const kit = await makeKit()
  const before = await state(kit)
  const a = await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }])
  await tick()
  const b = await issuePieces(kit, [{ componentId: kit.wr, quantity: 1 }], 'Ann')
  await undo([a.transactions[0].id])
  await undo([b.transactions[0].id])
  assert.deepEqual(await state(kit), before)
  const notes = await query('SELECT 1 FROM kit_piece_events WHERE kit_id = $1', [kit.id])
  assert.equal(notes.rows.length, 0)
})

test('a retried kit save is booked once, unless the first one was since undone', opts, async () => {
  const { saveOnce } = await import('../src/services/saveOnce.js')
  const kit = await makeKit()
  const requestId = `req-${Date.now()}`
  const save = (sets) => run((c) => saveOnce(c, { userKey: 'tester', requestId, content: { sets } },
    () => K.issueWholeKit(c, { itemId: kit.id, sets, recipient: 'Sam', department: 'Gen', performedBy: 'tester' })))
  const [a, b] = await Promise.all([save(1), save(1)]) // at the same moment
  assert.equal(a.parent.id, b.parent.id)
  assert.equal((await save(1)).parent.id, a.parent.id)
  assert.equal((await state(kit)).sets, 2)
  assert.match(await refused(() => save(2)), /^409 Your earlier attempt was saved/)
  await undo([a.parent.id])
  assert.notEqual((await save(1)).parent.id, a.parent.id)
  assert.equal((await state(kit)).sets, 2)
})

test('a refused kit save leaves the id free', opts, async () => {
  const { saveOnce } = await import('../src/services/saveOnce.js')
  const key = { userKey: 'tester', requestId: `req-no-${Date.now()}`, content: {} }
  await assert.rejects(run((c) => saveOnce(c, key, async () => { throw new Error('refused') })))
  assert.deepEqual(await run((c) => saveOnce(c, key, async () => ({ transactions: [] }))), { transactions: [] })
})

test('admin delete is refused after the contents were edited, except for a whole-set receipt', opts, async () => {
  const kit = await makeKit()
  await issueWhole(kit, 1)
  const { parent: back } = await returnKit(kit, { sets: 1 })
  const received = (await query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, performed_by) VALUES ($1, 'receive', 1, 1, 'tester') RETURNING id`, [kit.id])).rows[0]
  await tick()
  await edit(kit, contents(kit, 3))
  const was = await state(kit)
  assert.match(await refused(() => remove(back.id)), /^409 The contents of this kit have changed/)
  assert.deepEqual(await state(kit), was)
  await remove(received.id)
  assert.equal((await state(kit)).sets, was.sets - 1)
})

test('a retried single-item save (including a split return) is recognised', opts, async () => {
  const { saveOnce } = await import('../src/services/saveOnce.js')
  const kit = await makeKit()
  const line = async (c) => (await c.query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, performed_by) VALUES ($1, 'receive', 1, 1, 'tester') RETURNING *`, [kit.id])).rows[0]
  for (const [name, make] of [['one', line], ['split', async (c) => { const a = await line(c); const b = await line(c); return { ...a, _ids: [a.id, b.id] } }]]) {
    const key = { userKey: 'tester', requestId: `req-${name}-${Date.now()}`, content: {} }
    const save = () => run((c) => saveOnce(c, key, () => make(c)))
    const was = (await state(kit)).txns
    const first = await save()
    assert.equal((await save()).id, first.id)
    assert.equal((await state(kit)).txns, was + (name === 'one' ? 1 : 2))
  }
})

// a kit saved without any pieces listed goes through the ordinary issue / return forms
const makeBareKit = async (sets) => (await query(
  `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $1, $2, $3, 0, 'kit', $4) RETURNING id`,
  [`BARE-${Date.now()}-${++n}`, category, sets, siteId])).rows[0].id
const bareLine = async (id, type, qty) => {
  await query('UPDATE items SET quantity = quantity + $2 WHERE id = $1', [id, type === 'issue' ? -qty : qty])
  return (await query(
    `INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, department, performed_by)
     VALUES ($1, $2, $3, $3, 'site', 'Sam', 'Gen', 'tester') RETURNING id`, [id, type, qty])).rows[0].id
}
const bareSets = async (id) => Number((await query('SELECT quantity FROM items WHERE id = $1', [id])).rows[0].quantity)

test('kit with no listed pieces: issue and return can be undone', opts, async () => {
  const id = await makeBareKit(5)
  const issued = await bareLine(id, 'issue', 2)
  await tick()
  const returned = await bareLine(id, 'return', 1)
  assert.match(await refused(() => undo([issued])), /^409 Sam has already returned/)
  await undo([returned])
  assert.equal(await bareSets(id), 3)
  await undo([issued])
  assert.equal(await bareSets(id), 5)
})

test('kit with no listed pieces: an administrator can delete an old issue', opts, async () => {
  const id = await makeBareKit(4)
  await remove(await bareLine(id, 'issue', 2))
  assert.equal(await bareSets(id), 4)
})

test('kit with no listed pieces: a fractional quantity comes back exactly', opts, async () => {
  const id = await makeBareKit(10)
  await undo([await bareLine(id, 'issue', 1.4)])
  assert.equal(await bareSets(id), 10)
})
