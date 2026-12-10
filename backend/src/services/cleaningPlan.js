/**
 * Cleaning deployment for the Event Planner (pure functions: no database, no side effects, easy to test).
 *
 * A site describes its cleaning plan once: the LOCATIONS an event can use, the ZONES the building is divided into and
 * the duty POSTS in each zone (how many cleaners or restroom attendants stand where). Each post lists the locations
 * that switch it on. Planning an event then means ticking the locations in use; the posts those locations need, and so
 * the people per shift, follow from the plan instead of being guessed from past events.
 *
 * This is deliberately separate from forecast.js: past events learn "how many per guest", the cleaning plan knows
 * "how many for these spaces". The planner shows both and the person chooses; nothing here reads or writes stock.
 *
 * Stored per site as JSON in app_settings (key cleaning_plan_<siteId>), so it needs no new table and a backup taken
 * before this feature existed still restores (the planner simply shows no plan until one is saved).
 */
import { locationAreas } from './forecast.js'

export const PLAN_VERSION = 1
export const MAX_PLAN_BYTES = 120_000
export const LIMITS = { locations: 150, zones: 20, postsPerZone: 100, posts: 600, shifts: 4, teams: 10, locationsPerPost: 60 }

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** A ready id from a name: 'Main Bowl' -> 'main-bowl' (for the screen that adds places and posts). */
export const slugify = (s) =>
  String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '')

const line = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
const whole = (v, min, max) => {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : null
}

/**
 * Validates a cleaning plan from a request and returns { value } (cleaned, only known fields) or { error } with a
 * sentence a person can act on. Strict on purpose: a wrong number is refused, never silently corrected.
 */
