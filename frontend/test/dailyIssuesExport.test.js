import test from 'node:test'
import assert from 'node:assert/strict'
import { entriesScope, totalsScope } from '../src/utils/dailyIssuesExport.js'
import { dailyReturnsOverview } from '../src/utils/exportSummary.js'

test('the issues export says it holds issues only, all pages, and what is left out', () => {
  const lines = entriesScope({ kind: 'issue', dayLabel: 'Monday, Dec 14, 2026', count: 37, total: 37, hidden: ['Notes'] })
  assert.equal(lines[0], 'Stock issued on Monday, Dec 14, 2026')
  assert.ok(lines.includes('37 issue entries'))
  assert.ok(lines.some((l) => /every page/i.test(l)))
  assert.ok(lines.includes('Columns: as shown (left out: Notes)'))
  assert.ok(lines.some((l) => /Returns are not included/.test(l)))
})

test('a search and kit pieces are spelled out; singular reads correctly', () => {
  const lines = entriesScope({ kind: 'issue', dayLabel: 'D', count: 1, total: 9, pieces: 4, query: 'tape' })
  assert.ok(lines.includes('1 issue entry of 9 matching the search "tape", plus 4 kit piece lines'))
  assert.ok(entriesScope({ kind: 'issue', dayLabel: 'D', count: 2, total: 2, pieces: 1 }).includes('2 issue entries, plus 1 kit piece line'))
})

test('the returns export is about returns and says issues are not included', () => {
  const lines = entriesScope({ kind: 'return', dayLabel: 'D', count: 10, total: 10 })
  assert.equal(lines[0], 'Stock returned on D')
  assert.ok(lines.includes('10 return entries'))
  assert.ok(lines.includes('Columns: all'))
  assert.ok(lines.includes('Issues are not included'))
  assert.ok(entriesScope({ kind: 'return', dayLabel: 'D', count: 1, total: 1 }).includes('1 return entry'))
})

test('the totals export names both searches', () => {
  const lines = totalsScope({ dayLabel: 'D', count: 3, total: 31, query: 'soap', itemQuery: 'CLE-0' })
  assert.ok(lines.includes('3 items of 31 matching your search'))
  assert.ok(lines.includes('Page search: "soap"'))
  assert.ok(lines.includes('Item search: "CLE-0"'))
  assert.ok(totalsScope({ dayLabel: 'D', count: 1, total: 1 }).includes('1 item'))
})

test('the returns overview counts top-level returns once (kit pieces belong to their kit)', () => {
  const o = dailyReturnsOverview([
    { id: 1, itemSku: 'A', recipient: 'Ann', department: 'X', performedBy: 'Sam' },
    { id: 2, itemSku: 'A', recipient: 'ann', department: 'X', performedBy: 'Sam' },
    { id: 3, parentTxnId: 1, itemSku: 'A-1', recipient: 'Bob' },
  ])
  const get = (l) => o.find((x) => x.label === l).value
  assert.equal(get('Return transactions'), '2')
  assert.equal(get('Different items returned'), '1')
  assert.equal(get('Returned by'), '1')
})

test('the combined export says it holds both, newest first, returns in green', () => {
  const lines = entriesScope({ kind: 'both', dayLabel: 'D', count: 37, returnCount: 10, total: 47 })
  assert.equal(lines[0], 'Stock issued and returned on D')
  assert.ok(lines.includes('37 issue entries and 10 return entries'))
  assert.ok(lines.some((l) => /green/.test(l)))
})
