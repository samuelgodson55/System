import { Router } from 'express'
import { query, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin, requireManager, requireStockOperator } from '../middleware/auth.js'
import { requireSite } from '../middleware/site.js'
import { intParam, isCalendarDate, uuidParam } from '../middleware/validate.js'
import { recordAudit } from '../services/audit.js'
import { isTimeZone } from '../services/timezones.js'
import { HttpError } from '../services/kits.js'
import { runOnce } from '../services/idempotency.js'
import { pendingRegister, pendingSummary, departmentNames, clearedHistory, kitReceipts, recordOutcome, assessParts, assessKitReceipts, reissueKits, openRepairs, finishRepair, updateReceiptDetails, completeRecords, OUTCOMES } from '../services/replacedParts.js'

const router = Router()
router.use(authenticate, requireSite)
router.param('id', uuidParam)

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function fail(res, e, fallback) {
  const known = e instanceof HttpError || (Number.isInteger(e.status) && e.status < 500)
  if (!known) console.error(e)
  res.status(known ? e.status : 500).json({ error: known ? e.message : fallback, ...(known ? e.extra || {} : {}) })
}

/**
 * GET /api/replaced-parts?search=&department=&olderThan=&condition=&attention=1&page=&limit=
 * What is waiting: per item the quantity pending, how long the oldest part has waited, which departments it came from
 * and the receipts behind it. Also the by-department table and the headline figures. Readable by every role.
 */
router.get('/', async (req, res) => {
  try {
    res.json(
      await pendingRegister({ query }, {
        siteId: req.siteId,
        search: str(req.query.search),
        department: str(req.query.department, 120),
        olderThan: intParam(req.query.olderThan, { fallback: 0, min: 0, max: 36500 }),
        condition: str(req.query.condition, 20),
        attention: req.query.attention === '1',
        page: intParam(req.query.page, { fallback: 1, min: 1, max: 1e6 }),
        limit: intParam(req.query.limit, { fallback: 25, min: 1, max: 200 }),
      })
    )
  } catch (e) {
    fail(res, e, 'Failed to load the recovered parts')
  }
})

/** GET /api/replaced-parts/summary → { items, oldestDays, overdueItems } (the figure beside the menu entry). */
router.get('/summary', async (req, res) => {
  try {
    res.json(await pendingSummary({ query }, req.siteId))
  } catch (e) {
    fail(res, e, 'Failed to load the recovered parts')
  }
})

/** GET /api/replaced-parts/departments → { departments: [name] } (suggestions for the receive form). */
router.get('/departments', async (req, res) => {
  try {
    res.json({ departments: await departmentNames({ query }, req.siteId) })
  } catch (e) {
    fail(res, e, 'Failed to load the departments')
  }
})

/** GET /api/replaced-parts/cleared?search=&kind=disposed|exchanged|reissued|repair&from=&to=&tz=Area/City&page=&limit= */
router.get('/cleared', async (req, res) => {
  try {
    const from = str(req.query.from, 10)
    const to = str(req.query.to, 10)
    for (const [label, v] of [['from', from], ['to', to]]) {
      if (v && !isCalendarDate(v)) return res.status(400).json({ error: `"${label}" must be a date (YYYY-MM-DD)` })
    }
    const tz = str(req.query.tz, 64) || 'UTC'
    if ((from || to) && !(await isTimeZone(tz))) return res.status(400).json({ error: 'Unknown time zone' })
    res.json(
      await clearedHistory({ query }, {
        siteId: req.siteId,
        search: str(req.query.search),
        kind: str(req.query.kind, 20),
        from, to, tz,
        page: intParam(req.query.page, { fallback: 1, min: 1, max: 1e6 }),
        limit: intParam(req.query.limit, { fallback: 25, min: 1, max: 200 }),
      })
    )
  } catch (e) {
    fail(res, e, 'Failed to load the history')
  }
})

/** GET /api/replaced-parts/kit-receipts?search=&condition=&page=&limit= – kits and kit pieces handed back by departments, with their assessment. */
router.get('/kit-receipts', async (req, res) => {
  try {
    res.json(
      await kitReceipts({ query }, {
        siteId: req.siteId,
        search: str(req.query.search),
        condition: str(req.query.condition, 20),
        page: intParam(req.query.page, { fallback: 1, min: 1, max: 1e6 }),
        limit: intParam(req.query.limit, { fallback: 25, min: 1, max: 200 }),
      })
    )
  } catch (e) {
    fail(res, e, 'Failed to load the returned kits')
  }
})

/** One idempotent, audited, all-or-nothing write. `requestId` makes a retry or double-click safe (see idempotency.js). */
async function once(req, res, fingerprint, work, fallback) {
  try {
    const { result, replayed } = await runOnce(
      req.user?.id || req.user?.username || req.user?.name || 'Unknown',
      req.body?.requestId,
      JSON.stringify([req.path, req.siteId, fingerprint]),
      () => withTransaction(work)
    )
    res.status(replayed ? 200 : 201).json({ ...result, replayed })
  } catch (e) {
    fail(res, e, fallback)
  }
}

