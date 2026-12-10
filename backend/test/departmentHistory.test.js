import test from 'node:test'
import assert from 'node:assert/strict'
import { departmentHistoryFilter, NO_DEPARTMENT } from '../src/services/exports.js'

const base = { siteId: 'site-1', tz: 'Africa/Lagos' }

test('department history: always site-scoped, issues/returns only, whole-kit piece lines left out', () => {
  const f = departmentHistoryFilter(base)
  assert.deepEqual(f.params, ['site-1'])
  assert.ok(f.where.includes("t.type IN ('issue', 'return')"))
  assert.ok(f.where.includes('t.parent_txn_id IS NULL'))
})

test('department history: placeholders line up with their values', () => {
  const f = departmentHistoryFilter({ ...base, from: '2026-12-01', to: '2026-12-06', type: 'issue', itemType: 'kit', department: 'Generator' })
  // site, from, tz, to, tz, type, itemType, department
  assert.deepEqual(f.params, ['site-1', '2026-12-01', 'Africa/Lagos', '2026-12-06', 'Africa/Lagos', 'issue', 'kit', 'Generator'])
  assert.ok(f.where.includes('$2::date') && f.where.includes('AT TIME ZONE $3'))
  assert.ok(f.where.includes('$4::date + 1') && f.where.includes('AT TIME ZONE $5'))
})

test('department history: "(no department)" matches empty departments without a parameter', () => {
  const f = departmentHistoryFilter({ ...base, department: NO_DEPARTMENT })
  assert.deepEqual(f.params, ['site-1'])
  assert.ok(f.where.includes("btrim(COALESCE(t.department, '')) = ''"))
})

test('department history: every search word is its own condition, wildcards typed literally', () => {
  const f = departmentHistoryFilter({ ...base, search: '100%  audio' })
  assert.deepEqual(f.params, ['site-1', '%100\\%%', '%audio%'])
  assert.ok(f.where.includes('e.name') && f.where.includes('t.department') && f.where.includes('t.performed_by'))
})
