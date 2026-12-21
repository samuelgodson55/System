import { keepShown, keepShownObjects, keyMap } from '../utils/tableColumns'
import { useEffect, useMemo, useState } from 'react'
import { useUrlParams } from '../hooks/useUrlParams'
import { Link } from 'react-router-dom'
import { format, parseISO, addDays } from 'date-fns'
import { CalendarDays, ChevronLeft, ChevronRight, ChevronDown, SearchX, Undo2 } from 'lucide-react'
import { api } from '../utils/api'
import { exportRowsToXLSX, exportToPDF, tableWriters } from '../utils/export'
import ExportButton from '../components/ExportButton'
import { dailyIssuesOverview, dailyReturnsOverview } from '../utils/exportSummary'
import { entriesScope, totalsScope } from '../utils/dailyIssuesExport'
import { buildHighlights, highlightsForUsage } from '../utils/highlight'
import StatusBadge from '../components/StatusBadge'
import EmptyState from '../components/EmptyState'
import SearchBar from '../components/SearchBar'
import Pagination from '../components/Pagination'
import { filterBySearch, normaliseQuery, sumIfSameUnit } from '../utils/usageSearch'
import { RowsSkeleton } from '../components/Skeleton'
import { makeMatcher } from '../utils/search'
import DateInput from '../components/DateInput'
import ColumnPicker from '../components/ColumnPicker'
import { useColumnChoice } from '../hooks/useColumnChoice'
import { useInventory } from '../context/InventoryContext'
import { countableEquivalent } from '../utils/qtyDisplay'
import { fmtQty } from '../utils/units'

const ISSUES_PER_PAGE = 15
const TOTALS_PER_PAGE = 10

// The issues and the returns tables share one choice: the same columns, so what you hide stays hidden in both.
const COLUMNS = [
  { key: 'time', label: 'Time' },
  { key: 'item', label: 'Item', locked: true },
  { key: 'type', label: 'Stock type' },
  { key: 'qty', label: 'Qty' },
  { key: 'person', label: 'Recipient / returned by' },
  { key: 'department', label: 'Department' },
  { key: 'source', label: 'Event / Source' },
  { key: 'by', label: 'Recorded by' },
  { key: 'notes', label: 'Notes' },
]

// export column -> "Show columns" switch (columns without one are always exported)
const DAILY_KEYS = keyMap({
  Time: 'time', 'Stock Type': 'type', Quantity: 'qty', Qty: 'qty', Unit: 'qty', 'Quantity (base units)': 'qty', Recipient: 'person', Department: 'department',
  Event: 'source', 'Event / Source': 'source', 'Issued By': 'by', 'Recorded By': 'by', 'Issued / Returned By': 'by', 'Returned By': 'person', Notes: 'notes',
})

const toISODate = (d) => format(d, 'yyyy-MM-dd')
// On-screen version of qtyLabel: base-unit figures rounded to the 4 stored decimals (0.33333333 -> 0.3333).
// Display only - exports keep using qtyLabel.
function qtyShown(e) {
  if (e.itemType === 'kit') return qtyLabel(e)
  const unit = e.unitAbbr ? ` ${e.unitAbbr}` : ''
  const base = e.baseUnitAbbr ? ` ${e.baseUnitAbbr}` : ''
  const main = `${fmtQty(e.unitQuantity)}${unit}`
  return e.unitId && e.unitQuantity !== e.quantity ? `${main} (= ${fmtQty(e.quantity)}${base})` : main
}
// "5 pk" — and when issued in a non-base unit, the base-unit equivalent too
function qtyLabel(e) {
  if (e.itemType === 'kit') {
    // kits count in complete sets; their pieces in pieces
    return `${e.quantity} ${e.componentId ? 'pcs' : e.quantity === 1 ? 'set' : 'sets'}`
  }
  const unit = e.unitAbbr ? ` ${e.unitAbbr}` : ''
  const base = e.baseUnitAbbr ? ` ${e.baseUnitAbbr}` : ''
  const main = `${e.unitQuantity}${unit}`
  return e.unitId && e.unitQuantity !== e.quantity ? `${main} (= ${e.quantity}${base})` : main
}

// Stock type of a line: a kit piece issued on its own is a "Kit piece", otherwise the item's own type
const typeStatus = (e) => (e.componentId ? 'component' : e.itemType || '')
const typeText = (e) => ({ consumable: 'Consumable', reusable: 'Reusable', kit: 'Kit', component: 'Kit piece' })[typeStatus(e)] || ''

// "Flat bit (80-in-1 Kit)" for a piece issued on its own, otherwise the item name
const entryName = (e) => (e.componentName ? `${e.componentName} (${e.itemName})` : e.itemName)

function sourceLabel(e) {
  if (e.eventName) return `Event: ${e.eventName}`
  if (e.source === 'event') return 'Event'
  if (e.source === 'site') return 'Site'
  if (e.source === 'reissued') return 'Reissued (recovered)'
  return e.source || '—'
}

// text a search is matched against (issue and return lines alike)
const searchFields = (e) => [e.itemName, e.itemSku, e.componentName, e.recipient, e.department, e.eventName, e.source, e.performedBy, e.notes]

