/**
 * Event Planner: closing the gaps in a cleaning deployment (pure functions: no database, no side effects).
 *
 * computeCleaning() answers exactly what the plan says for the ticked locations. Real events leave holes in that answer:
 *   1. BLANK areas       a ticked location that has no duty post at all (or only posts of 0 people), so it adds nobody.
 *   2. UNACCOUNTED areas  a place the event will obviously use but nobody ticked: Entrance D is ticked, a staffed post
 *                         ("Main Bowl seating - Entrance B to centre parting") runs from Entrance B, and Entrance B is not.
 *   3. LOOSE teams        roving restock cleaners and similar teams that are "not tied to a place" and so never counted.
 *   4. LAPSES             what earlier plans got wrong (see plannerLog.js): too few people, locations nobody ticked.
 *
 * This file turns those into numbers the person can see, accept or ignore. It never changes computeCleaning's own answer
 * (`totals`, `zones`, `allShifts` stay as they were); everything here is reported beside it, as `coverage` and `adjusted`.
 * Nothing is added silently: an estimate is labelled as one, and a suggested location is only a suggestion.
 */
import { computeCleaning, matchVenue } from './cleaningPlan.js'

// ---- "similar areas" ---------------------------------------------------------------------------------------------

const words = (s) =>
  String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)

const singular = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)
const compact = (v) => words(v).join('')
const NUMBERING = /^(\d+|\d+(st|nd|rd|th)|[a-z])$/ // 1, 2, 2nd, B, D ...

/**
 * The "family" of a location: its name without the number or letter that tells siblings apart.
 * Exhibition Hall 1 / Exhibition Hall 2 -> "exhibition hall"; Cinema 3 -> "cinema"; Entrance B / D -> "entrance";
 * 6th Floor / 7th Floor -> "floor". A location that is nothing but a number or letter keeps its own name.
 */
export function familyKey(name) {
  const w = words(name).map(singular)
  while (w.length > 1 && NUMBERING.test(w[w.length - 1])) w.pop()
  while (w.length > 1 && NUMBERING.test(w[0])) w.shift()
  return w.join(' ')
}

const GENERIC_HEAD = new Set(['area', 'place', 'zone', 'main', 'external'])
/** The last word of a family ("changing room" -> "room"): a looser, second-best way of calling two places alike. */
const headWord = (name) => {
  const k = familyKey(name).split(' ')
  const h = k[k.length - 1]
  return h && !GENERIC_HEAD.has(h) && h.length > 2 ? h : ''
}

/**
 * What each location "carries" in the plan: the people of every post that lists it, a shared post split evenly between
 * the locations that switch it on (so two halls sharing one concession team count half each).
 * Returns Map(locationId -> { area, attendants, posts }) for locations that carry anyone.
 */
