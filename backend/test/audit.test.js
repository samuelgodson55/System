import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ACTIONS, CATEGORIES, ENTITY_TYPES, AUDIT_COLUMNS, canViewAudit, sanitize, diffFields, listFields, recordAudit,
  recordAuditBestEffort, auditFilter, readAuditQuery, mapAudit, contextFromReq,
} from '../src/services/audit.js'
import { requireAuditViewer } from '../src/middleware/auth.js'
import { ROLES } from '../src/services/accounts.js'
import { SQL } from '../src/db/schema.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')
const UUID = '11111111-1111-4111-8111-111111111111'

// A stand-in for a pg client that remembers what was inserted
const fakeDb = () => {
  const calls = []
  return { calls, query: async (sql, params) => { calls.push({ sql, params }); return { rows: [{ id: 'new-id' }] } } }
}
const req = (extra = {}) => ({
  user: { id: UUID, username: 'admin', name: 'Ada Admin', role: 'admin' },
  ip: '10.0.0.5', get: (h) => (h.toLowerCase() === 'user-agent' ? 'TestBrowser/1.0' : undefined),
  siteId: UUID, site: { name: 'Main Site' }, ...extra,
})

// ---- who may read it ----------------------------------------------------------------------------------------------------
test('only administrators may read the audit trail', () => {
  for (const role of ROLES) assert.equal(canViewAudit(role), role === 'admin', role)
  assert.equal(canViewAudit(undefined), false)
})

test('requireAuditViewer answers 403 for staff and managers, and lets admins through', () => {
  const run = (role) => {
    const out = { status: null, next: false }
    const res = { status(c) { out.status = c; return this }, json() { return this } }
    requireAuditViewer({ user: role ? { role } : undefined }, res, () => { out.next = true })
    return out
  }
  assert.equal(run('admin').next, true)
  assert.deepEqual([run('manager').status, run('staff').status, run(undefined).status], [403, 403, 403])
})

// ---- the vocabulary -----------------------------------------------------------------------------------------------------
test('every action belongs to a declared category and is named like area.verb', () => {
  for (const [action, def] of Object.entries(ACTIONS)) {
    assert.match(action, /^[a-z]+\.[a-z_]+$/, action)
    assert.ok(CATEGORIES[def.category], `${action} has unknown category ${def.category}`)
    assert.ok(def.label.length > 3)
    assert.ok(action.length <= 60)
  }
})

test('every action used in the code is declared, and every declared action is used somewhere', () => {
  const files = []
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.isDirectory()) walk(path.join(dir, f.name))
      else if (f.name.endsWith('.js')) files.push(path.join(dir, f.name))
    }
  }
  walk(SRC)
  const used = new Set()
  for (const f of files) {
    if (f.endsWith(path.join('services', 'audit.js'))) continue
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/action:\s*(?:[^'"\n]*\?\s*)?'([a-z]+\.[a-z_]+)'(?:\s*:\s*'([a-z]+\.[a-z_]+)')?/g)) {
      used.add(m[1])
      if (m[2]) used.add(m[2])
    }
  }
  for (const a of used) assert.ok(ACTIONS[a], `code records "${a}" but it is not declared in services/audit.js`)
  for (const a of Object.keys(ACTIONS)) assert.ok(used.has(a), `"${a}" is declared but never recorded anywhere`)
})

test('every entity type recorded in the code is a known type', () => {
  for (const rel of fs.readdirSync(path.join(SRC, 'routes')).map((f) => `routes/${f}`)) {
    for (const m of read(rel).matchAll(/entityType:\s*'([a-z]+)'/g)) assert.ok(ENTITY_TYPES.includes(m[1]), `${rel}: ${m[1]}`)
  }
})

