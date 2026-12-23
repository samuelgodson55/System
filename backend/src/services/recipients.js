/**
 * Reusable recipients (the people stock is issued to).
 *
 * Every ledger line keeps the recipient and department as TEXT, exactly as before, so
 * outstanding balances, returns, exports and reports keep working untouched. The `recipients`
 * table is the pick-list on top of it:
 *   - issuing to a new name adds it to the list (inside the same transaction as the issue);
 *   - issuing to an existing name (any capitalisation) re-uses the saved spelling;
 *   - renaming a recipient also renames them on their past ledger lines, so their outstanding
 *     balances stay together under the corrected name.
 * `department` on a recipient is the person's ONE department: every new issue to a saved
 * recipient is recorded under it (a typed, different department is ignored), so one person can
 * no longer end up with two stock histories. To move someone, or to repair history that was
 * recorded under a wrong department, edit the recipient (see updateRecipient).
 *
 * A whole department can be renamed (or folded into another) in one step: see renameDepartment.
 * Duplicate people (the same person entered twice by mistake) are suggested by duplicateNames.js and
 * folded together by mergeRecipients.
 *
 * Every writer takes the same advisory lock FIRST, before any item/ledger row locks.
 */
import { pool } from '../db/pool.js'
import { HttpError } from './kits.js'
import { wordSearchClause, isUuid } from '../middleware/validate.js'

export const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('recipients_write'))"
const SYNC_EVERY_MS = 5 * 60 * 1000

export const normName = (v) => String(v ?? '').trim().replace(/\s+/g, ' ')

let lastSync = 0
/** Call after a backup restore so the list is rebuilt from the restored ledger. */
export function markRecipientsStale() {
  lastSync = 0
}

/** Add every ledger recipient that is missing from the list (first run, restored backups, seed data). */
export async function syncRecipientsFromLedger({ force = false } = {}) {
  if (!force && Date.now() - lastSync < SYNC_EVERY_MS) return
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(LOCK_SQL)
    await client.query(
      `INSERT INTO recipients (name, department)
       SELECT DISTINCT ON (lower(btrim(t.recipient)))
              left(btrim(t.recipient), 200), left(NULLIF(btrim(COALESCE(t.department, '')), ''), 120)
       FROM transactions t
       WHERE t.type = 'issue' AND t.recipient IS NOT NULL AND btrim(t.recipient) <> ''
         AND NOT EXISTS (SELECT 1 FROM recipients r WHERE lower(r.name) = lower(btrim(t.recipient)))
       ORDER BY lower(btrim(t.recipient)), t.created_at DESC
       ON CONFLICT DO NOTHING`
    )
    await client.query('COMMIT')
    lastSync = Date.now()
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

const mapRecipient = (r) => ({
  id: r.id,
  name: r.name,
  department: r.department || '',
  createdAt: r.created_at,
})

export async function listRecipients({ search = '', limit = 5000 } = {}) {
  const params = []
  // every word typed must be in the name or department, in any order
  const wordSql = wordSearchClause(params, search, (ph) => `name ILIKE ${ph} OR department ILIKE ${ph}`)
  const where = wordSql ? `WHERE ${wordSql}` : ''
  params.push(Math.min(5000, Math.max(1, Number(limit) || 5000)))
  const { rows } = await pool.query(
    `SELECT * FROM recipients ${where} ORDER BY lower(name), name LIMIT $${params.length}`,
    params
  )
  return rows.map(mapRecipient)
}

/**
 * Use on every issue. Returns the recipient's saved spelling (creating the recipient if new) and
 * the department to record. Call inside the caller's transaction BEFORE locking any item row.
 */
export async function ensureRecipient(client, rawName, rawDepartment) {
  const name = normName(rawName)
  let department = normName(rawDepartment) || undefined
  if (!name) return { name: undefined, department }
  if (name.length > 200) throw new HttpError(400, 'Recipient name must be 200 characters or fewer')
  if (department && department.length > 120) throw new HttpError(400, 'Department must be 120 characters or fewer')
  await client.query(LOCK_SQL)
  // re-use the saved spelling of a department (any capitalisation) so "plumbing" and "Plumbing" never split
  if (department) {
    const d = await client.query(
      'SELECT department FROM recipients WHERE lower(department) = lower($1) ORDER BY updated_at DESC LIMIT 1',
      [department]
    )
    if (d.rows[0]) department = d.rows[0].department
  }
  const hit = await client.query('SELECT id, name, department FROM recipients WHERE lower(name) = lower($1)', [name])
  if (hit.rows[0]) {
    const r = hit.rows[0]
    if (r.department) {
      // the saved department is authoritative: one person, one department
      return { name: r.name, department: r.department }
    }
    if (department) {
      await client.query('UPDATE recipients SET department = $1, updated_at = NOW() WHERE id = $2', [department, r.id])
    }
    return { name: r.name, department }
  }
  await client.query('INSERT INTO recipients (name, department) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
    name,
    department || null,
  ])
  return { name, department }
}

