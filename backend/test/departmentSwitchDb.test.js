/**
 * Switching people to another department (services/departmentSwitch.js), checked against a REAL PostgreSQL
 * (see kitDeleteDb.test.js for how to run it). Skipped unless TEST_DATABASE_URL is set to a database whose
 * name contains "test".
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, withTransaction, S, R, Ret
let siteId, itemId, kitId
const tag = `${Date.now()}`
const category = `Switch test ${tag}`
const names = []
let n = 0

before(async () => {
  if (!enabled) return
  process.env.DATABASE_URL = URL_
  ;({ pool, query, withTransaction } = await import('../src/db/pool.js'))
  S = await import('../src/services/departmentSwitch.js')
  R = await import('../src/services/recipients.js')
  Ret = await import('../src/services/returns.js')
  siteId = (await query(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`Switch site ${tag}`])).rows[0].id
  await query(`INSERT INTO categories (name) VALUES ($1)`, [category])
  itemId = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, 100, 0, 'reusable', $4) RETURNING id`,
    [`SW-${tag}`, `Switch drill ${tag}`, category, siteId])).rows[0].id
  kitId = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id) VALUES ($1, $2, $3, 5, 0, 'consumable', $4) RETURNING id`,
    [`SWC-${tag}`, `Switch tape ${tag}`, category, siteId])).rows[0].id
})

after(async () => {
  if (!enabled) return
  await query(`DELETE FROM transactions WHERE item_id = ANY($1::uuid[])`, [[itemId, kitId]])
  await query(`DELETE FROM recipients WHERE lower(name) = ANY($1::text[])`, [names.map((x) => x.toLowerCase())])
  await query(`DELETE FROM items WHERE site_id = $1`, [siteId])
  await query(`DELETE FROM categories WHERE name = $1`, [category])
  await query(`DELETE FROM sites WHERE id = $1`, [siteId])
  await pool.end()
})

const uniq = (base) => { const v = `${base} ${tag}-${++n}`; names.push(v); return v }
const dept = (base) => `${base}${tag.slice(-5)}` // department names unique to this run
const person = async (name, department) =>
  (await query(`INSERT INTO recipients (name, department) VALUES ($1, $2) RETURNING id`, [name, department])).rows[0].id
const line = (type, qty, who, department, item = itemId) =>
  query(
    `INSERT INTO transactions (item_id, type, quantity, unit_quantity, source, recipient, department) VALUES ($1, $2, $3, $3, 'site', $4, $5)`,
    [item, type, qty, who, department])
const linesOf = async (who) =>
  (await query(`SELECT department FROM transactions WHERE lower(btrim(recipient)) = lower($1) ORDER BY id`, [who])).rows.map((r) => r.department)
const deptOf = async (id) => (await query(`SELECT department FROM recipients WHERE id = $1`, [id])).rows[0].department
const stockOf = async () => Number((await query(`SELECT quantity FROM items WHERE id = $1`, [itemId])).rows[0].quantity)
const refused = async (fn) => {
  try { await fn() } catch (e) { return `${e.status} ${e.message}` }
  assert.fail('expected the request to be refused')
}
const run = (fn) => withTransaction(fn)

test('preview: reports who moves, how many records, what is still held, and writes nothing', opts, async () => {
  const [a, b] = [dept('Kitchen'), dept('Bar')]
  const ann = uniq('Ann')
  const id = await person(ann, a)
  await line('issue', 3, ann, a)
  await line('issue', 2, ann, a)
  await line('return', 1, ann, a)
  const p = await S.previewDepartmentSwitch({ ids: [id], department: b })
  assert.equal(p.department, b)
  assert.equal(p.isNew, true)
  assert.equal(p.totals.linesToMove, 3)
  assert.equal(p.totals.held, 1) // the drill is still out
  assert.equal(p.people[0].unchanged, false)
  assert.deepEqual(await linesOf(ann), [a, a, a]) // nothing was written
  assert.equal(await deptOf(id), a)
})

test('preview: an existing department is re-used with its saved spelling, and a mistyped copy is flagged', opts, async () => {
  const bar = dept('Banquet')
  const x = uniq('Xena')
  const y = uniq('Yuri')
  await person(x, bar)
  const yid = await person(y, dept('Elsewhere'))
  const ok = await S.previewDepartmentSwitch({ ids: [yid], department: bar.toLowerCase() })
  assert.equal(ok.department, bar)
  assert.equal(ok.isNew, false)
  assert.equal(ok.peopleAlreadyThere, 1)
  const typo = await S.previewDepartmentSwitch({ ids: [yid], department: `${bar}s` })
  assert.equal(typo.isNew, true)
  assert.ok(typo.lookalikes.includes(bar), 'a one-letter variation of an existing department is flagged')
})

test('switch: the person AND every record (even a split history) land in one department; stock and quantities do not move', opts, async () => {
  const [a, b, c] = [dept('Stores'), dept('Events'), dept('Catering')]
  const bob = uniq('Bob')
  const id = await person(bob, a)
  await line('issue', 4, bob, a)
  await line('issue', 2, bob, b) // history already split
  await line('issue', 1, bob, null)
  await line('return', 1, bob, '')
  const stock = await stockOf()
  const out = await run((cl) => S.switchDepartment(cl, { ids: [id], department: c, expected: [{ id, department: a }] }))
  assert.equal(out.department, c)
  assert.equal(out.changed, 1)
  assert.equal(out.linesUpdated, 4)
  assert.deepEqual(await linesOf(bob), [c, c, c, c])
  assert.equal(await deptOf(id), c)
  assert.equal(await stockOf(), stock)
  // what Bob holds is still returnable - under the new department
  await run(async (cl) => {
    assert.equal(await Ret.returnableBalance(cl, itemId, bob, c), 4 + 2 + 1 - 1)
    assert.equal(await Ret.returnableBalance(cl, itemId, bob, a), 0)
  })
})

test('switch: a department typed in another capitalisation uses the saved spelling', opts, async () => {
  const real = dept('Security')
  const s1 = uniq('Sia')
  const s2 = uniq('Sol')
  await person(s1, real)
  const id2 = await person(s2, dept('Other'))
  const out = await run((cl) => S.switchDepartment(cl, { ids: [id2], department: `  ${real.toUpperCase()}  ` }))
  assert.equal(out.department, real)
  assert.equal(await deptOf(id2), real)
})

test('switch: a team at once; people already there are left alone and not counted as changed', opts, async () => {
  const [a, b] = [dept('Front'), dept('Back')]
  const [p1, p2, p3] = [uniq('Tia'), uniq('Tom'), uniq('Tess')]
  const ids = [await person(p1, a), await person(p2, a), await person(p3, b)]
  await line('issue', 1, p1, a)
  await line('issue', 1, p2, a)
  await line('issue', 1, p3, b)
  const out = await run((cl) => S.switchDepartment(cl, { ids, department: b }))
  assert.equal(out.changed, 2)
  assert.equal(out.linesUpdated, 2)
  assert.equal(out.people.find((p) => p.name === p3).changed, false)
  assert.deepEqual([await linesOf(p1), await linesOf(p2), await linesOf(p3)], [[b], [b], [b]])
})

test('switch: refused cleanly - nobody chosen, too many, no department, a stale screen, a vanished person', opts, async () => {
  const a = dept('Guard')
  const who = uniq('Gus')
  const id = await person(who, a)
  assert.match(await refused(() => run((cl) => S.switchDepartment(cl, { ids: [], department: 'X' }))), /^400 .*at least one person/)
  assert.match(await refused(() => run((cl) => S.switchDepartment(cl, { ids: [id], department: '  ' }))), /^400 .*department/)
  assert.match(await refused(() => run((cl) => S.switchDepartment(cl, { ids: [id], department: 'x'.repeat(121) }))), /^400 .*120/)
  assert.match(await refused(() => run((cl) => S.switchDepartment(cl, { ids: ['nope'], department: 'X' }))), /^400 /)
  const many = Array.from({ length: S.MAX_SWITCH_PEOPLE + 1 }, () => '00000000-0000-4000-8000-000000000000').map((_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
  assert.match(await refused(() => run((cl) => S.switchDepartment(cl, { ids: many, department: 'X' }))), /^400 .*at most/)
  assert.match(
    await refused(() => run((cl) => S.switchDepartment(cl, { ids: [id], department: dept('New'), expected: [{ id, department: 'Somewhere else' }] }))),
    /^409 .*someone else/)
  assert.match(
    await refused(() => run((cl) => S.switchDepartment(cl, { ids: ['00000000-0000-4000-8000-0000000000ff'], department: 'X' }))),
    /^404 /)
  assert.equal(await deptOf(id), a) // every refusal left the person untouched
})

test('a refusal part-way through rolls the whole switch back', opts, async () => {
  const a = dept('Atomic')
  const w1 = uniq('Abe')
  const id1 = await person(w1, a)
  await line('issue', 1, w1, a)
  const ghost = '00000000-0000-4000-8000-0000000000fe'
  await refused(() => run((cl) => S.switchDepartment(cl, { ids: [id1, ghost], department: dept('Elsewhere2') })))
  assert.deepEqual(await linesOf(w1), [a])
  assert.equal(await deptOf(id1), a)
})

test('undo: every record goes back to the department it had (split history included)', opts, async () => {
  const [a, b, c] = [dept('UndoA'), dept('UndoB'), dept('UndoC')]
  const who = uniq('Uma')
  const id = await person(who, a)
  await line('issue', 1, who, a)
  await line('issue', 1, who, b)
  await line('issue', 1, who, null)
  const before = await linesOf(who)
  const out = await run((cl) => S.switchDepartment(cl, { ids: [id], department: c }))
  assert.ok(out.undo, 'a small switch carries its undo')
  const back = await run((cl) => S.undoDepartmentSwitch(cl, JSON.parse(JSON.stringify(out.undo))))
  assert.equal(back.linesRestored, 3)
  assert.deepEqual(await linesOf(who), before)
  assert.equal(await deptOf(id), a)
})

test('undo: refused (nothing written) once the person has new activity, moved again, or it is too late', opts, async () => {
  const [a, b, c] = [dept('LateA'), dept('LateB'), dept('LateC')]
  const who = uniq('Lou')
  const id = await person(who, a)
  await line('issue', 1, who, a)
  const out = await run((cl) => S.switchDepartment(cl, { ids: [id], department: b }))
  const undo = JSON.parse(JSON.stringify(out.undo))

  // too late
  assert.match(
    await refused(() => run((cl) => S.undoDepartmentSwitch(cl, { ...undo, switchedAt: new Date(Date.now() - S.UNDO_WINDOW_MS - 1000).toISOString() }))),
    /^409 .*too late/)

  // new activity since
  await new Promise((r) => setTimeout(r, 20))
  await line('issue', 1, who, b)
  assert.match(await refused(() => run((cl) => S.undoDepartmentSwitch(cl, undo))), /^409 .*no longer be undone/)
  assert.deepEqual(await linesOf(who), [b, b])
  assert.equal(await deptOf(id), b)

  // switched again by someone else
  const who2 = uniq('Liv')
  const id2 = await person(who2, a)
  await line('issue', 1, who2, a)
  const out2 = await run((cl) => S.switchDepartment(cl, { ids: [id2], department: b }))
  await run((cl) => S.switchDepartment(cl, { ids: [id2], department: c }))
  assert.match(await refused(() => run((cl) => S.undoDepartmentSwitch(cl, JSON.parse(JSON.stringify(out2.undo))))), /^409 /)
  assert.deepEqual(await linesOf(who2), [c])
})

test('undo payloads that are not what a switch returned are refused', opts, async () => {
  assert.match(await refused(() => run((cl) => S.undoDepartmentSwitch(cl, {}))), /^400 /)
  assert.match(await refused(() => run((cl) => S.undoDepartmentSwitch(cl, { switchedAt: new Date().toISOString(), moves: [] }))), /^400 /)
  assert.match(
    await refused(() => run((cl) => S.undoDepartmentSwitch(cl, {
      switchedAt: new Date().toISOString(),
      moves: [{ id: 'x', to: 'Y', groups: [] }],
    }))),
    /^400 /)
})

test('switching to the department a person already has changes nothing', opts, async () => {
  const a = dept('Same')
  const who = uniq('Sam')
  const id = await person(who, a)
  await line('issue', 1, who, a)
  const out = await run((cl) => S.switchDepartment(cl, { ids: [id], department: a }))
  assert.equal(out.changed, 0)
  assert.equal(out.undo, null)
  assert.equal(out.linesUpdated, 0)
})

// ---- leaving the past records in the old department ----
const sinceOf = async (id) => (await query(`SELECT department_since FROM recipients WHERE id = $1`, [id])).rows[0].department_since
const inConflictList = async (id) => (await R.listDepartmentConflicts()).some((c) => c.id === id)

test('leave history: only the person moves; past records stay, and the person is not flagged for repair', opts, async () => {
  const [a, b] = [dept('OldDept'), dept('NewDept')]
  const who = uniq('Hal')
  const id = await person(who, a)
  await line('issue', 2, who, a)
  await line('return', 2, who, a) // nothing held
  const p = await S.previewDepartmentSwitch({ ids: [id], department: b, applyToHistory: false })
  assert.equal(p.canLeaveHistory, true)
  assert.equal(p.totals.linesToMove, 0)
  assert.equal(p.totals.linesStaying, 2)
  const out = await run((cl) => S.switchDepartment(cl, { ids: [id], department: b, applyToHistory: false }))
  assert.equal(out.changed, 1)
  assert.equal(out.linesUpdated, 0)
  assert.deepEqual(await linesOf(who), [a, a]) // history untouched
  assert.equal(await deptOf(id), b)
  assert.ok(await sinceOf(id))
  assert.equal(await inConflictList(id), false, 'an intentional move is not a problem to repair')
  // new activity under the new department is fine; a stray new line under the OLD one is flagged
  await new Promise((r) => setTimeout(r, 20))
  await line('issue', 1, who, b)
  assert.equal(await inConflictList(id), false)
  await line('issue', 1, who, a)
  assert.equal(await inConflictList(id), true)
})

test('leave history: refused while the person still holds reusable items; consumables do not block', opts, async () => {
  const [a, b] = [dept('HoldA'), dept('HoldB')]
  const who = uniq('Ivy')
  const id = await person(who, a)
  await line('issue', 1, who, a, kitId) // consumable only
  await run((cl) => S.switchDepartment(cl, { ids: [id], department: b, applyToHistory: false }))
  assert.equal(await deptOf(id), b)

  const who2 = uniq('Ian')
  const id2 = await person(who2, a)
  await line('issue', 3, who2, a) // a reusable drill still out
  const p = await S.previewDepartmentSwitch({ ids: [id2], department: b, applyToHistory: false })
  assert.equal(p.canLeaveHistory, false)
  const msg = await refused(() => run((cl) => S.switchDepartment(cl, { ids: [id2], department: b, applyToHistory: false })))
  assert.match(msg, /^409 .*still has items out/)
  assert.equal(await deptOf(id2), a)
  assert.deepEqual(await linesOf(who2), [a])
  // moving the records with them is still allowed, and then what they hold is returnable under the new department
  await run((cl) => S.switchDepartment(cl, { ids: [id2], department: b }))
  await run(async (cl) => assert.equal(await Ret.returnableBalance(cl, itemId, who2, b), 3))
})

test('leave history: undo restores the department and the marker; moving history later clears the marker', opts, async () => {
  const [a, b, c] = [dept('UndoLA'), dept('UndoLB'), dept('UndoLC')]
  const who = uniq('Jon')
  const id = await person(who, a)
  await line('issue', 1, who, a)
  await line('return', 1, who, a)
  const out = await run((cl) => S.switchDepartment(cl, { ids: [id], department: b, applyToHistory: false }))
  assert.ok(out.undo)
  await run((cl) => S.undoDepartmentSwitch(cl, JSON.parse(JSON.stringify(out.undo))))
  assert.equal(await deptOf(id), a)
  assert.equal(await sinceOf(id), null)
  assert.deepEqual(await linesOf(who), [a, a])

  await run((cl) => S.switchDepartment(cl, { ids: [id], department: b, applyToHistory: false }))
  await run((cl) => S.switchDepartment(cl, { ids: [id], department: c })) // now bring everything along
  assert.deepEqual(await linesOf(who), [c, c])
  assert.equal(await sinceOf(id), null)
})

test('leave history: switching to the department they already have is still "nothing to change"', opts, async () => {
  const a = dept('NoopL')
  const who = uniq('Kai')
  const id = await person(who, a)
  await line('issue', 1, who, 'Elsewhere')
  const p = await S.previewDepartmentSwitch({ ids: [id], department: a, applyToHistory: false })
  assert.equal(p.people[0].unchanged, true)
  const out = await run((cl) => S.switchDepartment(cl, { ids: [id], department: a, applyToHistory: false }))
  assert.equal(out.changed, 0)
})

test('the Edit dialog data: records left on purpose are not a split; a split without the marker still is', opts, async () => {
  const [a, b] = [dept('EditA'), dept('EditB')]
  const who = uniq('Lea')
  const id = await person(who, a)
  await line('issue', 1, who, a)
  await line('return', 1, who, a)
  const plain = await R.recipientLedgerDepartments(id)
  assert.equal(plain.split, false)

  await run((cl) => S.switchDepartment(cl, { ids: [id], department: b, applyToHistory: false }))
  const kept = await R.recipientLedgerDepartments(id)
  assert.equal(kept.split, false)
  assert.equal(kept.departments.find((d) => d.department === a).settled, true)

  await new Promise((r) => setTimeout(r, 20))
  await line('issue', 1, who, a) // a NEW record under the old department is a real mistake
  const bad = await R.recipientLedgerDepartments(id)
  assert.equal(bad.split, true)
  assert.equal(bad.departments.find((d) => d.department === a).settled, false)

  // a person with a split history and no marker is reported exactly as before
  const who2 = uniq('Leo')
  const id2 = await person(who2, a)
  await line('issue', 1, who2, a)
  await line('issue', 1, who2, b)
  assert.equal((await R.recipientLedgerDepartments(id2)).split, true)
})
