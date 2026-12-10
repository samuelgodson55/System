/**
 * User management (admin only): list accounts, create them, change a role, reset a password, remove one.
 *
 * Safeguards:
 *  - every change needs the acting admin's own password again (a left-open session can't be used to
 *    mint admins or lock people out);
 *  - an admin can't change their own role or remove themselves, and the last admin can never be
 *    demoted or removed, so the system can't end up without an administrator;
 *  - temporary passwords are random, shown once, and must be changed at first sign-in;
 *  - a reset, role change or removal signs the affected account out everywhere (token_version);
 *  - every change is written to the API log ("[security] …") AND to the audit trail (services/audit.js), in the same
 *    transaction as the change, never including a password. A wrong confirmation password is recorded too.
 */
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { query, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { rateLimit } from '../middleware/rateLimit.js'
import { uuidParam, isUuid } from '../middleware/validate.js'
import { HttpError } from '../services/kits.js'
import {
  USERNAME_RE, ROLES, BCRYPT_COST, passwordProblem, generateTempPassword, auditLog,
} from '../services/accounts.js'
import { recordAudit, recordAuditBestEffort, diffFields, listFields } from '../services/audit.js'

const router = Router()
router.use(authenticate, requireAdmin)
router.param('id', uuidParam)

const mapUser = (r) => ({
  id: r.id,
  username: r.username,
  name: r.name,
  role: r.role,
  mustChangePassword: r.must_change_password,
  createdAt: r.created_at,
  siteId: r.site_id || null,
  siteName: r.site_name || null,
})

// every user read/write returns the site name too
const USER_OUT = `id, username, name, role, must_change_password, created_at, site_id,
  (SELECT s.name FROM sites s WHERE s.id = users.site_id) AS site_name`

/** A staff account must belong to a real site. Returns the site id, or throws a 400. */
async function resolveStaffSite(db, siteId) {
  if (!isUuid(siteId)) throw new HttpError(400, 'Choose the site this staff member works at')
  const { rows } = await db.query('SELECT id FROM sites WHERE id = $1', [siteId])
  if (!rows.length) throw new HttpError(400, 'That site does not exist')
  return rows[0].id
}

function fail(res, e, fallback) {
  if (e instanceof HttpError) return res.status(e.status).json({ error: e.message })
  if (e?.code === '23505') return res.status(409).json({ error: 'That username is already taken' })
  console.error(e)
  return res.status(500).json({ error: fallback })
}

// Wrong confirmation passwords are limited (a correct one clears the counter, so normal use is never slowed).
const confirmLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  key: (req) => `confirm|${req.user.id}`,
})

/** Checks the acting admin's password (body.adminPassword). Throws HttpError when missing or wrong. */
async function confirmActingAdmin(req) {
  const pw = typeof req.body?.adminPassword === 'string' ? req.body.adminPassword : ''
  if (!pw) throw new HttpError(400, 'Enter your own password to confirm this change')
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id])
  if (!rows.length || !(await bcrypt.compare(pw, rows[0].password_hash))) {
    await recordAuditBestEffort(req, {
      action: 'user.confirm_failed', outcome: 'failure', entityType: 'user',
      summary: `Wrong password entered while confirming an account change (${req.method} ${req.baseUrl}${req.path === '/' ? '' : req.path})`,
    })
    throw new HttpError(403, 'Your password is incorrect')
  }
  confirmLimiter.reset(`confirm|${req.user.id}`)
}

const cleanName = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()

/** Locks and counts admins inside a transaction (stops two simultaneous demotions both succeeding). */
async function adminCountLocked(client) {
  const { rows } = await client.query("SELECT id FROM users WHERE role = 'admin' FOR UPDATE")
  return rows.length
}

// GET /api/users
router.get('/', async (_req, res) => {
  try {
    const { rows } = await query(
      `SELECT ${USER_OUT} FROM users ORDER BY lower(name), username`
    )
    res.json(rows.map(mapUser))
  } catch (e) {
    fail(res, e, 'Failed to load users')
  }
})

/**
 * POST /api/users { username, name, role?, password?, adminPassword }
 * No password given → a random temporary one is generated. Either way the person must change it at first sign-in.
 * Responds with `temporaryPassword` ONCE.
 */
