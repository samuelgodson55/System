/**
 * Plain-language description of what one Export button on the Daily Issues page will write.
 * Pure functions (no React, no data changes) so the wording can be tested.
 *
 * The page has three exports, each next to the table it exports:
 *   issues   -> "All issues"         (what went out that day)
 *   returns  -> "Returned to store"  (what came back that day)
 *   totals   -> "Totals by item"     (one line per item)
 * Each file holds ONLY what its table lists, with the page search applied, across every page of the table.
 */
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/**
 * @param {object} o
 * @param {'issue'|'return'} o.kind
 * @param {string}  o.dayLabel   e.g. "Monday, Dec 14, 2026"
 * @param {number}  o.count      entries in the file (kit pieces are not counted: they belong to their kit)
 * @param {number}  o.total      entries that day before the search
 * @param {number}  o.pieces     extra kit-piece lines written under their kit
 * @param {string}  o.query      the page search, '' for none
 * @param {string[]} o.hidden    labels of columns switched off in "Columns"
 */
export function entriesScope({ kind, dayLabel, count, total, pieces = 0, query = '', hidden = [], returnCount = 0 }) {
  if (kind === 'both') {
    const lines = [`Stock issued and returned on ${dayLabel}`]
    const parts = `${plural(count, 'issue entry', 'issue entries')} and ${plural(returnCount, 'return entry', 'return entries')}`
    lines.push(query ? `${parts} matching the search "${query}"${pieces > 0 ? `, plus ${plural(pieces, 'kit piece line')}` : ''}` : `${parts}${pieces > 0 ? `, plus ${plural(pieces, 'kit piece line')}` : ''}`)
    lines.push('Every page of both tables, newest first')
    lines.push(hidden.length ? `Columns: as shown (left out: ${hidden.join(', ')})` : 'Columns: all')
    lines.push('Returns are coloured green and marked "Return" in the Entry column')
    return lines
  }
  const noun = kind === 'return' ? 'return entry' : 'issue entry'
  const nounPlural = kind === 'return' ? 'return entries' : 'issue entries'
  const lines = [kind === 'return' ? `Stock returned on ${dayLabel}` : `Stock issued on ${dayLabel}`]
  const base = count === 1 ? `1 ${noun}` : plural(count, nounPlural.replace(/ies$/, 'y'), nounPlural)
  const piecesText = pieces > 0 ? `, plus ${plural(pieces, 'kit piece line')}` : ''
  lines.push(query ? `${base} of ${total.toLocaleString('en-US')} matching the search "${query}"${piecesText}` : `${base}${piecesText}`)
  lines.push(`Every page of the table, not just the page on screen`)
  lines.push(hidden.length ? `Columns: as shown (left out: ${hidden.join(', ')})` : 'Columns: all')
  lines.push(kind === 'return' ? 'Issues are not included' : 'Returns are not included (see “Returned to store”)')
  return lines
}

/** @param {{dayLabel:string,count:number,total:number,query?:string,itemQuery?:string}} o */
export function totalsScope({ dayLabel, count, total, query = '', itemQuery = '' }) {
  const lines = [`Items used on ${dayLabel}`]
  const filtered = Boolean(query || itemQuery)
  lines.push(filtered ? `${plural(count, 'item')} of ${total.toLocaleString('en-US')} matching your search` : plural(count, 'item'))
  if (query) lines.push(`Page search: "${query}"`)
  if (itemQuery) lines.push(`Item search: "${itemQuery}"`)
  lines.push('Issued and returned quantities for each item, every page of the table')
  return lines
}
