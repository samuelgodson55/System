/**
 * Event Planner: the cleaning deployment as something to hand out ("who is stationed where").
 *
 * Pure functions, no browser APIs and no network: they only READ the answer the planner is already showing
 * (`calc`, from /planner/cleaning-plan/calc) and the site's cleaning plan, and shape it into tables. The file writers
 * (utils/deploymentExport.js) take those tables to Excel, PDF and CSV, so every format carries the same figures.
 *
 * One model, three views:
 *   deploymentTable()  grouped by zone, one row per duty post, with a headcount per shift and room to write names
 *                      (the printable sheet: PDF, and the first Excel sheet)
 *   rosterTable()      one row per PERSON per shift with a blank Name column (the Excel roster sheet and the CSV)
 *   gapsTable()        what was estimated, suggested but not ticked, or added from shared teams (so nothing is hidden)
 *
 * The totals are always added up from the rows themselves and then compared with the planner's own adjusted figure
 * (`model.reconciled`), so a file can never quietly disagree with the screen it was made from.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const NAME_LINES_MAX = 12 // a post with more people than this shows "1. ... 12." and a "+N more" line, not a page of blanks

/** '2026-12-12' -> '12 Dec 2026' (by hand: no time-zone surprises). Anything else comes back trimmed, '' for nothing. */
export function prettyDate(v) {
  const s = String(v ?? '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (!m) return s
  const month = MONTHS[Number(m[2]) - 1]
  return month ? `${Number(m[3])} ${month} ${m[1]}` : s
}

export const MAX_EVENT_DAYS = 31
const ISO_DAY = /^\d{4}-\d{2}-\d{2}/
const dayMs = (v) => (ISO_DAY.test(String(v ?? '')) ? Date.parse(`${String(v).slice(0, 10)}T00:00:00Z`) : NaN)

/** Every date of an event, first to last ('YYYY-MM-DD'). One date if there is no later last day; [] without a first day. */
export function eventDates(first, last) {
  const a = dayMs(first)
  if (Number.isNaN(a)) return []
  const b = dayMs(last)
  const n = Number.isNaN(b) || b < a ? 1 : Math.min(Math.round((b - a) / 86400000) + 1, MAX_EVENT_DAYS)
  return Array.from({ length: n }, (_, i) => new Date(a + i * 86400000).toISOString().slice(0, 10))
}

/** The "Last day" to fill in for a picked event: '' for a one-day event. Recorded multi-day numbers win over the event's dates. */
export function lastDayFor(start, end, recordedDays = 0) {
  if (recordedDays > 1) {
    const a = dayMs(start)
    return Number.isNaN(a) ? '' : new Date(a + (recordedDays - 1) * 86400000).toISOString().slice(0, 10)
  }
  // a season or long booking is not one event to staff day after day: leave it empty, as before
  if ((dayMs(end) - dayMs(start)) / 86400000 >= MAX_EVENT_DAYS) return ''
  const days = eventDates(start, end)
  return days.length > 1 ? days[days.length - 1] : ''
}

/** One model per day. Staffing is the same every day; the date (and so the name lines to fill in) is what differs. */
export function buildDeploymentDays({ calc, plan, event = {} } = {}, dates = []) {
  const list = dates.length ? dates : [event.date]
  const models = list.map((date) => buildDeployment({ calc, plan, event: { ...event, date } }))
  return models.every(Boolean) ? models : []
}

const plural = (n, one, many) => (n === 1 ? one : many)
const whole = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0)
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()

/** "1. ________" lines for people to write on. 0 people -> a dash, so an empty cell is never mistaken for "forgotten". */
export function nameLines(n) {
  const count = whole(n)
  if (!count) return '-'
  const shown = Math.min(count, NAME_LINES_MAX)
  const lines = Array.from({ length: shown }, (_, i) => `${i + 1}. ____________`)
  if (count > shown) lines.push(`+${count - shown} more`)
  return lines.join('\n')
}