router.post('/', confirmLimiter, async (req, res) => {
  try {
    await confirmActingAdmin(req)
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : ''
    const name = cleanName(req.body?.name)
    const role = req.body?.role ?? 'staff'
    if (!USERNAME_RE.test(username)) {
      return res.status(400).json({ error: 'Username must be 3–50 characters: letters, numbers, dot, dash or underscore' })
    }
    if (!name) return res.status(400).json({ error: 'Name is required' })
    if (name.length > 120) return res.status(400).json({ error: 'Name must be 120 characters or fewer' })
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Role must be admin, manager or staff' })
    const supplied = typeof req.body?.password === 'string' && req.body.password !== ''
    if (supplied) {
      const problem = passwordProblem(req.body.password)
      if (problem) return res.status(400).json({ error: problem })
    }
    const temporaryPassword = supplied ? req.body.password : generateTempPassword()
    const hash = await bcrypt.hash(temporaryPassword, BCRYPT_COST)
    const { rows: taken } = await query('SELECT 1 FROM users WHERE lower(username) = lower($1)', [username])
    if (taken.length) return res.status(409).json({ error: 'That username is already taken' })
    // staff are tied to exactly one site; admins and managers are not (they switch between sites)
    const siteId = role === 'staff' ? await resolveStaffSite({ query }, req.body?.siteId) : null
    const rows = await withTransaction(async (client) => {
      const { rows: made } = await client.query(
        `INSERT INTO users (username, password_hash, name, role, must_change_password, site_id)
         VALUES ($1,$2,$3,$4,TRUE,$5)
         RETURNING ${USER_OUT}`,
        [username, hash, name, role, siteId]
      )
      await recordAudit(client, req, {
        action: 'user.created', entityType: 'user', entityId: made[0].id, entityLabel: `${name} (@${username})`,
        summary: `Created the ${role} account "${username}" (${name})`,
        details: { role, site: made[0].site_name || 'All sites', passwordChosenByAdmin: supplied },
      })
      return made
    })
    auditLog(req.user.username, `created ${role} account`, username)
    res.status(201).json({ user: mapUser(rows[0]), temporaryPassword })
  } catch (e) {
    fail(res, e, 'Failed to create user')
  }
})

/** PUT /api/users/:id { role?, name?, siteId?, adminPassword } – change a role, display name and/or (staff) site. */
router.put('/:id', confirmLimiter, async (req, res) => {
  try {
    await confirmActingAdmin(req)
    const wantsRole = req.body?.role !== undefined
    const wantsName = req.body?.name !== undefined
    const wantsSite = req.body?.siteId !== undefined
    if (!wantsRole && !wantsName && !wantsSite) return res.status(400).json({ error: 'Nothing to change' })
    if (wantsRole && !ROLES.includes(req.body.role)) return res.status(400).json({ error: 'Role must be admin, manager or staff' })
    const name = wantsName ? cleanName(req.body.name) : null
    if (wantsName && (!name || name.length > 120)) {
      return res.status(400).json({ error: 'Name is required (120 characters at most)' })
    }
    const saved = await withTransaction(async (client) => {
      const admins = await adminCountLocked(client)
      const { rows } = await client.query(
        `SELECT id, username, name, role, site_id, (SELECT s.name FROM sites s WHERE s.id = users.site_id) AS site_name
         FROM users WHERE id = $1 FOR UPDATE`,
        [req.params.id]
      )
      const cur = rows[0]
      if (!cur) throw new HttpError(404, 'User not found')
      const roleChanges = wantsRole && req.body.role !== cur.role
      const nextRole = roleChanges ? req.body.role : cur.role
      // staff need a site (the one given, else the one they already have); admins and managers have none
      // (a plain rename of a staff account that has no site yet must still work, so a site is only
      // demanded when the site or the role is actually being changed)
      let nextSite = null
      if (nextRole === 'staff') {
        nextSite = wantsSite || roleChanges
          ? await resolveStaffSite(client, wantsSite ? req.body.siteId : cur.site_id)
          : cur.site_id || null
      }
      const siteChanges = (nextSite || null) !== (cur.site_id || null)
      if (roleChanges) {
        if (cur.id === req.user.id) {
          throw new HttpError(409, "You can't change your own role. Ask another admin to do it.")
        }
        if (cur.role === 'admin' && admins <= 1) {
          throw new HttpError(409, 'This is the only admin, so it cannot be demoted.')
        }
      }
      const { rows: out } = await client.query(
        `UPDATE users SET role = $1, name = COALESCE($2, name), site_id = $5,
           token_version = token_version + $3::int
         WHERE id = $4
         RETURNING ${USER_OUT}`,
        [nextRole, name, roleChanges || siteChanges ? 1 : 0, cur.id, nextSite]
      )
      const changes = diffFields(
        { role: cur.role, name: cur.name, site: cur.role === 'staff' ? cur.site_name : 'All sites' },
        { role: out[0].role, name: out[0].name, site: out[0].role === 'staff' ? out[0].site_name : 'All sites' },
        ['role', 'name', 'site'],
        { role: 'Role', name: 'Name', site: 'Site' }
      )
      if (Object.keys(changes).length) {
        await recordAudit(client, req, {
          action: 'user.updated', entityType: 'user', entityId: cur.id, entityLabel: `${out[0].name} (@${cur.username})`,
          summary: roleChanges
            ? `Changed the role of "${cur.username}" from ${cur.role} to ${out[0].role}`
            : `Changed ${listFields(changes).toLowerCase()} of the account "${cur.username}"`,
          changes,
          details: roleChanges || siteChanges ? { signedOutEverywhere: true } : null,
        })
      }
      if (roleChanges) auditLog(req.user.username, `changed role ${cur.role} → ${req.body.role} for`, cur.username)
      if (siteChanges) auditLog(req.user.username, 'changed the site of', cur.username)
      if (!roleChanges && !siteChanges) auditLog(req.user.username, 'renamed account', cur.username)
      return out[0]
    })
    res.json({ user: mapUser(saved) })
  } catch (e) {
    fail(res, e, 'Failed to update user')
  }
})