function outcome(req, res, body, audit) {
  return once(req, res, body, async (client) => {
    const out = await recordOutcome(client, { ...body, siteId: req.siteId, performedBy: req.user?.name || 'Unknown' })
    const total = out.lines.reduce((n, l) => n + l.quantity, 0)
    await audit(client, {
      entityType: 'ledger',
      entityId: out.lines[0]?.transactionId,
      entityLabel: out.lines.length === 1 ? `${out.lines[0].itemName} (${out.lines[0].sku})` : `${out.lines.length} recovered parts`,
      summary: `${OUTCOMES[out.kind].label}: ${out.lines.length} recovered part item(s), ${Math.round(total * 10000) / 10000} in total${out.recipient ? ` to ${out.recipient}` : ''}${out.reference ? ` (ref ${out.reference})` : ''}`,
      details: {
        kind: out.kind, reference: out.reference, authorisedBy: out.authorisedBy, recipient: out.recipient, department: out.department,
        lines: out.lines.map((l) => ({ item: l.itemName, sku: l.sku, quantity: l.quantity, unit: l.unit })),
      },
    })
    return out
  }, 'Failed to record this')
}

/**
 * POST /api/replaced-parts/dispose  (manager or admin: management decides what leaves the store)
 *   { requestId, kind: 'disposed'|'exchanged'|'repair', lines: [{ itemId, quantity }], reference, authorisedBy, notes }
 * All-or-nothing; a bad line rejects the whole request with 422 { error, lineErrors }.
 */
router.post('/dispose', requireManager, (req, res) => {
  const b = req.body || {}
  if (b.kind === 'reissued') return res.status(400).json({ error: 'Use reissue for parts going back into service' })
  const isRepair = b.kind === 'repair'
  return outcome(req, res, { kind: b.kind, lines: b.lines, reference: b.reference, authorisedBy: b.authorisedBy, notes: b.notes },
    (client, entry) => recordAudit(client, req, { ...entry, action: isRepair ? 'parts.sent_for_repair' : 'parts.cleared' }))
})

/** POST /api/replaced-parts/reissue  (stock operators; only parts a manager assessed as reusable can go out) */
router.post('/reissue', requireStockOperator, (req, res) => {
  const b = req.body || {}
  return outcome(req, res, { kind: 'reissued', lines: b.lines, recipient: b.recipient, department: b.department, reference: b.reference, notes: b.notes },
    (client, entry) => recordAudit(client, req, { ...entry, action: 'parts.reissued' }))
})

/**
 * POST /api/replaced-parts/reissue-kits  (stock operators; only kits and pieces a manager assessed as reusable can go out)
 *   { requestId, lines: [{ itemId, quantity, componentId?, receiptIds? }], recipient, department, reference, notes }
 * The kit counterpart of /reissue: complete sets (no componentId) or loose pieces (componentId), oldest reusable receipts first,
 * all-or-nothing, safe to retry (`requestId`), audited as `parts.reissued`. A bad line rejects the whole request with 422 { error, lineErrors }.
 */
router.post('/reissue-kits', requireStockOperator, (req, res) => {
  const b = req.body || {}
  return once(req, res, [b.lines, b.recipient, b.department, b.reference, b.notes], async (client) => {
    const out = await reissueKits(client, { siteId: req.siteId, lines: b.lines, recipient: b.recipient, department: b.department, reference: b.reference, notes: b.notes, performedBy: req.user?.name || 'Unknown' })
    await recordAudit(client, req, {
      action: 'parts.reissued',
      entityType: 'ledger',
      entityId: out.lines[0]?.transactionId,
      entityLabel: out.lines.length === 1 ? `${out.lines[0].itemName} (${out.lines[0].sku})` : `${out.lines.length} recovered kits / pieces`,
      summary: `Reissued: ${out.lines.length} recovered kit record(s) to ${out.recipient}${out.reference ? ` (ref ${out.reference})` : ''}`,
      details: {
        kits: true, kind: out.kind, reference: out.reference, recipient: out.recipient, department: out.department, setsOpened: out.setsOpened,
        lines: out.lines.map((l) => ({ item: l.itemName, sku: l.sku, quantity: l.quantity, unit: l.unit })),
      },
    })
    return out
  }, 'Failed to record this')
})

/** POST /api/replaced-parts/assess  (manager or admin)  { requestId, lines } – see assessParts(). Stock is not touched. */
router.post('/assess', requireManager, (req, res) => {
  const lines = req.body?.lines
  return once(req, res, lines, async (client) => {
    const out = await assessParts(client, { siteId: req.siteId, lines })
    await recordAudit(client, req, {
      action: 'parts.assessed',
      entityType: 'ledger',
      entityLabel: out.lines.length === 1 ? `${out.lines[0].item} (${out.lines[0].sku})` : `${out.lines.length} recovered parts`,
      summary: `Assessed ${out.lines.length} recovered part item(s)`,
      details: { lines: out.lines.slice(0, 100) },
    })
    return out
  }, 'Failed to save the assessment')
})

