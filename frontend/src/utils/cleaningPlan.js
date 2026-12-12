/**
 * Event Planner: helpers for the cleaning plan (zones / duty posts) on the screen. Pure functions, no network.
 * The calculation itself lives on the server (backend/src/services/cleaningPlan.js); these only shape its answer
 * for the form, the e-mail and the plan editor.
 */

/** 'Main Bowl' -> 'main-bowl' (an id the server accepts) */
export const slugify = (s) =>
  String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '')

/** An id built from a name that no other id uses ('main-bowl', 'main-bowl-2', ...). */
export function uniqueId(base, taken, fallback = 'item') {
  const root = slugify(base) || fallback
  const used = new Set(taken)
  if (!used.has(root)) return root
  for (let n = 2; n < 10000; n++) {
    const suffix = `-${n}`
    const id = root.slice(0, 40 - suffix.length).replace(/-+$/g, '') + suffix
    if (!used.has(id)) return id
  }
  return `${root.slice(0, 30)}-${Date.now().toString(36)}`
}

/** The venue text for ticked locations: their names in the plan's order ("Main Bowl, Banquet Hall"). */
export const venueFromLocations = (plan, ids) => {
  const on = new Set(ids || [])
  return (plan?.locations || []).filter((l) => on.has(l.id)).map((l) => l.name).join(', ')
}

/**
 * The number to put in Cleaners: one shift, or every shift added together.
 * When the server worked out an adjusted figure (estimates for blank areas, a shared team, an uplift) that is the number;
 * an answer without one (an older server) falls back to the plain totals, exactly as before.
 */
export const cleanersFor = (calc, mode) => {
  if (!calc) return 0
  const a = calc.adjusted
  if (a && Number.isFinite(a.cleaners)) return mode === 'all' ? a.allShifts || 0 : a.cleaners || 0
  return mode === 'all' ? calc.allShifts?.cleaners || 0 : calc.totals?.cleaners || 0
}

/** What the adjusted figure is made of, as short sentences (empty when nothing was adjusted). */
export function adjustmentLines(calc) {
  const a = calc?.adjusted
  if (!a?.changed) return []
  const out = []
  if (a.parts.estimated > 0) {
    const names = (calc.coverage?.estimated || []).map((e) => e.name)
    out.push(`+${a.parts.estimated} estimated for ${names.join(', ')}: no duty post in the plan, sized from similar areas`)
  }
  if (a.parts.uplift > 0) out.push(`+${a.parts.uplift} (${a.options.uplift}%) allowing for what earlier plans fell short on`)
  for (const t of a.parts.teams) out.push(`+${t.perShift.join(' / ')} ${t.name} (${(calc.shifts || []).map((s) => s.name).join(' / ')})`)
  return out
}

const plural = (n, one, many) => (n === 1 ? one : many)

/**
 * The lines that go under CLEANERS in the e-mail's event-day table: the people per zone, then managers.
 * mode 'shift': the figures are for ONE shift (every shift is staffed the same); 'all': the total across all shifts.
 */
export function breakdownLines(calc, mode = 'shift') {
  if (!calc?.totals?.cleaners) return []
  const lines = []
  const shifts = calc.shifts || []
  const adj = calc.adjusted?.changed ? calc.adjusted : null
  const when = shifts.map((s) => `${s.name} ${s.start}–${s.end}`).join(', ')
  if (adj && shifts.length > 1) {
    // adjustments can make the shifts differ (a team that works days only), so say each shift's own number
    const each = adj.perShift.map((s) => `${s.name} ${s.cleaners}`).join(', ')
    lines.push(mode === 'all' ? `${adj.allShifts} in total across ${shifts.length} shifts: ${each} (${when})` : `${adj.cleaners} on the busiest shift: ${each} (${when})`)
  } else if (mode === 'all' && shifts.length > 1) {
    lines.push(`${calc.allShifts.cleaners} in total: ${calc.totals.cleaners} on each of ${shifts.length} shifts (${when})`)
  } else if (shifts.length > 1) {
    lines.push(`${calc.totals.cleaners} per shift, each shift staffed the same (${when})`)
  }
  for (const z of calc.zones || []) {
    if (!z.active) continue
    const parts = []
    if (z.areaCleaners) parts.push(`${z.areaCleaners} area ${plural(z.areaCleaners, 'cleaner', 'cleaners')}`)
    if (z.attendants.total) parts.push(`${z.attendants.total} restroom ${plural(z.attendants.total, 'attendant', 'attendants')}`)
    lines.push(`${z.name}: ${z.cleaners} (${parts.join(' + ')})`)
  }
  if (calc.totals.managers) lines.push(`${calc.totals.managers} zone ${plural(calc.totals.managers, 'manager', 'managers')} per shift, one for each zone in use`)
  lines.push(...adjustmentLines(calc))
  return lines
}