/**
 * Issue lines and return lines of one day as one list for the exports, newest first.
 * A whole-kit line stays directly above its pieces. Each item is { e, kind: 'issue' | 'return' }.
 */
function mergeIssuesAndReturns(issueLines, returnLines) {
  const groups = []
  for (const [list, kind] of [[issueLines, 'issue'], [returnLines, 'return']]) {
    const parts = new Map()
    for (const e of list) if (e.parentTxnId) parts.set(e.parentTxnId, [...(parts.get(e.parentTxnId) || []), e])
    for (const e of list) {
      if (!e.parentTxnId) groups.push({ time: Date.parse(e.createdAt) || 0, lines: [e, ...(parts.get(e.id) || [])].map((x) => ({ e: x, kind })) })
    }
  }
  groups.sort((a, b) => b.time - a.time) // stable: lines made in the same instant keep their order
  return groups.flatMap((g) => g.lines)
}

export default function DailyIssues() {
  const cols = useColumnChoice('daily_issues', COLUMNS)
  const { items, units } = useInventory()
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  // "2 pc" for 0.0417 pk: the countable equivalent of a base-unit quantity (blank for kit pieces / whole packs / no smaller unit)
  const equivalent = (r, qty) => (r.itemType === 'kit' || r.itemType === 'component' ? '' : countableEquivalent(qty, itemsById.get(r.itemId), units))
  const today = toISODate(new Date())
  // the day being viewed is in the address (?date=2026-03-14) so a day's issues can be linked to
  const [urlState, setUrl] = useUrlParams({ date: '' })
  const date = /^\d{4}-\d{2}-\d{2}$/.test(urlState.date) && urlState.date <= today ? urlState.date : today
  const setDate = (d) => setUrl({ date: d === today ? '' : d }, { replace: true })
  const [entries, setEntries] = useState([])
  const [returns, setReturns] = useState([]) // stock returned on the same day (older servers send none)
  const [returnsPage, setReturnsPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [openKits, setOpenKits] = useState(() => new Set())
  const [search, setSearch] = useState('')
  const [issuesPage, setIssuesPage] = useState(1)
  const [totalsPage, setTotalsPage] = useState(1)
  const [totalsSearch, setTotalsSearch] = useState('') // search inside "Totals by item"

  // "A day" means the viewer's local day, not the server's
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', [])

  useEffect(() => {
    if (!date) return
    let cancelled = false
    setLoading(true)
    setError('')
    api
      .getDailyIssues(date, tz)
      .then((res) => {
        if (cancelled) return
        setEntries(res.entries || [])
        setReturns(Array.isArray(res.returns) ? res.returns : [])
      })
      .catch((e) => {
        if (cancelled) return
        setEntries([])
        setReturns([])
        setError(e.message || 'Failed to load issues')
      })
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [date, tz])

  useEffect(() => {
    setIssuesPage(1)
    setTotalsPage(1)
    setReturnsPage(1)
  }, [date, search])

  // a new day or a new search term starts the totals list on its first page
  useEffect(() => {
    setTotalsPage(1)
  }, [date, totalsSearch])

  // a different day starts with a clean totals search
  useEffect(() => {
    setTotalsSearch('')
  }, [date])

  const shiftDay = (n) => setDate(toISODate(addDays(parseISO(date), n)))

  // Whole-kit issues also log one line per piece (parentTxnId). Those lines are shown
  // under their kit line, and are left out of counts/totals so nothing is counted twice.
  const topLevel = useMemo(() => entries.filter((e) => !e.parentTxnId), [entries])
  const partsOf = useMemo(() => {
    const m = new Map()
    for (const e of entries) {
      if (e.parentTxnId) m.set(e.parentTxnId, [...(m.get(e.parentTxnId) || []), e])
    }
    return m
  }, [entries])
  const toggleKit = (id) =>
    setOpenKits((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })

  // One row per item (or per piece of a kit) with what went out, and what came back that day,
  // (a day is only a slice, so there is deliberately no "net" figure: a return of earlier stock would show negative).
  const round = (n) => Math.round(n * 1e6) / 1e6 // no 0.30000000000000004 on screen
  const summarise = (issueList, returnList = []) => {
    const map = new Map()
    const rowFor = (e) => {
      const key = `${e.itemId}:${e.componentId || ''}`
      if (!map.has(key)) {
        map.set(key, {
          key,
          itemId: e.itemId,
          name: entryName(e),
          sku: e.itemSku,
          itemType: e.componentId ? 'component' : e.itemType,
          typeLabel: e.componentId ? 'piece' : e.itemType,
          unit: e.itemType === 'kit' ? (e.componentId ? 'pcs' : 'sets') : e.baseUnitAbbr,
          issued: 0,
          returned: 0,
          count: 0,
          returnCount: 0,
        })
      }
      return map.get(key)
    }
    for (const e of issueList) {
      const row = rowFor(e)
      row.issued += e.quantity
      row.count += 1
    }
    for (const e of returnList) {
      const row = rowFor(e)
      row.returned += e.quantity
      row.returnCount += 1
    }
    return [...map.values()]
      .map((r) => ({ ...r, issued: round(r.issued), returned: round(r.returned), returnedOnly: r.count === 0 }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
  const byItem = useMemo(() => summarise(topLevel), [topLevel])

  // Search: matches the issue line or any piece issued with it
  // every word typed must match, in any order
  const query = search.trim()
  const lineMatches = useMemo(() => makeMatcher(query), [query])
  const filteredTop = useMemo(() => {
    if (!lineMatches) return topLevel
    return topLevel.filter(
      (e) => lineMatches(searchFields(e)) || (partsOf.get(e.id) || []).some((p) => lineMatches(searchFields(p)))
    )
  }, [topLevel, partsOf, lineMatches])
  const filteredIds = useMemo(() => new Set(filteredTop.map((e) => e.id)), [filteredTop])
  // Same set including piece lines, used for export so it matches what is on screen
  const filteredEntries = useMemo(
    () => (query ? entries.filter((e) => filteredIds.has(e.parentTxnId || e.id)) : entries),
    [entries, filteredIds, query]
  )
  // Returns: same shape as issues; piece lines of a whole-kit return sit under their kit line
  const returnsTop = useMemo(() => returns.filter((e) => !e.parentTxnId), [returns])
  const returnParts = useMemo(() => {
    const m = new Map()
    for (const e of returns) if (e.parentTxnId) m.set(e.parentTxnId, [...(m.get(e.parentTxnId) || []), e])
    return m
  }, [returns])
  const filteredReturnsTop = useMemo(() => {
    if (!lineMatches) return returnsTop
    return returnsTop.filter(
      (e) => lineMatches(searchFields(e)) || (returnParts.get(e.id) || []).some((p) => lineMatches(searchFields(p)))
    )
  }, [returnsTop, returnParts, lineMatches])
  // Totals follow the page search and cover both what was issued and what came back that day
  const shownTotals = useMemo(
    () => summarise(filteredTop, filteredReturnsTop),
    [filteredTop, filteredReturnsTop] // eslint-disable-line react-hooks/exhaustive-deps
  )

  // "Totals by item" has its own search (item name, SKU, type) on top of the page search
  const totalsQuery = normaliseQuery(totalsSearch)
  const visibleTotals = useMemo(
    () => filterBySearch(shownTotals, totalsQuery, (r) => [r.name, r.sku, r.typeLabel, r.unit]),
    [shownTotals, totalsQuery]
  )
  const matchTotal = useMemo(
    () => (totalsQuery ? sumIfSameUnit(visibleTotals, (r) => r.issued, (r) => r.unit) : null),
    [visibleTotals, totalsQuery]
  )

  // the pieces equivalent of the matched total only makes sense when every match is the same item
  const matchEquivalent = useMemo(() => {
    if (!matchTotal || visibleTotals.length === 0) return ''
    const first = visibleTotals[0]
    return visibleTotals.every((r) => r.itemId === first.itemId) ? equivalent(first, matchTotal.total) : ''
  }, [matchTotal, visibleTotals, itemsById, units]) // eslint-disable-line react-hooks/exhaustive-deps

  const issuesPages = Math.max(1, Math.ceil(filteredTop.length / ISSUES_PER_PAGE))
  const totalsPages = Math.max(1, Math.ceil(visibleTotals.length / TOTALS_PER_PAGE))
  const currentIssuesPage = Math.min(issuesPage, issuesPages) // stays valid if the list shrinks
  const pagedIssues = filteredTop.slice((currentIssuesPage - 1) * ISSUES_PER_PAGE, currentIssuesPage * ISSUES_PER_PAGE)
  const currentTotalsPage = Math.min(totalsPage, totalsPages) // stays valid if the list shrinks
  const pagedTotals = visibleTotals.slice((currentTotalsPage - 1) * TOTALS_PER_PAGE, currentTotalsPage * TOTALS_PER_PAGE)

  const filteredReturns = useMemo(() => {
    if (!query) return returns
    const ids = new Set(filteredReturnsTop.map((e) => e.id))
    return returns.filter((e) => ids.has(e.parentTxnId || e.id))
  }, [returns, filteredReturnsTop, query])
  const returnsPages = Math.max(1, Math.ceil(filteredReturnsTop.length / ISSUES_PER_PAGE))
  const currentReturnsPage = Math.min(returnsPage, returnsPages)
  const pagedReturns = filteredReturnsTop.slice((currentReturnsPage - 1) * ISSUES_PER_PAGE, currentReturnsPage * ISSUES_PER_PAGE)

  // the lines each export writes (a whole-kit line stays directly above its pieces)
  const issueLines = useMemo(() => mergeIssuesAndReturns(filteredEntries, []), [filteredEntries])
  const returnLines = useMemo(() => mergeIssuesAndReturns([], filteredReturns), [filteredReturns])
  const bothLines = useMemo(() => mergeIssuesAndReturns(filteredEntries, filteredReturns), [filteredEntries, filteredReturns])

  const recipientCount = useMemo(
    () => new Set(topLevel.map((e) => (e.recipient || '').trim().toLowerCase()).filter(Boolean)).size,
    [topLevel]
  )

  const timeOf = (e) => format(parseISO(e.createdAt), 'HH:mm')

  // ---- Exports of the two entry tables -------------------------------------------------------------------------
  // Each table exports only what it lists ("All issues" -> issues, "Returned to store" -> returns), with the page
  // search applied and every page included. The columns follow the shared "Columns" choice.
  const dayTitle = format(parseISO(date), 'EEEE, MMM d, yyyy')
  const kinds = {
    issue: {
      lines: issueLines, entries: filteredEntries, all: topLevel,
      title: 'Daily Issues', file: 'daily-issues', person: 'Recipient', by: 'Issued By', byLabel: 'Issued By',
      overview: () => dailyIssuesOverview(filteredEntries, []),
    },
    return: {
      lines: returnLines, entries: filteredReturns, all: returnsTop,
      title: 'Daily Returns', file: 'daily-returns', person: 'Returned By', by: 'Recorded By', byLabel: 'Recorded By',
      overview: () => dailyReturnsOverview(filteredReturns),
    },
    // issues and returns in one file, newest first, returns in green (the combined report)
    both: {
      lines: bothLines, entries: [...filteredEntries, ...filteredReturns], all: [...topLevel, ...returnsTop],
      title: 'Daily Issues', file: 'daily-issues', person: 'Recipient', by: 'Issued By', byLabel: 'Issued By',
      overview: () => dailyIssuesOverview(filteredEntries, filteredReturns),
    },
  }
  const hiddenLabels = COLUMNS.filter((c) => !c.locked && !cols.show(c.key)).map((c) => c.label)
  const scopeFor = (kind) => {
    const k = kinds[kind]
    if (kind === 'both') {
      const iTop = filteredEntries.filter((e) => !e.parentTxnId).length
      const rTop = filteredReturns.filter((e) => !e.parentTxnId).length
      return entriesScope({
        kind, dayLabel: dayTitle, count: iTop, returnCount: rTop, total: iTop + rTop,
        pieces: filteredEntries.length + filteredReturns.length - iTop - rTop, query, hidden: hiddenLabels,
      })
    }
    const top = k.entries.filter((e) => !e.parentTxnId).length
    return entriesScope({
      kind, dayLabel: dayTitle, count: top, total: k.all.length, pieces: k.entries.length - top, query, hidden: hiddenLabels,
    })
  }
  // every line in the returns file is a return: colour the whole row green (CSV carries no colour)
  const returnsHighlights = (rows) => buildHighlights(rows, () => ({ row: 'good' }), { good: 'Returned to store' })
  // combined file: only the return lines are green, and so is their cell in the Entry column
  const mixedHighlights = (rows, entryCol) =>
    buildHighlights(rows, (l) => (l.kind === 'return' ? { row: 'good', cells: entryCol >= 0 ? { [entryCol]: 'good' } : {} } : null), { good: 'Returned to store' })

  // Excel and CSV share the same rows (as objects); `fmt` picks the writer
  const handleExportTable = (kind, fmt = 'csv') => {
    const k = kinds[kind]
    const data = keepShownObjects(k.lines.map(({ e }, idx) => ({
      Date: date,
      Time: timeOf(e),
      SKU: e.itemSku,
      Item: e.itemName,
      Piece: e.componentName || (e.itemType === 'kit' ? 'Whole kit' : ''),
      'Stock Type': typeText(e),
      Quantity: e.itemType === 'kit' ? e.quantity : e.unitQuantity,
      Unit: e.itemType === 'kit' ? (e.componentId ? 'pcs' : 'sets') : e.unitAbbr || '',
      'Quantity (base units)': e.quantity,
      [k.person]: e.recipient || '',
      Department: e.department || '',
      Event: e.eventName || '',
      [kind === 'both' ? 'Issued / Returned By' : k.by]: e.performedBy || '',
      Notes: e.notes || '',
      ...(kind === 'both' ? { Entry: k.lines[idx].kind === 'return' ? 'Return' : 'Issue' } : {}),
    })), DAILY_KEYS, cols.show)
    const entryCol = data.length ? Object.keys(data[0]).indexOf('Entry') : -1
    return tableWriters[fmt](data, k.file, {
      fromDate: date,
      toDate: date,
      prefiltered: true,
      title: k.title,
      summary: k.overview(),
      filters: query ? [`Search: "${query}"`] : null,
      highlights: kind === 'return' ? returnsHighlights(k.lines) : kind === 'both' ? mixedHighlights(k.lines, entryCol) : null,
    })
  }

  // The compact report layout, as a PDF or an Excel sheet
  const handleExportReport = (kind, fmt = 'pdf') => {
    const k = kinds[kind]
    const both = kind === 'both'
    const allHeaders = ['Time', 'SKU', 'Item', 'Stock Type', 'Qty', k.person, 'Department', 'Event / Source', both ? 'Issued / Returned By' : k.by, 'Notes', ...(both ? ['Entry'] : [])]
    const allRows = k.lines.map(({ e, kind: lineKind }) =>
      [timeOf(e), e.itemSku, `${e.parentTxnId ? '↳ ' : ''}${entryName(e)}`, typeText(e), qtyLabel(e), e.recipient, e.department, sourceLabel(e), e.performedBy, e.notes, ...(both ? [lineKind === 'return' ? 'Return' : 'Issue'] : [])]
    )
    const { headers, rows } = keepShown(allHeaders, allRows, DAILY_KEYS, cols.show) // only the columns switched on
    const entryAt = headers.indexOf('Entry')
    const write = fmt === 'xlsx' ? exportRowsToXLSX : exportToPDF
    return write(`${k.title} – ${format(parseISO(date), 'PPP')}`, headers, rows, k.file, {
      fromDate: date,
      toDate: date,
      summary: k.overview(),
      filters: query ? [`Search: "${query}"`] : null,
      rowKinds: k.lines.map(({ e }) => (e.parentTxnId ? 'child' : 'item')),
      highlights: kind === 'return' ? returnsHighlights(k.lines) : both ? mixedHighlights(k.lines, entryAt) : null,
    })
  }

  // ---- "Totals by item" export: the items used that day, with the quantity of each (all pages) ----
  const totalsFilters = () => [
    ...(query ? [`Search: "${query}"`] : []),
    ...(totalsQuery ? [`Item search: "${totalsQuery}"`] : []),
  ]
  const totalsSummary = () => [
    { label: 'Date', value: format(parseISO(date), 'PPP') },
    { label: 'Different items', value: visibleTotals.length },
    { label: 'Issue entries', value: visibleTotals.reduce((t, r) => t + r.count, 0) },
    ...(visibleTotals.some((r) => r.returnCount > 0)
      ? [{ label: 'Return entries', value: visibleTotals.reduce((t, r) => t + r.returnCount, 0) }]
      : []),
  ]

  const handleTotalsTable = (fmt = 'csv') => {
    if (visibleTotals.length === 0) return
    const withEq = visibleTotals.some((r) => equivalent(r, r.issued) || equivalent(r, r.returned)) // only when some item has a smaller unit
    return tableWriters[fmt](
      visibleTotals.map((r) => ({
        Date: date,
        SKU: r.sku || '',
        Item: r.name,
        Type: r.typeLabel,
        Issued: r.issued,
        ...(withEq ? { 'Issued (packs & pieces)': equivalent(r, r.issued) } : {}),
        Returned: r.returned,
        ...(withEq ? { 'Returned (packs & pieces)': equivalent(r, r.returned) } : {}),
        Unit: r.unit || '',
        'Issue Entries': r.count,
        'Return Entries': r.returnCount,
      })),
      `daily-items-used_${date}`,
      {
        fromDate: date,
        toDate: date,
        prefiltered: true,
        title: `Items Used - ${date}`,
        summary: totalsSummary(),
        filters: totalsFilters().length ? totalsFilters() : null,
      }
    )
  }

  const handleTotalsReport = (fmt = 'pdf') => {
    if (visibleTotals.length === 0) return
    const write = fmt === 'xlsx' ? exportRowsToXLSX : exportToPDF
    const withEq = visibleTotals.some((r) => equivalent(r, r.issued) || equivalent(r, r.returned)) // only when some item has a smaller unit
    const totalsHeaders = ['SKU', 'Item', 'Type', 'Issued', ...(withEq ? ['Issued (packs & pieces)'] : []), 'Returned', ...(withEq ? ['Returned (packs & pieces)'] : []), 'Unit']
    const totalsRows = visibleTotals.map((r) => [
      r.sku || '', r.name, r.typeLabel,
      r.issued, ...(withEq ? [equivalent(r, r.issued)] : []),
      r.returned, ...(withEq ? [equivalent(r, r.returned)] : []),
      r.unit || '',
    ])
    return write(
      `Items Used – ${format(parseISO(date), 'PPP')}`,
      totalsHeaders,
      totalsRows,
      `daily-items-used_${date}`,
      {
        fromDate: date,
        toDate: date,
        summary: totalsSummary(),
        filters: totalsFilters().length ? totalsFilters() : null,
        highlights: highlightsForUsage(totalsHeaders, totalsRows), // returned quantities in green
      }
    )
  }

  const handleExport = (kind) => (fmt) => (fmt === 'csv' ? handleExportTable(kind, 'csv') : handleExportReport(kind, fmt))
  const handleTotalsExport = (fmt) => (fmt === 'csv' ? handleTotalsTable('csv') : handleTotalsReport(fmt))

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="page-title">Daily Issues</h1>
          <p className="page-subtitle">
            Everything issued out on {date ? format(parseISO(date), 'EEEE, MMM d, yyyy') : '…'}
          </p>
        </div>
      </div>

      {/* Date picker */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
        <button
          type="button"
          className="btn-ghost px-2 py-1.5"
          onClick={() => shiftDay(-1)}
          disabled={!date}
          title="Previous day"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <DateInput
          wrapperClassName="w-44"
          className="input py-1"
          aria-label="Date"
          value={date}
          max={today}
          onChange={(e) => e.target.value && setDate(e.target.value)}
        />
        <button
          type="button"
          className="btn-ghost px-2 py-1.5"
          onClick={() => shiftDay(1)}
          disabled={!date || date >= today}
          title="Next day"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
        {date !== today && (
          <button
            type="button"
            className="text-sm text-primary-600 hover:underline"
            onClick={() => setDate(today)}
          >
            Today
          </button>
        )}
      </div>

      {(entries.length > 0 || returns.length > 0) && (
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search item, SKU, recipient, department, event, notes…"
        />
      )}

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Summary */}
      <div className={`grid gap-3 ${returnsTop.length > 0 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
        {[
          ['Issue entries', topLevel.length],
          ['Different items', byItem.length],
          ['Recipients', recipientCount],
          ...(returnsTop.length > 0 ? [['Returned', returnsTop.length, true]] : []),
        ].map(([label, value, returned]) => (
          <div
            key={label}
            className={`card px-4 py-3 ${returned ? 'border-l-4 border-l-green-500 bg-green-50' : ''}`}
          >
            <p className={`text-xs uppercase ${returned ? 'text-green-700' : 'text-slate-500'}`}>{label}</p>
            <p className={`text-2xl font-semibold tabular-nums ${returned ? 'text-green-800' : 'text-slate-900'}`}>
              {loading ? '…' : value}
            </p>
          </div>
        ))}
      </div>

      {loading ? (
        <div className="card overflow-hidden"><RowsSkeleton rows={6} label="Loading issues" /></div>
      ) : entries.length === 0 && returns.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={CalendarDays}
            title="Nothing issued on this day"
            description="Pick another date to see what was issued out."
          />
        </div>
      ) : (
        <>
        {shownTotals.length > 0 && (
          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <h2 className="font-semibold">Totals by item</h2>
              <div className="flex flex-wrap items-center gap-2">
                <ExportButton
                  small
                  label="Export totals"
                  title={`Export totals by item – ${dayTitle}`}
                  scope={totalsScope({ dayLabel: dayTitle, count: visibleTotals.length, total: shownTotals.length, query, itemQuery: totalsQuery })}
                  disabled={visibleTotals.length === 0}
                  onExport={handleTotalsExport}
                />
              </div>
            </div>
            <div className="space-y-2 border-b border-slate-100 px-5 py-3">
              <SearchBar
                value={totalsSearch}
                onChange={setTotalsSearch}
                placeholder="Search item name or SKU to see how much was issued or returned…"
              />
              {totalsQuery && (
                <p className="text-xs text-slate-500" aria-live="polite">
                  {visibleTotals.length} of {shownTotals.length} items
                  {matchTotal && visibleTotals.length > 0 && (
                    <>
                      {' · '}Issued for matches:{' '}
                      <span className="font-semibold text-slate-700">
                        {matchTotal.total} {matchTotal.unit}
                        {matchEquivalent && <span className="font-normal"> (= {matchEquivalent})</span>}
                      </span>
                    </>
                  )}
                </p>
              )}
            </div>
            {visibleTotals.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-5 py-10 text-center text-sm text-slate-400">
                <SearchX className="h-6 w-6" />
                <p>No items match “{totalsSearch.trim()}”</p>
                <button type="button" className="text-primary-600 hover:underline" onClick={() => setTotalsSearch('')}>
                  Clear search
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="table-stack w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-3 font-medium">Item</th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium text-right">Issued</th>
                      <th className="px-4 py-3 font-medium text-right">Returned</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pagedTotals.map((row) => {
                      const r = { ...row, issuedEq: equivalent(row, row.issued), returnedEq: equivalent(row, row.returned) }
                      return (
                      <tr key={r.key} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <Link to={`/inventory/${r.itemId}`} className="font-medium text-primary-600 hover:underline">
                            {r.name}
                          </Link>
                          <p className="text-xs text-slate-400">{r.sku}</p>
                          {r.returnedOnly && <p className="text-xs text-sky-600">Returned today (issued earlier)</p>}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={r.itemType}>{r.typeLabel}</StatusBadge>
                        </td>
                        <td className="px-4 py-3 text-right font-medium tabular-nums">
                          {r.issued} {r.unit}
                          {r.issuedEq && <p className="text-xs font-normal text-slate-500">= {r.issuedEq}</p>}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-sky-600">
                          {r.returned} {r.unit}
                          {r.returnedEq && <p className="text-xs text-sky-500">= {r.returnedEq}</p>}
                        </td>
                      </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {totalsPages > 1 && (
              <div className="px-4 pb-4">
                <Pagination page={currentTotalsPage} totalPages={totalsPages} onPageChange={setTotalsPage} />
              </div>
            )}
          </div>
        )}
        {entries.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={CalendarDays}
            title="Nothing issued on this day"
            description="Only returns were recorded – they are listed below."
          />
        </div>
        ) : filteredTop.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={CalendarDays}
            title="No matching issues"
            description="Try a different search term."
          />
        </div>
      ) : (
        <>
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-2">
              <h2 className="text-sm font-semibold text-slate-700">
                All issues
                {query && <span className="ml-2 font-normal text-slate-400">({filteredTop.length} of {topLevel.length})</span>}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <ColumnPicker small note="Exports (CSV, Excel, PDF) use the columns ticked here." columns={COLUMNS} visible={cols.visible} onChange={cols.setVisible} onReset={cols.reset} onSelectAll={cols.selectAll} />
                <ExportButton
                  small
                  label="Export issues"
                  title={`Export issues – ${dayTitle}`}
                  scope={scopeFor('issue')}
                  disabled={filteredEntries.length === 0}
                  onExport={handleExport('issue')}
                />
                {entries.length > 0 && returns.length > 0 && (
                  <ExportButton
                    small
                    label="Export issues + returns"
                    title={`Export issues and returns – ${dayTitle}`}
                    scope={scopeFor('both')}
                    disabled={bothLines.length === 0}
                    onExport={handleExport('both')}
                />
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="table-stack w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    {cols.show('time') && (
                      <th className="px-4 py-3 font-medium">Time</th>
                    )}
                    <th className="px-4 py-3 font-medium">Item</th>
                    {cols.show('type') && (
                      <th className="px-4 py-3 font-medium">Stock type</th>
                    )}
                    {cols.show('qty') && (
                      <th className="px-4 py-3 font-medium text-right">Qty</th>
                    )}
                    {cols.show('person') && (
                      <th className="px-4 py-3 font-medium">Recipient</th>
                    )}
                    {cols.show('department') && (
                      <th className="px-4 py-3 font-medium">Department</th>
                    )}
                    {cols.show('source') && (
                      <th className="px-4 py-3 font-medium">Event / Source</th>
                    )}
                    {cols.show('by') && (
                      <th className="px-4 py-3 font-medium">Issued by</th>
                    )}
                    {cols.show('notes') && (
                      <th className="px-4 py-3 font-medium">Notes</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pagedIssues.flatMap((e) => {
                    const parts = partsOf.get(e.id) || []
                    const open = openKits.has(e.id)
                    const row = (x, child) => (
                      <tr key={x.id} className={child ? 'bg-slate-50/70 text-slate-600' : 'hover:bg-slate-50'}>
                        {cols.show('time') && (
                          <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-500">
                            {child ? '' : timeOf(x)}
                          </td>
                        )}
                        <td className={`px-4 ${child ? 'py-1.5 pl-10' : 'py-3'}`}>
                          {child ? (
                            <span><span className="mr-1 text-slate-300">↳</span>{x.componentName}</span>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              {parts.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => toggleKit(x.id)}
                                  className="-ml-1 rounded p-0.5 text-slate-400 hover:bg-slate-100"
                                  aria-expanded={open}
                                  title={open ? 'Hide pieces' : 'Show every piece issued with it'}
                                >
                                  {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                </button>
                              )}
                              <div>
                                <Link to={`/inventory/${x.itemId}`} className="font-medium text-primary-600 hover:underline">
                                  {entryName(x)}
                                </Link>
                                <div className="font-mono text-xs text-slate-400">
                                  {x.itemSku}
                                  {parts.length > 0 && ` · whole kit, ${parts.length} pieces`}
                                </div>
                              </div>
                            </div>
                          )}
                        </td>
                        {cols.show('type') && (
                          <td className="whitespace-nowrap px-4 py-3">
                            {child ? '' : <StatusBadge status={typeStatus(x)}>{typeText(x)}</StatusBadge>}
                          </td>
                        )}
                        {cols.show('qty') && (
                          <td className={`min-w-[6rem] px-4 text-right tabular-nums ${child ? 'py-1.5' : 'py-3 font-medium'}`}>
                            {qtyShown(x)}
                          </td>
                        )}
                        {cols.show('person') && (
                          <td className="px-4 py-3">{child ? '' : x.recipient || '—'}</td>
                        )}
                        {cols.show('department') && (
                          <td className="px-4 py-3 text-slate-600">{child ? '' : x.department || '—'}</td>
                        )}
                        {cols.show('source') && (
                          <td className="px-4 py-3 text-slate-600">{child ? '' : sourceLabel(x)}</td>
                        )}
                        {cols.show('by') && (
                          <td className="px-4 py-3 text-slate-500">{child ? '' : x.performedBy || '—'}</td>
                        )}
                        {cols.show('notes') && (
                          <td className="px-4 py-3 text-slate-500">{child ? '' : x.notes || '—'}</td>
                        )}
                      </tr>
                    )
                    return [row(e, false), ...(open ? parts.map((p) => row(p, true)) : [])]
                  })}
                </tbody>
              </table>
            </div>
            {issuesPages > 1 && (
              <div className="px-4 pb-4">
                <Pagination page={currentIssuesPage} totalPages={issuesPages} onPageChange={setIssuesPage} />
              </div>
            )}
          </div>
        </>
      )}
        {returnsTop.length > 0 && (
          <div className="card overflow-hidden border-l-4 border-l-green-500">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-green-200 bg-green-50 px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-green-800">
                <Undo2 className="h-4 w-4" aria-hidden="true" />
                Returned to store
                <span className="font-normal text-green-700">
                  ({query ? `${filteredReturnsTop.length} of ${returnsTop.length}` : returnsTop.length})
                </span>
              </h2>
              <div className="flex flex-wrap items-center gap-2 font-normal">
                <ColumnPicker small note="Exports (CSV, Excel, PDF) use the columns ticked here." columns={COLUMNS} visible={cols.visible} onChange={cols.setVisible} onReset={cols.reset} onSelectAll={cols.selectAll} />
                <ExportButton
                  small
                  label="Export returns"
                  title={`Export returns – ${dayTitle}`}
                  scope={scopeFor('return')}
                  disabled={filteredReturns.length === 0}
                  onExport={handleExport('return')}
                />
                {entries.length > 0 && returns.length > 0 && (
                  <ExportButton
                    small
                    label="Export issues + returns"
                    title={`Export issues and returns – ${dayTitle}`}
                    scope={scopeFor('both')}
                    disabled={bothLines.length === 0}
                    onExport={handleExport('both')}
                />
                )}
              </div>
            </div>
            {filteredReturnsTop.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-slate-400">No returns match this search.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="table-stack w-full text-left text-sm">
                  <thead className="border-b border-green-100 bg-green-50/60 text-xs uppercase text-green-800">
                    <tr>
                      {cols.show('time') && (
                        <th className="px-4 py-3 font-medium">Time</th>
                      )}
                      <th className="px-4 py-3 font-medium">Item</th>
                      {cols.show('type') && (
                        <th className="px-4 py-3 font-medium">Stock type</th>
                      )}
                      {cols.show('qty') && (
                        <th className="px-4 py-3 font-medium text-right">Qty</th>
                      )}
                      {cols.show('person') && (
                        <th className="px-4 py-3 font-medium">Returned by</th>
                      )}
                      {cols.show('department') && (
                        <th className="px-4 py-3 font-medium">Department</th>
                      )}
                      {cols.show('source') && (
                        <th className="px-4 py-3 font-medium">Event / Source</th>
                      )}
                      {cols.show('by') && (
                        <th className="px-4 py-3 font-medium">Recorded by</th>
                      )}
                      {cols.show('notes') && (
                        <th className="px-4 py-3 font-medium">Notes</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-green-100">
                    {pagedReturns.flatMap((e) => {
                      const parts = returnParts.get(e.id) || []
                      const open = openKits.has(e.id)
                      const row = (x, child) => (
                        <tr key={x.id} className={child ? 'bg-green-50/40 text-slate-600' : 'bg-green-50/70 hover:bg-green-50'}>
                          {cols.show('time') && (
                            <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-500">{child ? '' : timeOf(x)}</td>
                          )}
                          <td className={`px-4 ${child ? 'py-1.5 pl-10' : 'py-3'}`}>
                            {child ? (
                              <span><span className="mr-1 text-slate-300">↳</span>{x.componentName}</span>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                {parts.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => toggleKit(x.id)}
                                    className="-ml-1 rounded p-0.5 text-slate-400 hover:bg-green-100"
                                    aria-expanded={open}
                                    title={open ? 'Hide pieces' : 'Show every piece returned with it'}
                                  >
                                    {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                  </button>
                                )}
                                <div>
                                  <Link to={`/inventory/${x.itemId}`} className="font-medium text-primary-600 hover:underline">
                                    {entryName(x)}
                                  </Link>
                                  <div className="font-mono text-xs text-slate-400">
                                    {x.itemSku}
                                    {parts.length > 0 && ` · whole kit, ${parts.length} pieces`}
                                  </div>
                                </div>
                              </div>
                            )}
                          </td>
                          {cols.show('type') && (
                            <td className="whitespace-nowrap px-4 py-3">
                              {child ? '' : <StatusBadge status={typeStatus(x)}>{typeText(x)}</StatusBadge>}
                            </td>
                          )}
                          {cols.show('qty') && (
                            <td className={`min-w-[6rem] px-4 text-right tabular-nums ${child ? 'py-1.5' : 'py-3 font-semibold text-green-800'}`}>
                              {qtyShown(x)}
                            </td>
                          )}
                          {cols.show('person') && (
                            <td className="px-4 py-3">{child ? '' : x.recipient || '—'}</td>
                          )}
                          {cols.show('department') && (
                            <td className="px-4 py-3 text-slate-600">{child ? '' : x.department || '—'}</td>
                          )}
                          {cols.show('source') && (
                            <td className="px-4 py-3 text-slate-600">{child ? '' : sourceLabel(x)}</td>
                          )}
                          {cols.show('by') && (
                            <td className="px-4 py-3 text-slate-500">{child ? '' : x.performedBy || '—'}</td>
                          )}
                          {cols.show('notes') && (
                            <td className="px-4 py-3 text-slate-500">{child ? '' : x.notes || '—'}</td>
                          )}
                        </tr>
                      )
                      return [row(e, false), ...(open ? parts.map((p) => row(p, true)) : [])]
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {returnsPages > 1 && (
              <div className="px-4 pb-4">
                <Pagination page={currentReturnsPage} totalPages={returnsPages} onPageChange={setReturnsPage} />
              </div>
            )}
          </div>
        )}
        </>
      )}
    </div>
  )
}
