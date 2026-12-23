import { Router } from 'express'
import { withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { uuidParam, isUuid } from '../middleware/validate.js'
import { recordAudit, diffFields, listFields } from '../services/audit.js'
import { HttpError } from '../services/kits.js'
import {
  syncRecipientsFromLedger, listRecipients, updateRecipient, recipientLedgerDepartments, listDepartmentConflicts,
  listDepartments, renameDepartment, mergeDepartments, listPeople, mergeRecipients,
} from '../services/recipients.js'
import { findDuplicateGroups, findDuplicateDepartments } from '../services/duplicateNames.js'
import { previewDepartmentSwitch, switchDepartment, undoDepartmentSwitch } from '../services/departmentSwitch.js'

const router = Router()
router.use(authenticate)
router.param('id', uuidParam)

function fail(res, e, fallback) {
  if (e instanceof HttpError) return res.status(e.status).json({ error: e.message, ...(e.extra || {}) })
  console.error(e)
  return res.status(500).json({ error: fallback })
}

/** GET /api/recipients?search= → [{ id, name, department }]  (A–Z) */
router.get('/', async (req, res) => {
  try {
    await syncRecipientsFromLedger()
    res.json(await listRecipients({ search: req.query.search, limit: req.query.limit }))
  } catch (e) {
    fail(res, e, 'Failed to load recipients')
  }
})

/** GET /api/recipients/conflicts → people whose records sit under more than one department */
router.get('/conflicts', async (_req, res) => {
  try {
    await syncRecipientsFromLedger()
    res.json(await listDepartmentConflicts())
  } catch (e) {
    fail(res, e, 'Failed to check recipients')
  }
})

/** GET /api/recipients/departments → [{ name, people, ledgerLines }]  (admin: counts span all sites) */
router.get('/departments', requireAdmin, async (req, res) => {
  try {
    await syncRecipientsFromLedger()
    const departments = await listDepartments()
    res.json(req.query.duplicates ? { departments, duplicates: findDuplicateDepartments(departments) } : departments)
  } catch (e) {
    fail(res, e, 'Failed to load departments')
  }
})

/** POST /api/recipients/departments/merge { into, from[], applyToHistory? }  (admin only) */
router.post('/departments/merge', requireAdmin, async (req, res) => {
  try {
    res.json(await withTransaction(async (c) => {
      const out = await mergeDepartments(c, req.body || {})
      await recordAudit(c, req, {
        action: 'department.renamed', entityType: 'department', entityId: out.department, entityLabel: out.department,
        summary: `Merged ${out.mergedNames.map((n) => `"${n}"`).join(', ')} into the department "${out.department}"`,
        details: {
          merged: true, mergedDepartments: out.mergedNames, people: out.people, peopleUpdated: out.peopleUpdated,
          ledgerLinesUpdated: out.ledgerLinesUpdated, appliedToHistory: req.body?.applyToHistory !== false,
        },
      })
      return out
    }))
  } catch (e) {
    fail(res, e, 'Failed to merge departments')
  }
})

/**
 * POST /api/recipients/departments/rename { from, to, merge?, applyToHistory? }   (admin only)
 * Renames a department for every person in it and on their past records, in one transaction.
 */
router.post('/departments/rename', requireAdmin, async (req, res) => {
  try {
    res.json(await withTransaction(async (c) => {
      const out = await renameDepartment(c, req.body || {})
      const from = String(req.body?.from ?? '').trim()
      await recordAudit(c, req, {
        action: 'department.renamed', entityType: 'department', entityId: out.department, entityLabel: out.department,
        summary: out.merged
          ? `Merged the department "${from}" into "${out.department}"`
          : `Renamed the department "${from}" to "${out.department}"`,
        changes: { Name: { from, to: out.department } },
        details: {
          merged: out.merged, people: out.people, peopleUpdated: out.peopleUpdated, ledgerLinesUpdated: out.ledgerLinesUpdated,
          appliedToHistory: req.body?.applyToHistory !== false,
        },
      })
      return out
    }))
  } catch (e) {
    fail(res, e, 'Failed to rename department')
  }
})

/** GET /api/recipients/people → [{ id, name, department, lines }]  (admin: line counts span all sites) */
router.get('/people', requireAdmin, async (req, res) => {
  try {
    await syncRecipientsFromLedger()
    const people = await listPeople()
    res.json(req.query.duplicates ? { people, duplicates: findDuplicateGroups(people) } : people)
  } catch (e) {
    fail(res, e, 'Failed to load people')
  }
})

/**
 * POST /api/recipients/merge { intoId, fromIds[], applyToHistory? }   (admin only)
 * Folds duplicate people into one: their past records move to the kept person's name.
 */
router.post('/merge', requireAdmin, async (req, res) => {
  try {
    res.json(await withTransaction(async (c) => {
      const ids = [req.body?.intoId, ...(Array.isArray(req.body?.fromIds) ? req.body.fromIds : [])]
      const names = ids.every(isUuid)
        ? (await c.query('SELECT id, name FROM recipients WHERE id = ANY($1::uuid[])', [ids])).rows
        : []
      const out = await mergeRecipients(c, req.body || {})
      const merged = names.filter((n) => n.id !== req.body.intoId).map((n) => n.name)
      await recordAudit(c, req, {
        action: 'recipient.merged', entityType: 'recipient', entityId: out.recipient.id, entityLabel: out.recipient.name,
        summary: `Merged ${merged.length ? merged.map((n) => `"${n}"`).join(', ') : `${out.merged} duplicate(s)`} into "${out.recipient.name}"`,
        details: {
          kept: out.recipient.name, mergedPeople: merged, ledgerLinesUpdated: out.ledgerLinesUpdated,
          appliedToHistory: req.body?.applyToHistory !== false,
        },
      })
      return out
    }))
  } catch (e) {
    fail(res, e, 'Failed to merge people')
  }
})

/**
 * GET /api/recipients/switch-preview?ids=a,b&department=Bar&applyToHistory=0|1   (admin only, read-only)
 * What switching these people to a department would do: who, how many records move, what they still hold,
 * and whether the department is new or looks like a mistyped copy of an existing one.
 */
router.get('/switch-preview', requireAdmin, async (req, res) => {
  try {
    const ids = String(req.query.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    res.json(await previewDepartmentSwitch({
      ids, department: req.query.department, applyToHistory: !['0', 'false'].includes(String(req.query.applyToHistory)),
    }))
  } catch (e) {
    fail(res, e, 'Failed to preview the department switch')
  }
})

/**
 * POST /api/recipients/switch-department { ids[], department, applyToHistory?, expected?: [{ id, department }] }   (admin only)
 * Moves people to another department together with their past records (one person, one department), in one
 * transaction. The reply carries `undo` for POST /switch-department/undo.
 */
router.post('/switch-department', requireAdmin, async (req, res) => {
  try {
    res.json(await withTransaction(async (c) => {
      const out = await switchDepartment(c, req.body || {})
      const changed = out.people.filter((p) => p.changed)
      for (const p of changed) {
        await recordAudit(c, req, {
          action: 'recipient.updated', entityType: 'recipient', entityId: p.id, entityLabel: p.name,
          summary: p.previousDepartment
            ? `Switched "${p.name}" from the department "${p.previousDepartment}" to "${out.department}"${out.applyToHistory ? '' : ' (past records left in the old department)'}`
            : `Put "${p.name}" in the department "${out.department}"${out.applyToHistory ? '' : ' (past records left as they were)'}`,
          changes: { Department: { from: p.previousDepartment || null, to: out.department } },
          details: {
            switched: true, ledgerLinesUpdated: p.linesUpdated, switchedWith: changed.length - 1,
            appliedToHistory: out.applyToHistory,
          },
        })
      }
      return out
    }))
  } catch (e) {
    fail(res, e, 'Failed to switch department')
  }
})

/** POST /api/recipients/switch-department/undo { switchedAt, moves[] }  (admin only) - exactly what the switch reply's `undo` holds */
router.post('/switch-department/undo', requireAdmin, async (req, res) => {
  try {
    res.json(await withTransaction(async (c) => {
      const out = await undoDepartmentSwitch(c, req.body || {})
      for (const p of out.people) {
        await recordAudit(c, req, {
          action: 'recipient.updated', entityType: 'recipient', entityId: p.id, entityLabel: p.name,
          summary: `Undid the department switch of "${p.name}": back to ${p.to ? `"${p.to}"` : 'no department'}`,
          changes: { Department: { from: p.from || null, to: p.to || null } },
          details: { switched: true, undone: true, ledgerLinesUpdated: p.linesRestored },
        })
      }
      return out
    }))
  } catch (e) {
    fail(res, e, 'Failed to undo the department switch')
  }
})

/** GET /api/recipients/:id/usage → which departments this person's records are filed under */
// ledger counts across ALL sites: admin only (staff only need the company-wide name list above)
router.get('/:id/usage', requireAdmin, async (req, res) => {
  try {
    res.json(await recipientLedgerDepartments(req.params.id))
  } catch (e) {
    fail(res, e, 'Failed to load recipient records')
  }
})

/**
 * PUT /api/recipients/:id { name?, department?, applyToHistory?, merge? }   (admin only: it can rewrite past records)
 * A changed department is also applied to the person's past records unless applyToHistory=false.
 * New recipients are added automatically when stock is issued to them, so there is no POST.
 */
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    res.json(await withTransaction(async (c) => {
      const prev = (await c.query('SELECT name, department FROM recipients WHERE id = $1', [req.params.id])).rows[0]
      const out = await updateRecipient(c, req.params.id, req.body || {})
      const changes = diffFields(prev, out.recipient, ['name', 'department'], { name: 'Name', department: 'Department' })
      // a "fix history" save can rewrite ledger lines while the saved name / department stay the same
      if (prev && (out.merged || Object.keys(changes).length || out.ledgerLinesUpdated > 0)) {
        await recordAudit(c, req, {
          action: out.merged ? 'recipient.merged' : 'recipient.updated', entityType: 'recipient',
          entityId: out.recipient.id, entityLabel: out.recipient.name,
          summary: out.merged
            ? `Merged "${prev.name}" into "${out.recipient.name}"`
            : Object.keys(changes).length
              ? `Edited the recipient "${prev.name}": ${listFields(changes).toLowerCase()} changed`
              : `Corrected ${out.ledgerLinesUpdated} history line(s) of the recipient "${prev.name}"`,
          changes: out.merged ? { Name: { from: prev.name, to: out.recipient.name } } : changes,
          details: { ledgerLinesUpdated: out.ledgerLinesUpdated, appliedToHistory: req.body?.applyToHistory !== false },
        })
      }
      return out
    }))
  } catch (e) {
    fail(res, e, 'Failed to update recipient')
  }
})

export default router