/** A plan from the server, or the built-in template, as an editable copy (numbers as text so a box can be emptied). */
export function toDraft(plan) {
  const p = JSON.parse(JSON.stringify(plan))
  for (const z of p.zones) {
    z.managers = String(z.managers ?? 1)
    for (const post of z.posts) {
      if (post.restroom) { post.male = String(post.male ?? 0); post.female = String(post.female ?? 0) } else post.count = String(post.count ?? 0)
    }
  }
  for (const t of p.sharedTeams || []) t.perShift = (t.perShift || []).map(String)
  return p
}

const num = (v) => (v === '' || v === null || v === undefined ? v : Number(v))

/** The editable copy back to what the server accepts (numbers as numbers; anything not a number is left for the server to refuse). */
export function fromDraft(draft) {
  const p = JSON.parse(JSON.stringify(draft))
  for (const z of p.zones) {
    z.managers = num(z.managers)
    for (const post of z.posts) {
      if (post.restroom) { post.male = num(post.male); post.female = num(post.female); delete post.count; delete post.share } else { post.count = num(post.count); delete post.male; delete post.female }
      if (!post.share) delete post.share
    }
  }
  for (const t of p.sharedTeams || []) t.perShift = (t.perShift || []).map(num)
  return p
}

/** Cleaners per shift when every location is in use, straight from the draft (for the editor's running total). */
export function fullUseHeads(draft) {
  let cleaners = 0
  let attendants = 0
  let posts = 0
  for (const z of draft?.zones || []) {
    for (const p of z.posts || []) {
      posts++
      if (p.restroom) { const n = (Number(p.male) || 0) + (Number(p.female) || 0); attendants += n; cleaners += n } else cleaners += Number(p.count) || 0
    }
  }
  return { cleaners, attendants, posts }
}

/** Remove a location from a draft, and from every post that listed it. */
export function withoutLocation(draft, id) {
  return {
    ...draft,
    locations: draft.locations.filter((l) => l.id !== id),
    zones: draft.zones.map((z) => ({ ...z, posts: z.posts.map((p) => ({ ...p, locations: p.locations.filter((x) => x !== id) })) })),
  }
}

/** Plain-language problems in a draft that the server would refuse, so they can be shown before saving. Empty = fine. */
export function draftProblems(draft) {
  const out = []
  const locIds = new Set((draft?.locations || []).map((l) => l.id))
  if (!draft?.locations?.length) out.push('Add at least one location.')
  for (const l of draft?.locations || []) if (!String(l.name || '').trim()) out.push('A location has no name.')
  for (const z of draft?.zones || []) {
    if (!String(z.name || '').trim()) out.push('A zone has no name.')
    for (const p of z.posts || []) {
      const label = `${z.name || 'A zone'}: ${p.name || 'a duty post'}`
      if (!String(p.name || '').trim()) out.push(`${z.name || 'A zone'}: a duty post has no name.`)
      if (!(p.locations || []).filter((id) => locIds.has(id)).length) out.push(`${label} needs at least one location.`)
    }
  }
  return out
}
