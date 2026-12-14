import { periodLabel } from './eventPeriod'

/**
 * Where an issued / returned ledger line went: "the site" or an event (plus the optional event period).
 * Used by the item history, the Move dialog and the Edit dialog so all three say the same thing.
 */

/** A line that can be moved between the site and an event (plain issue / return lines only). */
export const isMovable = (t) =>
  !!t && (t.type === 'issue' || t.type === 'return') && (!t.source || t.source === 'site' || t.source === 'event') && !t.faultId

/** { kind: 'site' | 'event', label, period } for display. */
export function placeOf(t, events = []) {
  if (t?.eventId) {
    const ev = events.find((e) => e.id === t.eventId)
    return { kind: 'event', label: ev?.name || 'Event', period: periodLabel(t.eventPhase) }
  }
  return { kind: 'site', label: 'Site', period: '' }
}

/** The body for POST /transactions/reassign that puts these lines back exactly where they were (Undo). */
export function undoChanges(lines) {
  return lines.map((l) => ({
    id: l.id,
    to:
      l.before.source === 'event' && l.before.eventId
        ? { source: 'event', eventId: l.before.eventId, eventPhase: l.before.eventPhase }
        : { source: 'site', eventPhase: null },
  }))
}
