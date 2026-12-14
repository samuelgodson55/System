/**
 * Finds people who are probably the same person entered twice ("John Smith", "john  smith",
 * "Smith John", "Jon Smith"). Pure functions, no database: the caller passes the saved people.
 *
 * Two names are "likely the same" when, ignoring capitalisation, accents, punctuation and spacing,
 *   - they are equal ("O'Brien" / "OBrien"), or
 *   - they hold the same words in a different order ("Smith John" / "John Smith"), or
 *   - they differ by one typo in a name of 9+ characters.
 * Suggestions only: nothing is merged until an admin confirms it.
 */

/** lower-case, accents removed, punctuation → space, spaces collapsed */
export function canonName(v) {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** the same name with its words sorted, so word order does not matter */
export const sortedKey = (v) => canonName(v).split(' ').filter(Boolean).sort().join(' ')

/** Levenshtein distance, giving up (returns max+1) as soon as it must exceed `max`. */
export function boundedDistance(a, b, max) {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}

const MAX_BUCKET = 40

/** The word itself plus every version with up to `depth` letters removed. */
function deletionVariants(key, depth) {
  const out = new Set([key])
  let layer = [key]
  for (let d = 0; d < depth; d++) {
    const next = []
    for (const w of layer) {
      for (let k = 0; k < w.length; k++) {
        const v = w.slice(0, k) + w.slice(k + 1)
        if (!out.has(v)) {
          out.add(v)
          next.push(v)
        }
      }
    }
    layer = next
  }
  return out
}

/**
 * people: [{ id, name, ... }] → groups of 2+ likely duplicates, each [{ ...person }], biggest first.
 * Uses union-find so "A~B" and "B~C" end up in one group.
 */
export function findDuplicateGroups(people, { maxPeople = 6000, keyOf = sortedKey, minTypoLength = 9 } = {}) {
  const allowedTypos = (key) => (key.length >= minTypoLength ? 1 : 0)
  const list = people.slice(0, maxPeople).map((p) => ({ p, key: keyOf(p.name) })).filter((x) => x.key)
  const parent = list.map((_, i) => i)
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const union = (a, b) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  const reason = new Map() // root-independent: index → why it was linked (first reason wins)

  // 1) identical once word order / punctuation / case are ignored
  const byKey = new Map()
  list.forEach((x, i) => {
    if (byKey.has(x.key)) {
      union(byKey.get(x.key), i)
      reason.set(i, 'Same name, written differently')
    } else byKey.set(x.key, i)
  })

  // 2) one typo apart. Candidates come from a "deletion index" (a name and every version of it with
  //    1 letter removed): two names within one typo always share an entry, so we never compare every
  //    pair, which stays fast with thousands of people. Each candidate pair is then checked exactly.
  //    Names that differ in their numbers ("Team 1" / "Team 2", "Gate 10" / "Gate 12") are never matched.
  const digitsOf = (k) => k.replace(/\D/g, '')
  const index = new Map()
  list.forEach((x, i) => {
    const depth = allowedTypos(x.key)
    if (depth === 0) return
    for (const v of deletionVariants(x.key, depth)) {
      const bucket = index.get(v)
      if (bucket) bucket.push(i)
      else index.set(v, [i])
    }
  })
  for (const bucket of index.values()) {
    if (bucket.length < 2 || bucket.length > MAX_BUCKET) continue // a huge bucket is a template, not a typo
    for (let x = 0; x < bucket.length; x++) {
      for (let y = x + 1; y < bucket.length; y++) {
        const i = bucket[x]
        const j = bucket[y]
        if (find(i) === find(j)) continue
        const m = Math.min(allowedTypos(list[i].key), allowedTypos(list[j].key))
        if (digitsOf(list[i].key) !== digitsOf(list[j].key)) continue
        if (boundedDistance(list[i].key, list[j].key, m) <= m) {
          union(i, j)
          if (!reason.has(j)) reason.set(j, 'Spelled almost the same')
        }
      }
    }
  }

  const groups = new Map()
  list.forEach((x, i) => {
    const r = find(i)
    if (!groups.has(r)) groups.set(r, [])
    groups.get(r).push(i)
  })
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => {
      const keys = new Set(g.map((i) => list[i].key))
      return {
        reason: keys.size === 1 ? 'Same name, written differently' : 'Spelled almost the same',
        people: g.map((i) => list[i].p).sort((a, b) => a.name.localeCompare(b.name)),
      }
    })
    .sort((a, b) => b.people.length - a.people.length || a.people[0].name.localeCompare(b.people[0].name))
}

/** "Cables" = "cable", "Accessories" = "accessory", "Boxes" = "box" (only used to compare, never saved) */
const singular = (w) =>
  w.length < 4 ? w : w.replace(/ies$/, 'y').replace(/(ch|sh|x|ss)es$/, '$1').replace(/([^su])s$/, '$1')

/** Category comparison key: also treats "&" as "and", punctuation as a space, and plurals as singulars. */
export const categoryKey = (v) =>
  sortedKey(String(v ?? '').replace(/&/g, ' and ').replace(/[^\p{L}\p{M}\p{N}\s']/gu, ' '))
    .split(' ')
    .map(singular)
    .sort()
    .join(' ')

/** categories: [{ id, name }] → [{ reason, ids }] of likely duplicates. Suggestions only. */
export const findDuplicateCategories = (categories) =>
  findDuplicateGroups(categories, { keyOf: categoryKey, minTypoLength: 7 }).map((g) => ({
    reason: g.reason,
    ids: g.people.map((c) => c.id),
  }))

/** Department comparison key: like categories, and "IT", "IT Dept" and "IT Department" are the same. */
export const departmentKey = (v) => categoryKey(String(v ?? '').replace(/\b(department|dept)\b\.?/gi, ' '))

/** departments: [{ name }] → [{ reason, names }] of likely duplicates. Suggestions only. */
export const findDuplicateDepartments = (departments) =>
  findDuplicateGroups(departments, { keyOf: departmentKey, minTypoLength: 7 }).map((g) => ({
    reason: g.reason,
    names: g.people.map((d) => d.name),
  }))