// ---- the guard against forgetting: an admin / manager route that changes data must be audited ----------------------------
test('every admin- or manager-only route that changes data records an audit entry', () => {
  const missing = []
  for (const file of fs.readdirSync(path.join(SRC, 'routes'))) {
    const src = read(`routes/${file}`)
    const fileGuard = /router\.use\([^)]*require(Admin|Manager)/.test(src)
    const parts = src.split(/\n(?=router\.(?:get|post|put|patch|delete)\()/)
    for (const part of parts) {
      const m = /^router\.(get|post|put|patch|delete)\(\s*'([^']*)'([^]*?)(?:async|\(req|kitHandler)/.exec(part)
      if (!m) continue
      const [, method, route, guards] = m
      if (method === 'get') continue
      const guarded = fileGuard || /require(Admin|Manager)/.test(guards)
      if (guarded && !/recordAudit/.test(part)) missing.push(`${method.toUpperCase()} ${file} ${route}`)
    }
  }
  assert.deepEqual(missing, [], `these privileged routes change data but write no audit entry: ${missing.join(', ')}`)
})

// ---- sanitising: never a secret, always bounded ------------------------------------------------------------------------
test('sanitize drops anything that looks like a secret, at any depth', () => {
  const out = sanitize({
    name: 'x', password: 'p', newPassword: 'p', adminPassword: 'p', passwordHash: 'h', password_hash: 'h',
    token: 't', jwt_token: 't', recovery_codes: ['A'], recoveryCode: 'A', authorization: 'Bearer x', secret: 's',
    nested: { ok: 1, temporaryPassword: 'abc' }, list: [{ cookie: 'c', keep: 'k' }],
  })
  assert.deepEqual(out, { name: 'x', nested: { ok: 1 }, list: [{ keep: 'k' }] })
  assert.ok(!JSON.stringify(out).includes('"p"'))
})

test('sanitize bounds strings, depth, keys and arrays and normalises types', () => {
  assert.equal(sanitize('a'.repeat(900)).length, 500)
  assert.equal(sanitize(undefined), null)
  assert.equal(sanitize(NaN), null)
  assert.equal(sanitize(new Date('2026-01-02T03:04:05Z')), '2026-01-02T03:04:05.000Z')
  assert.equal(sanitize(10n), '10')
  assert.equal(sanitize([1, 2, 3, ...Array(40).fill(0)]).length, 26)
  assert.equal(Object.keys(sanitize(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i])))).length, 40)
  assert.equal(sanitize({ a: { b: { c: { d: { e: 1 } } } } }).a.b.c.d, '…')
})

// ---- diffing -----------------------------------------------------------------------------------------------------------
test('diffFields reports only fields that really changed, under their display names', () => {
  const d = diffFields(
    { name: 'Drill', qty: '5.0000', loc: '', note: 'a', untouched: 1, password: 'x' },
    { name: 'Cordless drill', qty: 5, loc: null, note: 'b', untouched: 1, password: 'y' },
    ['name', 'qty', 'loc', 'note', 'untouched'],
    { name: 'Name', qty: 'Quantity' }
  )
  assert.deepEqual(d, { Name: { from: 'Drill', to: 'Cordless drill' }, note: { from: 'a', to: 'b' } })
})

test('diffFields only ever looks at the listed fields (a password column cannot leak in)', () => {
  assert.deepEqual(diffFields({ password: 'a' }, { password: 'b' }, ['name']), {})
})

test('diffFields treats 5, "5" and "5.0000" as equal, shows database numerics as numbers, and handles dates', () => {
  assert.deepEqual(diffFields({ a: '5.0000' }, { a: 5 }, ['a']), {})
  assert.deepEqual(diffFields({ a: '5' }, { a: 5 }, ['a']), {})
  assert.deepEqual(diffFields({ a: '5.2500' }, { a: 6 }, ['a']), { a: { from: 5.25, to: 6 } })
  assert.deepEqual(diffFields({ a: '007' }, { a: '7' }, ['a']), { a: { from: '007', to: '7' } }) // codes keep their zeros
  assert.deepEqual(diffFields({ d: new Date('2026-01-01') }, { d: new Date('2026-01-01') }, ['d']), {})
  assert.deepEqual(diffFields({ a: null }, { a: '' }, ['a']), {})
  assert.deepEqual(diffFields({ a: false }, { a: true }, ['a']), { a: { from: false, to: true } })
})