/**
 * Edit a recipient's name and/or default department.
 * A new name also replaces the old one on past ledger lines. If the new name is already
 * another recipient, merge=true is required: their records are then combined under that name.
 *
 * A new department is applied to the person's past ledger lines too (applyToHistory, default
 * true), so everything they hold stays together under ONE department. Pass
 * applyToHistory=false only to change the department offered from now on.
 * Quantities, dates, items and stock levels are never touched - only the department/name text.
 */
export async function updateRecipient(client, id, body = {}) {
  await client.query(LOCK_SQL)
  const cur = await client.query('SELECT * FROM recipients WHERE id = $1 FOR UPDATE', [id])
  if (!cur.rows[0]) throw new HttpError(404, 'Recipient not found')
  const row = cur.rows[0]

  const name = body.name === undefined ? row.name : normName(body.name)
  if (!name) throw new HttpError(400, 'Recipient name is required')
  if (name.length > 200) throw new HttpError(400, 'Recipient name must be 200 characters or fewer')
  let department = body.department === undefined ? row.department : normName(body.department) || null
  if (department && department.length > 120) throw new HttpError(400, 'Department must be 120 characters or fewer')

  if (department && department !== row.department) {
    const d = await client.query(
      'SELECT department FROM recipients WHERE lower(department) = lower($1) AND id <> $2 ORDER BY updated_at DESC LIMIT 1',
      [department, id]
    )
    if (d.rows[0]) department = d.rows[0].department
  }
  const applyToHistory = body.applyToHistory !== false

  const clash = await client.query(
    'SELECT * FROM recipients WHERE lower(name) = lower($1) AND id <> $2 FOR UPDATE',
    [name, id]
  )
  let final = name
  let target = null
  if (clash.rows[0]) {
    if (!body.merge) {
      const err = new HttpError(409, `“${clash.rows[0].name}” is already on the recipient list`)
      err.extra = { code: 'RECIPIENT_EXISTS', existing: mapRecipient(clash.rows[0]) }
      throw err
    }
    target = clash.rows[0]
    final = target.name
  }

  // past ledger lines (any spelling/capitalisation of the old name) move to the final name
  const moved = await client.query(
    `UPDATE transactions SET recipient = $1
     WHERE lower(btrim(recipient)) = lower($2) AND recipient IS DISTINCT FROM $1`,
    [final, row.name]
  )

  if (target) {
    await client.query('DELETE FROM recipients WHERE id = $1', [id])
    if (!target.department && department) {
      await client.query('UPDATE recipients SET department = $1, updated_at = NOW() WHERE id = $2', [department, target.id])
      target.department = department
    }
    // a merged person has one department: the one the surviving record holds
    const mergedDept = target.department || null
    const unified = applyToHistory && mergedDept
      ? await setLedgerDepartment(client, final, mergedDept)
      : 0
    return { recipient: mapRecipient(target), merged: true, ledgerLinesUpdated: moved.rowCount + unified }
  }
  const { rows } = await client.query(
    'UPDATE recipients SET name = $1, department = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
    [final, department, id]
  )
  let departmentLines = 0
  if (department && applyToHistory) departmentLines = await setLedgerDepartment(client, final, department)
  return {
    recipient: mapRecipient(rows[0]),
    merged: false,
    ledgerLinesUpdated: moved.rowCount + departmentLines,
    departmentLinesUpdated: departmentLines,
  }
}

/** Put every ledger line of a person under one department. Text only: no quantity or stock changes. */
async function setLedgerDepartment(client, recipientName, department) {
  const r = await client.query(
    `UPDATE transactions SET department = $2
     WHERE lower(btrim(recipient)) = lower($1) AND department IS DISTINCT FROM $2`,
    [recipientName, department]
  )
  return r.rowCount
}

/**
 * The departments a person's ledger lines are recorded under (with line counts and what is still
 * out). More than one = their history is split. Used by the edit dialog and the "needs fixing" list.
 */
