import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchAllPages, usageLinesAsRows } from '../src/utils/eventLedger.js'
import { splitUsageByPeriod } from '../src/utils/eventUsagePeriods.js'

const ledger = (n) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, quantity: 1 }))
const pager = (rows) => async (offset, limit) => ({ transactions: rows.slice(offset, offset + limit), total: rows.length })

test('reads every page and returns each line exactly once, in order', async () => {
  const rows = ledger(2503)
  const out = await fetchAllPages(pager(rows), { pageSize: 1000 })
  assert.equal(out.length, 2503)
  assert.deepEqual(out.map((t) => t.id), rows.map((t) => t.id))
})

test('an empty event and a single short page are fine', async () => {
  assert.deepEqual(await fetchAllPages(pager([])), [])
  assert.equal((await fetchAllPages(pager(ledger(3)))).length, 3)
})

test('lines arriving mid-read: the read is repeated and then proven complete', async () => {
  let rows = ledger(30)
  let calls = 0
  const fetchPage = async (offset, limit) => {
    calls += 1
    if (calls === 2) rows = [{ id: 'new', quantity: 1 }, ...rows] // a new line lands at the top while paging
    return { transactions: rows.slice(offset, offset + limit), total: rows.length }
  }
  const out = await fetchAllPages(fetchPage, { pageSize: 10 })
  assert.equal(out.length, 31)
  assert.equal(new Set(out.map((t) => t.id)).size, 31)
})

test('if it can never be proven complete it throws instead of returning a short list', async () => {
  let n = 0
  const fetchPage = async (offset, limit) => {
    n += 1
    const rows = ledger(30 + n) // always growing
    return { transactions: rows.slice(offset, offset + limit), total: rows.length }
  }
  await assert.rejects(fetchAllPages(fetchPage, { pageSize: 10 }), /could not be proven complete/)
})

test('a server that reports more lines than it delivers is an error, not a short export', async () => {
  const fetchPage = async (offset) => ({ transactions: offset === 0 ? ledger(5) : [], total: 9 })
  await assert.rejects(fetchAllPages(fetchPage, { pageSize: 5 }), /could not be proven complete/)
})

test('grouped usage lines split by period exactly like the raw ledger rows would', () => {
  const raw = [
    ...Array.from({ length: 10 }, () => ({ type: 'issue', eventPhase: 'setup', quantity: 2 })),
    ...Array.from({ length: 5 }, () => ({ type: 'issue', eventPhase: 'event', quantity: 4 })),
    { type: 'return', eventPhase: 'setup', quantity: 6 },
  ]
  const grouped = usageLinesAsRows([
    { type: 'issue', eventPhase: 'setup', unitId: 'u', quantity: 20, unitQuantity: 20 },
    { type: 'issue', eventPhase: 'event', unitId: 'u', quantity: 20, unitQuantity: 20 },
    { type: 'return', eventPhase: 'setup', unitId: 'u', quantity: 6, unitQuantity: 6 },
  ])
  assert.deepEqual(splitUsageByPeriod(grouped), splitUsageByPeriod(raw))
})
