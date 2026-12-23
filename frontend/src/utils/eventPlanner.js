/**
 * Event Planner helpers: rounding and the request e-mail. Pure functions, no network and no state.
 */

export const CREW_FIELDS = [
  { key: 'security', label: 'Additional security (incl. Supervisor & CSO)' },
  { key: 'fm', label: 'FM personnel' },
  { key: 'hse', label: 'HSE personnel' },
  { key: 'firstaid', label: 'HSE personnel (first-aid standby)' },
  { key: 'hvac', label: 'Technical: HVAC', tech: true },
  { key: 'plumbing', label: 'Technical: Plumbing', tech: true },
  { key: 'electrical', label: 'Technical: Electrical', tech: true },
  { key: 'generator', label: 'Technical: Generator', tech: true },
  { key: 'cleaners', label: 'Cleaners' },
]
export const TECH_KEYS = CREW_FIELDS.filter((f) => f.tech).map((f) => f.key)

/** A whole non-negative number from a text box, or 0. */
export const toCount = (v) => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Sum of the four technical trades (HVAC + Plumbing + Electrical + Generator). */
export const technicalTotal = (crew) => TECH_KEYS.reduce((s, k) => s + toCount(crew?.[k]), 0)

/**
 * The work periods around the event day. Each has an explicit start AND end (date + time) because a tear-down often
 * runs through the night and finishes on the next calendar day. Crew roles are the same as on the event day.
 */
export const PHASES = [
  { key: 'setup', label: 'Pre-event set-up', short: 'Set-up', emailLabel: 'PRE-EVENT SET-UP', tone: 'orange' },
  { key: 'teardown', label: 'Post-event tear-down', short: 'Tear-down', emailLabel: 'POST-EVENT TEARDOWN & CLEAN-UP', tone: 'orange' },
]
export const emptyPhase = () => ({ on: false, startDate: '', startTime: '', endDate: '', endTime: '' })

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** 'YYYY-MM-DD' + n days (calendar arithmetic, never shifted by time zone or daylight saving). */
export function addDays(ymd, n) {
  const m = YMD.exec(String(ymd || ''))
  if (!m) return ''
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n))
  return d.toISOString().slice(0, 10)
}

const minutesOf = (ymd, hhmm) => {
  const m = YMD.exec(String(ymd || ''))
  if (!m || !HM.test(hhmm || '')) return null
  const [h, mi] = hhmm.split(':').map(Number)
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 60000 + h * 60 + mi
}

/** Hours between a phase's start and end (12, 4.5 ...), or null while it is incomplete. */
export function phaseHours(p) {
  const a = minutesOf(p?.startDate, p?.startTime)
  const b = minutesOf(p?.endDate, p?.endTime)
  return a === null || b === null ? null : (b - a) / 60
}

/** Hours between two clock times on one event day (an end at or before the start means the next day), or null. */
// the same start and end time is a full day (07:00 to 07:00 the next morning = 24 hours)
export function clockHours(start, end) {
  if (!HM.test(start || '') || !HM.test(end || '')) return null
  const [sh, sm] = start.split(':').map(Number)
  const [eh, em] = end.split(':').map(Number)
  const from = sh * 60 + sm
  const to = eh * 60 + em
  return (to > from ? to - from : to + 1440 - from) / 60
}

/** '12 hrs', '4.5 hrs', '1 hr' */
export const hoursLabel = (h) => {
  if (h === null || !Number.isFinite(h)) return ''
  const v = Math.round(h * 10) / 10
  return `${v} ${v === 1 ? 'hr' : 'hrs'}`
}

/** Why a phase cannot be used yet, or '' when it is fine. */
export function phaseProblem(p) {
  if (!p) return ''
  const filled = [p.startDate, p.startTime, p.endDate, p.endTime].filter(Boolean).length
  if (filled === 0) return ''
  if (filled < 4) return 'Enter the start and end date and time.'
  const h = phaseHours(p)
  if (h === null) return 'Check the dates and times.'
  if (h <= 0) return 'The end must be after the start.'
  if (h > 14 * 24) return 'This period is longer than 14 days.'
  return ''
}

/**
 * Sensible starting times for a phase, taken from the event so nobody types them from scratch (all editable):
 *   set-up    = the day before the event, 07:00 - 19:00 (the usual 12-hour day)
 *   tear-down = from the end of the event (or 19:00), for 12 hours, so it runs overnight when the event ends late
 */