export function locationLoad(plan) {
  const load = new Map()
  const add = (id, area, att) => {
    const cur = load.get(id) || { area: 0, attendants: 0, posts: 0 }
    cur.area += area; cur.attendants += att; cur.posts += 1
    load.set(id, cur)
  }
  for (const z of plan.zones) {
    for (const p of z.posts) {
      const n = p.locations.length || 1
      const heads = p.restroom ? p.male + p.female : p.count
      if (!heads) continue
      for (const id of p.locations) (p.restroom ? add(id, 0, heads / n) : add(id, heads / n, 0))
    }
  }
  return load
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  if (!s.length) return 0
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/**
 * A location the plan has no people for, estimated from the places most like it.
 * Peers are, in order: same family (Exhibition Hall 1 for Exhibition Hall 2), then same last word (Changing Room).
 * The estimate is the MEDIAN of the peers' own loads, rounded up, so one oversized peer cannot drag it.
 */
export function estimateBlank(plan, id, load = locationLoad(plan)) {
  const me = plan.locations.find((l) => l.id === id)
  return me ? estimateFor(plan, me.name, id, load) : null
}

/**
 * The same estimate for an area known only by NAME: one the plan has no location for at all (an activation sheet asks for
 * "Entrance C", the plan only has Entrances B and D). `selfId` is left out of the peers when the place is in the plan.
 */
export function estimateFor(plan, name, selfId, load = locationLoad(plan)) {
  const others = plan.locations.filter((l) => l.id !== selfId && load.has(l.id))
  const fam = familyKey(name)
  let peers = fam ? others.filter((l) => familyKey(l.name) === fam) : []
  let tier = 'same kind of place'
  if (!peers.length) {
    const head = headWord(name)
    peers = head ? others.filter((l) => headWord(l.name) === head) : []
    tier = 'similar kind of place'
  }
  if (!peers.length) return null
  const area = Math.ceil(median(peers.map((l) => load.get(l.id).area)) - 1e-9)
  const attendants = Math.ceil(median(peers.map((l) => load.get(l.id).attendants)) - 1e-9)
  if (area + attendants <= 0) return null
  return {
    id: selfId || null, name, area, attendants, cleaners: area + attendants,
    confidence: tier === 'same kind of place' && peers.length >= 2 ? 'good' : tier === 'same kind of place' ? 'fair' : 'rough',
    basedOn: peers.map((l) => l.name),
    reason: `${peers.length === 1 ? peers[0].name : `${peers.length} ${tier}s (${peers.slice(0, 3).map((l) => l.name).join(', ')}${peers.length > 3 ? ', ...' : ''})`} ${peers.length === 1 ? 'is' : 'are'} staffed with ${area + attendants === 1 ? '1 person' : `about ${area + attendants} people`} each`,
  }
}

// ---- places that are probably in use but not ticked --------------------------------------------------------------

const hasRun = (hay, needle) => {
  if (!needle.length || needle.length > hay.length) return false
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) { ok = false; break }
    if (ok) return true
  }
  return false
}

/**
 * Signal 1, from the plan itself ("mirror"): a staffed duty post names a place that is not ticked, and a sibling of that
 * place IS ticked. "Main Bowl seating - Entrance B to centre parting" names Entrance B; Entrance D (its sibling) is ticked.
 * Needing the ticked sibling keeps it honest: "Main Bowl 6th and 7th Floor seating" also contains "7th Floor", but nobody
 * ticked "6th Floor", so the Main Bowl's upper seating is not mistaken for the 7th Floor space.
 */
function mirrorSignals(plan, on, activePosts) {
  const out = new Map()
  const byFamily = new Map()
  for (const l of plan.locations) {
    const k = familyKey(l.name)
    if (!byFamily.has(k)) byFamily.set(k, [])
    byFamily.get(k).push(l)
  }
  for (const l of plan.locations) {
    if (on.has(l.id)) continue
    const sibs = (byFamily.get(familyKey(l.name)) || []).filter((s) => s.id !== l.id && on.has(s.id))
    if (!sibs.length) continue
    const mine = words(l.name)
    const hit = activePosts.find((p) => hasRun(words(p.name), mine))
    if (!hit) continue
    out.set(l.id, { source: 'plan', reason: `${sibs[0].name} is ticked and the staffed post “${hit.name}” runs from ${l.name}` })
  }
  return out
}

/**
 * Signal 2, from history: past events that used the same places also used this one.
 *   history  [{ venue }] location texts of past events (any shape the planner already accepts)
 * Needs at least 3 comparable past events and a 60% share, so a coincidence is not turned into a rule.
 */