/**
 * Builds the export model for what is on screen.
 *   calc   the planner's cleaning answer (zones, totals, shifts, and optionally coverage / adjusted)
 *   plan   the site's cleaning plan (to say which ticked locations each post covers); optional
 *   event  { name, date, venue, startTime, endTime, attendance }; all optional
 * Returns null when there is nothing to hand out (no calc, or nobody needed).
 */
export function buildDeployment({ calc, plan = null, event = {} } = {}) {
  if (!calc || !Array.isArray(calc.zones) || !Array.isArray(calc.shifts) || !calc.shifts.length) return null

  const shifts = calc.shifts.map((s) => ({ name: clean(s.name) || 'Shift', start: s.start || '', end: s.end || '', label: `${clean(s.name) || 'Shift'} ${s.start || ''}–${s.end || ''}`.trim() }))
  const nShifts = shifts.length
  const each = (n) => Array.from({ length: nShifts }, () => whole(n))

  const locName = new Map((plan?.locations || []).map((l) => [l.id, l.name]))
  const selected = new Set(calc.selected || [])
  const postLocations = new Map() // post id -> the ticked locations that switch it on
  for (const z of plan?.zones || []) {
    for (const p of z.posts || []) postLocations.set(p.id, (p.locations || []).filter((id) => selected.has(id)).map((id) => locName.get(id) || id))
  }

  const adjusted = calc.adjusted && Number.isFinite(calc.adjusted.cleaners) ? calc.adjusted : null
  const estimatesOn = adjusted ? !!adjusted.options?.estimates : false
  const coverage = calc.coverage || null

  const posts = []
  const managers = []
  for (const z of calc.zones) {
    if (!z.active) continue
    for (const p of z.posts) {
      posts.push({
        zoneId: z.id, zone: z.name, kind: p.restroom ? 'restroom' : 'area', name: p.name,
        where: (postLocations.get(p.id) || []).join(', '),
        male: p.restroom ? whole(p.male) : 0, female: p.restroom ? whole(p.female) : 0,
        perShift: each(p.count),
        note: p.shared && p.locationsInUse < p.locationsTotal ? `${p.locationsInUse} of ${p.locationsTotal} places in use` : '',
      })
    }
    if (z.managers) managers.push({ zoneId: z.id, zone: z.name, count: whole(z.managers) })
  }

  // ---- what the planner added on top of the plan (only when the on-screen figure includes it) ----
  const EST = 'Estimated areas (no duty post in the plan)'
  if (adjusted && estimatesOn) {
    for (const e of coverage?.estimated || []) {
      posts.push({ zoneId: 'estimated', zone: EST, kind: 'estimate', name: `${e.name} (estimate)`, where: e.name, male: 0, female: 0, perShift: each(e.cleaners), note: `${e.confidence || 'rough'} estimate · ${e.reason || 'from similar areas'}` })
    }
  }
  const uplift = adjusted ? whole(adjusted.parts?.uplift) : 0
  if (uplift) {
    posts.push({ zoneId: 'allowance', zone: 'Allowance', kind: 'allowance', name: `Reserve cleaners (+${adjusted.options?.uplift || 0}% for earlier shortfalls)`, where: 'Wherever needed', male: 0, female: 0, perShift: each(uplift), note: 'Allowance, not a duty post' })
  }
  for (const t of adjusted?.parts?.teams || []) {
    const per = Array.from({ length: nShifts }, (_, i) => whole(t.perShift?.[i]))
    if (per.some((n) => n > 0)) posts.push({ zoneId: 'teams', zone: 'Shared teams (not tied to a place)', kind: 'team', name: t.name, where: 'Roving', male: 0, female: 0, perShift: per, note: '' })
  }

  const perShiftTotal = shifts.map((_, i) => posts.reduce((s, p) => s + p.perShift[i], 0))
  const managersPerShift = managers.reduce((s, m) => s + m.count, 0)
  const expected = adjusted ? adjusted.perShift.map((x) => whole(x.cleaners)) : each(calc.totals?.cleaners)
  const reconciled = perShiftTotal.length === expected.length && perShiftTotal.every((n, i) => n === expected[i])
  if (!posts.length) return null

  const names = (plan?.locations || []).filter((l) => selected.has(l.id)).map((l) => l.name)
  const suggestions = (coverage?.implied || []).map((x) => ({ name: x.name, addsCleaners: x.addsCleaners, addsManagers: x.addsManagers || 0, reason: x.reason }))
  const switchedOff = adjusted && !estimatesOn ? coverage?.estimated || [] : []

  const eventName = clean(event.name)
  const date = prettyDate(event.date)
  const title = ['Cleaning deployment', eventName && `: ${eventName}`].filter(Boolean).join('')
  const window = event.startTime && event.endTime ? `${event.startTime}–${event.endTime}` : ''

  const adjustments = []
  if (adjusted?.changed) {
    if (adjusted.parts.estimated > 0 && estimatesOn) adjustments.push(`estimates for areas with no duty post (+${adjusted.parts.estimated})`)
    if (uplift) adjustments.push(`${adjusted.options.uplift}% allowance (+${uplift})`)
    for (const t of adjusted.parts.teams) adjustments.push(`${t.name} (${t.perShift.join(' / ')})`)
  }

  const peak = Math.max(...perShiftTotal)
  const filters = [
    names.length ? `Locations in use: ${names.join(', ')}` : '',
    adjustments.length ? `Includes: ${adjustments.join('; ')}` : '',
    suggestions.length ? `Not ticked but probably in use: ${suggestions.map((s) => `${s.name} (+${s.addsCleaners})`).join(', ')}` : '',
    reconciled ? '' : 'Check: the rows add up differently from the planner figure on screen',
  ].filter(Boolean)

  const summary = [
    { label: shifts.length > 1 ? 'Cleaners per shift (busiest)' : 'Cleaners on duty', value: peak },
    shifts.length > 1 ? { label: `Across all ${shifts.length} shifts`, value: perShiftTotal.reduce((s, n) => s + n, 0) } : null,
    { label: 'Zone managers per shift', value: managersPerShift },
    { label: 'Duty posts', value: posts.length },
    { label: shifts.length > 1 ? 'Shifts' : 'Shift', value: shifts.map((s) => s.label).join(' · ') },
    event.attendance ? { label: 'Expected attendance', value: Number(event.attendance).toLocaleString('en-US') } : null,
    date ? { label: window ? 'Event date and hours' : 'Event date', value: window ? `${date}, ${window}` : date } : null,
  ].filter(Boolean)

  return {
    title, eventName, date, venue: clean(event.venue), shifts, posts, managers, locations: names,
    totals: { perShift: perShiftTotal, allShifts: perShiftTotal.reduce((s, n) => s + n, 0), managersPerShift },
    reconciled, filters, summary,
    gaps: {
      estimated: (coverage?.estimated || []).map((e) => ({ name: e.name, cleaners: e.cleaners, confidence: e.confidence, reason: e.reason, included: estimatesOn })),
      suggestions, switchedOff: switchedOff.map((e) => e.name),
      teams: (adjusted?.parts?.teams || []).map((t) => ({ name: t.name, perShift: t.perShift })),
      uplift: uplift ? { pct: adjusted.options.uplift, added: uplift } : null,
    },
    fileBase: ['Cleaning_deployment', eventName].filter(Boolean).join('_'), // the writers add the export date, like every other export
  }
}