export function suggestPhase(key, { date, startTime, endTime }) {
  if (!YMD.test(date || '')) return { startDate: '', startTime: '', endDate: '', endTime: '' }
  if (key === 'setup') {
    const day = addDays(date, -1)
    return { startDate: day, startTime: '07:00', endDate: day, endTime: '19:00' }
  }
  const from = HM.test(endTime || '') ? endTime : '19:00'
  // an event that itself runs past midnight (end earlier than start) finishes on the next day
  const endsNextDay = HM.test(startTime || '') && HM.test(endTime || '') && endTime <= startTime
  const startDate = endsNextDay ? addDays(date, 1) : date
  const total = minutesOf(startDate, from) + 12 * 60
  const dt = new Date(total * 60000)
  const hh = String(dt.getUTCHours()).padStart(2, '0')
  const mm = String(dt.getUTCMinutes()).padStart(2, '0')
  return { startDate, startTime: from, endDate: dt.toISOString().slice(0, 10), endTime: `${hh}:${mm}` }
}

/**
 * Round a predicted quantity UP to something that can be ordered: whole numbers from 1 upward, one decimal below
 * that. `bufferPct` adds a safety margin first (10 = +10%).
 */
export function roundUpQty(value, bufferPct = 0) {
  const v = Number(value) * (1 + (Number(bufferPct) || 0) / 100)
  if (!Number.isFinite(v) || v <= 0) return 0
  return v >= 1 ? Math.ceil(v - 1e-9) : Math.ceil(v * 10 - 1e-9) / 10
}

/**
 * Stock check: compares what the plan asks for with what is on hand right now.
 *   lineGroups: arrays of { itemId, qty } (the event-day lines plus the lines of every period that will really be requested).
 *               Lines typed by hand have no itemId and cannot be checked; lines with no quantity are skipped.
 *   items:      the inventory ({ id, name, sku, quantity }), quantity = available now, in the item's own base unit.
 * The same item can appear in several periods (tissue for set-up and for the event day), so quantities are added up per
 * item before comparing: 40 asked for in two periods needs 80 on hand, not 40.
 * Returns { rows, byItem, shortCount }: rows are sorted with the short items first, then by name.
 */
export function stockCheck(lineGroups, items) {
  const byId = new Map((items || []).map((i) => [i.id, i]))
  const need = new Map()
  for (const lines of lineGroups || []) {
    for (const l of lines || []) {
      const q = Number(l?.qty)
      if (!l?.itemId || !(q > 0)) continue
      need.set(l.itemId, (need.get(l.itemId) || 0) + q)
    }
  }
  const r4 = (n) => Math.round(n * 10000) / 10000
  const rows = [...need].map(([itemId, needed]) => {
    const it = byId.get(itemId)
    const have = it ? Number(it.quantity) : NaN
    const known = Number.isFinite(have)
    const need4 = r4(needed)
    const short = known ? r4(Math.max(0, need4 - have)) : 0
    return {
      itemId,
      name: it?.name || 'Unknown item',
      sku: it?.sku || '',
      needed: need4,
      available: known ? r4(have) : null,
      short,
      status: !known ? 'unknown' : short > 0 ? 'short' : 'ok',
    }
  })
  rows.sort((a, b) => (a.status === 'short') !== (b.status === 'short') ? (a.status === 'short' ? -1 : 1) : a.name.localeCompare(b.name))
  return { rows, byItem: new Map(rows.map((r) => [r.itemId, r])), shortCount: rows.filter((r) => r.status === 'short').length }
}

/** The shortage list as plain text, for a purchase request or a message: one line per item that is short. */
export function shortageText(rows, { eventName = '', unitOf = () => '' } = {}) {
  const short = (rows || []).filter((r) => r.status === 'short')
  if (!short.length) return ''
  const head = eventName ? `Stock to order for ${eventName}` : 'Stock to order for the event'
  const lines = short.map((r) => {
    const u = unitOf(r.itemId)
    const q = (n) => `${n}${u ? ` ${u}` : ''}`
    return `- ${r.name}${r.sku ? ` (${r.sku})` : ''}: need ${q(r.needed)}, have ${q(r.available)}, short ${q(r.short)}`
  })
  return [head, ...lines].join('\n')
}

/**
 * Past events (not upcoming) that have no attendance recorded. The planner can only learn from an event once its attendance
 * is recorded, so each one listed here is data going unused.
 */
export function eventsMissingNumbers(events, actuals) {
  return (events || []).filter((e) => e && e.status !== 'upcoming' && !(Number(actuals?.[e.id]?.attendance) > 0))
}

