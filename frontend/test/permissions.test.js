import test from 'node:test'
import assert from 'node:assert/strict'
import { isAdmin, isManagerOrAdmin, canOperateStock, canSwitchSites, canSeeRoute } from '../src/utils/permissions.js'
import { stepsForRole } from '../src/utils/tourSteps.js'
import { ROUTES } from '../src/utils/navigation.js'

const MATRIX = {
  admin:   { admin: true,  manage: true,  operate: true,  sites: true },
  manager: { admin: false, manage: true,  operate: false, sites: true },
  staff:   { admin: false, manage: false, operate: true,  sites: false },
}

for (const [role, can] of Object.entries(MATRIX)) {
  test(`${role}: permission helpers`, () => {
    assert.equal(isAdmin(role), can.admin)
    assert.equal(isManagerOrAdmin(role), can.manage)
    assert.equal(canOperateStock(role), can.operate)
    assert.equal(canSwitchSites(role), can.sites)
  })
}

test('unknown or missing roles get nothing', () => {
  for (const role of [undefined, null, '', 'owner']) {
    assert.equal(isAdmin(role) || isManagerOrAdmin(role) || canOperateStock(role) || canSwitchSites(role), false)
  }
})

test('screens: managers lose issue / receive / return and the admin screens, keep the rest', () => {
  const visible = (role) => ROUTES.filter((r) => canSeeRoute(r, role)).map((r) => r.path)
  const mgr = visible('manager')
  for (const p of ['/receive', '/issue', '/return', '/users', '/sites', '/backups', '/settings', '/audit-log', '/units', '/planner']) assert.ok(!mgr.includes(p), p)
  for (const p of ['/', '/inventory', '/stock-count', '/faults', '/exports', '/events', '/profile']) assert.ok(mgr.includes(p), p)
  const staff = visible('staff')
  assert.ok(staff.includes('/issue') && !staff.includes('/users') && !staff.includes('/audit-log'))
  assert.ok(staff.includes('/units') && staff.includes('/planner'), 'staff keep Units and the planner')
  assert.ok(visible('admin').includes('/users') && visible('admin').includes('/issue'))
  assert.ok(['/audit-log', '/units', '/planner'].every((p) => visible('admin').includes(p)))
})

test('tour: each role sees only steps that apply to it', () => {
  const ids = (role) => stepsForRole(role).map((s) => s.id)
  assert.ok(!ids('manager').includes('movements'), 'managers are not taught to issue stock')
  assert.ok(!ids('manager').includes('staff-limits'))
  assert.ok(ids('manager').includes('manager-tools'))
  assert.ok(!ids('manager').includes('admin-tools'))
  assert.ok(ids('staff').includes('movements') && ids('staff').includes('staff-limits'))
  assert.ok(!ids('staff').includes('manager-tools'))
  assert.ok(ids('admin').includes('admin-tools') && ids('admin').includes('movements'))
  const inv = stepsForRole('manager').find((s) => s.id === 'inventory')
  assert.ok(!inv.points.some((p) => /Add Item/.test(p)), 'no "Add Item" advice for managers')
})
