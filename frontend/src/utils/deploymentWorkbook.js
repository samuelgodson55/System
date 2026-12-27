/**
 * Event Planner: the Excel workbook for the cleaning deployment (pure apart from building the file bytes: no download,
 * no browser APIs), so it can be tested. utils/deploymentExport.js saves it.
 *
 *   Deployment   the printable sheet: zone rows with subtotals, a row per duty post, headcounts per shift, names lines;
 *                set to print one page wide with the title row repeated and a page header / footer
 *   Roster       a row per person per shift with an empty Name column to type into (filter-ready, frozen header)
 *   Gaps & notes only when something was estimated, suggested, added from a shared team or allowed for
 *   Report info  company, site, event, overview figures, how to use the file, and the colour key
 */
import { format } from 'date-fns'
import { buildXlsx } from './xlsx.js'
import { TONES } from './highlight.js'
import { deploymentTable, gapsTable, rosterTable } from './deploymentSheet.js'

const asCell = (v) => (v === '' || v === undefined ? null : v) // an empty box is an empty cell, numbers stay numbers

/** The Excel workbook for a model: see the file comment for the sheets. Exported so tests can build one. */
/** `input` is one model, or one per day of a multi-day event. */
export async function buildDeploymentWorkbook(input, { company = '', site = '', now = new Date(), includeNames = true } = {}) {
  const models = Array.isArray(input) ? input : [input]
  const model = models[0] // staffing, gaps and notes are the same for every day
  const many = models.length > 1
  const dates = many ? `${model.date} to ${models[models.length - 1].date}` : model.date
  const printed = deploymentTable(model, { names: includeNames ? 'lines' : 'none' })
  const rosters = models.map((m) => rosterTable(m, { dated: many }))
  const roster = { headers: rosters[0].headers, rows: rosters.flatMap((r) => r.rows) }
  const gaps = gapsTable(model)
  const n = model.shifts.length
  const title = dates ? `${model.title} (${dates})` : model.title
  const footer = [company, site].filter(Boolean).join(' · ')
  const print = { header: title, footer }

  // numbers stay numbers (so a column can be summed): the headcount columns are everything between Type and Names
  const countCols = new Set(Array.from({ length: n + 2 }, (_, i) => 3 + i))
  const deploymentRows = [{ style: 'header', cells: printed.headers }]
  printed.rows.forEach((r, i) => {
    const tone = printed.highlights?.rows?.[i]
    const style = tone ? `row-${tone}` : printed.rowKinds[i] === 'group' ? 'group' : 'body'
    deploymentRows.push({ style, cells: r.map((v, c) => asCell(countCols.has(c) && v !== '' ? Number(v) : v)) })
  })

  const rosterRows = [{ style: 'header', cells: roster.headers }, ...roster.rows.map((r) => ({ style: 'body', cells: r.map(asCell) }))]

  const sheets = [
    ...models.map((m) => ({
      name: many ? `Deployment ${m.date}` : 'Deployment', rows: deploymentRows, freezeHeader: true,
      columns: [38, 34, 20, ...Array(n).fill(9), 6, 6, ...(includeNames ? Array(n).fill(26) : [])],
      print: many ? { header: `${m.title} (${m.date})`, footer } : print,
    })),
    ...(includeNames ? [{ name: 'Roster', rows: rosterRows, freezeHeader: true, autoFilter: roster.rows.length > 0, columns: [...(many ? [13] : []), 38, 46, 30, 26, 10, 14, 7, 30], print }] : []),
  ]

  if (gaps.sections.length) {
    const rows = [{ style: 'title', cells: ['Gaps and adjustments'] }, { cells: [] }]
    for (const s of gaps.sections) {
      rows.push({ style: 'label', cells: [s.title] }, { style: 'header', cells: s.headers }, ...s.rows.map((r) => ({ style: 'body', cells: r.map(asCell) })), { cells: [] })
    }
    sheets.push({ name: 'Gaps & notes', rows, columns: [34, 26, 24, 70, 18], showGridLines: false })
  }

  const info = [{ style: 'title', cells: [model.title] }, { cells: [] }]
  const pair = (label, value) => info.push({ cells: [{ v: label, style: 'label' }, { v: value, style: 'value' }] })
  if (company) pair('Company', company)
  if (site) pair('Site', site)
  if (model.eventName) pair('Event', model.eventName)
  if (dates) pair(many ? 'Event dates' : 'Event date', dates)
  if (model.venue) pair('Venue', model.venue)
  pair('Export generated', format(now, 'PPpp'))
  const filterText = (model.filters || []).filter(Boolean).join('  |  ')
  if (filterText) pair('Notes', filterText)
  // the overview's own date line is for one day; over several days "Event dates" above says it
  const overview = (model.summary || []).filter((x) => !(many && String(x?.label).startsWith('Event date'))).filter((x) => x && x.label != null && x.value != null && String(x.value) !== '')
  if (overview.length) {
    info.push({ cells: [] }, { style: 'label', cells: ['Overview'] })
    overview.forEach((s) => pair(s.label, s.value))
  }
  info.push({ cells: [] }, { style: 'label', cells: ['How to use this file'] })
  pair('Deployment', `${includeNames ? 'Print it and write names beside each post. ' : ''}Each duty post shows the locations in use that it covers; M and F are restroom attendants.`)
  if (includeNames) pair('Roster', 'One row per person per shift. Type names into the Name column; filter by zone, shift or role.')
  const used = new Set((printed.highlights?.legend || []).map((l) => l.tone))
  for (const l of printed.highlights?.legend || []) info.push({ cells: [{ v: TONES[l.tone].name, style: l.tone }, { v: l.label, style: 'value' }] })
  if (!used.size) pair('Colours', 'None used: every row is a duty post from the cleaning plan.')
  sheets.push({ name: 'Report info', rows: info, columns: [24, 90], showGridLines: false })

  return buildXlsx({ title, creator: company, sheets })
}

