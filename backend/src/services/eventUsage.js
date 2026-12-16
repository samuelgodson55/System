/**
 * What an event used, worked out in the database.
 *
 * The event page used to download the event's ledger lines (capped at 5,000) and add them up in the browser, so a very
 * busy event could silently drop its oldest lines and show wrong totals. The totals are now summed by PostgreSQL over
 * EVERY line, whatever the size of the ledger, and only one small row per item / kit piece / period / unit comes back.
 *
 * The per-piece lines a whole-kit issue writes (parent_txn_id set) are left out so nothing is counted twice, exactly as
 * the screen has always done. Only issues and returns count as "used".
 */
import { query } from '../db/pool.js'
import { hasEventPhaseColumn } from './eventPhase.js'

const round8 = (n) => Math.round(Number(n) * 1e8) / 1e8 // drop rounding dust (0.9999999984 -> 1), like mapTxn

/** The grouped query. Without the optional event_phase column every line counts as "period not stated". */
export function usageSql(hasPhase) {
  const phase = hasPhase ? 't.event_phase' : 'NULL::text'
  const groupPhase = hasPhase ? ', t.event_phase' : ''
  return `SELECT t.item_id, t.component_id, kc.name AS component_name, t.type, ${phase} AS event_phase, t.unit_id,
                 SUM(t.quantity) AS quantity, SUM(t.unit_quantity) AS unit_quantity,
                 COUNT(*) AS entries, MAX(t.created_at) AS last_at
          FROM transactions t
          JOIN events e ON e.id = t.event_id AND e.site_id = $2
          LEFT JOIN kit_components kc ON kc.id = t.component_id
          WHERE t.event_id = $1 AND t.parent_txn_id IS NULL AND t.type IN ('issue', 'return')
          GROUP BY t.item_id, t.component_id, kc.name, t.type, t.unit_id${groupPhase}`
}

/**
 * Turn the grouped rows into one entry per item (or kit piece). Each entry keeps its grouped `lines`
 * ({ type, eventPhase, unitId, quantity, unitQuantity }) so the screen can word them in the units they were recorded in.
 * Newest activity first, like the ledger.
 */
export function mapUsage(rows) {
  const byKey = new Map()
  let issueEntries = 0
  let returnEntries = 0
  for (const r of rows) {
    const key = `${r.item_id}:${r.component_id || ''}`
    let entry = byKey.get(key)
    if (!entry) {
      entry = {
        itemId: r.item_id,
        componentId: r.component_id || null,
        componentName: r.component_name || null,
        issueEntries: 0,
        returnEntries: 0,
        lines: [],
        lastAt: 0,
      }
      byKey.set(key, entry)
    }
    const entries = Number(r.entries) || 0
    if (r.type === 'issue') {
      entry.issueEntries += entries
      issueEntries += entries
    } else if (r.type === 'return') {
      entry.returnEntries += entries
      returnEntries += entries
    }
    entry.lines.push({
      type: r.type,
      eventPhase: r.event_phase || null,
      unitId: r.unit_id || null,
      quantity: round8(r.quantity),
      unitQuantity: round8(r.unit_quantity),
    })
    const at = r.last_at ? new Date(r.last_at).getTime() : 0
    if (at > entry.lastAt) entry.lastAt = at
  }
  const out = [...byKey.values()]
    .sort((a, b) => b.lastAt - a.lastAt || a.itemId.localeCompare(b.itemId) || String(a.componentId).localeCompare(String(b.componentId)))
    .map(({ lastAt, ...entry }) => entry)
  return { rows: out, issueEntries, returnEntries }
}

/** Usage of one event (the caller has already checked the event belongs to the site). */
export async function eventUsage(eventId, siteId) {
  const { rows } = await query(usageSql(await hasEventPhaseColumn()), [eventId, siteId])
  return mapUsage(rows)
}