/**
 * POST /api/replaced-parts/assess-kits  (manager or admin)  { requestId, lines: [{ receiptId, split } | { receiptId, condition }] }
 * Assess kits and kit pieces handed back by departments, the same four decisions as /assess. Only records the decision:
 * no set count, loose-piece count or stock figure changes.
 */
router.post('/assess-kits', requireManager, (req, res) => {
  const lines = req.body?.lines
  return once(req, res, lines, async (client) => {
    const out = await assessKitReceipts(client, { siteId: req.siteId, lines })
    await recordAudit(client, req, {
      action: 'parts.assessed',
      entityType: 'ledger',
      entityLabel: out.lines.length === 1 ? `${out.lines[0].item} (${out.lines[0].sku})` : `${out.lines.length} recovered kits / pieces`,
      summary: `Assessed ${out.lines.length} recovered kit record(s)`,
      details: { kits: true, lines: out.lines.slice(0, 100) },
    })
    return out
  }, 'Failed to save the assessment')
})

/** GET /api/replaced-parts/repairs → parts that are with a repairer. */
router.get('/repairs', async (req, res) => {
  try {
    res.json(await openRepairs({ query }, req.siteId))
  } catch (e) {
    fail(res, e, 'Failed to load the repairs')
  }
})

/** POST /api/replaced-parts/repairs/:id/return  { requestId, repaired, scrapped, notes } */
router.post('/repairs/:id/return', requireStockOperator, (req, res) => {
  const b = req.body || {}
  return once(req, res, [req.params.id, b.repaired, b.scrapped, b.notes], async (client) => {
    // writing parts off is a management decision
    if (Number(b.scrapped) > 0 && !['admin', 'manager'].includes(req.user?.role)) throw new HttpError(403, 'Only a manager can write parts off as beyond repair')
    const out = await finishRepair(client, { siteId: req.siteId, id: req.params.id, repaired: b.repaired, scrapped: b.scrapped, notes: b.notes, performedBy: req.user?.name || 'Unknown' })
    await recordAudit(client, req, {
      action: 'parts.repair_returned', entityType: 'ledger', entityId: req.params.id, entityLabel: `${out.itemName} (${out.sku})`,
      summary: `Back from repair: ${out.repaired} reusable, ${out.scrapped} beyond repair (${out.itemName})`,
      details: out,
    })
    return out
  }, 'Failed to record the return from repair')
})

/**
 * POST /api/replaced-parts/complete  (admin)  { requestId, entries: [ {receiptId, ...} | {itemId, quantity, ...} ] }
 * Fill in the records of parts already in the store in one go: complete earlier receipts (department / equipment /
 * reference / handed in by / date) and attach a record to stock that has none. Never changes a stock figure.
 * All-or-nothing; bad rows come back as 422 { lineErrors } (index = position in `entries`).
 */
router.post('/complete', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {}
    const performedBy = req.user?.name || 'Unknown'
    const { result, replayed } = await runOnce(
      req.user?.id || req.user?.username || performedBy,
      b.requestId,
      JSON.stringify([req.siteId, b.entries]),
      () => withTransaction(async (client) => {
        const out = await completeRecords(client, { siteId: req.siteId, entries: b.entries, performedBy })
        await recordAudit(client, req, {
          action: 'parts.records_completed',
          entityType: 'ledger',
          entityLabel: `${out.updated + out.created} recovered-parts record(s)`,
          summary: `Completed recovered-parts records: ${out.updated} receipt(s) updated, ${out.created} record(s) added for stock already in the store`,
          details: { lines: out.lines.slice(0, 100) },
        })
        return out
      })
    )
    res.status(replayed ? 200 : 201).json({ ...result, replayed })
  } catch (e) {
    fail(res, e, 'Failed to save the records')
  }
})

/**
 * PUT /api/replaced-parts/receipts/:id  (admin)  { department, equipment, reference, handedBy }
 * Fill in who an earlier receipt came from (and, optionally, the real date received). Never changes a quantity or a stock figure;
 * a changed date is written to the audit entry.
 */
router.put('/receipts/:id', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {}
    const out = await withTransaction(async (client) => {
      const r = await updateReceiptDetails(client, {
        siteId: req.siteId, id: req.params.id,
        department: b.department, equipment: b.equipment, reference: b.reference, handedBy: b.handedBy, receivedAt: b.receivedAt,
      })
      const changes = {}
      const labels = { department: 'Department', equipment: 'Equipment', reference: 'Reference', handedBy: 'Handed in by', receivedAt: 'Date received' }
      for (const k of Object.keys(labels)) {
        if ((r.before[k] || null) !== (r.after[k] || null)) changes[labels[k]] = { from: r.before[k] || null, to: r.after[k] || null }
      }
      await recordAudit(client, req, {
        action: 'parts.receipt_updated', entityType: 'ledger', entityId: req.params.id, entityLabel: `${r.itemName} (${r.sku})`,
        summary: `Completed the details of a recovered-parts receipt of ${r.itemName}${r.after.department ? ` (from ${r.after.department})` : ''}`,
        changes,
      })
      return r.after
    })
    res.json(out)
  } catch (e) {
    fail(res, e, 'Failed to update the receipt')
  }
})

export default router
