/**
 * Requested vs issued over HTTP against a REAL PostgreSQL (see kitDeleteDb.test.js for how to run it). Stock is issued
 * through the ordinary /api/transactions route, to prove that a request list never gets in its way.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const URL_ = process.env.TEST_DATABASE_URL || ''
const dbName = URL_.split('?')[0].split('/').pop()
const enabled = !!URL_ && /test/i.test(dbName)
const opts = { skip: enabled ? false : 'set TEST_DATABASE_URL to a database whose name contains "test"' }

let pool, query, server, base, siteId, otherSiteId, itemId, extraId, eventId, piece, carton
const users = {}
const stamp = Date.now()

const call = async (who, method, path, body, headers = {}) => {
  const res = await fetch(base + path, {
    method,
    // admins and managers pick the site they work in (the app's site switcher); staff are tied to theirs
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${users[who].token}`, ...(who === 'staff' ? {} : { 'X-Site-Id': siteId }), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, body: res.status === 204 ? null : await res.json() }
}

before(async () => {
  if (!enabled) return
  process.env.DATABASE_URL = URL_
  process.env.JWT_SECRET ||= 'test-secret-test-secret-test-secret-123'
  const { default: express } = await import('express')
  const { default: jwt } = await import('jsonwebtoken')
  ;({ pool, query } = await import('../src/db/pool.js'))
  const { applySchema } = await import('../src/db/schema.js')
  await applySchema(pool)
  const app = express()
  app.use(express.json())
  app.use('/api/event-requests', (await import('../src/routes/eventRequests.js')).default)
  app.use('/api/transactions', (await import('../src/routes/transactions.js')).default)
  server = app.listen(0)
  base = `http://127.0.0.1:${server.address().port}/api`

  const one = async (sql, p) => (await query(sql, p)).rows[0].id
  siteId = await one('INSERT INTO sites (name) VALUES ($1) RETURNING id', [`Requests ${stamp}`])
  otherSiteId = await one('INSERT INTO sites (name) VALUES ($1) RETURNING id', [`Requests other ${stamp}`])
  for (const role of ['admin', 'staff', 'manager']) {
    const id = await one('INSERT INTO users (username, password_hash, name, role, site_id) VALUES ($1, $2, $3, $4, $5) RETURNING id', [
      `req_${role}_${stamp}`, 'x', `${role} tester`, role, role === 'staff' ? siteId : null,
    ])
    users[role] = { id, token: jwt.sign({ id, tv: 0 }, process.env.JWT_SECRET, { algorithm: 'HS256' }) }
  }
  piece = await one(`INSERT INTO units (name, abbreviation, conversion_factor, is_base) VALUES ($1, $2, 1, TRUE) RETURNING id`, [`Piece ${stamp}`, `p${stamp % 100000}`])
  carton = await one(`INSERT INTO units (name, abbreviation, conversion_factor) VALUES ($1, $2, 12) RETURNING id`, [`Carton ${stamp}`, `c${stamp % 100000}`])
  const item = (sku, name) =>
    one(`INSERT INTO items (sku, name, category, quantity, reorder_level, site_id, base_unit_id) VALUES ($1, $2, 'Consumables', 500, 0, $3, $4) RETURNING id`, [sku, name, siteId, piece])
  itemId = await item(`RQ-A-${stamp}`, 'Air freshener')
  extraId = await item(`RQ-B-${stamp}`, 'Hypochlorite')
  await query('INSERT INTO item_units (item_id, unit_id) VALUES ($1, $2), ($1, $3)', [itemId, piece, carton])
  eventId = await one(`INSERT INTO events (name, site_id, status) VALUES ('Concert', $1, 'upcoming') RETURNING id`, [siteId])
})

after(async () => {
  if (!enabled) return
  server.close()
  await query('DELETE FROM transactions WHERE item_id IN (SELECT id FROM items WHERE site_id = $1)', [siteId])
  await query('DELETE FROM items WHERE site_id = $1', [siteId])
  await query('DELETE FROM events WHERE site_id = $1', [siteId])
  await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [Object.values(users).map((u) => u.id)])
  await query('DELETE FROM units WHERE id = ANY($1::uuid[])', [[piece, carton]]).catch(() => {})
  await query('DELETE FROM sites WHERE id = ANY($1::uuid[])', [[siteId, otherSiteId]]).catch(() => {}) // the audit log may keep a reference
  await pool.end()
})

const issue = (id, quantity) =>
  call('staff', 'POST', '/transactions', { itemId: id, type: 'issue', quantity, source: 'event', eventId, recipient: 'Ada', department: 'Cleaning' })
const view = async () => (await call('staff', 'GET', `/event-requests/${eventId}`)).body
const save = (who, version, lines, warnAt = 80) => call(who, 'PUT', `/event-requests/${eventId}`, { version, warnAt, lines })

test('staff save a list in cartons; a manager may read it but not change it', opts, async () => {
  const lines = [{ itemId, unitId: carton, unitQuantity: 2 }]
  assert.equal((await save('manager', 0, lines)).status, 403)
  const saved = await save('staff', 0, lines)
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.rows[0].requested, 24)
  assert.equal(saved.body.rows[0].status, 'pending')
  assert.equal((await call('manager', 'GET', `/event-requests/${eventId}`)).status, 200)
})

test('issuing is never blocked, and the comparison follows it: ok, close, over', opts, async () => {
  assert.equal((await issue(itemId, 12)).status, 201)
  assert.equal((await view()).rows[0].status, 'ok')
  assert.equal((await issue(itemId, 8)).status, 201)
  assert.equal((await view()).rows[0].status, 'close')
  assert.equal((await issue(itemId, 10)).status, 201, 'going past the request is still allowed')
  const row = (await view()).rows[0]
  assert.deepEqual([row.status, row.net, row.requested], ['over', 30, 24])
  assert.equal(Number((await query('SELECT quantity FROM items WHERE id = $1', [itemId])).rows[0].quantity), 470)
})

test('returns bring the figure back down and unrequested items are listed; the dashboard sees both', opts, async () => {
  const back = await call('staff', 'POST', '/transactions', { itemId, type: 'return', quantity: 10, source: 'event', eventId, recipient: 'Ada', department: 'Cleaning' })
  assert.equal(back.status, 201, JSON.stringify(back.body))
  assert.equal((await issue(extraId, 3)).status, 201)
  const data = await view()
  assert.deepEqual([data.rows[0].status, data.rows[0].net, data.rows[0].returned], ['close', 20, 10])
  assert.deepEqual(data.extras.map((x) => [x.name, x.net]), [['Hypochlorite', 3]])
  const alerts = (await call('staff', 'GET', '/event-requests/alerts')).body
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].eventId, eventId)
})

test('a stale editor is told to reload, changes are audited, and another site sees nothing', opts, async () => {
  assert.equal((await save('staff', 0, [{ itemId, unitId: carton, unitQuantity: 99 }])).status, 409)
  assert.equal((await save('admin', 1, [{ itemId, unitId: carton, unitQuantity: 3 }], 90)).status, 200)
  const audit = (await query(`SELECT changes FROM audit_log WHERE action = 'event.requests_updated' AND entity_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [eventId])).rows[0]
  assert.match(JSON.stringify(audit.changes), /Air freshener/)
  assert.equal((await call('admin', 'GET', `/event-requests/${eventId}`, null, { 'X-Site-Id': otherSiteId })).status, 404)
})

test('a kit is always requested in whole sets, whatever unit is sent', opts, async () => {
  const kitId = (await query(
    `INSERT INTO items (sku, name, category, quantity, reorder_level, item_type, site_id, base_unit_id) VALUES ($1, 'Tool kit', 'Tools', 5, 0, 'kit', $2, $3) RETURNING id`,
    [`RQ-K-${stamp}`, siteId, piece])).rows[0].id
  await query('INSERT INTO item_units (item_id, unit_id) VALUES ($1, $2), ($1, $3)', [kitId, piece, carton])
  const version = (await view()).version
  const saved = await save('staff', version, [{ itemId: kitId, unitId: carton, unitQuantity: 2 }])
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.rows[0].requested, 2)
})

test('completed events drop off the dashboard but keep their comparison', opts, async () => {
  await query(`UPDATE events SET status = 'completed' WHERE id = $1`, [eventId])
  assert.deepEqual((await call('staff', 'GET', '/event-requests/alerts')).body, [])
  assert.equal((await view()).rows.length, 1)
})
