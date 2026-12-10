/**
 * Date text helpers for the shared DateInput. Pure functions: no DOM, no state.
 *
 * Why this exists: a browser's own <input type="date"> is drawn in the device's regional format. Where that format writes the
 * month as a name (dd-MMM-yyyy, common in en-NG / en-GB variants), an empty box reads "dd-----yyyy" (the month placeholder is
 * "---"), so the month looks missing. The app now shows its own box with the month always spelled out and a fixed, unambiguous
 * layout: 06-Dec-2026. Values stay 'YYYY-MM-DD' strings everywhere else, exactly as before.
 */

export const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH_FULL = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

export const DATE_PLACEHOLDER = 'dd-mmm-yyyy'
export const DATE_EXAMPLE = '06-Dec-2026'
export const MIN_YEAR = 1900
export const MAX_YEAR = 2100

/** 'YYYY-MM-DD' if y/m/d is a real calendar day within the supported years, else null. */
function toIso(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null
  if (y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1 || d > 31) return null
  const t = new Date(Date.UTC(y, m - 1, d))
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null // 31 Feb, 29 Feb in a common year...
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** '2026-12-06' (or a longer ISO timestamp) -> '06-Dec-2026'; '' when empty or not a real date. */
export function formatDateText(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''))
  if (!m) return ''
  const ok = toIso(Number(m[1]), Number(m[2]), Number(m[3]))
  return ok ? `${m[3]}-${MONTH_ABBR[Number(m[2]) - 1]}-${m[1]}` : ''
}

/** Month number 1-12 from a typed name or abbreviation ('dec', 'Sept', 'december'), or null. At least 3 letters. */
function monthFromName(word) {
  if (word.length < 3) return null
  const i = MONTH_FULL.findIndex((n) => n.startsWith(word))
  return i === -1 ? null : i + 1
}

/**
 * What a person typed -> 'YYYY-MM-DD', or null when it is not a real date. Day first (as the app's users write it).
 * Accepted: 06-Dec-2026, 6 dec 2026, 6 December 2026, 06/12/2026, 6.12.26, 06122026, and ISO 2026-12-06.
 * A two-digit year (26 -> 2026) is accepted only when `shortYear` is true: while someone is still typing "06/12/20" it must
 * not be taken as the year 2020.
 */
export function parseDateText(text, { shortYear = true } = {}) {
  const t = String(text ?? '').trim().toLowerCase().replace(/,/g, ' ')
  if (!t) return null
  let m
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t))) return toIso(Number(m[1]), Number(m[2]), Number(m[3]))
  if ((m = /^(\d{2})(\d{2})(\d{4})$/.exec(t))) return toIso(Number(m[3]), Number(m[2]), Number(m[1]))
  let d
  let mo
  let y
  if ((m = /^(\d{1,2})[-/.\s]+(\d{1,2})[-/.\s]+(\d{2}|\d{4})$/.exec(t))) {
    d = Number(m[1]); mo = Number(m[2]); y = m[3]
  } else if ((m = /^(\d{1,2})[-/.\s]*([a-z]{3,9})[-/.\s]*(\d{2}|\d{4})$/.exec(t))) {
    d = Number(m[1]); mo = monthFromName(m[2]); y = m[3]
    if (mo === null) return null
  } else {
    return null
  }
  if (y.length === 2) {
    if (!shortYear) return null
    y = `20${y}`
  }
  return toIso(Number(y), mo, d)
}
