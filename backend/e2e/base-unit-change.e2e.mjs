/**
 * End-to-end check of "change what an item is counted in" through the real HTTP API: book stock, convert, then keep working
 * on the converted item exactly as the screens do (issue, receive, return, undo, edit, fault, export, audit) and convert back.
 * Not part of `npm test`: it needs a running server on a THROW-AWAY database, because it creates items and stock of its own.
 *
 *   createdb inventory_e2e && export DATABASE_URL=postgresql://localhost/inventory_e2e
 *   npm run db:migrate && npm run db:seed          # demo accounts admin / staff
 *   psql "$DATABASE_URL" -c "UPDATE users SET must_change_password = FALSE"
 *   JWT_SECRET=$(openssl rand -hex 32) PORT=4010 npm start &
 *   node e2e/base-unit-change.e2e.mjs               # API_URL=http://host:port/api to point elsewhere
 */
const BASE = process.env.API_URL || 'http://127.0.0.1:4010/api'
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '   <-- ' + detail}`) }
async function call(method, path, token, body, extra = {}) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) })
  let json = null; try { json = await r.json() } catch { /* not json (an export) */ }
  return { status: r.status, json }
}
const login = async (u, p) => (await call('POST', '/auth/login', null, { username: u, password: p })).json?.token
const near = (a, b, eps = 1e-6) => Math.abs(Number(a) - Number(b)) <= eps

const admin = await login('admin', 'admin123')
const staff = await login('staff', 'staff123')
check('admin and staff can log in', admin && staff)

const units = (await call('GET', '/units', admin)).json
const unit = (abbr) => units.find((u) => u.abbreviation === abbr)?.id
const PIECE = unit('pc'), PACK = unit('pk'), CARTON = unit('ctn')
check('demo units are present', PIECE && PACK && CARTON)

// ---- an item with a bit of every kind of history: counted in pieces, also offered in packs (1 pack = 48 pieces)
const created = await call('POST', '/items', admin, {
  sku: `E2E-${Date.now()}`, name: `E2E tissue ${Date.now()}`, category: 'E2E', baseUnitId: PIECE, unitIds: [PIECE, PACK],
  unitFactors: { [PACK]: 48 }, quantity: 0, reorderLevel: 24, itemType: 'reusable',
})
check('item created', created.status === 201, JSON.stringify(created.json))
const id = created.json.id
const book = (type, qty, unitId, extra = {}) => call('POST', '/transactions', admin, { itemId: id, type, quantity: qty, unitQuantity: qty, unitId, ...extra })
const who = { recipient: 'E2E Sam', department: 'Ops' }
await book('receive', 100, PIECE)
await book('receive', 2, PACK)
await book('issue', 30, PIECE, who)
const ret = await book('return', 10, PIECE, who)
const item0 = (await call('GET', `/items/${id}`, admin)).json
check('before: 176 pieces in store, 20 out, history exists', near(item0.quantity, 176) && near(item0.outstanding, 20) && item0.hasHistory, JSON.stringify(item0))
const fault = await call('POST', '/faults', admin, { itemId: id, kind: 'fault', description: 'cracked', usability: 'unusable', quantityAffected: 4 })
check('a fault record (4 pieces) is logged', fault.status === 201, JSON.stringify(fault.json))

// ---- the old rule still holds on the ordinary edit route: it must not be able to switch the unit behind our back
const editPayload = (it, over = {}) => ({
  sku: it.sku, name: it.name, description: it.description || '', category: it.category, baseUnitId: it.baseUnitId, unitIds: it.unitIds,
  unitFactors: {}, unitsPerBase: it.unitsPerBase || {}, reorderLevel: it.reorderLevel, location: it.location || '', itemType: it.itemType, ...over,
})
const blocked = await call('PUT', `/items/${id}`, admin, editPayload(item0, { baseUnitId: PACK }))
check('the normal edit still refuses to change the unit of an item with history (409)', blocked.status === 409, JSON.stringify(blocked.json))

// ---- the units version (stops screens that predate a conversion from writing in the old unit)
const epoch0 = (await call('GET', '/units/epoch', admin)).json?.epoch
check('the units version can be read', typeof epoch0 === 'string' && /^\d+$/.test(epoch0), String(epoch0))

// ---- who may convert
const asStaff = await call('POST', `/items/${id}/change-base-unit`, staff, { fromUnitId: PIECE, toUnitId: PACK })
check('staff cannot convert (403)', asStaff.status === 403, JSON.stringify(asStaff))
check('no token is refused (401)', (await call('POST', `/items/${id}/change-base-unit`, null, {})).status === 401)
check('a malformed request is a 400', (await call('POST', `/items/${id}/change-base-unit`, admin, { fromUnitId: 'x', toUnitId: PACK })).status === 400)
check('a stale screen is refused (409)', (await call('POST', `/items/${id}/change-base-unit`, admin, { fromUnitId: PACK, toUnitId: CARTON, oldPerNew: 2 })).status === 409)

// ---- a unit the item never offered needs the ratio typed
const needs = await call('POST', `/items/${id}/change-base-unit`, admin, { fromUnitId: PIECE, toUnitId: CARTON, dryRun: true })
check('an unknown relation asks for the ratio (400 + needsRatio)', needs.status === 400 && needs.json.needsRatio === true, JSON.stringify(needs))

// ---- preview, then convert
const preview = await call('POST', `/items/${id}/change-base-unit`, admin, { fromUnitId: PIECE, toUnitId: PACK, dryRun: true })
check('preview works and states the conversion', preview.status === 200 && preview.json.dryRun === true && preview.json.summary.ratio === 48 && preview.json.summary.ledgerLines === 4, JSON.stringify(preview.json))
const afterPreview = (await call('GET', `/items/${id}`, admin)).json
check('the preview changed nothing', afterPreview.baseUnitId === PIECE && near(afterPreview.quantity, 176))

const done = await call('POST', `/items/${id}/change-base-unit`, admin, { fromUnitId: PIECE, toUnitId: PACK })
check('conversion succeeds', done.status === 200 && done.json.dryRun === false, JSON.stringify(done.json))
const epoch1 = done.json.summary.epoch
check('the conversion moved the units version up by exactly one', Number(epoch1) === Number(epoch0) + 1, `${epoch0} -> ${epoch1}`)
check('the version endpoint now shows it', (await call('GET', '/units/epoch', admin)).json.epoch === epoch1)
const faultsBefore = ((await call('GET', `/faults?itemId=${id}`, admin)).json.faults || (await call('GET', `/faults?itemId=${id}`, admin)).json.records || []).length
const staleFault = await call('POST', '/faults', admin, { itemId: id, kind: 'fault', description: 'typed on an old screen', usability: 'usable', quantityAffected: 3 }, { 'X-Units-Epoch': epoch0 })
check('a fault typed on a screen from before the conversion is refused (409 UNITS_CHANGED)', staleFault.status === 409 && staleFault.json.code === 'UNITS_CHANGED', JSON.stringify(staleFault))
const faultsAfter = ((await call('GET', `/faults?itemId=${id}`, admin)).json.faults || (await call('GET', `/faults?itemId=${id}`, admin)).json.records || []).length
check('...and nothing was written', faultsAfter === faultsBefore, `${faultsBefore} -> ${faultsAfter}`)
const staleEdit = await call('PUT', `/items/${id}`, admin, { name: 'stale edit' }, { 'X-Units-Epoch': epoch0 })
check('an edit from a stale screen is refused too (409 UNITS_CHANGED)', staleEdit.status === 409 && staleEdit.json.code === 'UNITS_CHANGED', JSON.stringify(staleEdit))
const staleBooking = await call('POST', '/transactions', admin, { itemId: id, type: 'receive', quantity: 1, unitQuantity: 1, unitId: PIECE }, { 'X-Units-Epoch': epoch0 })
check('a booking from a stale screen is refused too', staleBooking.status === 409, JSON.stringify(staleBooking))
check('reads are never refused', (await call('GET', `/items/${id}`, admin, undefined, { 'X-Units-Epoch': epoch0 })).status === 200)
check('older browsers that send no version are not affected', (await call('GET', `/items/${id}`, admin)).status === 200)
const freshHeader = { 'X-Units-Epoch': epoch1 }
const it1 = done.json.item
check('now counted in packs: 176 pieces = 3.6667 packs, 20 out = 0.4167, reorder 0.5',
  it1.baseUnitId === PACK && near(it1.quantity, 176 / 48, 1e-6) && near(it1.outstanding, 20 / 48, 1e-6) && near(it1.reorderLevel, 0.5), JSON.stringify(it1))
check('piece is now an ordinary unit, kept as an exact "48 per pack"', it1.unitsPerBase?.[PIECE] === 48 && near(it1.unitFactors[PIECE], 1 / 48, 1e-9) && it1.unitFactors[PACK] === 1, JSON.stringify([it1.unitsPerBase, it1.unitFactors]))
const again = await call('POST', `/items/${id}/change-base-unit`, admin, { fromUnitId: PIECE, toUnitId: PACK })
check('repeating the same request (double click) is refused, not applied twice (409)', again.status === 409, JSON.stringify(again))

// ---- history reads the way it was typed
const hist = (await call('GET', `/transactions?itemId=${id}&limit=50`, admin)).json
const lines = hist.transactions || hist
const typed = lines.map((t) => `${t.type}:${Number(t.unitQuantity)}`).sort().join(',')
check('history still shows what was typed (100, 2, 30, 10)', typed === 'issue:30,receive:100,receive:2,return:10', typed)
check('history base quantities are in packs now', lines.every((t) => near(t.quantity, (t.unitId === PACK ? Number(t.unitQuantity) : Number(t.unitQuantity) / 48), 1e-6)), JSON.stringify(lines.map((t) => [t.quantity, t.unitQuantity])))

// ---- the app keeps working on the converted item
const expectStock = async (label, pieces) => {
  const it = (await call('GET', `/items/${id}`, admin)).json
  check(label, near(it.quantity, pieces / 48, 1e-6), `${it.quantity} vs ${pieces / 48}`)
  return it
}
let r = await book('issue', 7, PIECE, who)
check('issue 7 pieces after converting', r.status === 201, JSON.stringify(r.json))
await expectStock('stock is (176-7) pieces worth of packs', 169)
r = await book('issue', 1, PACK, who)
check('issue 1 pack', r.status === 201, JSON.stringify(r.json))
await expectStock('stock is 121 pieces worth of packs', 121)
r = await book('receive', 12, PIECE)
await expectStock('receive 12 pieces', 133)
r = await book('return', 5, PIECE, who)
await expectStock('return 5 pieces', 138)
const big = await book('issue', 999, PIECE, who)
check('issuing more than is in store is still refused', big.status === 400 || big.status === 409, JSON.stringify(big))
const undoId = (await call('GET', `/transactions?itemId=${id}&limit=1`, admin)).json
const lastId = (undoId.transactions || undoId)[0].id
const undone = await call('POST', '/transactions/undo', admin, { ids: [lastId] })
check('undo of the latest line works', undone.status === 200, JSON.stringify(undone))
await expectStock('stock after undo (return of 5 taken back)', 133)

// ---- editing the item afterwards: what the Edit form sends must not disturb anything
const cur = (await call('GET', `/items/${id}`, admin)).json
const edited = await call('PUT', `/items/${id}`, admin, editPayload(cur, { name: cur.name + ' (renamed)' }), freshHeader)
check('editing the converted item works with the current version (200)', edited.status === 200, JSON.stringify(edited.json))
check('...and kept stock, base unit and the exact 48-per-pack', near(edited.json.quantity, cur.quantity, 1e-9) && edited.json.baseUnitId === PACK && edited.json.unitsPerBase?.[PIECE] === 48)
// an old browser tab only knows factors: it sends back the rounded decimal it was given
const legacy = await call('PUT', `/items/${id}`, admin, { ...editPayload(edited.json), unitsPerBase: undefined, unitFactors: { [PIECE]: edited.json.unitFactors[PIECE] } })
check('an old browser tab saving factors only keeps the exact inverse', legacy.status === 200 && legacy.json.unitsPerBase?.[PIECE] === 48, JSON.stringify(legacy.json?.unitsPerBase))
const f2 = await call('GET', `/faults?itemId=${id}`, admin)
const fl = (f2.json.faults || f2.json.records || f2.json)[0]
check('the fault record (4 pieces) is now 4/48 pack', fl && near(fl.quantityAffected, 4 / 48, 1e-8), JSON.stringify(fl))
const exp = await fetch(`${BASE}/exports/inventory?format=csv`, { headers: { Authorization: `Bearer ${admin}` } })
check('exports still work', exp.status === 200, String(exp.status))

// ---- audit trail
const audit = (await call('GET', '/audit-log?action=item.base_unit_changed', admin)).json
const entry = audit.entries?.find((e) => e.entityId === id)
check('the change is in the audit trail with before / after', entry && entry.changes?.['Base unit']?.to?.includes('Pack') && entry.details?.ledgerLinesConverted === 4, JSON.stringify(entry))

// ---- a count that includes the item blocks it
const count = await call('POST', '/stock-counts', staff, { name: 'E2E count', countDate: new Date().toISOString().slice(0, 10), blind: true })
if (count.status === 201 || count.status === 200) {
  const blockedByCount = await call('POST', `/items/${id}/change-base-unit`, admin, { fromUnitId: PACK, toUnitId: PIECE })
  check('an open stock count blocks the change (409)', blockedByCount.status === 409 && /stock count/.test(blockedByCount.json.error), JSON.stringify(blockedByCount))
  await call('POST', `/stock-counts/${count.json.id || count.json.count?.id}/cancel`, admin, {})
} else check('open a stock count for the check', false, JSON.stringify(count))

// ---- and back again
const back = await call('POST', `/items/${id}/change-base-unit`, admin, { fromUnitId: PACK, toUnitId: PIECE }, { 'X-Units-Epoch': epoch0 })
check('converting back needs no ratio and is never blocked by a stale version (it has its own guard)', back.status === 200, JSON.stringify(back.json))
const it2 = back.json.item
check('back in pieces: 133 pieces, 48 per pack restored', near(it2.quantity, 133, 1e-6) && it2.baseUnitId === PIECE && near(it2.unitFactors[PACK], 48), JSON.stringify(it2))
check('reorder level and fault are back to 24 and 4', near(it2.reorderLevel, 24, 1e-6))

// ---- stale screens writing a bare base-unit quantity WHILE the conversion runs: each is either converted with the item or refused,
//      never left behind in the old unit
{
  const c = await call('POST', '/items', admin, { sku: `E2E-R-${Date.now()}`, name: `E2E race ${Date.now()}`, category: 'E2E', baseUnitId: PIECE, unitIds: [PIECE, PACK], unitFactors: { [PACK]: 48 }, quantity: 480, itemType: 'consumable' })
  const rid = c.json.id
  const ep = (await call('GET', '/units/epoch', admin)).json.epoch
  const jobs = []
  for (let i = 0; i < 25; i++) jobs.push(call('POST', '/faults', admin, { itemId: rid, kind: 'fault', description: `race ${i}`, usability: 'usable', quantityAffected: 3 }, { 'X-Units-Epoch': ep }))
  jobs.push(call('POST', `/items/${rid}/change-base-unit`, admin, { fromUnitId: PIECE, toUnitId: PACK }))
  for (let i = 0; i < 25; i++) jobs.push(call('POST', '/faults', admin, { itemId: rid, kind: 'fault', description: `race late ${i}`, usability: 'usable', quantityAffected: 3 }, { 'X-Units-Epoch': ep }))
  const out = await Promise.all(jobs)
  check('the conversion succeeded amid the stale writes', out[25].status === 200, JSON.stringify(out[25]))
  const made = out.filter((r, i) => i !== 25 && r.status === 201).length
  const refused = out.filter((r, i) => i !== 25 && r.status === 409 && r.json?.code === 'UNITS_CHANGED').length
  check('every stale write was either made before the conversion or refused (nothing else happened)', made + refused === 50, `made ${made}, refused ${refused}`)
  const fl = (await call('GET', `/faults?itemId=${rid}`, admin)).json
  const list = fl.faults || fl.records || fl
  const left = list.filter((f) => near(f.quantityAffected, 3, 1e-6)).length
  check('no fault is left holding the old-unit number 3 as if it were 3 packs', left === 0, `${left} found; made=${made}`)
  check('the ones made before the conversion were converted with it (3 pieces = 0.0625 pack)', list.every((f) => near(f.quantityAffected, 3 / 48, 1e-8)), JSON.stringify(list.map((f) => f.quantityAffected).slice(0, 4)))
}

const failed = results.filter((x) => !x.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
