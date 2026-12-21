// Helpers for the Recovered Parts screens (register, receive form, disposal dialog).
// Naming note: the feature was first called "Replaced Parts". Only what people SEE was renamed; internal identifiers (file names,
// the /api/replaced-parts endpoints, categories.track_returns, audit action keys) keep the original names so nothing that is
// already stored or cached breaks. The old web address /replaced-parts redirects to /recovered-parts.

/** Label the server uses for parts whose department was never recorded. */
export const NO_DEPARTMENT_LABEL = 'Not recorded'

/** Assessment of a part. Keep in step with backend/src/services/replacedParts.js (CONDITIONS). */
export const CONDITIONS = [
  { value: 'unassessed', label: 'Awaiting assessment', tone: 'bg-slate-100 text-slate-700' },
  { value: 'reuse', label: 'Reusable', tone: 'bg-emerald-100 text-emerald-800' },
  { value: 'repair', label: 'Needs repair', tone: 'bg-sky-100 text-sky-800' },
  { value: 'exchange', label: 'For exchange', tone: 'bg-violet-100 text-violet-800' },
  { value: 'dispose', label: 'For disposal', tone: 'bg-red-100 text-red-700' },
]

/** What can be done with parts in store; `condition` is the assessment each action draws on. */
export const OUTCOMES = [
  { value: 'reissued', label: 'Reissued', action: 'Reissue', condition: 'reuse' },
  { value: 'repair', label: 'Sent for repair', action: 'Send for repair', condition: 'repair' },
  { value: 'exchanged', label: 'Exchanged with supplier', action: 'Exchange', condition: 'exchange' },
  { value: 'disposed', label: 'Disposed of', action: 'Dispose', condition: 'dispose' },
]
export const kindLabel = (kind) => OUTCOMES.find((k) => k.value === kind)?.label || kind

/**
 * How much of a register row an action may take (the server enforces the same rule): parts assessed for it, plus parts
 * not yet assessed – except reissue, which needs the parts to have been assessed as reusable.
 */
export function actionable(kind, conditions = {}) {
  const c = OUTCOMES.find((k) => k.value === kind)?.condition
  return Math.round(((conditions[c] || 0) + (kind === 'reissued' ? 0 : conditions.unassessed || 0)) * 1e8) / 1e8
}

/** How long parts have been waiting, as a short phrase: 0 → "today", 1 → "1 day", 45 → "45 days". null = not known. */
export function waitingLabel(days) {
  if (days === null || days === undefined) return 'unknown'
  if (days <= 0) return 'today'
  return days === 1 ? '1 day' : `${days} days`
}

/** Colour of the "waiting" pill: the longer parts sit, the louder it gets, so old stock is chased first. */
export function waitingTone(days) {
  if (days === null || days === undefined) return 'bg-slate-100 text-slate-600'
  if (days >= 90) return 'bg-red-100 text-red-700'
  if (days >= 30) return 'bg-amber-100 text-amber-800'
  return 'bg-emerald-50 text-emerald-700'
}

/** Is the category (by name) one an administrator marked as recovered parts? */
export function isTrackedCategory(categoryRecords, name) {
  const n = String(name || '').trim().toLowerCase()
  return !!n && (categoryRecords || []).some((c) => c.trackReturns && c.name.trim().toLowerCase() === n)
}

/** "Gen 3 · WO-1042": the repair details of a receipt on one line. */
export const detailsLine = (b) => [b.equipment, b.reference && `Ref ${b.reference}`].filter(Boolean).join(' · ')

/**
 * How many sets / pieces of a "Kits & pieces" record can be reissued now (the server enforces the same rule): the part of it a manager
 * assessed as reusable and has not been reissued yet, never more than the complete sets in store for a set record, and nothing while the
 * kit itself is on hold. (A loose-piece record may also open a complete set; the server checks the stock.)
 */
export function kitReissuable(entry) {
  if (!entry || entry.itemHold) return 0
  const reuse = Number(entry.conditions?.reuse) || 0
  return Math.max(0, Math.floor(entry.isPiece ? reuse : Math.min(reuse, Number(entry.inStore) || 0)))
}