export function readPlan(input) {
  const bad = (error) => ({ error })
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('The cleaning plan is not valid')

  const name = line(input.name) || 'Cleaning plan'
  if (name.length > 100) return bad('The plan name must be 100 characters or fewer')
  const source = line(input.source)
  if (source.length > 120) return bad('The plan reference must be 120 characters or fewer')

  // shifts
  if (!Array.isArray(input.shifts) || !input.shifts.length || input.shifts.length > LIMITS.shifts) return bad(`Add between 1 and ${LIMITS.shifts} shifts`)
  const shifts = []
  for (const [i, s] of input.shifts.entries()) {
    const sn = line(s?.name)
    if (!sn || sn.length > 30) return bad(`Shift ${i + 1}: enter a name (up to 30 characters)`)
    if (!HM.test(String(s?.start || '')) || !HM.test(String(s?.end || ''))) return bad(`Shift "${sn}": the start and end must be times (HH:MM)`)
    if (s.start === s.end) return bad(`Shift "${sn}": the start and end are the same`)
    shifts.push({ name: sn, start: s.start, end: s.end })
  }

  // locations
  if (!Array.isArray(input.locations) || !input.locations.length) return bad('Add at least one location')
  if (input.locations.length > LIMITS.locations) return bad(`A plan can have up to ${LIMITS.locations} locations`)
  const locations = []
  const locIds = new Set()
  const locNames = new Set()
  for (const l of input.locations) {
    const id = String(l?.id ?? '')
    const ln = line(l?.name)
    if (!SLUG.test(id)) return bad(`Location "${ln || id}": the id is not valid`)
    if (locIds.has(id)) return bad(`Location id "${id}" is used twice`)
    if (!ln || ln.length > 60) return bad('Every location needs a name of up to 60 characters')
    if (locNames.has(ln.toLowerCase())) return bad(`There are two locations called "${ln}"`)
    const note = line(l?.note)
    if (note.length > 100) return bad(`Location "${ln}": the note must be 100 characters or fewer`)
    locIds.add(id)
    locNames.add(ln.toLowerCase())
    locations.push({ id, name: ln, ...(note ? { note } : {}) })
  }

  // zones and posts
  if (!Array.isArray(input.zones) || !input.zones.length) return bad('Add at least one zone')
  if (input.zones.length > LIMITS.zones) return bad(`A plan can have up to ${LIMITS.zones} zones`)
  const zones = []
  const zoneIds = new Set()
  const postIds = new Set()
  let postTotal = 0
  for (const z of input.zones) {
    const id = String(z?.id ?? '')
    const zn = line(z?.name)
    if (!SLUG.test(id) || zoneIds.has(id)) return bad(`Zone "${zn || id}": the id is not valid or is used twice`)
    if (!zn || zn.length > 80) return bad('Every zone needs a name of up to 80 characters')
    const managers = z?.managers === undefined ? 1 : whole(z.managers, 0, 50)
    if (managers === null) return bad(`${zn}: managers must be a whole number from 0 to 50`)
    if (!Array.isArray(z?.posts) || z.posts.length > LIMITS.postsPerZone) return bad(`${zn}: up to ${LIMITS.postsPerZone} duty posts per zone`)
    zoneIds.add(id)
    const posts = []
    for (const p of z.posts) {
      const pid = String(p?.id ?? '')
      const pn = line(p?.name)
      if (!SLUG.test(pid) || postIds.has(pid)) return bad(`${zn}, post "${pn || pid}": the id is not valid or is used twice`)
      if (!pn || pn.length > 100) return bad(`${zn}: every duty post needs a name of up to 100 characters`)
      postIds.add(pid)
      if (++postTotal > LIMITS.posts) return bad(`A plan can have up to ${LIMITS.posts} duty posts`)
      const locs = Array.isArray(p?.locations) ? [...new Set(p.locations.map(String))] : []
      if (!locs.length) return bad(`${zn}, "${pn}": choose at least one location that needs this post`)
      if (locs.length > LIMITS.locationsPerPost) return bad(`${zn}, "${pn}": too many locations`)
      const missing = locs.find((x) => !locIds.has(x))
      if (missing) return bad(`${zn}, "${pn}": it refers to a location that does not exist (${missing})`)
      if (p.restroom) {
        const male = whole(p.male ?? 0, 0, 200)
        const female = whole(p.female ?? 0, 0, 200)
        if (male === null || female === null) return bad(`${zn}, "${pn}": attendants must be whole numbers from 0 to 200`)
        posts.push({ id: pid, name: pn, restroom: true, male, female, locations: locs })
      } else {
        const count = whole(p.count, 0, 500)
        if (count === null) return bad(`${zn}, "${pn}": cleaners must be a whole number from 0 to 500`)
        posts.push({ id: pid, name: pn, count, locations: locs, ...(p.share && locs.length > 1 ? { share: true } : {}) })
      }
    }
    zones.push({ id, name: zn, managers, posts })
  }

  // teams that are not tied to a place (movers, a roving restock team): shown, never added to the result
  const rawTeams = input.sharedTeams ?? []
  if (!Array.isArray(rawTeams) || rawTeams.length > LIMITS.teams) return bad(`Up to ${LIMITS.teams} shared teams`)
  const sharedTeams = []
  for (const t of rawTeams) {
    const tn = line(t?.name)
    if (!tn || tn.length > 60) return bad('Every shared team needs a name of up to 60 characters')
    const per = Array.isArray(t?.perShift) ? t.perShift.map((n) => whole(n ?? 0, 0, 1000)) : []
    if (per.length !== shifts.length || per.some((n) => n === null)) return bad(`${tn}: give a whole number for each of the ${shifts.length} shift${shifts.length === 1 ? '' : 's'}`)
    const note = line(t?.note)
    if (note.length > 80) return bad(`${tn}: the note must be 80 characters or fewer`)
    sharedTeams.push({ name: tn, perShift: per, ...(note ? { note } : {}) })
  }

  const value = { version: PLAN_VERSION, name, ...(source ? { source } : {}), shifts, sharedTeams, locations, zones }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_PLAN_BYTES) return bad('The cleaning plan is too large')
  return { value }
}

// ---- the calculation ------------------------------------------------------------------------------------------

/** People a post needs when `used` of its locations are in use (0 when none is). */
function postHeads(post, used) {
  if (!used) return { cleaners: 0, male: 0, female: 0 }
  if (post.restroom) return { cleaners: post.male + post.female, male: post.male, female: post.female }
  // one team spread over several places (Cinema 1-3): its size follows how many of them are used, rounded up
  const n = post.share && post.locations.length > 1 ? Math.ceil((post.count * used) / post.locations.length - 1e-9) : post.count
  return { cleaners: n, male: 0, female: 0 }
}