const sum = (xs) => xs.reduce((s, n) => s + n, 0)
const zoneOrder = (model) => {
  const seen = new Map()
  for (const p of model.posts) if (!seen.has(p.zoneId)) seen.set(p.zoneId, p.zone)
  return [...seen].map(([id, name]) => ({ id, name, posts: model.posts.filter((p) => p.zoneId === id) }))
}
const typeLabel = (p) => ({ area: 'Area cleaning', restroom: 'Restroom attendants', estimate: 'Estimate', allowance: 'Allowance', team: 'Shared team' })[p.kind] || 'Area cleaning'

/**
 * The printable sheet: a zone heading with its subtotal, a row per duty post, the zone manager, then the totals.
 *   names   'lines' puts "1. ____" lines in the Names columns (print and write); 'blank' leaves them empty (type into them);
 *           'none' leaves the Names columns out altogether (headcounts only)
 * Returns { headers, rows, rowKinds, highlights } in the shape exportToPDF / the workbook writer take.
 */
export function deploymentTable(model, { names = 'lines' } = {}) {
  const n = model.shifts.length
  const shiftCols = model.shifts.map((s) => s.name)
  const nameHeaders = names === 'none' ? [] : model.shifts.map((s) => (n > 1 ? `Names (${s.name})` : 'Names'))
  const headers = ['Zone / duty post', 'Where', 'Type', ...shiftCols, 'M', 'F', ...nameHeaders]
  const blank = (k) => Array.from({ length: k }, () => '')
  const nameCells = (counts) => counts.map((c) => (names === 'lines' ? nameLines(c) : ''))
  const rows = []
  const rowKinds = []
  const rowTones = []
  const push = (cells, kind, tone = null) => { rows.push(cells.slice(0, headers.length)); rowKinds.push(kind); rowTones.push(tone) }

  for (const z of zoneOrder(model)) {
    const male = sum(z.posts.map((p) => p.male))
    const female = sum(z.posts.map((p) => p.female))
    push([z.name, '', '', ...model.shifts.map((_, i) => sum(z.posts.map((p) => p.perShift[i]))), male || '', female || '', ...blank(n)], 'group')
    for (const p of z.posts) {
      const tone = p.kind === 'estimate' || p.kind === 'allowance' ? 'warn' : p.kind === 'team' ? 'info' : null
      push([p.name, [p.where, p.note].filter(Boolean).join(p.where && p.note ? ' · ' : ''), typeLabel(p), ...p.perShift, p.male || '', p.female || '', ...nameCells(p.perShift)], 'child', tone)
    }
    const mgr = model.managers.find((m) => m.zoneId === z.id)
    if (mgr) push([`${z.name.split(' — ')[0].split(' - ')[0]} manager`, '', 'Zone manager', ...model.shifts.map(() => mgr.count), '', '', ...nameCells(model.shifts.map(() => mgr.count))], 'child')
  }
  push(['Total cleaners', '', '', ...model.totals.perShift, sum(model.posts.map((p) => p.male)) || '', sum(model.posts.map((p) => p.female)) || '', ...blank(n)], 'group')
  if (model.totals.managersPerShift) push(['Zone managers (not counted above)', '', '', ...model.shifts.map(() => model.totals.managersPerShift), '', '', ...blank(n)], 'group')

  const used = new Set(rowTones.filter(Boolean))
  const highlights = used.size
    ? {
        rows: rowTones, cells: rowTones.map(() => null),
        legend: [
          used.has('warn') ? { tone: 'warn', label: 'Estimate or allowance: not a duty post in the plan' } : null,
          used.has('info') ? { tone: 'info', label: 'Shared team: not tied to a place' } : null,
        ].filter(Boolean),
      }
    : null
  return { headers, rows, rowKinds, highlights }
}