test('listFields makes a readable list', () => {
  assert.equal(listFields({}), '')
  assert.equal(listFields({ Name: 1 }), 'Name')
  assert.equal(listFields({ Name: 1, SKU: 1 }), 'Name and SKU')
  assert.equal(listFields({ A: 1, B: 1, C: 1 }), 'A, B and C')
  assert.equal(listFields({ A: 1, B: 1, C: 1, D: 1, E: 1, F: 1 }), 'A, B, C, D and 2 more')
})

// ---- writing -----------------------------------------------------------------------------------------------------------
test('recordAudit stores who, what, where and the request context in one insert', async () => {
  const db = fakeDb()
  const id = await recordAudit(db, req(), {
    action: 'item.updated', entityType: 'item', entityId: UUID, entityLabel: 'SKU-1 · Drill', summary: 'Edited item',
    changes: { Name: { from: 'a', to: 'b' }, password: 'leak' }, details: { adminPassword: 'leak', note: 'ok' },
  })
  assert.equal(id, 'new-id')
  assert.equal(db.calls.length, 1)
  const p = db.calls[0].params
  assert.match(db.calls[0].sql, /INSERT INTO audit_log/)
  assert.deepEqual(p.slice(0, 6), [UUID, 'admin', 'Ada Admin', 'admin', 'item.updated', 'items'])
  assert.equal(p[6], 'success')
  assert.equal(p[11], 'Main Site')
  assert.equal(p[12], 'Edited item')
  assert.deepEqual(JSON.parse(p[13]), { Name: { from: 'a', to: 'b' } })
  assert.deepEqual(JSON.parse(p[14]), { note: 'ok' })
  assert.equal(p[15], '10.0.0.5')
  assert.equal(p[16], 'TestBrowser/1.0')
  assert.ok(!db.calls[0].sql.includes('leak') && !JSON.stringify(p).includes('leak'))
})

test('recordAudit refuses an undeclared action, a missing summary and an unknown record type', async () => {
  const db = fakeDb()
  await assert.rejects(recordAudit(db, req(), { action: 'made.up', summary: 's' }), /unknown action/)
  await assert.rejects(recordAudit(db, req(), { action: 'item.updated' }), /summary is required/)
  await assert.rejects(recordAudit(db, req(), { action: 'item.updated', summary: 's', entityType: 'bogus' }), /unknown entity type/)
  assert.equal(db.calls.length, 0)
})

test('recordAudit copes with empty details, odd actors and over-long text', async () => {
  const db = fakeDb()
  await recordAudit(db, { actor: { id: 'not-a-uuid', username: 'x'.repeat(80) }, ip: null }, {
    action: 'auth.recovery_used', summary: 's'.repeat(900), details: {}, changes: null,
  })
  const p = db.calls[0].params
  assert.equal(p[0], null) // an id that is not a uuid is not stored as one
  assert.equal(p[1].length, 50)
  assert.equal(p[12].length, 600)
  assert.equal(p[13], null)
  assert.equal(p[14], null) // an empty object is "nothing to say"
})

test('a failure outcome is stored, anything else is a success', async () => {
  const db = fakeDb()
  await recordAudit(db, req(), { action: 'user.confirm_failed', summary: 's', outcome: 'failure' })
  await recordAudit(db, req(), { action: 'user.confirm_failed', summary: 's', outcome: 'whatever' })
  assert.deepEqual(db.calls.map((c) => c.params[6]), ['failure', 'success'])
})

test('inside a transaction a failed audit write fails the operation; best-effort never throws', async () => {
  const boom = { query: async () => { throw new Error('disk full') } }
  await assert.rejects(recordAudit(boom, req(), { action: 'item.deleted', summary: 's' }), /disk full/)
  const origError = console.error
  console.error = () => {}
  try {
    assert.equal(await recordAuditBestEffort(req(), { action: 'item.deleted', summary: 's' }, boom), null)
  } finally {
    console.error = origError
  }
})

