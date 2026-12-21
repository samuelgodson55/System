/**
 * Recovered-parts rules checked against a REAL PostgreSQL (the register is mostly SQL, so fakes prove little).
 * Skipped unless TEST_DATABASE_URL is set, so `npm test` still needs no database. It only ever writes rows of its own
 * (a new site and a new category, removed afterwards) and refuses to run against a database whose name does not contain "test".
 *
 *   createdb inventory_test && DATABASE_URL=postgresql://localhost/inventory_test node src/db/migrate.js
 *   TEST_DATABASE_URL=postgresql://localhost/inventory_test npm test
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
if (URL_ && !enabled) console.warn(`recoveredPartsDb: refusing to run, "${dbName}" does not look like a test database`)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, withTransaction, R, applyStockDelta
let siteId
const category = `RP test ${Date.now()}`
let n = 0

before(async () => {
  if (!enabled) return
  process.env.DATABASE_URL = URL_
  ;({ pool, query, withTransaction } = await import('../src/db/pool.js'))
  R = await import('../src/services/replacedParts.js')
  ;({ applyStockDelta } = await import('../src/services/itemUnits.js'))
  siteId = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`RP test site ${Date.now()}`])).rows[0].id
  await query(`INSERT INTO categories (name, track_returns) VALUES ($1, TRUE)`, [category])
})

after(async () => {
  if (!enabled) return
  await query(`DELETE FROM transactions WHERE item_id IN (SELECT id FROM items WHERE site_id = $1)`, [siteId])
  await query(`DELETE FROM items WHERE site_id = $1`, [siteId])
  await query(`DELETE FROM categories WHERE name = $1`, [category])
  await query(`DELETE FROM sites WHERE id = $1`, [siteId])
  await pool.end()
})

const item = async () => (await query(
  `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, 0, 0, 'consumable', $4) RETURNING *`,
  [`RPT-${Date.now()}-${++n}`, `Part ${n}`, category, siteId])).rows[0]

const receive = (it, qty, department, at, source = 'department') => withTransaction(async (c) => {
  await applyStockDelta(c, it.id, qty)
  return (await c.query(
    `INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, department, performed_by, created_at)
     VALUES ($1, 'receive', $2, $2, $3, $4, 'tester', COALESCE($5::timestamptz, NOW())) RETURNING id`,
    [it.id, qty, source, department, at || null])).rows[0].id
})
const stock = async (it) => Number((await query('SELECT quantity FROM items WHERE id = $1', [it.id])).rows[0].quantity)
// stock must always equal receipts + returns − issues
const ledger = async (it) => Number((await query(
  `SELECT COALESCE(SUM(CASE WHEN type = 'issue' THEN -quantity ELSE quantity END), 0) AS q FROM transactions WHERE item_id = $1`, [it.id])).rows[0].q)
const row = async (it) => (await R.pendingRegister({ query }, { siteId })).items.find((i) => i.itemId === it.id)
const outcome = (kind, lines, extra = {}) => withTransaction((c) => R.recordOutcome(c, { siteId, kind, lines, performedBy: 'tester', authorisedBy: 'boss', recipient: 'Sam', department: 'Gen', ...extra }))
const assess = (lines) => withTransaction((c) => R.assessParts(c, { siteId, lines }))
const lineMessage = async (fn) => {
  try { await fn() } catch (e) { return [e.message, ...(e.extra?.lineErrors || []).map((x) => x.message)].join(' | ') }
  assert.fail('expected the request to be refused')
}

test('assessing, reissuing and disposing keep stock equal to the ledger', opts, async () => {
  const it = await item()
  const r1 = await receive(it, 5, 'Gen', '2026-12-01T10:00:00Z')
  await receive(it, 3, 'IT', '2026-12-05T10:00:00Z')
  assert.match(await lineMessage(() => outcome('reissued', [{ itemId: it.id, quantity: 1 }])), /reusable/i)
  await assess([{ itemId: it.id, receiptId: r1, split: { reuse: 2, dispose: 3 } }])
  await outcome('reissued', [{ itemId: it.id, quantity: 2 }])
  await outcome('disposed', [{ itemId: it.id, quantity: 4 }], { recipient: undefined })
  assert.equal(await stock(it), 2)
  assert.equal(await ledger(it), 2)
})

test('two simultaneous disposals cannot take more than is in store', opts, async () => {
  const it = await item()
  await receive(it, 5, 'Gen')
  const go = () => outcome('disposed', [{ itemId: it.id, quantity: 4 }], { recipient: undefined }).then(() => 'ok', () => 'refused')
  assert.deepEqual((await Promise.all([go(), go()])).sort(), ['ok', 'refused'])
  assert.equal(await stock(it), 1)
  assert.equal(await ledger(it), 1)
})

test('a failed line rolls the whole request back', opts, async () => {
  const a = await item(); const b = await item()
  await receive(a, 5, 'Gen'); await receive(b, 1, 'Gen')
  await outcome('disposed', [{ itemId: a.id, quantity: 2 }, { itemId: b.id, quantity: 9 }], { recipient: undefined }).then(() => assert.fail('should refuse'), () => {})
  assert.equal(await stock(a), 5)
  assert.equal(await ledger(a), 5)
})

test('repair: partial return, then the rest as beyond repair, stock stays equal to the ledger', opts, async () => {
  const it = await item()
  await receive(it, 4, 'Gen')
  await assess([{ itemId: it.id, condition: 'repair' }])
  await outcome('repair', [{ itemId: it.id, quantity: 4 }], { recipient: undefined })
  const open = (await R.openRepairs({ query }, siteId)).entries.find((e) => e.itemId === it.id)
  await withTransaction((c) => R.finishRepair(c, { siteId, id: open.id, repaired: 2, scrapped: 1, performedBy: 'tester' }))
  await assert.rejects(() => withTransaction((c) => R.finishRepair(c, { siteId, id: open.id, repaired: 2, scrapped: 0, performedBy: 'tester' })), /Only 1/)
  await withTransaction((c) => R.finishRepair(c, { siteId, id: open.id, repaired: 0, scrapped: 1, performedBy: 'tester' }))
  assert.equal((await R.openRepairs({ query }, siteId)).entries.filter((e) => e.itemId === it.id).length, 0)
  assert.equal(await stock(it), 2)
  assert.equal(await ledger(it), 2)
  assert.equal((await row(it)).conditions.reuse, 2)
})

test('completing records never changes stock and cannot attach more than is unrecorded', opts, async () => {
  const it = await item()
  await withTransaction((c) => applyStockDelta(c, it.id, 6))
  assert.equal((await row(it)).unrecorded, 6)
  await withTransaction((c) => R.completeRecords(c, { siteId, entries: [{ itemId: it.id, quantity: 4, department: 'Gen' }], performedBy: 't' }))
  assert.equal(await stock(it), 6)
  assert.equal((await row(it)).unrecorded, 2)
  assert.match(await lineMessage(() => withTransaction((c) => R.completeRecords(c, { siteId, entries: [{ itemId: it.id, quantity: 3, department: 'Gen' }], performedBy: 't' }))), /Only 2/)
})

test('a receipt added back from Faults & Missing cannot be relabelled as recovered parts', opts, async () => {
  const it = await item()
  const id = await receive(it, 2, null, null, R.RESTOCKED_SOURCE)
  await assert.rejects(() => withTransaction((c) => R.updateReceiptDetails(c, { siteId, id, department: 'Gen' })), /Faults & Missing/)
  assert.equal((await query('SELECT source FROM transactions WHERE id = $1', [id])).rows[0].source, R.RESTOCKED_SOURCE)
})

test('a receipt cannot be dated after the parts that already left it', opts, async () => {
  const it = await item()
  const id = await receive(it, 2, 'Gen', '2026-12-10T10:00:00Z')
  await assess([{ itemId: it.id, condition: 'dispose' }])
  await outcome('disposed', [{ itemId: it.id, quantity: 1 }], { recipient: undefined })
  await query(`UPDATE transactions SET created_at = '2026-12-12T09:00:00Z' WHERE item_id = $1 AND type = 'issue'`, [it.id])
  await assert.rejects(() => withTransaction((c) => R.updateReceiptDetails(c, { siteId, id, department: 'Gen', receivedAt: '2026-12-15' })), /cannot be later/)
  await withTransaction((c) => R.updateReceiptDetails(c, { siteId, id, department: 'Gen', receivedAt: '2026-12-11' })) // earlier than the disposal: fine
})

test('the same receipt listed twice in one assessment request ends in a consistent state', opts, async () => {
  const it = await item()
  const id = await receive(it, 4, 'Gen', '2026-12-02T10:00:00Z')
  await assess([{ itemId: it.id, condition: 'reuse', receiptIds: [id] }, { itemId: it.id, condition: 'dispose', receiptIds: [id], fromCondition: 'reuse' }])
  const c = (await row(it)).conditions
  assert.equal(c.dispose, 4)
  assert.equal(c.reuse ?? 0, 0)
})

test('history reads every outcome the feature can write', opts, async () => {
  const it = await item()
  await receive(it, 2, 'Gen')
  await outcome('disposed', [{ itemId: it.id, quantity: 1 }], { recipient: undefined })
  const h = await R.clearedHistory({ query }, { siteId, search: it.sku })
  assert.equal(h.total, 1)
  assert.equal(h.entries[0].kind, 'disposed')
})

test('the menu badge, the register headline and the "needs a decision" filter always agree', opts, async () => {
  const daysAgo = (d) => new Date(Date.now() - d * 86_400_000 - 60_000).toISOString()
  const old = await item(); await receive(old, 2, 'Gen', daysAgo(40))
  const edge = await item(); await receive(edge, 2, 'Gen', daysAgo(30))
  const recent = await item(); await receive(recent, 2, 'Gen', daysAgo(29))
  const kept = await item(); await receive(kept, 2, 'Gen', daysAgo(40))
  await assess([{ itemId: kept.id, condition: 'reuse' }]) // kept on purpose: never counts, however old
  const mixed = await item(); await receive(mixed, 4, 'Gen', daysAgo(60))
  await assess([{ itemId: mixed.id, split: { reuse: 2 }, receiptId: (await query(`SELECT id FROM transactions WHERE item_id = $1`, [mixed.id])).rows[0].id }])

  const badge = await R.pendingSummary({ query }, siteId)
  const register = await R.pendingRegister({ query }, { siteId, limit: 200 })
  const needing = await R.pendingRegister({ query }, { siteId, attention: true, limit: 200 })
  const ids = new Set(needing.items.map((i) => i.itemId))
  assert.deepEqual([old, edge, mixed].map((i) => ids.has(i.id)), [true, true, true])
  assert.deepEqual([recent, kept].map((i) => ids.has(i.id)), [false, false])
  assert.equal(badge.overdueItems, needing.total)
  assert.equal(register.summary.overdueItems, badge.overdueItems)
})

test('a part that comes back from service starts waiting again that day, not from its original receipt', opts, async () => {
  const returns = await import('../src/services/returns.js')
  const it = await item()
  await receive(it, 2, 'Gen', new Date(Date.now() - 40 * 86_400_000).toISOString())
  await assess([{ itemId: it.id, condition: 'reuse' }])
  await outcome('reissued', [{ itemId: it.id, quantity: 2 }])
  await withTransaction(async (c) => {
    const slices = await returns.resolveReturnAttribution(c, it.id, 'Sam', 'Gen', 2)
    await applyStockDelta(c, it.id, 2)
    for (const s of slices) await c.query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, department, performed_by) VALUES ($1, 'return', $2, $2, $3, 'Sam', 'Gen', 'tester')`, [it.id, s.quantity, s.source])
  })
  const needing = await R.pendingRegister({ query }, { siteId, attention: true, limit: 200 })
  assert.ok(!needing.items.some((i) => i.itemId === it.id), 'returned today: not overdue')
  assert.equal((await row(it)).oldestDays, 40) // "in store for" still tells the truth about the receipt
  await query(`UPDATE transactions SET created_at = NOW() - interval '35 days' WHERE item_id = $1 AND type = 'return'`, [it.id])
  const later = await R.pendingRegister({ query }, { siteId, attention: true, limit: 200 })
  assert.ok(later.items.some((i) => i.itemId === it.id), 'back 35 days ago and still undecided: overdue')
})

test('kit receipts page cleanly: no row is skipped or repeated, and the count is the real total', opts, async () => {
  const kit = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, 'Paging kit', $2, 0, 0, 'kit', $3) RETURNING id`,
    [`RPK-${Date.now()}`, category, siteId])).rows[0]
  for (let i = 0; i < 45; i++) {
    await query(
      `INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, department, performed_by, created_at)
       VALUES ($1, 'receive', 1, 1, 'department', 'Gen', 'tester', NOW() - ($2 || ' minutes')::interval)`, [kit.id, String(i)])
  }
  const seen = []
  for (let p = 1; p <= 3; p++) {
    const r = await R.kitReceipts({ query }, { siteId, search: 'Paging kit', page: p, limit: 20 })
    assert.equal(r.total, 45)
    assert.equal(r.entries.length, p < 3 ? 20 : 5)
    seen.push(...r.entries.map((e) => e.id))
  }
  assert.equal(new Set(seen).size, 45)
  const all = await R.kitReceipts({ query }, { siteId, search: 'Paging kit', page: 1, limit: 200 })
  assert.deepEqual(all.entries.map((e) => e.id), seen) // the export (200 a page) reads the same order
})

// ---- kits and kit pieces: assessed as received, stock untouched ------------------------------------------------------------
const makeKit = async (sets = 0) => {
  const k = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, $4, 0, 'kit', $5) RETURNING id, name`,
    [`RPK-${Date.now()}-${++n}`, `Assess kit AK${Date.now()}x${n}x end`, category, sets, siteId])).rows[0]
  const c = (await query(`INSERT INTO kit_components (kit_id, name, quantity_per_kit, loose_quantity) VALUES ($1, 'Spanner', 2, 3) RETURNING id`, [k.id])).rows[0]
  return { ...k, componentId: c.id }
}
const kitReceive = async (kit, qty, { piece = false } = {}) => (await query(
  `INSERT INTO transactions (item_id, component_id, type, quantity, unit_quantity, source, department, performed_by)
   VALUES ($1, $2, 'receive', $3, $3, 'department', 'Plumbing', 'tester') RETURNING id`, [kit.id, piece ? kit.componentId : null, qty])).rows[0].id
const assessKits = (lines) => withTransaction((c) => R.assessKitReceipts(c, { siteId, lines }))
const kitRow = async (kit, id, extra = {}) => (await R.kitReceipts({ query }, { siteId, search: kit.name, limit: 50, ...extra })).entries.find((e) => e.id === id)
const kitState = async (kit) => ({
  sets: Number((await query('SELECT quantity FROM items WHERE id = $1', [kit.id])).rows[0].quantity),
  loose: Number((await query('SELECT loose_quantity FROM kit_components WHERE id = $1', [kit.componentId])).rows[0].loose_quantity),
  txns: Number((await query('SELECT COUNT(*) AS n FROM transactions WHERE item_id = $1', [kit.id])).rows[0].n),
})

test('a kit receipt can be assessed like any recovered part, and no stock moves', opts, async () => {
  const kit = await makeKit(2)
  const id = await kitReceive(kit, 3)
  assert.deepEqual((await kitRow(kit, id)).conditions, { unassessed: 3 }) // nothing decided yet
  const before = await kitState(kit)
  const res = await assessKits([{ receiptId: id, split: { reuse: 2, dispose: 1 } }])
  assert.equal(res.count, 1)
  assert.deepEqual((await kitRow(kit, id)).conditions, { reuse: 2, dispose: 1 })
  assert.deepEqual(await kitState(kit), before) // sets, loose pieces and the ledger are exactly as they were
})

test('a kit piece receipt is assessed in pieces, and one decision can cover the whole receipt', opts, async () => {
  const kit = await makeKit()
  const id = await kitReceive(kit, 4, { piece: true })
  await assessKits([{ receiptId: id, condition: 'repair' }])
  assert.deepEqual((await kitRow(kit, id)).conditions, { repair: 4 })
  await assessKits([{ receiptId: id, condition: 'unassessed' }]) // can be changed again
  assert.deepEqual((await kitRow(kit, id)).conditions, { unassessed: 4 })
})

test('kit assessment is all-or-nothing and refuses more than came back, fractions and unknown records', opts, async () => {
  const kit = await makeKit()
  const a = await kitReceive(kit, 2)
  const b = await kitReceive(kit, 2)
  const failing = (lines) => assessKits(lines).then(() => null, (e) => e.problems || e.lineErrors || e.message)
  assert.ok(await failing([{ receiptId: a, condition: 'reuse' }, { receiptId: b, split: { reuse: 3 } }]))
  assert.deepEqual((await kitRow(kit, a)).conditions, { unassessed: 2 }, 'the good line was not saved either')
  assert.ok(await failing([{ receiptId: a, split: { reuse: 0.5 } }]))
  assert.ok(await failing([{ receiptId: a, condition: 'reuse' }, { receiptId: a, condition: 'repair' }]))
  assert.ok(await failing([{ receiptId: '00000000-0000-4000-8000-000000000000', condition: 'reuse' }]))
})

test('only kit receipts from a department of this site can be assessed here', opts, async () => {
  const kit = await makeKit()
  const bought = (await query(
    `INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, vendor, performed_by) VALUES ($1, 'receive', 1, 1, 'vendor', 'Acme', 'tester') RETURNING id`, [kit.id])).rows[0].id
  const plain = await item()
  const plainReceipt = await receive(plain, 2, 'Gen')
  const otherSite = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`RP other ${Date.now()}-${n}`])).rows[0].id
  try {
    const failing = (lines, site = siteId) => withTransaction((c) => R.assessKitReceipts(c, { siteId: site, lines })).then(() => false, () => true)
    assert.ok(await failing([{ receiptId: bought, condition: 'reuse' }]), 'a purchase is not a recovered kit')
    assert.ok(await failing([{ receiptId: plainReceipt, condition: 'reuse' }]), 'ordinary parts use the register, not this')
    const mine = await kitReceive(kit, 1)
    assert.ok(await failing([{ receiptId: mine, condition: 'reuse' }], otherSite), 'another site\'s kit is out of reach')
  } finally {
    await query(`DELETE FROM sites WHERE id = $1`, [otherSite])
  }
})

test('kit receipts can be filtered by assessment and the awaiting count ignores the filter', opts, async () => {
  const kit = await makeKit()
  const reuse = await kitReceive(kit, 1)
  const partly = await kitReceive(kit, 2, { piece: true })
  const none = await kitReceive(kit, 1)
  await assessKits([{ receiptId: reuse, condition: 'reuse' }, { receiptId: partly, split: { dispose: 1 } }])
  const ids = async (condition) => (await R.kitReceipts({ query }, { siteId, search: kit.name, condition, limit: 50 })).entries.map((e) => e.id).sort()
  assert.deepEqual(await ids('reuse'), [reuse])
  assert.deepEqual(await ids('dispose'), [partly])
  assert.deepEqual(await ids('unassessed'), [partly, none].sort()) // half of it is still undecided
  assert.deepEqual(await ids(''), [reuse, partly, none].sort())
  const filtered = await R.kitReceipts({ query }, { siteId, search: kit.name, condition: 'reuse' })
  assert.equal(filtered.total, 1)
  assert.deepEqual(filtered.summary, { entries: 3, awaiting: 2 })
})

test('the register, its figures and the menu badge do not change when kits are assessed', opts, async () => {
  const it = await item()
  await receive(it, 4, 'Gen')
  const kit = await makeKit()
  const id = await kitReceive(kit, 1)
  const before = JSON.stringify([(await R.pendingRegister({ query }, { siteId })).summary, await R.pendingSummary({ query }, siteId)])
  await assessKits([{ receiptId: id, condition: 'dispose' }])
  assert.equal(JSON.stringify([(await R.pendingRegister({ query }, { siteId })).summary, await R.pendingSummary({ query }, siteId)]), before)
})

test('a kit receipt whose quantity was corrected downwards after assessing still filters and counts like it reads', opts, async () => {
  const kit = await makeKit()
  const id = await kitReceive(kit, 3)
  await assessKits([{ receiptId: id, split: { reuse: 2, dispose: 1 } }])
  await query(`UPDATE transactions SET quantity = 2, unit_quantity = 2 WHERE id = $1`, [id]) // only 2 really came back
  assert.deepEqual((await kitRow(kit, id)).conditions, { reuse: 2 })
  const total = async (condition) => (await R.kitReceipts({ query }, { siteId, search: kit.name, condition })).total
  assert.equal(await total('reuse'), 1)
  assert.equal(await total('dispose'), 0, 'the filter must agree with what the row shows')
  assert.equal(await total('unassessed'), 0)
  assert.equal((await R.kitReceipts({ query }, { siteId, search: kit.name })).summary.awaiting, 0)
})

// ---- regressions found in review ---------------------------------------------------------------------------------------

test('parts that come back go to the oldest receipt they were drawn from, the same way every time', opts, async () => {
  const returns = await import('../src/services/returns.js')
  // one reissue writes a line per receipt in the same instant: the order of those lines must not depend on random ids
  for (let k = 0; k < 8; k++) {
    const it = await item()
    await receive(it, 5, 'Gen', '2026-11-01T10:00:00Z')
    await receive(it, 3, 'IT', '2026-11-05T10:00:00Z')
    await assess([{ itemId: it.id, condition: 'reuse' }])
    await outcome('reissued', [{ itemId: it.id, quantity: 6 }]) // 5 from the older receipt, 1 from the newer
    await withTransaction(async (c) => {
      const slices = await returns.resolveReturnAttribution(c, it.id, 'Sam', 'Gen', 4)
      await applyStockDelta(c, it.id, 4)
      for (const s of slices) await c.query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, department, performed_by) VALUES ($1, 'return', $2, $2, $3, 'Sam', 'Gen', 'tester')`, [it.id, s.quantity, s.source])
    })
    const r = await row(it)
    const byDept = Object.fromEntries(r.batches.map((b) => [b.department, [b.remaining, b.conditions]]))
    assert.deepEqual(byDept, { Gen: [4, { unassessed: 4 }], IT: [2, { reuse: 2 }] }, `run ${k}`)
    assert.equal(r.batches.reduce((n, b) => n + b.remaining, 0), await stock(it))
  }
})

test('the history figures stay put while one outcome is chosen', opts, async () => {
  const it = await item()
  await receive(it, 6, 'Gen')
  await assess([{ itemId: it.id, condition: 'reuse' }])
  await outcome('reissued', [{ itemId: it.id, quantity: 2 }])
  await assess([{ itemId: it.id, condition: 'dispose' }])
  await outcome('disposed', [{ itemId: it.id, quantity: 3 }], { recipient: undefined })
  const all = await R.clearedHistory({ query }, { siteId, search: it.sku })
  const one = await R.clearedHistory({ query }, { siteId, search: it.sku, kind: 'disposed' })
  assert.equal(all.total, 2)
  assert.equal(one.total, 1, 'the list is filtered')
  assert.deepEqual(one.summary, all.summary, 'the figures are not')
  assert.equal(one.summary.reissued, 2)
  assert.equal(one.summary.disposed, 3)
})

test('a kit receipt cannot be completed through the recovered-parts path', opts, async () => {
  const kit = (await query(`INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, 1, 0, 'kit', $4) RETURNING id`, [`RPK-${Date.now()}`, `RP kit ${Date.now()}`, category, siteId])).rows[0]
  const rid = (await query(`INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, performed_by) VALUES ($1, 'receive', 1, 1, 'vendor', 'tester') RETURNING id`, [kit.id])).rows[0].id
  assert.match(await lineMessage(() => withTransaction((c) => R.updateReceiptDetails(c, { siteId, id: rid, department: 'Gen' }))), /Kits cannot be completed here/)
  assert.equal((await query('SELECT source FROM transactions WHERE id = $1', [rid])).rows[0].source, 'vendor')
})

test('the receipts overview counts only real vendor receipts as "From vendors"', opts, async () => {
  const { buildOverview } = await import('../src/services/exports.js')
  const it = await item()
  for (const source of ['vendor', 'head_office', 'department', 'repaired', 'restocked']) await receive(it, 1, source === 'department' ? 'Gen' : null, null, source)
  const stats = await buildOverview('receipts', { siteId, tz: 'UTC', from: '', to: '', search: '', itemId: it.id }, null)
  const get = (label) => stats.find((s) => s.label === label)?.value
  assert.equal(get('Receipts'), '5')
  assert.equal(get('From head office'), '1')
  assert.equal(get('From vendors'), '1', 'department, back-from-repair and back-in-stock receipts are not vendors')
})
