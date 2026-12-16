/**
 * Ranking for the global search (command palette). Everything is matched in memory against the
 * items / events already loaded for the site being worked in, so it is instant and needs no new
 * server endpoint (and can never show another site's records).
 */

export const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // "café" matches "cafe"
    .trim()

/** Splits a query into lower-case words; every word has to match somewhere. */
export const tokenize = (q) => norm(q).split(/\s+/).filter(Boolean)

/**
 * THE rule for every search box in the app: every word typed has to appear somewhere in the
 * record (any order, any field), ignoring capitals and accents. "drill cordless" finds
 * "Cordless Drill"; "ladder 5" finds "5-Step Ladder"; a word that is nowhere filters the row out.
 *
 * `makeMatcher(query)` returns null when nothing was typed (callers then show everything), else a
 * function `(fields) => boolean` where `fields` is an array of strings/numbers (blanks are ignored).
 * Build it once per query (e.g. in useMemo) and reuse it for every row.
 */
export function makeMatcher(query) {
  const words = tokenize(query)
  if (!words.length) return null
  return (fields) => {
    const hay = norm((fields || []).filter((v) => v !== null && v !== undefined && v !== '').join(' '))
    return words.every((w) => hay.includes(w))
  }
}

/** One-off version of makeMatcher: true when nothing was typed or every word is in `fields`. */
export function matchesAllWords(query, fields) {
  const match = makeMatcher(query)
  return match ? match(fields) : true
}

/** Score of ONE word against ONE field. 0 = no match; higher = better. */
function fieldScore(word, field) {
  if (!field) return 0
  if (field === word) return 100
  if (field.startsWith(word)) return 80
  // start of any word inside the field ("cordless drill" <- "drill")
  if (new RegExp(`(^|[\\s\\-_/.,()])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(field)) return 60
  if (field.includes(word)) return 35
  return 0
}

/**
 * Score a record: every query word must hit at least one field (AND). `fields` is
 * [[text, weight], …] with the most important field first. Returns 0 when it does not match.
 */
export function scoreRecord(words, fields) {
  if (!words.length) return 0
  let total = 0
  for (const w of words) {
    let best = 0
    for (const [text, weight] of fields) {
      const s = fieldScore(w, text) * weight
      if (s > best) best = s
    }
    if (!best) return 0
    total += best
  }
  return total
}

/** Search items, events and screens. Returns { items, events, screens } already ranked and capped. */
export function searchEverything({ query, items = [], events = [], screens = [], limit = 8 }) {
  const words = tokenize(query)
  if (!words.length) return { items: [], events: [], screens: screens.slice(0, limit) }

  const rank = (list, fieldsOf, tieBreak) =>
    list
      .map((record) => ({ record, score: scoreRecord(words, fieldsOf(record)) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score || tieBreak(a.record, b.record))
      .slice(0, limit)
      .map((r) => r.record)

  const byName = (a, b) => String(a.name || a.title || '').localeCompare(String(b.name || b.title || ''))

  return {
    items: rank(
      items,
      (i) => [
        [norm(i.name), 1],
        [norm(i.sku), 1],
        [norm(i.category), 0.5],
        [norm(i.location), 0.4],
        [norm(i.description), 0.2],
      ],
      byName
    ),
    events: rank(
      events,
      (e) => [
        [norm(e.name), 1],
        [norm(e.location), 0.5],
        [norm(e.description), 0.2],
      ],
      byName
    ),
    screens: rank(screens, (s) => [[norm(s.title), 1], [norm(s.keywords), 0.6]], byName),
  }
}