/** The headcounts alone, as records for CSV: the printable sheet without its Names columns. */
export function breakdownRecords(model, { dated = false } = {}) {
  const t = deploymentTable(model, { names: 'none' })
  const keys = t.headers.map((h, i) => (t.headers.indexOf(h) === i ? h : `${h} (${i})`)) // two shifts may share a name
  return t.rows.map((r) => ({ ...(dated ? { Date: model.date } : {}), ...Object.fromEntries(keys.map((k, i) => [k, r[i]])) }))
}

/** One row per person per shift with a blank Name: for rostering, filtering and importing (Excel roster sheet, CSV). */
export function rosterTable(model, { dated = false } = {}) {
  const records = []
  const role = (p, i) => {
    if (p.kind === 'restroom') return i < p.male ? 'Restroom attendant (M)' : 'Restroom attendant (F)'
    if (p.kind === 'estimate') return 'Cleaner (estimated)'
    if (p.kind === 'allowance') return 'Reserve cleaner'
    if (p.kind === 'team') return p.name
    return 'Cleaner'
  }
  const add = (zone, post, where, r, shift, slot) =>
    records.push({ ...(dated ? { Date: model.date } : {}), Zone: zone, 'Duty post': post, 'Location in use': where, Role: r, Shift: shift.name, 'Shift hours': `${shift.start}–${shift.end}`, Slot: slot, Name: '' })
  model.shifts.forEach((shift, si) => {
    for (const z of zoneOrder(model)) {
      for (const p of z.posts) {
        for (let i = 0; i < p.perShift[si]; i++) add(z.name, p.name, p.where, role(p, i), shift, i + 1)
      }
      const mgr = model.managers.find((m) => m.zoneId === z.id)
      if (mgr) for (let i = 0; i < mgr.count; i++) add(z.name, 'Zone manager', '', 'Zone manager', shift, i + 1)
    }
  })
  const headers = Object.keys(records[0] || { ...(dated ? { Date: 1 } : {}), Zone: 1, 'Duty post': 1, 'Location in use': 1, Role: 1, Shift: 1, 'Shift hours': 1, Slot: 1, Name: 1 })
  return { headers, records, rows: records.map((r) => headers.map((h) => r[h])) }
}

