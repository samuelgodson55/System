/**
 * The rules for editing ledger lines (services/ledgerEdit.js), checked against a REAL PostgreSQL (see kitDeleteDb.test.js for
 * how to run it). Skipped unless TEST_DATABASE_URL is set to a database whose name contains "test".
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, withTransaction, K, L
let siteId
const category = `Ledger edit test ${Date.now()}`
let n = 0

before(async () => {
  if (!enabled) return
  process.env.DATABASE_URL = URL_
  ;({ pool, query, withTransaction } = await import('../src/db/pool.js'))
  K = await import('../src/services/kits.js')
  L = await import('../src/services/ledgerEdit.js')
  siteId = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`Ledger edit site ${Date.now()}`])).rows[0].id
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

const tick = () => new Promise((r) => setTimeout(r, 15))
const row = async (id) => (await query(`SELECT t.*, i.item_type FROM transactions t JOIN items i ON i.id = t.item_id WHERE t.id = $1`, [id])).rows[0]
const refused = async (fn) => {
  try { await fn() } catch (e) { return `${e.status} ${e.message}` }
  assert.fail('expected the request to be refused')
}
const handOver = async (id, to) => withTransaction(async (c) => {
  const t = await row(id)
  return L.handOver(c, t, { recipient: to.recipient ?? t.recipient, department: to.department ?? t.department })
})
const makeKit = async (sets = 3) => {
  const k = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, $4, 0, 'kit', $5) RETURNING id`,
    [`LED-${Date.now()}-${++n}`, `Edit kit ${Date.now()}x${n}`, category, sets, siteId])).rows[0]
  const sp = (await query(`INSERT INTO kit_components (kit_id, name, quantity_per_kit, position) VALUES ($1, 'Spanner', 2, 0) RETURNING id`, [k.id])).rows[0]
  await query(`INSERT INTO kit_components (kit_id, name, quantity_per_kit, position) VALUES ($1, 'Wrench', 1, 1)`, [k.id])
  return { id: k.id, sp: sp.id }
}
const issueWhole = (kit, sets, who) => withTransaction((c) => K.issueWholeKit(c, { itemId: kit.id, sets, recipient: who, department: 'Gen', performedBy: 'tester' }))
const people = async (kit) => (await query(`SELECT DISTINCT recipient FROM transactions WHERE item_id = $1`, [kit.id])).rows.map((r) => r.recipient)

// ---- place: changed with Move, never with an edit ----
test('an edit cannot change where an issue / return went; the same value, other lines and receipts are fine', opts, () => {
  const issue = { type: 'issue', source: 'site', event_id: null }
  assert.throws(() => L.assertPlaceUnchanged(issue, { ...issue, event_id: 'e1', source: 'event' }), /Use “Move”/)
  assert.throws(() => L.assertPlaceUnchanged({ ...issue, source: 'event', event_id: 'e1' }, { ...issue, event_id: null, source: 'site' }), /Use “Move”/)
  assert.throws(() => L.assertPlaceUnchanged({ ...issue, source: null }, { ...issue, event_id: 'e1' }), /Use “Move”/)
  L.assertPlaceUnchanged(issue, { ...issue, source: null }) // site spelled two ways is not a move
  L.assertPlaceUnchanged({ ...issue, source: 'event', event_id: 'e1' }, { ...issue, source: 'event', event_id: 'e1' })
  L.assertPlaceUnchanged({ type: 'receive', source: 'vendor', event_id: null }, { type: 'receive', source: 'vendor', event_id: 'e1' }) // not a place line
  L.assertPlaceUnchanged({ type: 'issue', source: 'disposed', event_id: null }, { source: 'disposed', event_id: 'e1' })
  L.assertPlaceUnchanged({ ...issue, fault_id: 'f1' }, { ...issue, event_id: 'e1' }) // owned by Faults & Missing, which has its own rules
})

// ---- a kit entry changes hands as a whole ----
test('handing a kit issue to someone else moves the set line AND every piece line, whichever row was edited', opts, async () => {
  const kit = await makeKit(3)
  const { children } = await issueWhole(kit, 2, 'Ann')
  const count = await handOver(children[0].id, { recipient: 'Bob', department: 'Ops' })
  assert.equal(count, 3)
  const rows = (await query(`SELECT recipient, department FROM transactions WHERE item_id = $1`, [kit.id])).rows
  assert.equal(rows.length, 3)
  assert.ok(rows.every((r) => r.recipient === 'Bob' && r.department === 'Ops'))
  // and Bob, not Ann, can now return them
  await withTransaction((c) => K.returnKit(c, { itemId: kit.id, recipient: 'Bob', department: 'Ops', performedBy: 'tester', sets: 2 }))
})

test('handing a kit return over takes the automatic closing line of the same save, and nothing from other saves', opts, async () => {
  const kit = await makeKit(4)
  const wrench = (await query(`SELECT id FROM kit_components WHERE kit_id = $1 AND name = 'Wrench'`, [kit.id])).rows[0].id
  await issueWhole(kit, 1, 'Ann')
  await issueWhole(kit, 1, 'Bob')
  await tick()
  const ret = (lines) => withTransaction((c) => K.returnKit(c, { itemId: kit.id, recipient: 'Ann', department: 'Gen', performedBy: 'tester', lines }))
  await ret([{ componentId: kit.sp, quantity: 2 }])
  await tick()
  const last = await ret([{ componentId: wrench, quantity: 1 }]) // completes Ann's set: the set is closed automatically
  const closing = (await query(`SELECT id FROM transactions WHERE item_id = $1 AND notes LIKE 'Auto-closed%'`, [kit.id])).rows
  assert.equal(closing.length, 1)
  assert.equal(await handOver(last.children[0].id, { recipient: 'Bob' }), 2) // the wrench return + its closing line
  assert.equal((await row(closing[0].id)).recipient, 'Bob')
  const spannerReturn = (await query(`SELECT recipient FROM transactions WHERE item_id = $1 AND type = 'return' AND component_id = $2`, [kit.id, kit.sp])).rows[0]
  assert.equal(spannerReturn.recipient, 'Ann') // an earlier save is not part of it
})

test('a kit entry is refused as a whole when it would strand a return, and nothing changes', opts, async () => {
  const kit = await makeKit(3)
  const { parent } = await issueWhole(kit, 2, 'Ann')
  await tick()
  await withTransaction((c) => K.returnKit(c, { itemId: kit.id, recipient: 'Ann', department: 'Gen', performedBy: 'tester', sets: 1 }))
  assert.match(await refused(() => handOver(parent.id, { recipient: 'Bob' })), /^409 .*without a matching issue/)
  assert.deepEqual(await people(kit), ['Ann'])
})

test('a plain line is handed over exactly as before, and a no-op changes nothing', opts, async () => {
  const item = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, 10, 0, 'reusable', $4) RETURNING id`,
    [`LEP-${Date.now()}`, `Plain ${Date.now()}`, category, siteId])).rows[0]
  const issue = (await query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, department, performed_by) VALUES ($1, 'issue', 3, 3, 'site', 'Ann', 'Gen', 'tester') RETURNING id`, [item.id])).rows[0]
  assert.equal(await handOver(issue.id, {}), 0)
  assert.equal(await handOver(issue.id, { recipient: 'Bob' }), 1)
  assert.equal((await row(issue.id)).recipient, 'Bob')
  await tick()
  await query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, department, performed_by) VALUES ($1, 'return', 1, 1, 'site', 'Bob', 'Gen', 'tester')`, [item.id])
  assert.match(await refused(() => handOver(issue.id, { recipient: 'Cy' })), /^409 /) // would leave Bob's return without its issue
})

// ---- "the other lines of this save" ----
test('two back-dated saves given the same date are two saves, not one', opts, async () => {
  const mk = async (name) => (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, 20, 0, 'consumable', $4) RETURNING id`,
    [`LEB-${Date.now()}-${++n}`, name, category, siteId])).rows[0].id
  const [a, b, c] = [await mk(`Batch A ${Date.now()}`), await mk(`Batch B ${Date.now()}`), await mk(`Batch C ${Date.now()}`)]
  const save = (items) => withTransaction(async (cl) => {
    await cl.query(`SELECT set_config('app.effective_at', '2026-12-10T10:00:00Z', true)`)
    for (const it of items) {
      await cl.query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, performed_by) VALUES ($1, 'issue', 1, 1, 'site', 'Sam', 'tester')`, [it])
    }
  })
  await save([a, b]) // one save with two lines
  await tick()
  await save([c]) // another, entered later, given the same date
  const first = (await query(`SELECT id FROM transactions WHERE item_id = $1`, [a])).rows[0].id
  const lines = await L.sameSaveLines({ query }, first, siteId)
  assert.deepEqual(lines.map((l) => l.item_id).sort(), [a, b].sort())
  assert.equal(lines.filter((l) => l.is_this).length, 1)
})
