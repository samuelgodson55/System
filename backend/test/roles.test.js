import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ROLES, isAdmin, isManagerOrAdmin, canOperateStock, canSwitchSites,
} from '../src/services/accounts.js'
import { requireAdmin, requireManager, requireStockOperator } from '../src/middleware/auth.js'
import { setLine } from '../src/services/stockCounts.js'

/** Runs an Express-style middleware and reports what it did. */
function run(mw, role) {
  const out = { status: null, body: null, nextCalled: false }
  const res = { status(c) { out.status = c; return this }, json(b) { out.body = b; return this } }
  mw({ user: role ? { role } : undefined }, res, () => { out.nextCalled = true })
  return out
}

// The one table that says what each role may do. If a role is ever added or changed, this must be updated on purpose.
const MATRIX = {
  admin:   { admin: true,  manager: true,  operate: true,  switchSites: true },
  manager: { admin: false, manager: true,  operate: false, switchSites: true },
  staff:   { admin: false, manager: false, operate: true,  switchSites: false },
}

test('every known role is covered by the permission matrix', () => {
  assert.deepEqual([...ROLES].sort(), Object.keys(MATRIX).sort())
})

for (const [role, can] of Object.entries(MATRIX)) {
  test(`predicates for ${role}`, () => {
    assert.equal(isAdmin(role), can.admin)
    assert.equal(isManagerOrAdmin(role), can.manager)
    assert.equal(canOperateStock(role), can.operate)
    assert.equal(canSwitchSites(role), can.switchSites)
  })

  test(`middleware for ${role} agrees with the predicates`, () => {
    assert.equal(run(requireAdmin, role).nextCalled, can.admin)
    assert.equal(run(requireManager, role).nextCalled, can.manager)
    assert.equal(run(requireStockOperator, role).nextCalled, can.operate)
  })
}

test('middleware answers 403 (not a crash) for a missing or unknown role', () => {
  for (const role of [undefined, '', 'owner', 'ADMIN', null]) {
    for (const mw of [requireAdmin, requireManager, requireStockOperator]) {
      const r = run(mw, role)
      assert.equal(r.nextCalled, false)
      assert.equal(r.status, 403)
    }
  }
  const noUser = { status: null }
  requireAdmin({}, { status(c) { noUser.status = c; return this }, json() {} }, () => {})
  assert.equal(noUser.status, 403)
})

// ---- stock-count line editing: staff count, managers review ----------------------------------------------------
function fakeClient(status) {
  return {
    async query(sql) {
      if (/FROM stock_counts/.test(sql)) return { rows: [{ id: 'c1', status }] }
      if (/FROM stock_count_lines/.test(sql)) return { rows: [{ id: 'l1', first_counted_qty: null }] }
      if (/FROM items/.test(sql)) return { rows: [{ quantity: 10 }] }
      return { rows: [], rowCount: 1 }
    },
  }
}
const edit = (status, role) =>
  setLine(fakeClient(status), { id: 'c1', siteId: 's1', itemId: 'i1', body: { counted: 5 }, user: 'Test', role })

test('open count: staff and admin can count, a manager cannot', async () => {
  await edit('open', 'staff')
  await edit('open', 'admin')
  await assert.rejects(edit('open', 'manager'), (e) => e.status === 403)
})

test('count in review: manager and admin can adjust, staff cannot', async () => {
  await edit('submitted', 'manager')
  await edit('submitted', 'admin')
  await assert.rejects(edit('submitted', 'staff'), (e) => e.status === 403)
})

test('a closed count cannot be changed by anyone', async () => {
  for (const role of ROLES) await assert.rejects(edit('closed', role), (e) => e.status === 409)
})
