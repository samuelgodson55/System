import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareKitReceipt } from '../src/services/partsDetails.js'

// canonicalDepartment looks the spelling up; the fake database knows one department
const db = (known = 'Generator Room') => ({
  async query(sql, [name]) {
    return { rows: known && known.toLowerCase() === String(name).toLowerCase() ? [{ department: known }] : [] }
  },
})

const base = { itemId: 'kit-1', lines: [{ componentId: 'c1', quantity: 2 }], notes: 'n' }

test('pieces handed back by a department keep the department and the repair details', async () => {
  const out = await prepareKitReceipt(db(), {
    ...base, source: 'department', vendor: 'ignored', department: ' generator  room ', equipment: 'Drill 3', reference: 'WO-12', handedBy: 'Ade',
  })
  assert.equal(out.department, 'Generator Room') // the spelling already in use
  assert.equal(out.equipment, 'Drill 3')
  assert.equal(out.reference, 'WO-12')
  assert.equal(out.counterparty, 'Ade')
  assert.equal(out.vendor, undefined)
  assert.deepEqual(out.lines, base.lines)
})

test('a department is required for pieces from a department', async () => {
  await assert.rejects(() => prepareKitReceipt(db(), { ...base, source: 'department', department: '  ' }), /department/i)
  await assert.rejects(() => prepareKitReceipt(db(), { ...base, source: 'department' }), /department/i)
})

test('other sources drop any department details that were sent', async () => {
  for (const source of ['vendor', 'head_office']) {
    const out = await prepareKitReceipt(db(), { ...base, source, vendor: 'Acme', department: 'X', equipment: 'E', reference: 'R', counterparty: 'C' })
    assert.equal(out.department, undefined)
    assert.equal(out.equipment, undefined)
    assert.equal(out.reference, undefined)
    assert.equal(out.counterparty, undefined)
    assert.equal(out.vendor, 'Acme')
  }
})

test('over-long repair details are refused', async () => {
  await assert.rejects(() => prepareKitReceipt(db(), { ...base, source: 'department', department: 'Generator Room', reference: 'x'.repeat(121) }), /120/)
})

import { kitReceipts } from '../src/services/replacedParts.js'

test('the kit trail lists whole sets and pieces with what is in store and the hold', async () => {
  const seen = []
  const db = {
    async query(sql, params) {
      seen.push({ sql, params })
      if (/COUNT\(\*\)/.test(sql)) return { rows: [{ n: 2 }] }
      return {
        rows: [
          { id: 'a', item_id: 'k', component_id: 'c', quantity: '1.0000', created_at: '2026-12-17', department: 'Water Treatment', equipment: 'Pump 2', reference: 'WO-9', counterparty: 'Ade', notes: null, performed_by: 'Sam', kit_name: 'Pump (Replaced)', sku: 'K1', sets_in_store: '1.0000', piece_name: 'Motor', loose_quantity: 1, issue_held: true },
          { id: 'b', item_id: 'k', component_id: null, quantity: '1.0000', created_at: '2026-12-16', department: 'Water Treatment', equipment: null, reference: null, counterparty: null, notes: 'n', performed_by: 'Sam', kit_name: 'Pump (Replaced)', sku: 'K1', sets_in_store: '1.0000', piece_name: null, loose_quantity: null, issue_held: false },
        ],
      }
    },
  }
  const out = await kitReceipts(db, { siteId: 'site-1', search: 'motor pump', page: 1, limit: 25 })
  assert.equal(out.total, 2)
  assert.deepEqual(out.entries.map((e) => [e.isPiece, e.pieceName, e.inStore, e.onHold]), [[true, 'Motor', 1, true], [false, null, 1, false]])
  assert.equal(out.entries[0].handedBy, 'Ade')
  // only kit receipts from a department of this site are read, and the search words are bound, never pasted into the SQL
  assert.match(seen[0].sql, /i\.item_type = 'kit'/)
  assert.match(seen[0].sql, /t\.source = 'department'/)
  assert.equal(seen[0].params[0], 'site-1')
  assert.ok(!/motor/i.test(seen[0].sql))
})