export async function recipientLedgerDepartments(id) {
  const cur = await pool.query('SELECT * FROM recipients WHERE id = $1', [id])
  if (!cur.rows[0]) throw new HttpError(404, 'Recipient not found')
  const { rows } = await pool.query(
    `SELECT COALESCE(NULLIF(btrim(department), ''), '') AS department, COUNT(*)::int AS lines,
            MAX(created_at) AS last_activity
     FROM transactions
     WHERE lower(btrim(recipient)) = lower($1)
     GROUP BY COALESCE(NULLIF(btrim(department), ''), '')
     ORDER BY MAX(created_at) DESC`,
    [cur.rows[0].name]
  )
  // records left in an old department ON PURPOSE (a "leave history" switch) are not a split to repair
  const since = cur.rows[0].department_since ? new Date(cur.rows[0].department_since) : null
  const saved = (cur.rows[0].department || '').toLowerCase()
  const departments = rows.map((r) => ({
    department: r.department,
    lines: r.lines,
    lastActivity: r.last_activity,
    settled: !!since && r.department.toLowerCase() !== saved && new Date(r.last_activity) < since,
  }))
  const active = departments.filter((d) => !d.settled)
  return {
    recipient: mapRecipient(cur.rows[0]),
    departments,
    split: active.length > 1 || (active.length === 1 && active[0].department !== (cur.rows[0].department || '')),
  }
}

/** Everyone whose ledger does not match their saved department (the people to repair). */
export async function listDepartmentConflicts() {
  const { rows } = await pool.query(
    `SELECT r.id, r.name, r.department,
            array_agg(DISTINCT COALESCE(NULLIF(btrim(t.department), ''), '(none)')) AS ledger_departments
     FROM recipients r
     JOIN transactions t ON lower(btrim(t.recipient)) = lower(r.name)
                         AND (r.department_since IS NULL OR t.created_at >= r.department_since)
     GROUP BY r.id, r.name, r.department
     HAVING COUNT(DISTINCT COALESCE(NULLIF(btrim(t.department), ''), '')) > 1
         OR (r.department IS NOT NULL
             AND bool_or(COALESCE(NULLIF(btrim(t.department), ''), '') <> r.department))
     ORDER BY lower(r.name)`
  )
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    department: r.department || '',
    ledgerDepartments: r.ledger_departments,
  }))
}

const mapDept = (r) => ({ name: r.name, people: r.people, ledgerLines: r.ledger_lines })

/**
 * Every department in use, with how many saved people list it and how many ledger lines carry it.
 * Departments are grouped case-insensitively (the same rule used everywhere else), shown under the
 * most recently used spelling. Admin screens only.
 */
export async function listDepartments() {
  const { rows } = await pool.query(
    `WITH d AS (
       SELECT btrim(department) AS dept, 1 AS people, 0 AS lines, updated_at AS seen
       FROM recipients WHERE btrim(COALESCE(department, '')) <> ''
       UNION ALL
       SELECT btrim(department), 0, 1, created_at
       FROM transactions WHERE btrim(COALESCE(department, '')) <> ''
     )
     SELECT (array_agg(dept ORDER BY seen DESC))[1] AS name,
            SUM(people)::int AS people, SUM(lines)::int AS ledger_lines
     FROM d GROUP BY lower(dept) ORDER BY lower((array_agg(dept ORDER BY seen DESC))[1])`
  )
  return rows.map(mapDept)
}

/**
 * Rename a department for everyone in it at once.
 *  - every saved person in it moves to the new name (their "usual department");
 *  - every past issue/return line recorded under it is relabelled too, so what people hold stays
 *    together (applyToHistory=false changes only the pick-list from now on);
 *  - if the new name is already another department, merge=true is required: both are then combined
 *    under the existing department's spelling (the 409 reply says how many people are involved);
 *  - changing only the capitalisation/spacing of the same department is a plain rename.
 * Text labels only: quantities, items, dates and stock levels are never touched. One transaction,
 * so it is all-or-nothing, and it takes the same lock as every other recipient writer.
 */
