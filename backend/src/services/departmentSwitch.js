/**
 * Switch people to another department - one person or a whole team - in one safe step.
 *
 * Why a dedicated flow: stock a person holds is tracked per (item + person + DEPARTMENT), and returns look
 * for the open issue under the department they are booked with. So a person can only change department
 * together with their records; moving just the label and leaving the history behind would strand
 * everything they still hold. This flow therefore always keeps "one person, one department":
 *   - the saved person moves to the new department (new issues are offered it automatically);
 *   - by default every past issue / return line of that person is filed under it too (text label only:
 *     quantities, items, dates, events and stock levels are NEVER touched);
 *   - or, with applyToHistory = false, the past records STAY under the old department (reports of that
 *     department keep showing them) and only new records follow the new one. This is refused while the person
 *     still holds reusable items or kits, because their return is booked under the department of the issue.
 *     The moment is remembered (recipients.department_since) so the older records are not reported as a split
 *     that needs repair.
 *
 * Safety
 *   - preview first (read-only): who is affected, how many records move, what they still hold, whether the
 *     department is new or looks like a mistyped copy of an existing one;
 *   - all-or-nothing in the caller's transaction, under the same advisory lock as every other recipient
 *     writer (issues, renames, merges), so nothing can interleave;
 *   - `expected` (what the screen showed as each person's current department) stops a stale screen from
 *     overwriting a change somebody else just made;
 *   - the result carries what is needed to take the switch back exactly (undo), which is refused once the
 *     person has had any new activity since.
 * Same spelling rule as everywhere else: an existing department is re-used with its saved capitalisation.
 */
import { pool } from '../db/pool.js'
import { HttpError } from './kits.js'
import { isUuid } from '../middleware/validate.js'
import { LOCK_SQL, normName } from './recipients.js'
import { findDuplicateDepartments } from './duplicateNames.js'
import { QTY_EPSILON } from './itemUnits.js'

export const MAX_SWITCH_PEOPLE = 50
/** Above this many moved records the exact-undo payload is left out (the switch itself is unaffected). */
export const MAX_UNDO_LINES = 5000
export const UNDO_WINDOW_MS = 10 * 60 * 1000

const same = (a, b) => normName(a).toLowerCase() === normName(b).toLowerCase()

function readIds(value) {
  const ids = [...new Set(Array.isArray(value) ? value : [])]
  if (!ids.length) throw new HttpError(400, 'Choose at least one person')
  if (ids.length > MAX_SWITCH_PEOPLE) throw new HttpError(400, `Switch at most ${MAX_SWITCH_PEOPLE} people at a time`)
  if (!ids.every(isUuid)) throw new HttpError(400, 'Invalid person selected')
  return ids.sort() // a fixed order, so concurrent requests cannot deadlock
}

function readDepartment(value) {
  const department = normName(value)
  if (!department) throw new HttpError(400, 'Choose the department to switch to')
  if (department.length > 120) throw new HttpError(400, 'Department must be 120 characters or fewer')
  return department
}

/**
 * The spelling to file under: a department that already exists keeps its saved spelling (any capitalisation /
 * spacing the admin typed is ignored), otherwise the typed name is used. `isNew` = nobody and no record has it yet.
 */
async function resolveDepartment(db, typed) {
  const saved = await db.query(
    `SELECT btrim(department) AS dept FROM recipients
     WHERE lower(btrim(department)) = lower($1) ORDER BY updated_at DESC LIMIT 1`,
    [typed]
  )
  if (saved.rows[0]) return { department: saved.rows[0].dept, isNew: false }
  const ledger = await db.query(
    `SELECT btrim(department) AS dept FROM transactions
     WHERE lower(btrim(department)) = lower($1) ORDER BY created_at DESC LIMIT 1`,
    [typed]
  )
  if (ledger.rows[0]) return { department: ledger.rows[0].dept, isNew: false }
  return { department: typed, isNew: true }
}