/** What was estimated, left out or added, as small tables: { sections: [{ title, headers, rows }] }. Empty sections are left out. */
export function gapsTable(model) {
  const g = model.gaps
  const sections = []
  if (g.estimated.length) {
    sections.push({
      title: 'Areas with no duty post in the plan (estimated from similar areas)',
      headers: ['Area', 'Estimated cleaners per shift', 'Confidence', 'Basis', 'In the totals?'],
      rows: g.estimated.map((e) => [e.name, e.cleaners, e.confidence || '', e.reason || '', e.included ? 'Yes' : 'No (switched off)']),
    })
  }
  if (g.suggestions.length) {
    sections.push({
      title: 'Not ticked, but probably in use (not in the totals)',
      headers: ['Location', 'Would add (cleaners per shift)', 'Would add (zone managers)', 'Why'],
      rows: g.suggestions.map((s) => [s.name, s.addsCleaners, s.addsManagers, s.reason]),
    })
  }
  if (g.teams.length) {
    sections.push({
      title: 'Shared teams added to the numbers',
      headers: ['Team', ...model.shifts.map((s) => s.name)],
      rows: g.teams.map((t) => [t.name, ...model.shifts.map((_, i) => whole(t.perShift?.[i]))]),
    })
  }
  if (g.uplift) {
    sections.push({
      title: 'Allowance for earlier shortfalls',
      headers: ['Allowance', 'Cleaners per shift'],
      rows: [[`+${g.uplift.pct}% on the people counted`, g.uplift.added]],
    })
  }
  return { sections }
}

/** A short sentence for screens and toasts: "27 cleaners per shift across 13 duty posts". */
export function deploymentBlurb(model) {
  const peak = Math.max(...model.totals.perShift)
  return `${peak} ${plural(peak, 'cleaner', 'cleaners')}${model.shifts.length > 1 ? ' on the busiest shift' : ''} across ${model.posts.length} duty ${plural(model.posts.length, 'post', 'posts')}`
}