export async function renameDepartment(client, body = {}) {
  // `from` is matched exactly as stored (trimmed only): the list shows stored text, which may hold odd inner spacing
  const from = String(body.from ?? '').trim()
  let to = normName(body.to)
  if (!from) throw new HttpError(400, 'Department to rename is required')
  if (!to) throw new HttpError(400, 'New department name is required')
  if (to.length > 120) throw new HttpError(400, 'Department must be 120 characters or fewer')
  const applyToHistory = body.applyToHistory !== false

  await client.query(LOCK_SQL)

  const people = await client.query(
    'SELECT id, name, department FROM recipients WHERE lower(btrim(department)) = lower($1) FOR UPDATE',
    [from]
  )
  const ledger = await client.query(
    `SELECT COUNT(*)::int AS n FROM transactions WHERE lower(btrim(department)) = lower($1)`,
    [from]
  )
  if (people.rowCount === 0 && ledger.rows[0].n === 0) throw new HttpError(404, 'Department not found')

  const sameDept = from.toLowerCase() === to.toLowerCase()
  let merged = false
  if (!sameDept) {
    const clash = await client.query(
      `SELECT dept, SUM(n)::int AS n FROM (
         SELECT btrim(department) AS dept, COUNT(*) AS n FROM recipients WHERE lower(btrim(department)) = lower($1) GROUP BY 1
         UNION ALL
         SELECT btrim(department), COUNT(*) FROM transactions WHERE lower(btrim(department)) = lower($1) GROUP BY 1
       ) x GROUP BY dept ORDER BY SUM(n) DESC`,
      [to]
    )
    if (clash.rowCount > 0) {
      if (!body.merge) {
        const err = new HttpError(409, `“${clash.rows[0].dept}” is already a department`)
        err.extra = { code: 'DEPARTMENT_EXISTS', existing: { name: clash.rows[0].dept } }
        throw err
      }
      // re-use the existing spelling, so "plumbing" and "Plumbing" never split
      const saved = await client.query(
        `SELECT department FROM recipients WHERE lower(btrim(department)) = lower($1) ORDER BY updated_at DESC LIMIT 1`,
        [to]
      )
      to = saved.rows[0]?.department?.trim() || clash.rows[0].dept
      merged = true
    }
  }

  const movedPeople = await client.query(
    `UPDATE recipients SET department = $2, updated_at = NOW()
     WHERE lower(btrim(department)) = lower($1) AND department IS DISTINCT FROM $2
     RETURNING id, name, department`,
    [from, to]
  )
  const linesByPerson = new Map()
  let ledgerLines = 0
  if (applyToHistory) {
    const moved = await client.query(
      `UPDATE transactions SET department = $2
       WHERE lower(btrim(department)) = lower($1) AND department IS DISTINCT FROM $2
       RETURNING recipient`,
      [from, to]
    )
    ledgerLines = moved.rowCount
    for (const r of moved.rows) {
      const k = normName(r.recipient).toLowerCase()
      linesByPerson.set(k, (linesByPerson.get(k) || 0) + 1)
    }
  }

  // everyone affected (named in the audit entry the route writes)
  const affected = new Map(movedPeople.rows.map((p) => [p.name.toLowerCase(), p]))
  if (linesByPerson.size) {
    const named = await client.query('SELECT id, name FROM recipients WHERE lower(name) = ANY($1::text[])', [
      [...linesByPerson.keys()],
    ])
    for (const p of named.rows) if (!affected.has(p.name.toLowerCase())) affected.set(p.name.toLowerCase(), p)
  }
  return {
    department: to,
    merged,
    people: [...affected.values()].map((p) => p.name),
    peopleUpdated: movedPeople.rowCount,
    ledgerLinesUpdated: ledgerLines,
  }
}

/**
 * Fold several departments into one, all or nothing (call inside a transaction). Each follows the same rules as
 * renameDepartment with merge=true.
 */
export async function mergeDepartments(client, { into, from, applyToHistory } = {}) {
  const target = String(into ?? '').trim()
  const keep = normName(target)
  const sources = Array.isArray(from) ? from.map((n) => String(n ?? '').trim()) : []
  if (!keep || !sources.length || sources.some((n) => !n)) {
    throw new HttpError(400, 'Choose the department to keep and at least one to merge into it')
  }
  if (sources.length > 100) throw new HttpError(400, 'Merge at most 100 departments at a time')
  await client.query(LOCK_SQL)

  // the kept name too, when it has stray inner spaces: it is tidied along with the rest
  const todo = new Map([target, ...sources].map((n) => [n.toLowerCase(), n]))
  todo.delete(keep.toLowerCase())
  if (!todo.size) throw new HttpError(400, 'Choose at least one different department to merge')

  const exists = await client.query(
    `SELECT 1 FROM recipients WHERE lower(btrim(department)) = lower($1)
     UNION ALL SELECT 1 FROM transactions WHERE lower(btrim(department)) = lower($1) LIMIT 1`,
    [target]
  )
  if (!exists.rows.length) throw new HttpError(404, 'This department no longer exists. Refresh and try again.')

  let department = keep
  let peopleUpdated = 0
  let ledgerLinesUpdated = 0
  const people = new Set()
  for (const name of todo.values()) {
    const res = await renameDepartment(client, { from: name, to: keep, merge: true, applyToHistory })
    department = res.department
    peopleUpdated += res.peopleUpdated
    ledgerLinesUpdated += res.ledgerLinesUpdated
    res.people.forEach((p) => people.add(p))
  }
  const mergedNames = sources.filter((n) => n.toLowerCase() !== target.toLowerCase())
  return { department, mergedNames, people: [...people], peopleUpdated, ledgerLinesUpdated }
}