test('contextFromReq reads the actor, address, agent and site from a request', () => {
  const c = contextFromReq(req())
  assert.deepEqual(c.actor, { id: UUID, username: 'admin', name: 'Ada Admin', role: 'admin' })
  assert.equal(c.ip, '10.0.0.5')
  assert.equal(c.siteName, 'Main Site')
  assert.deepEqual(contextFromReq(undefined).actor, { id: null, username: null, name: null, role: null })
})

// ---- reading -----------------------------------------------------------------------------------------------------------
test('auditFilter builds parameterised SQL (nothing typed is ever pasted into it)', () => {
  const evil = "x'; DROP TABLE audit_log; --"
  const { where, params } = auditFilter({
    from: '2026-01-01', to: '2026-01-31', tz: 'Africa/Lagos', category: 'users', action: 'user.created', actor: UUID,
    entityType: 'user', entityId: evil, outcome: 'failure', search: `${evil} two`,
  })
  assert.ok(!where.includes('DROP'))
  assert.ok(params.includes(evil))
  assert.match(where, /occurred_at >= \(\$1::date\)::timestamp AT TIME ZONE \$2/)
  assert.match(where, /occurred_at < \(\$3::date \+ 1\)::timestamp AT TIME ZONE \$4/)
  assert.equal((where.match(/\$\d+/g) || []).every((ph) => Number(ph.slice(1)) <= params.length), true)
  assert.deepEqual(auditFilter({}), { where: '', params: [] })
})

test('search matches literally (% and _ are escaped) and every word must match', () => {
  const { params } = auditFilter({ search: '100%_sure two' })
  assert.deepEqual(params, ['%100\\%\\_sure%', '%two%'])
})

test('readAuditQuery validates the query string', () => {
  const bad = (m) => Object.assign(new Error(m), { status: 400 })
  assert.equal(readAuditQuery({}, bad).tz, 'UTC')
  assert.equal(readAuditQuery({ search: ['a', 'b'] }, bad).search, 'a')
  for (const q of [
    { from: '2026-02-31' }, { to: 'x' }, { from: '2026-03-01', to: '2026-02-01' }, { category: 'nope' }, { action: 'nope' },
    { actor: 'not-uuid' }, { entityType: 'nope' }, { outcome: 'maybe' },
  ]) assert.throws(() => readAuditQuery(q, bad), /./, JSON.stringify(q))
  const ok = readAuditQuery({ category: 'users', action: 'user.created', actor: UUID, entityType: 'user', outcome: 'success', from: '2026-01-01' }, bad)
  assert.equal(ok.action, 'user.created')
})

test('mapAudit gives the screen readable labels and never exposes the raw row shape', () => {
  const m = mapAudit({
    id: 'i', occurred_at: new Date('2026-05-05T10:00:00Z'), actor_id: UUID, actor_username: 'a', actor_name: 'A', actor_role: 'admin',
    action: 'user.created', category: 'users', outcome: 'success', entity_type: 'user', entity_id: 'e', entity_label: 'L',
    site_id: null, site_name: null, summary: 's', changes: null, details: { x: 1 }, ip: '1.1.1.1', user_agent: 'ua',
  })
  assert.equal(m.at, '2026-05-05T10:00:00.000Z')
  assert.equal(m.actionLabel, ACTIONS['user.created'].label)
  assert.equal(m.categoryLabel, CATEGORIES.users)
  assert.deepEqual(m.actor, { id: UUID, username: 'a', name: 'A', role: 'admin' })
})

// ---- the table itself --------------------------------------------------------------------------------------------------
test('the schema makes audit_log append-only and keeps it free of foreign keys', () => {
  assert.match(SQL, /CREATE TABLE IF NOT EXISTS audit_log/)
  assert.match(SQL, /BEFORE UPDATE OR DELETE ON audit_log/)
  assert.match(SQL, /BEFORE TRUNCATE ON audit_log/)
  const table = /CREATE TABLE IF NOT EXISTS audit_log \(([^]*?)\n\);/.exec(SQL)[1]
  assert.ok(!/REFERENCES/i.test(table), 'the record must outlive the user / site / item it describes')
  for (const c of AUDIT_COLUMNS) assert.ok(new RegExp(`\\b${c}\\b`).test(table), `column ${c} missing from the table`)
})