function tally(plan, on) {
  const zones = plan.zones.map((z) => {
    const posts = []
    let areaCleaners = 0
    let male = 0
    let female = 0
    for (const p of z.posts) {
      const used = p.locations.filter((l) => on.has(l)).length
      if (!used) continue
      const h = postHeads(p, used)
      if (!h.cleaners) continue
      posts.push({ id: p.id, name: p.name, restroom: !!p.restroom, count: h.cleaners, male: h.male, female: h.female, shared: !!p.share, locationsInUse: used, locationsTotal: p.locations.length })
      if (p.restroom) { male += h.male; female += h.female } else areaCleaners += h.cleaners
    }
    const attendants = male + female
    const active = posts.length > 0
    return { id: z.id, name: z.name, active, managers: active ? z.managers : 0, areaCleaners, attendants: { male, female, total: attendants }, cleaners: areaCleaners + attendants, posts }
  })
  const sum = (f) => zones.reduce((s, z) => s + f(z), 0)
  return {
    zones,
    totals: {
      managers: sum((z) => z.managers),
      areaCleaners: sum((z) => z.areaCleaners),
      attendants: { male: sum((z) => z.attendants.male), female: sum((z) => z.attendants.female), total: sum((z) => z.attendants.total) },
      cleaners: sum((z) => z.cleaners),
      restrooms: sum((z) => z.posts.filter((p) => p.restroom).length),
      posts: sum((z) => z.posts.length),
      zonesInUse: zones.filter((z) => z.active).length,
    },
  }
}

/**
 * The cleaning deployment for the locations in use.
 *   plan      a plan accepted by readPlan
 *   selected  location ids that are in use (unknown ids are ignored and reported back)
 * Returns the zones (only those with posts are `active`), the totals per shift, the same for all shifts together and,
 * for comparison, what the whole building needs. Every shift carries the full complement, as the plan staffs it.
 * Zone managers and shared teams are reported beside the cleaners, never inside `cleaners`.
 */
export function computeCleaning(plan, selected = []) {
  const known = new Set(plan.locations.map((l) => l.id))
  const ids = [...new Set((Array.isArray(selected) ? selected : []).map(String))]
  const on = new Set(ids.filter((id) => known.has(id)))
  const { zones, totals } = tally(plan, on)
  const full = tally(plan, known).totals
  const n = plan.shifts.length
  return {
    selected: plan.locations.filter((l) => on.has(l.id)).map((l) => l.id),
    unknown: ids.filter((id) => !known.has(id)),
    zones,
    totals,
    full: { cleaners: full.cleaners, managers: full.managers, attendants: full.attendants.total, posts: full.posts },
    shifts: plan.shifts.map((s, i) => ({
      ...s,
      cleaners: totals.cleaners,
      managers: totals.managers,
      shared: plan.sharedTeams.map((t) => ({ name: t.name, count: t.perShift[i] })).filter((t) => t.count > 0),
    })),
    allShifts: { count: n, cleaners: totals.cleaners * n, managers: totals.managers * n },
    sharedTeams: plan.sharedTeams,
  }
}

/**
 * Which locations does a free-text venue ("Mainbowl, Exhibition Hall 2, Banquet Hall") name? Reuses the planner's own
 * spelling-insensitive area keys, so "Main Bowl" / "Mainbowl Hall" and "Cinema 1,2&3" all find their locations.
 * A location counts only when every area key of its name is present. Used to suggest ticks, never to tick silently.
 */
export function matchVenue(plan, venue) {
  const named = locationAreas(venue)
  if (!named.size) return []
  const hit = new Set()
  for (const l of plan.locations) {
    const keys = locationAreas(l.name)
    if (keys.size > 0 && [...keys].every((k) => named.has(k))) hit.add(l.id)
  }
  // A family written without numbers ("Cinemas", "Exhibition Halls") stands for every numbered place of that name
  // (Cinema 1-3, Exhibition Hall 1 & 2). Only when the family has more than one member, so it can never pick one at random.
  for (const k of named) {
    if (/\d$/.test(k)) continue
    const family = plan.locations.filter((l) => {
      const keys = [...locationAreas(l.name)]
      return keys.length === 1 && /\d$/.test(keys[0]) && keys[0].replace(/\d+$/, '') === k
    })
    if (family.length > 1) for (const l of family) hit.add(l.id)
  }
  return plan.locations.filter((l) => hit.has(l.id)).map((l) => l.id)
}
