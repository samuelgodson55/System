/**
 * Small helpers shared by the receive paths (single + bulk) and the recovered-parts register.
 * Kept apart from both so neither has to import the other.
 */
import { HttpError } from './kits.js'
import { clean } from '../middleware/validate.js'

/** `transactions.source` of a receipt of parts handed back by a department. */
export const RECEIVE_SOURCE = 'department'

/**
 * The department as the app already spells it (case / spacing ignored), so "gen" and "Gen " are not two rows in the register.
 * Falls back to the typed name, tidied. Call inside the caller's transaction.
 */
export async function canonicalDepartment(client, raw) {
  const name = String(raw ?? '').trim().replace(/\s+/g, ' ')
  if (!name) return ''
  if (name.length > 120) throw new HttpError(400, 'The department must be 120 characters or fewer')
  const { rows } = await client.query(
    `SELECT department FROM (
       SELECT btrim(department) AS department FROM recipients WHERE department IS NOT NULL AND btrim(department) <> ''
       UNION ALL
       SELECT btrim(department) FROM transactions WHERE source = 'department' AND department IS NOT NULL AND btrim(department) <> ''
     ) d WHERE lower(department) = lower($1) GROUP BY department ORDER BY COUNT(*) DESC, department LIMIT 1`,
    [name]
  )
  return rows[0]?.department || name
}

/** Validate the repair details that come with parts received from a department. */
export function readPartsDetails(p) {
  const out = { equipment: clean(p.equipment) || null, reference: clean(p.reference) || null, counterparty: clean(p.handedBy) || null }
  if (out.equipment && out.equipment.length > 160) throw new HttpError(400, 'The equipment must be 160 characters or fewer')
  if (out.reference && out.reference.length > 120) throw new HttpError(400, 'The reference must be 120 characters or fewer')
  if (out.counterparty && out.counterparty.length > 200) throw new HttpError(400, 'The name must be 200 characters or fewer')
  return out
}

/**
 * A receipt of loose kit pieces (components), ready for kits.receivePieces. When the pieces came back from a department it
 * checks and tidies the department and reads the repair details exactly as a single-item receipt does; for any other
 * source those fields are dropped so a stray value can never be recorded. Call inside the caller's transaction.
 */
export async function prepareKitReceipt(client, p) {
  if (p.source !== RECEIVE_SOURCE) {
    return { ...p, department: undefined, equipment: undefined, reference: undefined, counterparty: undefined }
  }
  const department = await canonicalDepartment(client, p.department)
  if (!department) throw new HttpError(400, 'Enter the department the parts came from')
  const details = readPartsDetails(p)
  return { ...p, vendor: undefined, department, ...details }
}