/** The small grey hint under a predicted consumable line: range, how often it was used, and how it was predicted. */
export function consumableHint(r) {
  const parts = []
  parts.push(r.model === 'flat' ? `usually ${roundUpQty(r.low)}–${roundUpQty(r.high)} whatever the attendance` : `typically ${roundUpQty(r.low)}–${roundUpQty(r.high)}`)
  parts.push(`used at ${r.usedIn} of ${r.outOf} past events`)
  if (r.occasional) parts.push('occasional, so scaled to how often it was used (remove it if not needed)')
  if (r.outliers) parts.push(`${r.outliers} unusual past event${r.outliers === 1 ? '' : 's'} down-weighted`)
  return parts.join(' · ')
}

/** "Manpower: 82% of past predictions were within 20% (typical miss 8%, 15 comparisons)", or '' when there is no figure. */
export function accuracyLine(label, a) {
  if (!a || !(a.n > 0)) return ''
  return `${label}: ${a.withinPct}% of past predictions were within 20% of what was really used (typical miss ${a.medianErrorPct}%, from ${a.n} comparisons).`
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** 'YYYY-MM-DD' -> 'Saturday, December 5, 2026' (read as a calendar day, never shifted by time zone). */
export function longDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''))
  if (!m) return ''
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
}

/** '18:00' -> '6:00 PM' */
export function clockLabel(hhmm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''))
  if (!m) return ''
  const h = Number(m[1])
  return `${h % 12 || 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`
}

const plural = (n, one, many) => (n === 1 ? one : many)

/**
 * The rows of one table. Lines with nothing to ask for are left out. `shift` is { days, shiftsPerDay, night }: the figures
 * shown are totals (day + night shift) x days with the working in brackets; with one shift on one day they read as before.
 */
function crewGroups(crew = {}, { eventDay = false, consumables = [], cleanersDetail = [], shift = {} } = {}) {
  const days = shift.days || 1
  const two = shift.shiftsPerDay === 2
  const fig = (key) => {
    const day = toCount(crew[key])
    const raw = shift.night?.[key]
    const night = two ? (raw === '' || raw === undefined || raw === null ? day : toCount(raw)) : 0
    const total = (day + night) * days
    let how = ''
    if (total && (two || days > 1)) {
      const perDay = !two ? `${day} per shift` : night ? `${day} day + ${night} night` : `${day} day shift only`
      how = ` (${perDay}${days > 1 ? ` × ${days} days` : ''})`
    }
    return { total, day, night, how }
  }
  const sec = fig('security')
  const fm = fig('fm')
  const hse = fig('hse')
  const aid = fig('firstaid')
  const parts = TECH_KEYS.map(fig)
  const sum = (k) => parts.reduce((t, p) => t + p[k], 0)
  const tech = sum('total')
  const techHow = tech && (two || days > 1)
    ? ` (${!two ? `${sum('day')} per shift` : sum('night') ? `${sum('day')} day + ${sum('night')} night` : `${sum('day')} day shift only`}${days > 1 ? ` × ${days} days` : ''})`
    : ''
  const cleaners = fig('cleaners')
  return [
    { label: 'ADDITIONAL SECURITIES (Including Supervisor & CSO)', lines: sec.total ? [`${sec.total}${sec.how}`] : [] },
    {
      label: 'FACILITY TEAM',
      lines: [
        fm.total && `${fm.total} FM personnel${fm.how}`,
        hse.total && `${hse.total} HSE personnel${hse.how}`,
        aid.total && `${aid.total} HSE personnel (first-aid standby)${aid.how}`,
        tech && `${tech} Technical personnel (Mechanical & Electrical)${techHow}`,
      ].filter(Boolean),
    },
    {
      label: 'CLEANERS',
      lines: cleaners.total
        ? [
            `${cleaners.total} ${plural(cleaners.total, 'cleaner', 'cleaners')}${eventDay ? ` for the event ${plural(cleaners.total, 'venue', 'venues')}` : ''}${cleaners.how}`,
            ...cleanersDetail.map((l) => String(l || '').trim()).filter(Boolean), // e.g. the cleaning plan's zone breakdown (event day only)
          ]
        : [],
    },
    { label: 'CONSUMABLES', lines: consumables.map((c) => String(c.text || '').trim()).filter(Boolean) },
  ].filter((g) => g.lines.length)
}

