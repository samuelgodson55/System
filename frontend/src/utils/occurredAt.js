/**
 * "Record as of an earlier date & time" (administrators only) - the browser side.
 *
 * A chosen moment is kept as { date: 'YYYY-MM-DD', time: 'HH:MM' } in the person's OWN clock (what they see on the wall),
 * and is sent to the server as an exact instant (ISO text ending in Z). The server re-checks everything: admin only, not in
 * the future, not older than the limit, and a return cannot come before the issue it gives back. `null` = "now" (the normal case).
 */

/** What the server allows (it enforces its own limit; this only keeps the date box sensible). */
export const MAX_BACKDATE_DAYS = 60

const pad = (n) => String(n).padStart(2, '0')

export const localDateStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const localTimeStr = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

export function addDaysStr(days, from = new Date()) {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days)
  return localDateStr(d)
}

/** A starting point when the admin opens the box: yesterday evening, the usual "issued last night" case. */
export const suggestedMoment = (now = new Date()) => ({ date: addDaysStr(-1, now), time: '20:00' })

/** { date, time } -> Date in the person's own zone, or null when it is not a complete, real date & time. */
export function momentToDate(m) {
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(m.date || '') || !/^\d{2}:\d{2}$/.test(m.time || '')) return null
  const [y, mo, da] = m.date.split('-').map(Number)
  const [h, mi] = m.time.split(':').map(Number)
  const d = new Date(y, mo - 1, da, h, mi, 0, 0)
  // new Date rolls 31-Feb over to March: refuse anything that did not stay as typed
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return null
  return d
}

/** '' when fine (or nothing chosen), else the message to show beside the field. */
export function momentError(m, now = new Date()) {
  if (!m) return ''
  if (!m.date) return 'Choose the date'
  if (!m.time) return 'Choose the time'
  const d = momentToDate(m)
  if (!d) return 'Enter a valid date and time'
  if (d.getTime() > now.getTime() + 60 * 1000) return 'The date and time cannot be in the future'
  if (now.getTime() - d.getTime() > MAX_BACKDATE_DAYS * 86400000) return `Not more than ${MAX_BACKDATE_DAYS} days ago`
  return ''
}

/** The fields to add to a request body: nothing for "now", else the exact instant plus the zone (for the audit wording). */
export function occurredFields(m) {
  const d = m && !momentError(m) ? momentToDate(m) : null
  if (!d) return {}
  let tz
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { tz = undefined }
  return { occurredAt: d.toISOString(), ...(tz ? { tz } : {}) }
}

/** "Sat 12 Dec, 9:30 PM" (adds the year when it is not this year). */
export function describeMoment(m) {
  const d = m instanceof Date ? m : momentToDate(m)
  if (!d) return ''
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleString(undefined, {
    weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit',
  })
}

/** Ends of a Date as the { date, time } a form works with (used when editing an existing line). */
export function dateToMoment(d) {
  const x = d instanceof Date ? d : new Date(d)
  if (Number.isNaN(x.getTime())) return null
  return { date: localDateStr(x), time: localTimeStr(x) }
}

/** True when a ledger line was entered later than it happened (the server sets recordedAt only then). */
export const isBackdated = (txn) => !!txn?.recordedAt && Math.abs(new Date(txn.recordedAt) - new Date(txn.createdAt)) > 60 * 1000
