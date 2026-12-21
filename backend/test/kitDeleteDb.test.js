/**
 * An administrator deleting a KIT ledger entry, checked against a REAL PostgreSQL (see recoveredPartsDb.test.js for how to run it).
 * Skipped unless TEST_DATABASE_URL is set to a database whose name contains "test". Only writes rows of its own (a new site and
 * a new category, removed afterwards).
 *
 * What must hold: the kit's complete sets and loose pieces end up exactly where they were before the entry was made, the whole
 * entry (set line + its piece lines + any automatic closing line) goes, and anything that would leave the history or the stock
 * in a state that makes no sense is refused with nothing changed.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, withTransaction, K, U
let siteId
const category = `Kit delete test ${Date.now()}`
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

test('a whole-kit issue goes with its piece lines, from any of its rows, and the sets come back', opts, async () => {
  const kit = await makeKit(3)
  const before_ = await state(kit)
  const { parent, children } = await issueWhole(kit, 2)
  assert.deepEqual(await state(kit), { ...before_, sets: 1, txns: 3 })
  const res = await remove(children[0].id) // a PIECE row was clicked
  assert.equal(res.deletedIds.length, 3)
  assert.deepEqual(await state(kit), before_)
  assert.equal(parent.id && res.deletedIds.includes(parent.id), true)
})

test('pieces issued one by one: the set that was opened is put back together', opts, async () => {
  const kit = await makeKit(2, [0, 0])
  const before_ = await state(kit)
  const { transactions } = await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }])
  assert.deepEqual(await state(kit), { sets: 1, sp: 1, wr: 1, txns: 1 }) // a set was opened
  const res = await remove(transactions[0].id)
  assert.equal(res.deletedIds.length, 1)
  assert.deepEqual(await state(kit), before_)
})

test('pieces issued from the loose pool leave sets alone when deleted', opts, async () => {
  const kit = await makeKit(1, [3, 0])
  const before_ = await state(kit)
  const { transactions } = await issuePieces(kit, [{ componentId: kit.sp, quantity: 2 }])
  assert.deepEqual(await state(kit), { sets: 1, sp: 1, wr: 0, txns: 1 })
  await remove(transactions[0].id)
  assert.deepEqual(await state(kit), before_)
})

test('a received piece: deleting it takes it off the shelf again (and opens the set it completed)', opts, async () => {
  const kit = await makeKit(1, [1, 0]) // 1 set + 1 loose spanner
  const before_ = await state(kit)
  const { transactions, autoRepacked } = await receive(kit, [{ componentId: kit.sp, quantity: 1 }, { componentId: kit.wr, quantity: 1 }])
  assert.equal(autoRepacked, 1) // 2 spanners + 1 wrench loose -> a complete set
  assert.deepEqual(await state(kit), { sets: 2, sp: 0, wr: 0, txns: 2 })
  await remove(transactions[0].id)
  assert.deepEqual(await state(kit), { sets: 1, sp: 1, wr: 1, txns: 1 }) // the set is opened again; the wrench line is still there
  await remove(transactions[1].id)
  assert.deepEqual(await state(kit), before_)
})

test('returning complete sets: deleting the return reopens what was out, set and pieces together', opts, async () => {
  const kit = await makeKit(3)
  await issueWhole(kit, 2)
  await tick()
  const afterIssue = await state(kit)
  const { parent } = await returnKit(kit, { sets: 1 })
  assert.equal((await state(kit)).sets, afterIssue.sets + 1)
  const res = await remove(parent.id)
  assert.equal(res.deletedIds.length, 3) // set line + 2 piece lines
  assert.deepEqual(await state(kit), afterIssue)
  // and what the person has out is what it was: they can return the same again
  await returnKit(kit, { sets: 2 })
  assert.equal((await state(kit)).sets, 3)
})

test('pieces returned one by one close the set automatically: that closing line goes with the return that made it, newest first', opts, async () => {
  const kit = await makeKit(1)
  const start = await state(kit)
  await issueWhole(kit, 1)
  await tick()
  const first = await returnKit(kit, { lines: [{ componentId: kit.sp, quantity: 2 }] })
  await tick()
  const last = await returnKit(kit, { lines: [{ componentId: kit.wr, quantity: 1 }] })
  const autoClosed = (await query(`SELECT id FROM transactions WHERE item_id = $1 AND notes LIKE 'Auto-closed%'`, [kit.id])).rows
  assert.equal(autoClosed.length, 1)
  assert.deepEqual(await state(kit), { ...start, txns: 6 }) // issue (3 lines) + 2 piece returns + the closing line

  // the older return cannot go while the closing line (made after it) still stands
  assert.match(await refused(() => remove(first.children[0].id)), /^409 .*newest first/)
  assert.deepEqual(await state(kit), { ...start, txns: 6 })
  // a closing line alone cannot be deleted either
  assert.match(await refused(() => remove(autoClosed[0].id)), /^409 .*closes a set automatically/)

  const res = await remove(last.children[0].id)
  assert.equal(res.deletedIds.length, 2) // the wrench return + the closing line
  assert.equal((await query(`SELECT COUNT(*) AS n FROM transactions WHERE item_id = $1 AND notes LIKE 'Auto-closed%'`, [kit.id])).rows[0].n, '0')
  assert.deepEqual(await state(kit), { sets: 0, sp: 2, wr: 0, txns: 4 })
  await remove(first.children[0].id)
  assert.deepEqual(await state(kit), { sets: 0, sp: 0, wr: 0, txns: 3 })
})

test('an issue that has been returned cannot be deleted until the returns are; nothing changes when it is refused', opts, async () => {
  const kit = await makeKit(3)
  const { parent } = await issueWhole(kit, 1)
  await tick()
  await returnKit(kit, { sets: 1 })
  const snapshot = await state(kit)
  assert.match(await refused(() => remove(parent.id)), /^409 .*already returned/)
  assert.deepEqual(await state(kit), snapshot)

  const kit2 = await makeKit(1, [0, 0])
  const p = await issuePieces(kit2, [{ componentId: kit2.sp, quantity: 1 }])
  await tick()
  await returnKit(kit2, { lines: [{ componentId: kit2.sp, quantity: 1 }] })
  assert.match(await refused(() => remove(p.transactions[0].id)), /^409 .*already returned/)
})

test('stock that has since been issued cannot be taken off the shelf again', opts, async () => {
  const kit = await makeKit(0, [0, 0])
  const r = await receive(kit, [{ componentId: kit.sp, quantity: 4 }])
  await tick()
  await issuePieces(kit, [{ componentId: kit.sp, quantity: 3 }])
  const snapshot = await state(kit)
  assert.match(await refused(() => remove(r.transactions[0].id)), /^409 .*negative/)
  assert.deepEqual(await state(kit), snapshot)
})

test('"Undo" and non-administrators still cannot touch kit lines', opts, async () => {
  const kit = await makeKit(2)
  const { parent } = await issueWhole(kit, 1)
  const snapshot = await state(kit)
  assert.match(await refused(() => remove(parent.id, admin, 'undo')), /^400 Kit transactions cannot be deleted/)
  assert.match(await refused(() => remove(parent.id, { role: 'staff', name: 'tester' }, 'delete')), /^400 Kit transactions cannot be deleted/)
  assert.deepEqual(await state(kit), snapshot)
})

test('a plain item is deleted exactly as before', opts, async () => {
  const item = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, 10, 0, 'consumable', $4) RETURNING id`,
    [`KDP-${Date.now()}`, `Plain ${Date.now()}`, category, siteId])).rows[0]
  const t = (await query(
    `INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, performed_by) VALUES ($1, 'receive', 4, 4, 'vendor', 'tester') RETURNING id`, [item.id])).rows[0]
  const res = await remove(t.id)
  assert.deepEqual(res.deletedIds, [t.id])
  assert.equal(Number((await query('SELECT quantity FROM items WHERE id = $1', [item.id])).rows[0].quantity), 6)
})

// an event issue and a site issue of the same kit to the same person: the return is split over both (one set line each)
test('a return that is split over several sources goes as one entry, whichever set line is clicked', opts, async () => {
  const kit = await makeKit(5)
  const ev = (await query(`INSERT INTO events (name, site_id, start_date, end_date) VALUES ($1, $2, '2026-12-01', '2026-12-02') RETURNING id`, [`Del event ${Date.now()}`, siteId])).rows[0]
  await run((c) => K.issueWholeKit(c, { itemId: kit.id, sets: 1, recipient: 'Sam', department: 'Gen', performedBy: 'tester', source: 'event', eventId: ev.id }))
  await tick()
  await issueWhole(kit, 1)
  await tick()
  const afterIssues = await state(kit)
  await returnKit(kit, { sets: 2 })
  const setRows = (await query(`SELECT id FROM transactions WHERE item_id = $1 AND type = 'return' AND component_id IS NULL ORDER BY id`, [kit.id])).rows
  assert.equal(setRows.length, 2) // one per source
  const res = await remove(setRows[1].id)
  assert.equal(res.deletedIds.length, 6) // 2 set lines + 2 x 2 piece lines
  assert.deepEqual(await state(kit), afterIssues)
  assert.equal((await query(`SELECT COUNT(*) AS n FROM transactions WHERE item_id = $1 AND type = 'return'`, [kit.id])).rows[0].n, '0')
  await query('DELETE FROM transactions WHERE item_id = $1', [kit.id])
  await query('DELETE FROM events WHERE id = $1', [ev.id])
})

test('two separate back-dated saves with the same date are never mistaken for one entry', opts, async () => {
  const kit = await makeKit(1)
  await issueWhole(kit, 1)
  await tick()
  const back = (fn) => withTransaction(async (c) => {
    await c.query(`SELECT set_config('app.effective_at', '2026-12-10T10:00:00Z', true)`)
    return fn(c)
  })
  // save A: spanners back (no set closed yet). save B (same back-dated moment): the wrench back -> the set is closed automatically
  const a = await back((c) => K.returnKit(c, { itemId: kit.id, recipient: 'Sam', department: 'Gen', performedBy: 'tester', lines: [{ componentId: kit.sp, quantity: 2 }] }))
  await tick()
  await back((c) => K.returnKit(c, { itemId: kit.id, recipient: 'Sam', department: 'Gen', performedBy: 'tester', lines: [{ componentId: kit.wr, quantity: 1 }] }))
  const same = (await query(`SELECT COUNT(DISTINCT created_at) AS d, COUNT(DISTINCT recorded_at) AS r FROM transactions WHERE item_id = $1 AND type = 'return'`, [kit.id])).rows[0]
  assert.equal(same.d, '1') // really the same created_at ...
  assert.equal(same.r, '2') // ... but two different real moments of entry
  // deleting save A is refused (the closing line belongs to the LATER save B and must not be swept away with it)
  assert.match(await refused(() => remove(a.children[0].id)), /^409 .*newest first/)
  assert.equal((await query(`SELECT COUNT(*) AS n FROM transactions WHERE item_id = $1 AND notes LIKE 'Auto-closed%'`, [kit.id])).rows[0].n, '1')
})

// ---- changing the date & time of a kit entry moves the WHOLE entry ----
const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString()
const backdated = (iso, fn) => withTransaction(async (c) => {
  await c.query(`SELECT set_config('app.effective_at', $1, true)`, [iso])
  return fn(c)
})
const retime = async (id, iso) => {
  const t = (await query('SELECT * FROM transactions WHERE id = $1', [id])).rows[0]
  return withTransaction((c) => import('../src/services/effectiveTime.js').then((E) => E.retimeLine(c, t, { occurredAt: iso }, admin)))
}
const moments = async (kit, where = '') => (await query(`SELECT id, created_at, recorded_at, component_id, notes FROM transactions WHERE item_id = $1 ${where} ORDER BY id`, [kit.id])).rows

test('re-dating a split return moves every set line, every piece line, and nothing else', opts, async () => {
  const kit = await makeKit(5)
  const ev = (await query(`INSERT INTO events (name, site_id, start_date, end_date) VALUES ($1, $2, '2026-12-01', '2026-12-02') RETURNING id`, [`Retime event ${Date.now()}`, siteId])).rows[0]
  await backdated(daysAgo(6), (c) => K.issueWholeKit(c, { itemId: kit.id, sets: 1, recipient: 'Sam', department: 'Gen', performedBy: 'tester', source: 'event', eventId: ev.id }))
  await backdated(daysAgo(6), (c) => K.issueWholeKit(c, { itemId: kit.id, sets: 1, recipient: 'Sam', department: 'Gen', performedBy: 'tester' }))
  await tick()
  await returnKit(kit, { sets: 2 })
  const returns = await moments(kit, `AND type = 'return'`)
  assert.equal(returns.length, 6)
  const issuesBefore = (await moments(kit, `AND type = 'issue'`)).map((r) => +r.created_at)

  const piece = returns.find((r) => r.component_id)
  const target = daysAgo(2)
  const moved = await retime(piece.id, target)
  assert.equal(moved.ids.length, 6)
  const after = await moments(kit, `AND type = 'return'`)
  assert.equal(new Set(after.map((r) => +r.created_at)).size, 1) // one moment for the whole entry
  assert.ok(Math.abs(+after[0].created_at - Date.parse(target)) < 1000)
  assert.ok(after.every((r) => r.recorded_at)) // and every line keeps when it was really entered
  assert.deepEqual((await moments(kit, `AND type = 'issue'`)).map((r) => +r.created_at), issuesBefore) // issues untouched
  await query('DELETE FROM transactions WHERE item_id = $1', [kit.id])
  await query('DELETE FROM events WHERE id = $1', [ev.id])
})

test('re-dating the return that closed a set takes the closing line with it', opts, async () => {
  const kit = await makeKit(1)
  await backdated(daysAgo(6), (c) => K.issueWholeKit(c, { itemId: kit.id, sets: 1, recipient: 'Sam', department: 'Gen', performedBy: 'tester' }))
  await tick()
  await returnKit(kit, { lines: [{ componentId: kit.sp, quantity: 2 }] })
  await tick()
  const last = await returnKit(kit, { lines: [{ componentId: kit.wr, quantity: 1 }] })
  const target = daysAgo(2)
  const moved = await retime(last.children[0].id, target)
  assert.equal(moved.ids.length, 2) // the wrench return + the closing line
  const closer = (await moments(kit, `AND notes LIKE 'Auto-closed%'`))[0]
  assert.ok(Math.abs(+closer.created_at - Date.parse(target)) < 1000)
  // the earlier spanner return was not part of it
  const spanner = (await moments(kit, `AND type = 'return' AND component_id = '${kit.sp}'`))[0]
  assert.equal(spanner.recorded_at, null)
})

test('an entry whose lines were left on different dates by the old tool is still found whole, and re-dating mends it', opts, async () => {
  const kit = await makeKit(5)
  await backdated(daysAgo(6), (c) => K.issueWholeKit(c, { itemId: kit.id, sets: 1, recipient: 'Sam', department: 'Gen', performedBy: 'tester' }))
  await tick()
  await returnKit(kit, { sets: 1 })
  const before_ = await state(kit)
  const ret = await moments(kit, `AND type = 'return'`)
  const set = ret.find((r) => !r.component_id)
  const moved = daysAgo(3)
  // a further set-less closing line of the same save ...
  await query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, recipient, department, performed_by, notes, created_at)
               SELECT item_id, 'return', 1, 1, recipient, department, performed_by, 'Auto-closed: test', created_at FROM transactions WHERE id = $1`, [set.id])
  // ... and what the old tool did: only the set line and its pieces moved (recorded_at keeps the real moment)
  await query(`UPDATE transactions SET recorded_at = created_at, created_at = $2 WHERE id = $1 OR parent_txn_id = $1`, [set.id, moved])
  const leftBehind = (await query(`SELECT created_at FROM transactions WHERE item_id = $1 AND notes = 'Auto-closed: test'`, [kit.id])).rows[0]
  assert.notEqual(+leftBehind.created_at, Date.parse(moved))
  await retime(set.id, daysAgo(1)) // mends it
  assert.equal(new Set((await moments(kit, `AND type = 'return'`)).map((r) => +r.created_at)).size, 1)
  const res = await remove(set.id)
  assert.equal(res.deletedIds.length, 4) // set + 2 pieces + closing line
  assert.deepEqual(await state(kit), { ...before_, sets: before_.sets - 1, txns: 3 })
})

// ---- the "set opened" / "repacked" notes belong to the entry that caused them ----
// one row per operation: [kind, sets, pieces moved per piece (comma separated, kit order)]
const notes = async (kit) => (await query(
  `SELECT kind, MIN(sets)::int AS sets, string_agg(e.quantity::text, ',' ORDER BY c.position) AS pieces
   FROM kit_piece_events e JOIN kit_components c ON c.id = e.component_id
   WHERE e.kit_id = $1 GROUP BY e.batch_id, kind ORDER BY MIN(e.created_at), e.batch_id`, [kit.id])).rows.map((r) => [r.kind, r.sets, r.pieces])

test('deleting an issue that opened a set takes the "set opened" note with it', opts, async () => {
  const kit = await makeKit(2)
  const { transactions } = await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }])
  assert.deepEqual(await notes(kit), [['opened', 1, '2,1']])
  await remove(transactions[0].id)
  assert.deepEqual(await notes(kit), [])
})

test('deleting a received piece that completed a set takes the "repacked" note with it', opts, async () => {
  const kit = await makeKit(1, [1, 0])
  const { transactions, autoRepacked } = await receive(kit, [{ componentId: kit.sp, quantity: 1 }, { componentId: kit.wr, quantity: 1 }])
  assert.equal(autoRepacked, 1)
  assert.deepEqual(await notes(kit), [['repacked', 1, '2,1']])
  await remove(transactions[0].id)
  assert.deepEqual(await notes(kit), []) // the set was opened again, so nothing was formed any more
  await remove(transactions[1].id)
  assert.deepEqual(await notes(kit), [])
})

test('returned pieces that closed a set: deleting the return takes the "repacked" note, a whole-set return leaves the others alone', opts, async () => {
  const kit = await makeKit(2)
  await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }], 'Ann') // opens a set: its note must stay
  await tick()
  const r = await returnKit(kit, { lines: [{ componentId: kit.sp, quantity: 1 }] }, 'Ann')
  assert.deepEqual((await notes(kit)).map((n) => n[0]), ['opened', 'repacked'])
  await tick()
  await remove(r.children[0].id)
  assert.deepEqual((await notes(kit)).map((n) => n[0]), ['opened'])

  const kit2 = await makeKit(3)
  await issueWhole(kit2, 2)
  await tick()
  const back = await returnKit(kit2, { sets: 2 })
  await remove(back.parent.id)
  assert.deepEqual(await notes(kit2), []) // nothing was ever opened or formed
})

test('a set that stays open for another entry keeps its note; it goes when the last entry that needs it goes', opts, async () => {
  const kit = await makeKit(2)
  // one save, two lines: a spanner and the wrench of the same opened set
  const { transactions } = await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }, { componentId: kit.wr, quantity: 1 }])
  assert.deepEqual(await notes(kit), [['opened', 1, '2,1']])
  const spanner = transactions.find((t) => t.component_id === kit.sp)
  const wrench = transactions.find((t) => t.component_id === kit.wr)
  await remove(spanner.id)
  assert.deepEqual(await state(kit), { sets: 1, sp: 2, wr: 0, txns: 1 }) // still open: the wrench is still out
  assert.deepEqual(await notes(kit), [['opened', 1, '2,1']])
  await remove(wrench.id)
  assert.deepEqual(await state(kit), { sets: 2, sp: 0, wr: 0, txns: 0 })
  assert.deepEqual(await notes(kit), [])
})

test('an entry that only partly closes what a note describes shrinks the note', opts, async () => {
  const kit = await makeKit(3)
  // 3 spanners + 1 wrench: two sets are opened to find the spanners
  const { transactions } = await issuePieces(kit, [{ componentId: kit.sp, quantity: 3 }, { componentId: kit.wr, quantity: 1 }])
  assert.deepEqual(await notes(kit), [['opened', 2, '4,2']])
  await remove(transactions.find((t) => t.component_id === kit.sp).id) // 3 spanners back: one of the two sets is whole again
  assert.deepEqual(await state(kit), { sets: 2, sp: 2, wr: 0, txns: 1 })
  assert.deepEqual(await notes(kit), [['opened', 1, '2,1']])
})

test('notes of other entries are never removed, and one made before notes remembered their lines is still matched', opts, async () => {
  const kit = await makeKit(4)
  await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }], 'Ann') // opens one set
  await tick()
  const later = await issuePieces(kit, [{ componentId: kit.wr, quantity: 1 }], 'Bob') // takes from the loose pool: no note
  assert.deepEqual(await notes(kit), [['opened', 1, '2,1']])
  await remove(later.transactions[0].id)
  assert.deepEqual(await notes(kit), [['opened', 1, '2,1']]) // the first entry's note is not this entry's to remove

  // a note from before the link was recorded (txn_ids is NULL): matched on kit, person and the moment of the save
  const kit2 = await makeKit(2)
  const { transactions } = await issuePieces(kit2, [{ componentId: kit2.sp, quantity: 1 }])
  await query('UPDATE kit_piece_events SET txn_ids = NULL WHERE kit_id = $1', [kit2.id])
  await remove(transactions[0].id)
  assert.deepEqual(await notes(kit2), [])
})

test('deleting newest-first always returns the shelf AND the piece history to exactly where they were', opts, async () => {
  let seed = 12345
  const rnd = (n) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return Math.floor((seed / 4294967296) * n) }
  const snapshot = async (kit) => ({ ...(await state(kit)), notes: await notes(kit) })
  for (let round = 0; round < 12; round++) {
    const kit = await makeKit(2 + rnd(3), [rnd(2), 0])
    const stack = []
    for (let step = 0; step < 6; step++) {
      const before_ = await snapshot(kit)
      const who = `P${rnd(2)}`
      const piece = rnd(2) ? kit.sp : kit.wr
      const lines = [{ componentId: piece, quantity: 1 + rnd(2) }]
      try {
        const op = rnd(4)
        const res = op === 0 ? await issueWhole(kit, 1 + rnd(2), who)
          : op === 1 ? await issuePieces(kit, lines, who)
          : op === 2 ? await returnKit(kit, rnd(2) ? { sets: 1 } : { lines: [{ componentId: piece, quantity: 1 }] }, who)
          : await receive(kit, lines)
        stack.push({ id: res.parent?.id || res.children?.[0]?.id || res.transactions?.[0]?.id, before_ })
      } catch (e) {
        if (!e.status) throw e // a refused request (nothing to return, not enough in store ...) is fine; anything else is not
      }
      await tick()
    }
    while (stack.length) {
      const { id, before_ } = stack.pop()
      await remove(id)
      assert.deepEqual(await snapshot(kit), before_)
    }
  }
})

test('re-dating an entry moves its "set opened" note to the same moment; other notes stay', opts, async () => {
  const kit = await makeKit(4)
  const first = await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }], 'Ann') // opens a set
  await tick()
  await issuePieces(kit, [{ componentId: kit.sp, quantity: 2 }], 'Bob') // opens another
  const at = (await query(`SELECT created_at::text AS t FROM kit_piece_events WHERE kit_id = $1 ORDER BY created_at LIMIT 1`, [kit.id])).rows[0].t
  const target = daysAgo(2)
  await retime(first.transactions[0].id, target)
  const rows = (await query(`SELECT created_at, txn_ids IS NULL AS legacy FROM kit_piece_events WHERE kit_id = $1 AND component_id = $2 ORDER BY created_at`, [kit.id, kit.sp])).rows
  assert.equal(rows.length, 2)
  const moved = rows.find((r) => Math.abs(+r.created_at - Date.parse(target)) < 1000)
  assert.ok(moved, 'the note follows the re-dated entry')
  const line = (await query('SELECT created_at FROM transactions WHERE id = $1', [first.transactions[0].id])).rows[0]
  assert.equal(+moved.created_at, +line.created_at)
  assert.ok(rows.some((r) => r !== moved && Math.abs(+r.created_at - Date.parse(target)) > 1000), 'the other entry\'s note did not move')
  assert.ok(at)

  // and a note from before lines were remembered is moved the same way
  const kit2 = await makeKit(2)
  const p = await issuePieces(kit2, [{ componentId: kit2.sp, quantity: 1 }])
  await query('UPDATE kit_piece_events SET txn_ids = NULL WHERE kit_id = $1', [kit2.id])
  await retime(p.transactions[0].id, target)
  const old = (await query('SELECT created_at FROM kit_piece_events WHERE kit_id = $1 LIMIT 1', [kit2.id])).rows[0]
  assert.ok(Math.abs(+old.created_at - Date.parse(target)) < 1000)
})

test('putting back the original time moves the note back too', opts, async () => {
  const kit = await makeKit(2)
  const p = await issuePieces(kit, [{ componentId: kit.sp, quantity: 1 }])
  const original = (await query('SELECT created_at FROM kit_piece_events WHERE kit_id = $1 LIMIT 1', [kit.id])).rows[0].created_at
  await retime(p.transactions[0].id, daysAgo(3))
  const t = (await query('SELECT * FROM transactions WHERE id = $1', [p.transactions[0].id])).rows[0]
  await withTransaction((c) => import('../src/services/effectiveTime.js').then((E) => E.retimeLine(c, t, { restoreOriginalTime: true }, admin)))
  const back = (await query('SELECT created_at FROM kit_piece_events WHERE kit_id = $1 LIMIT 1', [kit.id])).rows[0].created_at
  assert.equal(+back, +original)
})
