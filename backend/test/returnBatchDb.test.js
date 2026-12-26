/** Returning several items at once (services/returns.js) against a REAL PostgreSQL; see kitDeleteDb.test.js for how to run it. */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, withTransaction, R, U, siteId
const who = 'Batch Borrower'
const admin = { role: 'admin', name: 'tester' }

before(async () => {
  if (!enabled) return
  process.env.DATABASE_URL = URL_
  ;({ pool, query, withTransaction } = await import('../src/db/pool.js'))
  R = await import('../src/services/returns.js')
  U = await import('../src/services/undo.js')
  siteId = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`Batch return site ${Date.now()}`])).rows[0].id
})

after(async () => {
  if (!enabled) return
  await query(`DELETE FROM transactions WHERE item_id IN (SELECT id FROM items WHERE site_id = $1)`, [siteId])
  await query(`DELETE FROM items WHERE site_id = $1`, [siteId])
  await query(`DELETE FROM sites WHERE id = $1`, [siteId])
  await pool.end()
})

let n = 0
/** An item with 10 on the shelf after `out` were issued to the borrower. */
const issued = async (type, out) => {
  const id = (await query(
    `INSERT INTO items (name, sku, item_type, quantity, site_id, category) VALUES ($1,$2,$3,10,$4,'Batch test') RETURNING id`,
    [`Batch ${++n}`, `BAT-${Date.now()}-${n}`, type, siteId]
  )).rows[0].id
  await query(
    `INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, performed_by) VALUES ($1,'issue',$2,$2,'site',$3,'tester')`,
    [id, out, who]
  )
  return id
}
const stock = async (id) => Number((await query('SELECT quantity FROM items WHERE id = $1', [id])).rows[0].quantity)
const batch = (lines) => withTransaction((c) => R.returnEverything(c, { recipient: who, lines, performedBy: 'tester' }))

test('full, partial and consumable lines return together and can be undone', opts, async () => {
  const [a, b, c] = [await issued('reusable', 2), await issued('reusable', 5), await issued('consumable', 4)]
  const res = await batch([{ itemId: a }, { itemId: b, quantity: 3 }, { itemId: c, quantity: 1, reason: 'Unused surplus' }])
  assert.deepEqual([await stock(a), await stock(b), await stock(c)], [12, 13, 11])
  assert.equal(res.undoIds.length, 3)
  await withTransaction((cl) => U.reverseLedgerLines(cl, res.undoIds, { siteId, action: 'undo', actor: admin }))
  assert.deepEqual([await stock(a), await stock(b), await stock(c)], [10, 10, 10])
})

test('one bad line saves nothing', opts, async () => {
  const [a, b, c] = [await issued('reusable', 2), await issued('reusable', 2), await issued('consumable', 2)]
  await assert.rejects(batch([{ itemId: a }, { itemId: b, quantity: 3 }]), /only 2 can come back/)
  await assert.rejects(batch([{ itemId: a }, { itemId: c }]), /consumable/)
  await assert.rejects(batch([{ itemId: a }, { itemId: b, quantity: -1 }]), /greater than 0/)
  await assert.rejects(batch([{ itemId: a }, { itemId: a }]), /more than once/)
  assert.deepEqual([await stock(a), await stock(b), await stock(c)], [10, 10, 10])
})

test('a kit returned with other items is undone back to the same shelf and balances', opts, async () => {
  const a = await issued('reusable', 2)
  const kit = (await query(
    `INSERT INTO items (name, sku, item_type, quantity, site_id, category) VALUES ('Batch kit',$1,'kit',1,$2,'Batch test') RETURNING id`,
    [`BATK-${Date.now()}`, siteId]
  )).rows[0].id
  const piece = (await query(`INSERT INTO kit_components (kit_id, name, quantity_per_kit) VALUES ($1,'Hose',2) RETURNING id`, [kit])).rows[0].id
  const line = (component, parent, qty) => query(
    `INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, performed_by, component_id, parent_txn_id)
     VALUES ($1,'issue',$2,$2,'site',$3,'tester',$4,$5) RETURNING id`, [kit, qty, who, component, parent])
  const set = (await line(null, null, 1)).rows[0].id
  await line(piece, set, 2)

  const res = await batch([{ itemId: a }, { itemId: kit }])
  assert.deepEqual([await stock(a), await stock(kit)], [12, 2])
  await withTransaction((c) => U.reverseLedgerLines(c, res.undoIds, { siteId, action: 'undo', actor: admin }))
  assert.deepEqual([await stock(a), await stock(kit)], [10, 1])
  const left = await query(`SELECT COUNT(*)::int AS n FROM transactions WHERE item_id = $1 AND type = 'return'`, [kit])
  assert.equal(left.rows[0].n, 0)
  await query(`DELETE FROM transactions WHERE item_id = $1`, [kit])
  await query(`DELETE FROM kit_components WHERE kit_id = $1`, [kit])
})

test('a retried request (same requestId) returns the stock once', opts, async () => {
  const { saveOnce } = await import('../src/services/saveOnce.js')
  const b = await issued('reusable', 5)
  const requestId = `retry-${Date.now()}`
  const send = () => withTransaction((c) => saveOnce(c, { userKey: 'tester', requestId, content: { b } },
    () => R.returnEverything(c, { recipient: who, lines: [{ itemId: b, quantity: 2 }], performedBy: 'tester' })))
  const first = await send()
  const again = await send()
  assert.deepEqual(again.undoIds, first.undoIds)
  assert.equal(await stock(b), 12)
})