/**
 * POST /api/users/:id/reset-password { adminPassword, newPassword? }
 * Sets a temporary password (random when none is given). The person is signed out everywhere and must
 * choose their own password at next sign-in. Resetting your OWN password is done from My profile.
 */
router.post('/:id/reset-password', confirmLimiter, async (req, res) => {
  try {
    await confirmActingAdmin(req)
    if (req.params.id === req.user.id) {
      return res.status(400).json({ error: 'Use My profile to change your own password' })
    }
    const supplied = typeof req.body?.newPassword === 'string' && req.body.newPassword !== ''
    if (supplied) {
      const problem = passwordProblem(req.body.newPassword, 'Temporary password')
      if (problem) return res.status(400).json({ error: problem })
    }
    const temporaryPassword = supplied ? req.body.newPassword : generateTempPassword()
    const hash = await bcrypt.hash(temporaryPassword, BCRYPT_COST)
    const rows = await withTransaction(async (client) => {
      const { rows: done } = await client.query(
        `UPDATE users SET password_hash = $1, must_change_password = TRUE, token_version = token_version + 1
         WHERE id = $2 RETURNING id, username, name`,
        [hash, req.params.id]
      )
      if (done.length) {
        await recordAudit(client, req, {
          action: 'user.password_reset', entityType: 'user', entityId: done[0].id, entityLabel: `${done[0].name} (@${done[0].username})`,
          summary: `Reset the password of "${done[0].username}" (temporary password issued)`,
          details: { passwordChosenByAdmin: supplied, signedOutEverywhere: true, mustChangeAtNextSignIn: true },
        })
      }
      return done
    })
    if (!rows.length) return res.status(404).json({ error: 'User not found' })
    auditLog(req.user.username, 'reset the password of', rows[0].username)
    res.json({ temporaryPassword, username: rows[0].username })
  } catch (e) {
    fail(res, e, 'Failed to reset password')
  }
})

/** DELETE /api/users/:id { adminPassword } – remove an account. Past stock records keep the person's name as text. */
router.delete('/:id', confirmLimiter, async (req, res) => {
  try {
    await confirmActingAdmin(req)
    await withTransaction(async (client) => {
      const admins = await adminCountLocked(client)
      const { rows } = await client.query('SELECT id, username, name, role FROM users WHERE id = $1 FOR UPDATE', [req.params.id])
      const cur = rows[0]
      if (!cur) throw new HttpError(404, 'User not found')
      if (cur.id === req.user.id) throw new HttpError(409, "You can't remove your own account.")
      if (cur.role === 'admin' && admins <= 1) throw new HttpError(409, 'This is the only admin and cannot be removed.')
      await client.query('DELETE FROM users WHERE id = $1', [cur.id])
      await recordAudit(client, req, {
        action: 'user.deleted', entityType: 'user', entityId: cur.id, entityLabel: `${cur.name} (@${cur.username})`,
        summary: `Removed the ${cur.role} account "${cur.username}" (${cur.name})`,
        details: { role: cur.role },
      })
      auditLog(req.user.username, 'removed account', cur.username)
    })
    res.status(204).end()
  } catch (e) {
    fail(res, e, 'Failed to remove user')
  }
})

export default router