function historySignals(plan, on, history) {
  const out = new Map()
  if (!on.size || !history?.length) return out
  const sets = history.map((h) => new Set(matchVenue(plan, h.venue || ''))).filter((s) => s.size)
  const sel = [...on]
  let pool = sets.filter((s) => sel.every((id) => s.has(id)))
  let kind = 'the same places'
  if (pool.length < 3) {
    pool = sets.filter((s) => { const n = sel.filter((id) => s.has(id)).length; return n >= 1 && n / sel.length >= 0.5 })
    kind = 'similar places'
  }
  if (pool.length < 3) return out
  const names = new Map(plan.locations.map((l) => [l.id, l.name]))
  const counts = new Map()
  for (const s of pool) for (const id of s) if (!on.has(id)) counts.set(id, (counts.get(id) || 0) + 1)
  for (const [id, k] of counts) {
    if (k / pool.length >= 0.6 && names.has(id)) out.set(id, { source: 'history', reason: `${names.get(id)} was also used at ${k} of ${pool.length} past events that used ${kind}` })
  }
  return out
}

/** Signal 3, from lapses: earlier plans for the same kind of event were missing this place when the event happened. */
function lapseSignals(plan, on, missed) {
  const out = new Map()
  for (const m of missed || []) {
    if (on.has(m.id) || !plan.locations.some((l) => l.id === m.id) || m.count < 2) continue
    out.set(m.id, { source: 'lapses', reason: `Earlier plans left ${m.name} out ${m.count} times, then the event used it` })
  }
  return out
}

/**
 * Everything the plain calculation leaves out, for the locations in use.
 *   blank      ticked places with no duty post, each with an estimate from similar places (or none, honestly)
 *   implied    places not ticked that probably are in use, each with what ticking it would add
 *   teams      the shared teams, per shift (so the person can add one to the Cleaners number)
 * `base` is computeCleaning's result for the same ticks (passed in so it is not worked out twice).
 */
export function analyseCoverage(plan, selected, { history = [], missed = [], requested = [], base = computeCleaning(plan, selected) } = {}) {
  const on = new Set(base.selected)
  const load = locationLoad(plan)
  const activePosts = base.zones.flatMap((z) => z.posts)

  const blank = []
  const estimated = []
  for (const l of plan.locations) {
    if (!on.has(l.id) || load.has(l.id)) continue
    const est = estimateBlank(plan, l.id, load)
    if (est) estimated.push(est)
    blank.push({ id: l.id, name: l.name, estimated: !!est })
  }

  // Areas the event asked for (an activation sheet ticks "Entrance C") that the plan has no location for: sized from the
  // places most like them, exactly as a blank ticked place is. They are estimates, never plan figures.
  const known = new Set(plan.locations.map((l) => compact(l.name)))
  const seen = new Set()
  for (const raw of requested) {
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim()
    const key = compact(name)
    if (!name || known.has(key) || seen.has(key)) continue // already a place in the plan, or listed twice
    seen.add(key)
    const est = estimateFor(plan, name, null, load)
    const id = `requested-${key}`.slice(0, 40)
    if (est) estimated.push({ ...est, id, source: 'sheet' })
    blank.push({ id, name, estimated: !!est, source: 'sheet' })
  }

  // the three signals, strongest first; the first one to name a place gives its reason
  const signals = [mirrorSignals(plan, on, activePosts), historySignals(plan, on, history), lapseSignals(plan, on, missed)]
  const implied = []
  for (const l of plan.locations) {
    if (on.has(l.id)) continue
    const hits = signals.map((m) => m.get(l.id)).filter(Boolean)
    if (!hits.length) continue
    const withIt = computeCleaning(plan, [...on, l.id])
    implied.push({
      id: l.id, name: l.name,
      source: hits[0].source, reason: hits[0].reason, also: hits.slice(1).map((h) => h.reason),
      confidence: hits.length > 1 || hits[0].source === 'plan' ? 'good' : 'fair',
      addsCleaners: Math.max(0, withIt.totals.cleaners - base.totals.cleaners),
      addsManagers: Math.max(0, withIt.totals.managers - base.totals.managers),
    })
  }
  implied.sort((a, b) => b.addsCleaners - a.addsCleaners || a.name.localeCompare(b.name))

  return {
    blank,
    estimated,
    implied,
    teams: plan.sharedTeams.map((t, i) => ({ index: i, name: t.name, perShift: t.perShift, note: t.note || '' })),
  }
}

