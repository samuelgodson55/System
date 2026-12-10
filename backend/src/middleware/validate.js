const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v)

/** router.param handler: a malformed id can never match a row, so answer 404 instead of a DB error (500). */
export function uuidParam(req, res, next, value) {
  if (!isUuid(value)) return res.status(404).json({ error: 'Not found' })
  next()
}

/** Trim a free-text field; empty becomes undefined. */
export const clean = (v) => {
  const t = String(v ?? '').trim()
  return t || undefined
}

/**
 * A whole number from a query string, clamped to [min, max]. Anything that is not a number
 * ("abc", "", NaN) gives `fallback` instead of leaking NaN into SQL (which used to be a 500).
 */
export function intParam(v, { fallback, min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number(Array.isArray(v) ? v[0] : v)
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** True for a real calendar day written YYYY-MM-DD (rejects 2026-02-31). */
export function isCalendarDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Escape `%`, `_` and `\` so user text is matched literally inside ILIKE '%…%'. */
export const escapeLike = (v) => String(v ?? '').replace(/[\\%_]/g, '\\$&')

/**
 * Split typed search text into words (any order, any spacing). Capped so a pasted essay cannot
 * build a huge query: at most `maxWords` words of `maxLen` characters each.
 */
export function searchWords(v, { maxWords = 8, maxLen = 100 } = {}) {
  const text = Array.isArray(v) ? v[0] : v
  return String(text ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, maxWords)
    .map((w) => w.slice(0, maxLen))
}

/**
 * Word-based search for SQL. Every word typed has to match somewhere in the row (AND), in any
 * order, so "drill cordless" finds "Cordless Drill". Words are matched literally (`%`, `_`, `\`
 * are escaped) and always sent as parameters, never pasted into the SQL.
 *
 * `params` is the query's parameter array (words are pushed onto it); `clauseFor(ph)` returns the
 * SQL for ONE word where `ph` is that word's placeholder, e.g. `(i.name ILIKE ${ph} OR i.sku ILIKE ${ph})`.
 * Returns the combined SQL, or '' when nothing was typed (so the caller adds no condition).
 */
export function wordSearchClause(params, term, clauseFor, opts) {
  const words = searchWords(term, opts)
  if (!words.length) return ''
  return words
    .map((w) => {
      params.push(`%${escapeLike(w)}%`)
      return `(${clauseFor(`$${params.length}`)})`
    })
    .join(' AND ')
}

/** Same matching for rows already in memory: true when every word is in at least one of `fields`. */
export function matchesAllWords(term, fields, opts) {
  const words = searchWords(term, opts).map((w) => w.toLowerCase())
  if (!words.length) return true
  const hay = fields.filter((f) => f !== null && f !== undefined && f !== '').map((f) => String(f).toLowerCase())
  return words.every((w) => hay.some((h) => h.includes(w)))
}

/** Same as `clean` but also collapses inner whitespace runs ("a   b" -> "a b"). */
export const cleanLine = (v) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim()
  return t || undefined
}