/** Existing departments that look like the typed (new) one - "Kitchn" vs "Kitchen", "IT" vs "IT Dept". */
async function lookalikes(db, department) {
  const { rows } = await db.query(
    `SELECT (array_agg(d ORDER BY seen DESC))[1] AS name FROM (
       SELECT btrim(department) AS d, updated_at AS seen FROM recipients WHERE btrim(COALESCE(department, '')) <> ''
       UNION ALL
       SELECT btrim(department), created_at FROM transactions WHERE btrim(COALESCE(department, '')) <> ''
     ) x GROUP BY lower(d)`
  )
  const groups = findDuplicateDepartments([{ name: department }, ...rows.map((r) => ({ name: r.name }))])
  return groups
    .filter((g) => g.names.includes(department))
    .flatMap((g) => g.names.filter((n) => n !== department))
    .slice(0, 5)
}

/** Still-out stock a person is expected to bring back (reusable items and kits), per person name (lower-case). */
async function heldByName(db, names) {
  if (!names.length) return new Map()
  const { rows } = await db.query(
    `SELECT k AS name, COUNT(*)::int AS held FROM (
       SELECT lower(btrim(t.recipient)) AS k, t.item_id, t.component_id
       FROM transactions t JOIN items i ON i.id = t.item_id
       WHERE lower(btrim(t.recipient)) = ANY($1::text[]) AND i.item_type IN ('reusable', 'kit')
       GROUP BY lower(btrim(t.recipient)), t.item_id, t.component_id, COALESCE(t.department, '')
       HAVING SUM(CASE WHEN t.type = 'issue' THEN t.quantity ELSE 0 END)
            - SUM(CASE WHEN t.type = 'return' THEN t.quantity ELSE 0 END) > $2
     ) g GROUP BY k`,
    [names, QTY_EPSILON]
  )
  return new Map(rows.map((r) => [r.name, r.held]))
}

/**
 * Read-only: what switching these people to `department` would do. Never writes.
 * -> { department, isNew, lookalikes[], peopleAlreadyThere, people:[{ id, name, department, lines, linesToMove,
 *      held, unchanged }], totals:{ people, unchanged, linesToMove, held } }
 */