// ---- the adjusted numbers ----------------------------------------------------------------------------------------

export const MAX_UPLIFT_PCT = 50

/**
 * The totals once the chosen adjustments are applied, beside (never instead of) the plain ones.
 *   estimates  add the estimated blank areas (default true)
 *   teams      indexes of shared teams to add to the Cleaners number (roving restock cleaners, say)
 *   uplift     whole percent added on top of the people (what past lapses suggest), rounded up
 * Zone managers are never changed. Teams are added after the uplift: they are a fixed headcount, not an estimate.
 */
export function adjustTotals(plan, base, coverage, { estimates = true, teams = [], uplift = 0 } = {}) {
  const pct = Math.min(MAX_UPLIFT_PCT, Math.max(0, Math.trunc(Number(uplift) || 0)))
  const estAdd = estimates ? coverage.estimated.reduce((s, e) => s + e.cleaners, 0) : 0
  const chosen = [...new Set((teams || []).filter((i) => Number.isInteger(i) && i >= 0 && i < plan.sharedTeams.length))].sort((a, b) => a - b)
  const core = base.totals.cleaners + estAdd
  const withUplift = pct ? Math.ceil((core * (100 + pct)) / 100 - 1e-9) : core
  const perShift = plan.shifts.map((_, i) => withUplift + chosen.reduce((s, t) => s + (plan.sharedTeams[t].perShift[i] || 0), 0))
  const peak = perShift.length ? Math.max(...perShift) : withUplift
  return {
    cleaners: peak, // the number for one shift: the busiest shift when teams make the shifts differ
    perShift: perShift.map((n, i) => ({ name: plan.shifts[i].name, cleaners: n })),
    allShifts: perShift.reduce((s, n) => s + n, 0),
    managers: base.totals.managers,
    parts: {
      plan: base.totals.cleaners,
      estimated: estAdd,
      uplift: withUplift - core,
      teams: chosen.map((t) => ({ index: t, name: plan.sharedTeams[t].name, perShift: plan.sharedTeams[t].perShift })),
    },
    options: { estimates: !!estimates, teams: chosen, uplift: pct },
    changed: peak !== base.totals.cleaners || perShift.some((n) => n !== base.totals.cleaners),
  }
}

/** Areas asked for that the plan lacks, from the request: names separated by |, at most 8 short plain ones. */
export function readRequested(q) {
  const raw = String(Array.isArray(q.requested) ? q.requested[0] : q.requested ?? '').trim()
  if (!raw) return { value: [] }
  const names = raw.split('|').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)
  if (names.length > 8 || names.some((n) => n.length > 60 || !/^[\p{L}\p{N} '&().,/-]+$/u.test(n))) return { error: 'The requested areas are not valid' }
  return { value: [...new Set(names)] }
}

/** Readers for the request's optional adjustment parameters: bad input is refused, never guessed. */
export function readAdjustments(q, teamCount) {
  const one = (v) => String(Array.isArray(v) ? v[0] : v ?? '')
  const est = one(q.estimates).trim()
  if (est && !['0', '1'].includes(est)) return { error: 'estimates must be 0 or 1' }
  const rawTeams = one(q.teams).trim()
  const teams = rawTeams ? rawTeams.split(',').map((x) => x.trim()) : []
  if (teams.length > 10 || teams.some((x) => !/^\d{1,2}$/.test(x))) return { error: 'The teams are not valid' }
  const idx = teams.map(Number)
  if (idx.some((i) => i >= teamCount)) return { error: 'The teams are not valid' }
  const up = one(q.uplift).trim()
  if (up && (!/^\d{1,2}$/.test(up) || Number(up) > MAX_UPLIFT_PCT)) return { error: `uplift must be a whole number from 0 to ${MAX_UPLIFT_PCT}` }
  return { value: { estimates: est !== '0', teams: idx, uplift: up ? Number(up) : 0 } }
}