/**
 * Every saved person with how many ledger lines carry their name (all sites), A-Z. Admin screens only.
 */
export async function listPeople() {
  const { rows } = await pool.query(
    `SELECT r.id, r.name, r.department, COALESCE(c.n, 0)::int AS lines
     FROM recipients r
     LEFT JOIN (
       SELECT lower(btrim(recipient)) AS k, COUNT(*) AS n
       FROM transactions WHERE recipient IS NOT NULL GROUP BY 1
     ) c ON c.k = lower(r.name)
     ORDER BY lower(r.name), r.name`
  )
  return rows.map((r) => ({ id: r.id, name: r.name, department: r.department || '', lines: r.lines }))
}

/**
 * Fold duplicate people into ONE person: body = { intoId, fromIds: [...], applyToHistory? }.
 *  - every past issue/return line under a "from" name is relabelled with the kept person's name, so
 *    what they hold stays together and outstanding balances add up under one name;
 *  - the "from" people are removed from the pick-list;
 *  - the kept person's department wins (if they have none, the first "from" person's is used), and
 *    unless applyToHistory=false all their past lines are filed under it too (one person, one department).
 * Text labels only: quantities, items, dates and stock levels are never touched. One transaction,
 * the same lock as every other recipient writer; one audit row per merged person.
 */
export async function mergeRecipients(client, body = {}) {
  const intoId = body.intoId
  const fromIds = [...new Set(Array.isArray(body.fromIds) ? body.fromIds : [])].filter((id) => id !== intoId)
  if (!isUuid(intoId)) throw new HttpError(400, 'Choose the person to keep')
  if (!fromIds.length) throw new HttpError(400, 'Choose at least one other person to merge into them')
  if (fromIds.length > 50) throw new HttpError(400, 'Merge at most 50 people at a time')
  if (!fromIds.every(isUuid)) throw new HttpError(400, 'Invalid person selected')
  const applyToHistory = body.applyToHistory !== false

  await client.query(LOCK_SQL)
  const found = await client.query('SELECT * FROM recipients WHERE id = ANY($1::uuid[]) ORDER BY created_at FOR UPDATE', [
    [intoId, ...fromIds],
  ])
  const target = found.rows.find((r) => r.id === intoId)
  const sources = found.rows.filter((r) => r.id !== intoId)
  if (!target || sources.length !== fromIds.length) {
    throw new HttpError(404, 'One of the selected people no longer exists. Reload the list and try again.')
  }

  // past ledger lines under each source's spelling move to the kept person's name
  let movedTotal = 0
  for (const s of sources) {
    const r = await client.query(
      `UPDATE transactions SET recipient = $1
       WHERE lower(btrim(recipient)) = lower($2) AND recipient IS DISTINCT FROM $1`,
      [target.name, s.name]
    )
    movedTotal += r.rowCount
  }

  await client.query('DELETE FROM recipients WHERE id = ANY($1::uuid[])', [sources.map((s) => s.id)])

  const department = target.department || sources.find((s) => s.department)?.department || null
  if (department && department !== target.department) {
    await client.query('UPDATE recipients SET department = $1, updated_at = NOW() WHERE id = $2', [department, target.id])
  } else {
    await client.query('UPDATE recipients SET updated_at = NOW() WHERE id = $1', [target.id])
  }
  const unified = applyToHistory && department ? await setLedgerDepartment(client, target.name, department) : 0

  return {
    recipient: mapRecipient({ ...target, department }),
    merged: sources.length,
    ledgerLinesUpdated: movedTotal + unified,
    departmentLinesUpdated: unified,
  }
}