export async function previewDepartmentSwitch({ ids, department, applyToHistory }, db = pool) {
  const moveHistory = applyToHistory !== false
  const wanted = readIds(ids)
  const typed = readDepartment(department)
  const found = await db.query('SELECT id, name, department FROM recipients WHERE id = ANY($1::uuid[])', [wanted])
  if (found.rowCount !== wanted.length) {
    throw new HttpError(404, 'One of the selected people no longer exists. Reload the list and try again.')
  }
  const target = await resolveDepartment(db, typed)
  const names = found.rows.map((r) => r.name.toLowerCase())
  const counts = await db.query(
    `SELECT lower(btrim(recipient)) AS k, COUNT(*)::int AS lines,
            COUNT(*) FILTER (WHERE department IS DISTINCT FROM $2)::int AS to_move
     FROM transactions WHERE lower(btrim(recipient)) = ANY($1::text[]) GROUP BY 1`,
    [names, target.department]
  )
  const byName = new Map(counts.rows.map((r) => [r.k, r]))
  const held = await heldByName(db, names)
  const there = await db.query(
    'SELECT COUNT(*)::int AS n FROM recipients WHERE lower(btrim(department)) = lower($1) AND id <> ALL($2::uuid[])',
    [target.department, wanted]
  )
  const people = found.rows
    .map((r) => {
      const c = byName.get(r.name.toLowerCase())
      const linesToMove = moveHistory ? c?.to_move || 0 : 0
      return {
        id: r.id,
        name: r.name,
        department: r.department || '',
        lines: c?.lines || 0,
        linesToMove,
        held: held.get(r.name.toLowerCase()) || 0,
        staying: moveHistory ? 0 : c?.to_move || 0, // records left in their old department
        // exactly what switchDepartment would treat as "nothing to do"
        unchanged: (r.department || '') === target.department && (!moveHistory || (c?.to_move || 0) === 0),
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    department: target.department,
    isNew: target.isNew,
    lookalikes: target.isNew ? await lookalikes(db, target.department) : [],
    peopleAlreadyThere: there.rows[0].n,
    applyToHistory: moveHistory,
    people,
    canLeaveHistory: !people.some((p) => !p.unchanged && p.held > 0),
    totals: {
      people: people.length,
      unchanged: people.filter((p) => p.unchanged).length,
      linesToMove: people.reduce((n, p) => n + p.linesToMove, 0),
      linesStaying: people.reduce((n, p) => n + (p.unchanged ? 0 : p.staying), 0),
      held: people.reduce((n, p) => n + (p.unchanged ? 0 : p.held), 0),
    },
  }
}

/**
 * Switch people to a department. Call inside withTransaction().
 * body = { ids[], department, applyToHistory?: boolean (default true), expected?: [{ id, department }] }
 * -> { department, people:[{ id, name, previousDepartment, linesUpdated, changed }], changed, linesUpdated, switchedAt, undo }
 * `undo` = { switchedAt, moves:[{ id, to, previousDepartment, groups:[{ department, ids[] }] }] } or null when it would be too large.
 */
export async function switchDepartment(client, body = {}) {
  const wanted = readIds(body.ids)
  const typed = readDepartment(body.department)
  const moveHistory = body.applyToHistory !== false

  await client.query(LOCK_SQL)
  const found = await client.query('SELECT * FROM recipients WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [wanted])
  if (found.rowCount !== wanted.length) {
    throw new HttpError(404, 'One of the selected people no longer exists. Reload the list and try again.')
  }
  if (Array.isArray(body.expected)) {
    for (const e of body.expected) {
      const row = found.rows.find((r) => r.id === e?.id)
      if (row && !same(row.department, e.department)) {
        throw new HttpError(409, `“${row.name}” was moved to another department by someone else. Reload and try again.`)
      }
    }
  }

  const target = await resolveDepartment(client, typed)
  const department = target.department
  const switchedAt = (await client.query('SELECT NOW() AS now')).rows[0].now

  if (!moveHistory) {
    // what is still out is returned under the department of its issue: it must move with the person
    const holding = found.rows.filter((r) => (r.department || '') !== department)
    const held = await heldByName(client, holding.map((r) => r.name.toLowerCase()))
    const stuck = holding.filter((r) => (held.get(r.name.toLowerCase()) || 0) > 0)
    if (stuck.length) {
      const err = new HttpError(
        409,
        `${stuck.slice(0, 3).map((r) => `“${r.name}”`).join(', ')}${stuck.length > 3 ? ` and ${stuck.length - 3} more` : ''} still ${stuck.length === 1 ? 'has' : 'have'} items out. `
        + 'Their records must move with them so returns keep working.'
      )
      err.extra = { code: 'HOLDING_STOCK', people: stuck.map((r) => r.name) }
      throw err
    }
  }

  const people = []
  const moves = []
  let linesUpdated = 0
  let undoLines = 0
  for (const r of found.rows) {
    const lines = moveHistory
      ? await client.query(
        `SELECT id, department FROM transactions
         WHERE lower(btrim(recipient)) = lower($1) AND department IS DISTINCT FROM $2 ORDER BY id FOR UPDATE`,
        [r.name, department]
      )
      : { rows: [], rowCount: 0 }
    const deptChanged = (r.department || '') !== department // also true for a capitalisation / spacing tidy-up
    if (lines.rowCount) {
      await client.query('UPDATE transactions SET department = $2 WHERE id = ANY($1::uuid[])', [
        lines.rows.map((l) => l.id),
        department,
      ])
    }
    if (deptChanged) {
      // moving history = one clean history (no marker); leaving it = remember from when the new department counts
      await client.query('UPDATE recipients SET department = $1, department_since = $3, updated_at = NOW() WHERE id = $2', [
        department, r.id, moveHistory ? null : switchedAt,
      ])
    }
    const changed = deptChanged || lines.rowCount > 0
    people.push({
      id: r.id,
      name: r.name,
      previousDepartment: r.department || '',
      linesUpdated: lines.rowCount,
      changed,
    })
    linesUpdated += lines.rowCount
    if (changed) {
      const groups = new Map()
      for (const l of lines.rows) {
        const k = l.department === null ? '\u0000null' : l.department
        if (!groups.has(k)) groups.set(k, { department: l.department, ids: [] })
        groups.get(k).ids.push(l.id)
      }
      undoLines += lines.rowCount
      moves.push({
        id: r.id, to: department, previousDepartment: r.department || null,
        previousSince: r.department_since || null, groups: [...groups.values()],
      })
    }
  }
  return {
    department,
    people,
    changed: people.filter((p) => p.changed).length,
    applyToHistory: moveHistory,
    linesUpdated,
    switchedAt,
    undo: moves.length && undoLines <= MAX_UNDO_LINES ? { switchedAt, moves } : null,
  }
}

/**
 * Take a switch back exactly (each record returns to the department it had). Refused - nothing written - when
 * it is too late or anything moved on since: a person changed department again, was renamed or merged, had new
 * activity, or a record no longer carries the switched-to department.
 */
export async function undoDepartmentSwitch(client, body = {}) {
  const switchedAt = new Date(body.switchedAt)
  if (Number.isNaN(switchedAt.getTime())) throw new HttpError(400, 'Nothing to undo')
  if (Date.now() - switchedAt.getTime() > UNDO_WINDOW_MS) {
    throw new HttpError(409, 'It is too late to undo this switch. Switch the person back instead.')
  }
  const moves = Array.isArray(body.moves) ? body.moves : []
  if (!moves.length || moves.length > MAX_SWITCH_PEOPLE) throw new HttpError(400, 'Nothing to undo')
  for (const m of moves) {
    if (!m || !isUuid(m.id) || !normName(m.to) || !Array.isArray(m.groups)) throw new HttpError(400, 'Nothing to undo')
    if (m.previousSince != null && Number.isNaN(new Date(m.previousSince).getTime())) throw new HttpError(400, 'Nothing to undo')
    for (const g of m.groups) {
      if (!Array.isArray(g.ids) || !g.ids.every(isUuid) || (g.department != null && typeof g.department !== 'string')) {
        throw new HttpError(400, 'Nothing to undo')
      }
    }
  }
  const ids = [...new Set(moves.map((m) => m.id))].sort()

  await client.query(LOCK_SQL)
  const found = await client.query('SELECT * FROM recipients WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids])
  const stale = () => new HttpError(409, 'This switch can no longer be undone because things have changed since. Switch the person back instead.')
  if (found.rowCount !== ids.length) throw stale()

  const restored = []
  for (const m of moves) {
    const r = found.rows.find((x) => x.id === m.id)
    if (!same(r.department, m.to)) throw stale()
    const fresh = await client.query(
      // +1 ms: the switch time travelled as JSON (milliseconds) while the column keeps microseconds
      `SELECT 1 FROM transactions WHERE lower(btrim(recipient)) = lower($1)
         AND created_at > $2::timestamptz + interval '1 millisecond' LIMIT 1`,
      [r.name, switchedAt]
    )
    if (fresh.rowCount) throw stale()
    let lines = 0
    for (const g of m.groups) {
      if (!g.ids.length) continue
      const res = await client.query(
        `UPDATE transactions SET department = $3
         WHERE id = ANY($1::uuid[]) AND lower(btrim(recipient)) = lower($4) AND department = $2`,
        [g.ids, r.department, g.department ?? null, r.name]
      )
      if (res.rowCount !== g.ids.length) throw stale() // all-or-nothing: the caller's transaction rolls back
      lines += res.rowCount
    }
    await client.query('UPDATE recipients SET department = $1, department_since = $3, updated_at = NOW() WHERE id = $2', [
      normName(m.previousDepartment) || null,
      r.id,
      m.previousSince ? new Date(m.previousSince) : null,
    ])
    restored.push({ id: r.id, name: r.name, from: r.department, to: normName(m.previousDepartment), linesRestored: lines })
  }
  return { people: restored, linesRestored: restored.reduce((n, p) => n + p.linesRestored, 0) }
}