const shortDay = (ymd) => {
  const m = YMD.exec(String(ymd || ''))
  if (!m) return ''
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

/** '7:00 PM - 7:00 AM' for a period inside a day or a night; dates are added when it spans more than a day. */
function phaseWindow(p) {
  const from = clockLabel(p.startTime)
  const to = clockLabel(p.endTime)
  const h = phaseHours(p)
  if (h !== null && h > 24 && p.endDate !== p.startDate) return `${shortDay(p.startDate)}, ${from} - ${shortDay(p.endDate)}, ${to}`
  return `${from} - ${to}`
}

/** A phase is only asked for when the person switched it on and it has valid timing; an empty crew is left out. */
function usablePhase(p) {
  return !!p && p.on !== false && !phaseProblem(p) && phaseHours(p) !== null
}

/**
 * Builds the request e-mail in the same layout as the usual event e-mails: a title bar, then rows grouped as
 * ADDITIONAL SECURITIES / FACILITY TEAM / CLEANERS / CONSUMABLES. Lines with nothing to ask for are left out.
 * With set-up and/or tear-down phases it contains one table per period in time order (set-up, event day,
 * tear-down); without phases the output is exactly what it always was.
 *
 *   input: { eventName, venue, date (YYYY-MM-DD), startTime, endTime, source, crew, consumables: [{ text }],
 *            cleanersDetail: optional extra lines under the event day's CLEANERS row (the cleaning plan's breakdown),
 *            phases: { setup?, teardown? } each { on, startDate, startTime, endDate, endTime, crew, consumables: [{ text }] }, senderName }
 *   returns { subject, text, html, groups, title, tables }
 */
export function buildEmail({ eventName, venue, date, endDate, startTime, endTime, source, crew = {}, consumables = [], phases = {}, senderName, cleanersDetail = [], shift = {}, basis = [] }) {
  const name = String(eventName || '').trim().toUpperCase() || 'EVENT'
  const place = String(venue || '').trim()
  const first = longDate(date)
  const several = !!first && !!endDate && endDate > date
  const day = several ? `${first} to ${longDate(endDate)}` : first
  const from = clockLabel(startTime)
  const to = clockLabel(endTime)
  const window = from && to ? `${from} - ${to}` : from || ''
  const daily = window && several ? `${window} daily` : window

  const title = [name, day && `(${day})`, place && `(${place.toUpperCase()})`, daily].filter(Boolean).join(' ')
  const groups = crewGroups(crew, { eventDay: true, consumables, cleanersDetail, shift })

  const extra = PHASES.filter((ph) => usablePhase(phases?.[ph.key])).map((ph) => {
    const p = phases[ph.key]
    const hrs = phaseHours(p)
    const days = p.shift?.days || 1
    const lastDate = days > 1 ? addDays(p.startDate, days - 1) : ''
    const t = [
      name,
      lastDate ? `(${longDate(p.startDate)} to ${longDate(lastDate)})` : `(${longDate(p.startDate)})`,
      ph.emailLabel,
      place && `(${place.toUpperCase()})`,
      // over several days a start-to-finish span would read as one very long shift, so the daily pattern is stated instead
      days > 1
        ? p.shift?.shiftsPerDay === 2 ? `DAY AND NIGHT SHIFTS x ${days} DAYS` : `${clockLabel(p.startTime)} - ${clockLabel(p.endTime)} DAILY x ${days} DAYS`
        : phaseWindow(p),
      days > 1 ? '' : `(${Math.round(hrs * 10) / 10} ${hrs === 1 ? 'HR' : 'HRS'})`,
    ].filter(Boolean).join(' ')
    return { key: ph.key, title: t, groups: crewGroups(p.crew, { consumables: p.consumables || [], shift: p.shift }), start: minutesOf(p.startDate, p.startTime), phase: true }
  }).filter((t) => t.groups.length) // a period with nothing to ask for gets no table
  const hasPhases = extra.length > 0

  // event day sits between set-up and tear-down; with phases it is shown only when it has something to ask for
  const eventMinutes = minutesOf(date, startTime)
  const eventTable = { key: 'event', title, groups, start: eventMinutes, phase: false }
  const tables = [...extra, ...(!hasPhases || groups.length ? [eventTable] : [])]
    .map((t, i) => ({ ...t, order: t.phase ? (t.key === 'setup' ? 0 : 2) : 1, i }))
    .sort((a, b) => a.order - b.order || a.i - b.i)

  const origin = String(source || '').trim() || 'the event organiser'
  const when = day ? `${day}${window ? `, from ${window}` : ''}` : window ? `the stated time (${window})` : 'the stated date'
  const where = place ? ` at the ${place}` : ''
  const covers = extra.map((t) => (t.key === 'setup' ? 'the pre-event set-up' : 'the post-event teardown & clean-up'))
  const phaseSentence = hasPhases
    ? ` The request also covers ${covers.length === 2 ? `${covers[0]} and ${covers[1]}` : covers[0]}, each shown in its own table with its working period.`
    : ''
  const intro =
    `Following the tentative event activation sheet received from ${origin} indicating an event scheduled for ${when}` +
    `${window ? ' subject to no further extension' : ''}${where}. ` +
    'Please find below the table' + (hasPhases ? 's' : '') + ' outlining the list of personnel and other resources required to support.' +
    phaseSentence
  // closing paragraphs, as in the usual event e-mails
  const closings = [
    'Kindly note that the figures at this time are indicative only and may scale upwards based on event requirements.',
    'Thank you for your attention, and we await your approval.',
  ]
  const sign = ['Best Regards,', String(senderName || '').trim()].filter(Boolean).join('\n')

  // ---- plain text (also used for the mail-app link) ----
  const tableText = tables
    .map((t) => [t.title, ...t.groups.map((g) => `${g.label}:\n${g.lines.map((l) => `  - ${l}`).join('\n')}`)].join('\n\n'))
    .join('\n\n\n')
  const basisRows = (basis || []).filter((r) => r && r.item)
  const basisText = basisRows.length
    ? `\n\nBASIS OF FIGURES\n${basisRows.map((r) => `  - ${r.period}: ${r.item} = ${r.total}${r.working ? ` [${r.working}]` : ''}${r.reason ? `. ${r.reason}` : ''}`).join('\n')}`
    : ''
  const text = `Dear Sir,\n\n${intro}\n\n${tableText}${basisText}\n\n${closings.join('\n\n')}\n\n${sign}`

  // ---- HTML: inline styles only, so it survives being pasted into Outlook ----
  const cell = 'border:1px solid #333;padding:4px 8px;font-family:Calibri,Arial,sans-serif;font-size:11pt;'
  const tableHtml = (t) => {
    const bar = t.phase ? '#C55A11' : '#1F4E8C'
    const rows = t.groups
      .map((g) =>
        g.lines
          .map(
            (l, i) =>
              `<tr>${i === 0 ? `<td rowspan="${g.lines.length}" style="${cell}font-weight:bold;color:#1F3864;vertical-align:top;background:#DCE6F1;">${esc(g.label)}</td>` : ''}` +
              `<td style="${cell}">${esc(l)}</td></tr>`
          )
          .join('')
      )
      .join('')
    return (
      `<table style="border-collapse:collapse;" cellspacing="0" cellpadding="0">` +
      `<tr><td colspan="2" style="${cell}background:${bar};color:#ffffff;font-weight:bold;">${esc(t.title)}</td></tr>` +
      `${rows}</table>`
    )
  }
  const basisHtml = basisRows.length
    ? `<p><b>Basis of figures</b></p><table style="border-collapse:collapse;" cellspacing="0" cellpadding="0">` +
      `<tr>${['Period', 'Item', 'Total', 'Working', 'Basis'].map((h) => `<td style="${cell}font-weight:bold;background:#DCE6F1;">${h}</td>`).join('')}</tr>` +
      basisRows.map((r) => `<tr>${[r.period, r.item, r.total, r.working || '-', r.reason || '-'].map((v) => `<td style="${cell}vertical-align:top;">${esc(v)}</td>`).join('')}</tr>`).join('') +
      `</table>`
    : ''
  const html =
    `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;">` +
    `<p>Dear Sir,</p><p>${esc(intro)}</p>` +
    tables.map(tableHtml).join('<p>&nbsp;</p>') + basisHtml +
    closings.map((c) => `<p>${esc(c)}</p>`).join('') + `<p>${esc(sign).replace(/\n/g, '<br>')}</p></div>`

  return { subject: title, text, html, groups, title, tables }
}

/** Copy rich text (pastes as a real table in Outlook) with a plain-text fallback. Resolves to true when copied. */
export async function copyRich(html, text) {
  try {
    if (navigator.clipboard?.write && typeof window.ClipboardItem === 'function') {
      await navigator.clipboard.write([
        new window.ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ])
      return true
    }
  } catch {
    /* fall through to the older way */
  }
  try {
    const holder = document.createElement('div')
    holder.contentEditable = 'true'
    holder.style.cssText = 'position:fixed;left:-9999px;top:0;'
    holder.innerHTML = html
    document.body.appendChild(holder)
    const range = document.createRange()
    range.selectNodeContents(holder)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const ok = document.execCommand('copy')
    sel.removeAllRanges()
    document.body.removeChild(holder)
    return ok
  } catch {
    return false
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/** A link that opens the person's mail app with subject and body filled in. */
export const mailtoLink = (subject, body) => `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
