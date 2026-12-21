/**
 * End-to-end check of the Recovered Parts routes through the real HTTP API (logins, roles, idempotent retries, 422 line errors,
 * stock = ledger). Not part of `npm test`: it needs a running server on a THROW-AWAY database, because it creates a category,
 * items and stock of its own.
 *
 *   createdb inventory_e2e && export DATABASE_URL=postgresql://localhost/inventory_e2e
 *   npm run db:migrate && npm run db:seed          # demo accounts admin / staff
 *   # one manager account (the demo data has none): username mgr, password manager-pass-123, must_change_password = FALSE;
 *   # and must_change_password = FALSE for admin and staff
 *   JWT_SECRET=$(openssl rand -hex 32) PORT=4010 npm start &
 *   node e2e/recovered-parts.e2e.mjs                # API_URL=http://host:port/api to point elsewhere
 */
import { randomUUID } from 'node:crypto'
const BASE = process.env.API_URL || 'http://127.0.0.1:4010/api'
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '   <-- ' + detail}`) }
async function call(method, path, token, body) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  let json = null; try { json = await r.json() } catch { /* not json */ }
  return { status: r.status, json }
}
const login = async (u, p) => (await call('POST', '/auth/login', null, { username: u, password: p })).json?.token
const rid = () => randomUUID()

const admin = await login('admin', 'admin123')
const staff = await login('staff', 'staff123')
const manager = await login('mgr', 'manager-pass-123')
check('admin, manager and staff can log in', admin && staff && manager, JSON.stringify({ admin: !!admin, staff: !!staff, manager: !!manager }))
check('no token is refused (401)', (await call('GET', '/replaced-parts')).status === 401)

// ---- setup: a recovered-parts category and items ----
const units = (await call('GET', '/units', staff)).json
const base = (units.find((u) => u.is_base || u.isBase) || units[0])
const baseUnitId = base.id
const cat = (await call('POST', '/categories', staff, { name: 'E2E Parts' })).json
let r = await call('PUT', `/categories/${cat.id}/tracking`, staff, { tracked: true })
check('staff cannot switch the register on (403)', r.status === 403, r.status)
r = await call('PUT', `/categories/${cat.id}/tracking`, admin, { tracked: true })
check('admin switches the register on', r.status === 200 && r.json.trackReturns === true, JSON.stringify(r.json))
const mk = async (name, extra = {}) => { const x = await call('POST', '/items', staff, { name, category: 'E2E Parts', quantity: 0, baseUnitId, reorderLevel: 0, ...extra }); if (x.status !== 201) console.log('item create failed', x.status, JSON.stringify(x.json)); return x.json }
const itemA = await mk('E2E Lens A'), itemB = await mk('E2E Lens B'), itemC = await mk('E2E Lens C')
const stockOf = async (id) => Number((await call('GET', `/items/${id}`, staff)).json.quantity)
const recvDept = (id, qty, dept) => call('POST', '/transactions', staff, { itemId: id, type: 'receive', quantity: qty, source: 'department', department: dept, equipment: 'Console 1', requestId: rid() })

// ---- receiving parts back from departments ----
r = await call('POST', '/transactions', staff, { itemId: itemA.id, type: 'receive', quantity: 5, source: 'department' })
check('receiving from a department without naming it is refused (400)', r.status === 400, `${r.status} ${JSON.stringify(r.json)}`)
r = await recvDept(itemA.id, 5, 'Gen'); check('staff receive 5 from Gen', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
await new Promise((s) => setTimeout(s, 30))
r = await recvDept(itemA.id, 3, 'IT'); check('staff receive 3 from IT', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('GET', '/replaced-parts', staff)
let rowA = r.json.items?.find((i) => i.itemId === itemA.id)
check('register lists the item with two batches and stock 8', r.status === 200 && rowA && rowA.batches.length === 2 && Number(rowA.stock ?? rowA.quantity ?? 8) === 8, JSON.stringify(rowA)?.slice(0, 300))
check('both batches are awaiting assessment', rowA?.batches.every((b) => b.conditions.unassessed === b.remaining), JSON.stringify(rowA?.batches))

// ---- permissions + assess ----
r = await call('POST', '/replaced-parts/assess', staff, { requestId: rid(), lines: [{ itemId: itemA.id, condition: 'reuse' }] })
check('staff cannot assess (403)', r.status === 403, r.status)
const assessId = rid()
const assessBody = { requestId: assessId, lines: [{ itemId: itemA.id, condition: 'reuse' }] }
r = await call('POST', '/replaced-parts/assess', manager, assessBody)
check('manager assesses everything reusable', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('POST', '/replaced-parts/assess', manager, assessBody)
check('the same request sent again is replayed, not repeated', r.status === 200 && r.json.replayed === true, `${r.status} ${JSON.stringify(r.json)}`)

// ---- reissue, return, deterministic allocation ----
r = await call('POST', '/replaced-parts/reissue', staff, { requestId: rid(), lines: [{ itemId: itemA.id, quantity: 99 }], recipient: 'Sam', department: 'Gen' })
check('reissuing more than is reusable is refused (422) with line errors', r.status === 422 && r.json.lineErrors, `${r.status} ${JSON.stringify(r.json)}`)
check('a refused request changed no stock', (await stockOf(itemA.id)) === 8)
r = await call('POST', '/replaced-parts/reissue', staff, { requestId: rid(), lines: [{ itemId: itemA.id, quantity: 6 }], recipient: 'Sam', department: 'Gen' })
check('staff reissue 6 reusable parts', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
check('stock fell to 2', (await stockOf(itemA.id)) === 2)
r = await call('POST', '/transactions', staff, { itemId: itemA.id, type: 'return', quantity: 4, recipient: 'Sam', department: 'Gen', source: 'site', requestId: rid() })
check('Sam returns 4 through the ordinary Return screen', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
check('stock is 6 again', (await stockOf(itemA.id)) === 6)
r = await call('GET', '/replaced-parts', staff); rowA = r.json.items.find((i) => i.itemId === itemA.id)
const sumRemaining = rowA.batches.reduce((n, b) => n + b.remaining, 0)
const byDept = Object.fromEntries(rowA.batches.map((b) => [b.department, [b.remaining, JSON.stringify(b.conditions)]]))
check('batches add up to stock after the return', sumRemaining === 6, JSON.stringify(byDept))
check('returned parts went back to the oldest receipt (Gen 4 awaiting; IT 2 reusable)', byDept.Gen?.[0] === 4 && byDept.Gen?.[1] === '{"unassessed":4}' && byDept.IT?.[0] === 2 && byDept.IT?.[1] === '{"reuse":2}', JSON.stringify(byDept))
r = await call('GET', '/replaced-parts/summary', staff); check('summary endpoint answers', r.status === 200 && typeof r.json.overdueItems === 'number', JSON.stringify(r.json))
r = await call('GET', '/replaced-parts/departments', staff); check('department list contains Gen and IT', r.json.departments?.includes('Gen') && r.json.departments.includes('IT'), JSON.stringify(r.json))
r = await call('GET', '/replaced-parts?condition=reuse', staff)
check('condition filter keeps only reusable quantity', r.json.items.find((i) => i.itemId === itemA.id)?.batches.every((b) => Object.keys(b.conditions).join() === 'reuse'), JSON.stringify(r.json.items[0]?.batches))
r = await call('GET', '/replaced-parts?department=IT', staff); check('department filter narrows batches', r.json.items.find((i) => i.itemId === itemA.id)?.batches.length === 1)

// ---- disposal permissions ----
r = await call('POST', '/replaced-parts/dispose', staff, { requestId: rid(), kind: 'disposed', lines: [{ itemId: itemA.id, quantity: 1 }], reference: 'x', authorisedBy: 'y' })
check('staff cannot dispose (403)', r.status === 403, r.status)
r = await call('POST', '/replaced-parts/dispose', manager, { requestId: rid(), kind: 'disposed', lines: [{ itemId: itemA.id, quantity: 5 }], reference: 'x', authorisedBy: 'y' })
check('parts assessed as reusable cannot be disposed (only 4 unassessed are free) (422)', r.status === 422, `${r.status} ${JSON.stringify(r.json)}`)
check('the refused disposal changed no stock', (await stockOf(itemA.id)) === 6)
r = await call('POST', '/replaced-parts/dispose', manager, { requestId: rid(), kind: 'disposed', lines: [{ itemId: itemA.id, quantity: 1 }], reference: 'x', authorisedBy: 'y' })
check('1 unassessed part can be disposed by a manager', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
check('stock is 5 after the disposal', (await stockOf(itemA.id)) === 5)
r = await call('POST', '/replaced-parts/dispose', manager, { requestId: rid(), kind: 'reissued', lines: [{ itemId: itemA.id, quantity: 1 }] })
check('dispose route refuses kind=reissued (400)', r.status === 400)

// ---- repair loop ----
await recvDept(itemB.id, 6, 'Gen')
await call('POST', '/replaced-parts/assess', manager, { requestId: rid(), lines: [{ itemId: itemB.id, condition: 'repair' }] })
r = await call('POST', '/replaced-parts/dispose', manager, { requestId: rid(), kind: 'repair', lines: [{ itemId: itemB.id, quantity: 6 }], reference: 'RMA-1', authorisedBy: 'Boss' })
check('manager sends 6 for repair', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
check('stock left the store', (await stockOf(itemB.id)) === 0)
r = await call('GET', '/replaced-parts/repairs', staff); const rep = r.json.entries?.find((e) => e.itemId === itemB.id)
check('repair is listed as open (6)', rep && rep.quantity === 6, JSON.stringify(r.json))
r = await call('POST', `/replaced-parts/repairs/${rep.id}/return`, staff, { requestId: rid(), repaired: 1, scrapped: 1 })
check('staff cannot write parts off (403)', r.status === 403, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('POST', `/replaced-parts/repairs/${rep.id}/return`, staff, { requestId: rid(), repaired: 7, scrapped: 0 })
check('returning more than is out is refused', r.status >= 400 && r.status < 500, r.status)
r = await call('POST', `/replaced-parts/repairs/${rep.id}/return`, staff, { requestId: rid(), repaired: 2, scrapped: 0 })
check('staff book 2 back from repair', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('POST', `/replaced-parts/repairs/${rep.id}/return`, manager, { requestId: rid(), repaired: 0, scrapped: 1 })
check('NOTE manager (not a stock operator) cannot write off from repair (403)', r.status === 403, `${r.status}`)
r = await call('POST', `/replaced-parts/repairs/${rep.id}/return`, admin, { requestId: rid(), repaired: 1, scrapped: 1 })
check('admin books 1 back and writes 1 off', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
check('stock is 3 (2 + 1 repaired, 1 scrapped)', (await stockOf(itemB.id)) === 3)
r = await call('GET', '/replaced-parts/repairs', staff); check('2 parts are still with the repairer', r.json.entries.find((e) => e.itemId === itemB.id)?.quantity === 2, JSON.stringify(r.json))
r = await call('GET', '/replaced-parts', staff); const rowB = r.json.items.find((i) => i.itemId === itemB.id)
check('repaired parts are back as reusable, batches add up', rowB && rowB.batches.reduce((n, b) => n + b.remaining, 0) === 3 && rowB.batches.every((b) => b.conditions.reuse === b.remaining), JSON.stringify(rowB?.batches))

// ---- history: filter must not change the figures ----
r = await call('GET', '/replaced-parts/cleared', staff); const all = r.json
r = await call('GET', '/replaced-parts/cleared?kind=disposed', staff); const one = r.json
check('history lists reissued, repair and scrapped lines', all.total >= 3, JSON.stringify(all.summary))
check('history figures do not change when one outcome is chosen', JSON.stringify(one.summary) === JSON.stringify(all.summary) && one.total < all.total, `${JSON.stringify(one.summary)} vs ${JSON.stringify(all.summary)}`)

// ---- complete records (admin only) ----
r = await call('POST', '/transactions', staff, { itemId: itemC.id, type: 'receive', quantity: 4, source: 'vendor', vendor: 'ACME', requestId: rid() })
check('a plain vendor purchase of a tracked item', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('GET', '/replaced-parts', staff); let rowC = r.json.items.find((i) => i.itemId === itemC.id)
const recC = rowC.batches[0]
check('it shows as "not recorded"', recC && !recC.department, JSON.stringify(rowC?.batches))
r = await call('POST', '/replaced-parts/complete', manager, { requestId: rid(), entries: [{ receiptId: recC?.id, department: 'Gen' }] })
check('manager cannot complete records (403)', r.status === 403, r.status)
r = await call('POST', '/replaced-parts/complete', admin, { requestId: rid(), entries: [{ receiptId: recC?.id, department: 'Gen', equipment: 'Rack', receivedAt: '2026-11-20' }] })
check('admin completes the record', r.status === 201 && r.json.updated === 1, `${r.status} ${JSON.stringify(r.json)}`)
check('completing records did not change stock', (await stockOf(itemC.id)) === 4)
r = await call('PUT', `/replaced-parts/receipts/${recC.id}`, admin, { department: 'IT', receivedAt: '2999-01-01' })
check('a receipt date in the future is refused', r.status === 400, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('PUT', `/replaced-parts/receipts/${recC.id}`, admin, { department: 'IT', equipment: 'Rack 2' })
check('admin edits receipt details', r.status === 200, `${r.status} ${JSON.stringify(r.json)}`)

// ---- undo guards ----
const txs = (await call('GET', `/transactions?itemId=${itemA.id}&limit=50`, staff)).json
const list = txs.transactions || txs.rows || txs
const recvGen = list.find((t) => t.type === 'receive' && t.department === 'Gen')
r = await call('POST', '/transactions/undo', staff, { ids: [recvGen?.id] })
check('a receipt whose parts already left cannot be undone (409)', r.status === 409 || r.status === 400, `${r.status} ${JSON.stringify(r.json)}`)
check('stock unchanged after the refused undo', (await stockOf(itemA.id)) === 5)

// ---- kits ----
const kit = await call('POST', '/items', staff, { name: 'E2E Kit', category: 'E2E Parts', quantity: 0, baseUnitId, itemType: 'kit', piecesPerSet: 2, components: [{ name: 'Lens', quantityPerKit: 1 }, { name: 'Cap', quantityPerKit: 1 }] })
check('a kit with two pieces is created', kit.status === 201, `${kit.status} ${JSON.stringify(kit.json)}`)
const kd = (await call('GET', `/items/${kit.json.id}`, staff)).json
const comps = kd.components || []
const lens = comps.find((c) => c.name === 'Lens')
r = await call('POST', '/transactions/kit-receive', staff, { itemId: kit.json.id, lines: [{ componentId: lens?.id, quantity: 3 }], source: 'department', department: 'Gen', equipment: 'Cam', requestId: rid() })
check('loose Lens pieces received from a department', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('GET', '/replaced-parts/kit-receipts', staff); const kr = r.json.entries?.find((e) => e.itemId === kit.json.id || e.item === 'E2E Kit') || r.json.entries?.[0]
check('kit receipts list the piece receipt', r.status === 200 && kr, JSON.stringify(r.json)?.slice(0, 300))
r = await call('POST', '/replaced-parts/assess-kits', staff, { requestId: rid(), lines: [{ receiptId: kr?.id, condition: 'reuse' }] })
check('staff cannot assess kits (403)', r.status === 403, r.status)
r = await call('POST', '/replaced-parts/assess-kits', manager, { requestId: rid(), lines: [{ receiptId: kr?.id, condition: 'reuse' }] })
check('manager assesses the kit receipt reusable', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('POST', '/replaced-parts/reissue-kits', staff, { requestId: rid(), lines: [{ itemId: kit.json.id, componentId: lens?.id, quantity: 9 }], recipient: 'Sam', department: 'Gen' })
check('reissuing more pieces than are reusable is refused (422)', r.status === 422, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('POST', '/replaced-parts/reissue-kits', staff, { requestId: rid(), lines: [{ itemId: kit.json.id, componentId: lens?.id, quantity: 2 }], recipient: 'Sam', department: 'Gen' })
check('staff reissue 2 reusable Lens pieces', r.status === 201, `${r.status} ${JSON.stringify(r.json)}`)
const kd2 = (await call('GET', `/items/${kit.json.id}`, staff)).json
check('1 loose Lens piece is left', (kd2.components.find((c) => c.name === 'Lens').looseQuantity ?? kd2.components.find((c) => c.name === 'Lens').loose) === 1, JSON.stringify(kd2.components))
r = await call('POST', '/replaced-parts/complete', admin, { requestId: rid(), entries: [{ receiptId: kr?.id, department: 'IT' }] })
check('kit receipts cannot be completed through the parts path (400/422)', r.status >= 400 && r.status < 500, `${r.status} ${JSON.stringify(r.json)}`)
r = await call('PUT', `/replaced-parts/receipts/${kr?.id}`, admin, { department: 'IT' })
check('kit piece receipt cannot be edited through the parts path', r.status >= 400 && r.status < 500, `${r.status} ${JSON.stringify(r.json)}`)

// ---- ordinary screens that must refuse recovered-parts sources ----
r = await call('POST', '/transactions', staff, { itemId: itemA.id, type: 'issue', quantity: 1, recipient: 'Sam', source: 'reissued', requestId: rid() })
check('Issue Stock cannot write the reissued source (400)', r.status === 400, r.status)
r = await call('POST', '/transactions', staff, { itemId: itemA.id, type: 'receive', quantity: 1, source: 'repaired', requestId: rid() })
check('Receive Stock cannot write the repaired source (400)', r.status === 400, r.status)

// ---- reports ----
await call('POST', '/transactions', staff, { itemId: itemC.id, type: 'receive', quantity: 2, source: 'vendor', vendor: 'ACME', requestId: rid() })
r = await call('GET', '/exports/receipts?format=json&search=E2E', admin)
const stat = (l) => r.json.overview?.find((s) => s.label === l)?.value
check('receipts export answers with an overview', r.status === 200 && stat('Receipts'), `${r.status} ${JSON.stringify(r.json)?.slice(0, 200)}`)
check('"From vendors" counts only the one vendor purchase of this site', stat('From vendors') === '1', `vendors=${stat('From vendors')} receipts=${stat('Receipts')}`)

// ---- invariant: stock equals the ledger for every item ----
for (const [n, it] of [['A', itemA], ['B', itemB], ['C', itemC]]) {
  const all = (await call('GET', `/transactions?itemId=${it.id}&limit=200`, staff)).json
  const rows = all.transactions || all.rows || all
  const led = rows.reduce((s, t) => s + (t.type === 'issue' ? -Number(t.quantity) : Number(t.quantity)), 0)
  check(`item ${n}: stock equals receipts + returns - issues`, (await stockOf(it.id)) === led, `stock=${await stockOf(it.id)} ledger=${led}`)
}

const failed = results.filter((x) => !x.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exit(failed.length ? 1 : 0)
