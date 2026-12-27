import { keepShown, keepShownObjects, keyMap } from '../utils/tableColumns'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useLocation, Link } from 'react-router-dom'
import { usePageTitle } from '../hooks/usePageTitle'
import { RecordNotFound } from '../components/StatusPage'
import {
  ArrowLeft,
  Calendar,
  ArrowUpFromLine,
  RotateCcw,
  SearchX,
} from 'lucide-react'
import { useInventory } from '../context/InventoryContext'
import { api } from '../utils/api'
import StatusBadge from '../components/StatusBadge'
import { formatDate, formatDateTime } from '../utils/format'
import BackdatedBadge from '../components/BackdatedBadge'
import { exportRowsToXLSX, exportToPDF, filterByDateRange, tableWriters } from '../utils/export'
import { highlightsForTransactionRows, highlightsForUsage } from '../utils/highlight'
import { transactionsOverview, eventDatesLabel } from '../utils/exportSummary'
import Pagination from '../components/Pagination'
import ExportButton from '../components/ExportButton'
import { txnItemLabel } from '../utils/kits'
import { periodLabel } from '../utils/eventPeriod'
import { splitUsageByPeriod } from '../utils/eventUsagePeriods'
import { baseAbbr } from '../utils/units'
import { describeQty, describeEntered } from '../utils/qtyDisplay'
import SearchBar from '../components/SearchBar'
import ColumnPicker from '../components/ColumnPicker'
import { useColumnChoice } from '../hooks/useColumnChoice'
import { filterBySearch, normaliseQuery, sumIfSameUnit } from '../utils/usageSearch'
import { PageSkeleton, RowsSkeleton } from '../components/Skeleton'
import { useEventRequests } from '../hooks/useEventRequests'
import EventRequestsCard from '../components/requests/EventRequestsCard'
import { EVENT_STOCK_ANCHOR } from '../utils/eventLinks'
import { fetchAllPages, usageLinesAsRows } from '../utils/eventLedger'

const EXPORT_PAGE = 1000 // lines per request when an export reads the whole ledger (the server allows up to 1,000)
const USAGE_PER_PAGE = 8 // rows of "Stock Used" per page, so the Transaction Log below stays in place
const LOG_PER_PAGE = 15 // rows of the Transaction Log per page (exports still cover every row)

const USAGE_COLUMNS = [
  { key: 'item', label: 'Item', locked: true },
  { key: 'type', label: 'Type' },
  { key: 'issued', label: 'Issued' },
  { key: 'returned', label: 'Returned' },
  { key: 'net', label: 'Net used' },
]
const LOG_COLUMNS = [
  { key: 'date', label: 'Date' },
  { key: 'type', label: 'Type' },
  { key: 'item', label: 'Item', locked: true },
  { key: 'qty', label: 'Qty' },
  { key: 'person', label: 'Recipient' },
  { key: 'dept', label: 'Department' },
  { key: 'notes', label: 'Notes' },
  { key: 'by', label: 'Recorded by' },
]

// export column -> "Show columns" switch (columns without one are always exported)
const LOG_KEYS = keyMap({
  Date: 'date', Type: 'type', Quantity: 'qty', Qty: 'qty', Unit: 'qty', 'Base Qty': 'qty',
  Recipient: 'person', Department: 'dept', Dept: 'dept', Notes: 'notes', By: 'by',
})
// the period columns and base-unit figures belong to "Net used" on screen
const usageKeys = (periodCols) => {
  const map = { Type: 'type', Issued: 'issued', Returned: 'returned', 'Net Used': 'net', 'Net used': 'net', 'Net used (base qty)': 'net', 'Base unit': 'net' }
  for (const c of periodCols) map[c.header] = 'net'
  return keyMap(map)
}

export default function EventDetail() {
  const ucols = useColumnChoice('event_stock_used', USAGE_COLUMNS)
  const lcols = useColumnChoice('event_log', LOG_COLUMNS)
  const { id } = useParams()
  const { events, items, units, getUnit, loading: inventoryLoading } = useInventory()
  const [usagePage, setUsagePage] = useState(1)
  const [usageSearch, setUsageSearch] = useState('')
  // The Transaction Log page belongs to ONE event: a different event starts on page 1 without a wasted request
  const [logNav, setLogNav] = useState({ id, page: 1 })
  const logPage = logNav.id === id ? logNav.page : 1
  const setLogPage = (page) => setLogNav({ id, page })
  const logTopRef = useRef(null)

  // a different event starts on its first page with a clean search
  useEffect(() => {
    setUsagePage(1)
    setUsageSearch('')
  }, [id])

  // a new search starts on the first page
  useEffect(() => {
    setUsagePage(1)
  }, [usageSearch])

  const event = events.find((e) => e.id === id)

  // The request list has its own tab, so a long one never pushes the stock details down. #requests links open it.
  const { hash, key: navKey } = useLocation()
  const tabFromHash = hash === '#requests' ? 'requests' : 'stock'
  const [tab, setTab] = useState(tabFromHash)
  useEffect(() => setTab(tabFromHash), [id, navKey, tabFromHash])
  const requests = useEventRequests(id)
  const alerts = (requests.data?.summary?.over || 0)
  usePageTitle(event?.name)

  // "Stock Used": summed by the database over EVERY ledger line, so it is exact however large the event's history is
  const [usage, setUsage] = useState({ rows: [], issueEntries: 0, returnEntries: 0 })
  const [usageLoading, setUsageLoading] = useState(true)
  const [usageError, setUsageError] = useState('')
  useEffect(() => {
    let live = true
    // clear the previous event's figures straight away so they never show under the new event
    setUsage({ rows: [], issueEntries: 0, returnEntries: 0 })
    setUsageError('')
    setUsageLoading(true)
    api
      .getEventUsage(id)
      .then((res) => live && setUsage({ rows: res?.rows || [], issueEntries: res?.issueEntries || 0, returnEntries: res?.returnEntries || 0 }))
      .catch((err) => {
        console.error(err)
        if (live) setUsageError(err?.message || 'Could not load the stock used')
      })
      .finally(() => live && setUsageLoading(false))
    return () => {
      live = false
    }
  }, [id])

  // "Transaction Log": one page at a time from the server, with the exact total
  const [log, setLog] = useState({ rows: [], total: 0, id: null })
  const [logLoading, setLogLoading] = useState(true)
  const [logError, setLogError] = useState('')
  useEffect(() => {
    let live = true
    setLogError('')
    setLogLoading(true)
    api
      .getEventTransactionsPage(id, { limit: LOG_PER_PAGE, offset: (logPage - 1) * LOG_PER_PAGE })
      .then((res) => {
        if (!live) return
        const total = Number(res?.total) || 0
        const pages = Math.max(1, Math.ceil(total / LOG_PER_PAGE))
        // lines can disappear (undo / delete): step back rather than show an empty page
        if (logPage > pages) return setLogNav({ id, page: pages })
        setLog({ rows: res?.transactions || [], total, id })
      })
      .catch((err) => {
        console.error(err)
        if (live) setLogError(err?.message || 'Could not load transactions')
      })
      .finally(() => live && setLogLoading(false))
    return () => {
      live = false
    }
  }, [id, logPage])
  // rows of a previously shown event are never displayed under this one
  const logRows = log.id === id ? log.rows : []
  const logTotal = log.id === id ? log.total : 0

  // Looked up by id once per list, instead of scanning every item for each row on screen
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])

  // One row per item (or kit piece): sets and single pieces are counted separately, and the per-piece lines that a
  // whole-kit issue writes are already left out by the server, so nothing is counted twice.
  // `usage.rows` carries the server's grouped totals; they are worded here in the units they were recorded in.
  const usageRows = useMemo(
    () =>
      usage.rows.map((data) => {
        const item = itemsById.get(data.itemId)
        const kit = item?.itemType === 'kit'
        const unitLabel = kit ? (data.componentId ? 'pcs' : 'sets') : baseAbbr(item, units)
        const opts = { kit, unitLabel }
        const lines = usageLinesAsRows(data.lines)
        const issues = lines.filter((t) => t.type === 'issue')
        const returns = lines.filter((t) => t.type === 'return')
        const issued = issues.reduce((n, t) => n + t.quantity, 0)
        const returned = returns.reduce((n, t) => n + t.quantity, 0)
        const periods = splitUsageByPeriod(lines)
        return {
          // what people read: the units the stock was recorded in, with the base unit in brackets
          issuedText: describeEntered(issues, item, units, opts),
          returnedText: describeEntered(returns, item, units, opts),
          netText: describeQty(issued - returned, item, units, opts),
          periodText: Object.fromEntries(Object.entries(periods).map(([k, v]) => [k, v > 0 ? describeQty(v, item, units, opts) : '–'])),
          key: `${data.itemId}:${data.componentId || ''}`,
          componentId: data.componentId,
          label: txnItemLabel(data, item),
          unitLabel,
          item,
          issued,
          returned,
          net: issued - returned,
          issueEntries: data.issueEntries,
          returnEntries: data.returnEntries,
          periods, // net used per period, for the export
        }
      }),
    [usage.rows, itemsById, units]
  )
  const { issueEntries, returnEntries } = usage // counts, not quantities: packs, pieces and litres cannot be added into one total

  if (!event) {
    if (inventoryLoading) {
      return (
        <PageSkeleton variant="detail" />
      )
    }
    return <RecordNotFound what="Event" listPath="/events" listLabel="Back to events" />
  }

  // ---- "Stock Used for this Event": paging + export (always covers every row, not just the current page) ----
  const usageType = (r) => (r.componentId ? 'piece' : r.item?.itemType || 'consumable')
  const usageQuery = normaliseQuery(usageSearch)
  // Search by item name, SKU, type or piece name; the summary cards above always count the whole event
  const shownUsage = filterBySearch(usageRows, usageQuery, (r) => [r.label, r.item?.name, r.item?.sku, usageType(r), r.unitLabel])
  const usagePages = Math.max(1, Math.ceil(shownUsage.length / USAGE_PER_PAGE))
  const currentUsagePage = Math.min(usagePage, usagePages) // stays valid if the list shrinks
  const pagedUsage = shownUsage.slice((currentUsagePage - 1) * USAGE_PER_PAGE, currentUsagePage * USAGE_PER_PAGE)
  // ---- Transaction Log paging: the server sends one page and the exact total ----
  const logPages = Math.max(1, Math.ceil(logTotal / LOG_PER_PAGE))
  const currentLogPage = Math.min(logPage, logPages)
  const logStart = (currentLogPage - 1) * LOG_PER_PAGE
  const changeLogPage = (p) => {
    setLogPage(p)
    // keep the reader at the top of the log instead of leaving them at the bottom of a shorter page
    logTopRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  // Combined figures for the rows matching the search (only when they share one unit)
  const matchNet = usageQuery ? sumIfSameUnit(shownUsage, (r) => r.net, (r) => r.unitLabel) : null
  const usageFilters = () => [`Event: ${event.name}`, ...(usageQuery ? [`Search: "${usageQuery}"`] : [])]
  const usageSummary = () => {
    return [
      { label: 'Event status', value: event.status },
      { label: 'Event dates', value: eventDatesLabel(event.startDate, event.endDate) },
      { label: 'Items used', value: shownUsage.length },
      { label: 'Issue entries', value: shownUsage.reduce((n, r) => n + r.issueEntries, 0) },
      { label: 'Return entries', value: shownUsage.reduce((n, r) => n + r.returnEntries, 0) },
      { label: 'Quantities', value: 'As recorded, e.g. 10 pc (0.2083 pk): the base unit total is in brackets' },
    ]
  }

  // Net used in each period (Set-up / Event day / Tear-down). "Not stated" appears only when some stock was issued
  // without choosing a period, so a fully tagged event gets a clean four-column breakdown.
  const periodCols = () => {
    const cols = [
      { key: 'setup', header: periodLabel('setup') },
      { key: 'event', header: periodLabel('event') },
      { key: 'teardown', header: periodLabel('teardown') },
    ]
    if (shownUsage.some((r) => r.periods.none > 0)) cols.push({ key: 'none', header: 'Not stated' })
    return cols
  }
  const periodFilters = (cols) => [
    'Set-up, Event day and Tear-down show net used (issued minus returned) per period',
    ...(cols.some((c) => c.key === 'none') ? ['Not stated: issued without a period (older entries)'] : []),
  ]

  const handleUsageTable = (fmt = 'csv') => {
    if (shownUsage.length === 0) return
    const cols = periodCols()
    const usageData = keepShownObjects(shownUsage.map((r) => ({
        Item: r.label,
        SKU: r.item?.sku || '',
        Type: usageType(r),
        Issued: r.issuedText,
        Returned: r.returnedText,
        'Net Used': r.netText,
        ...Object.fromEntries(cols.map((c) => [c.header, r.periodText[c.key]])),
        'Net used (base qty)': r.net,
        'Base unit': r.unitLabel,
      })), usageKeys(cols), ucols.show)
    return tableWriters[fmt](
      usageData,
      `event_stock_used_${event.name.replace(/\s+/g, '_')}`,
      {
        prefiltered: true,
        highlights: highlightsForUsage(Object.keys(usageData[0]), usageData.map((r) => Object.values(r))),
        title: `Stock Used - ${event.name}`,
        summary: usageSummary(),
        filters: [...usageFilters(), ...periodFilters(cols)],
      }
    )
  }

  const handleUsageReport = (fmt = 'pdf') => {
    if (shownUsage.length === 0) return
    const write = fmt === 'xlsx' ? exportRowsToXLSX : exportToPDF
    const cols = periodCols()
    const allUsageHeaders = ['Item', 'SKU', 'Type', 'Issued', 'Returned', 'Net used', ...cols.map((c) => c.header), 'Net used (base qty)', 'Base unit']
    const allUsageRows = shownUsage.map((r) => [
      r.label, r.item?.sku || '', usageType(r), r.issuedText, r.returnedText, r.netText, ...cols.map((c) => r.periodText[c.key]), r.net, r.unitLabel,
    ])
    const { headers: usageHeaders, rows: usageRowsOut } = keepShown(allUsageHeaders, allUsageRows, usageKeys(cols), ucols.show) // only the columns switched on
    return write(
      `Stock Used — ${event.name}`,
      usageHeaders,
      usageRowsOut,
      `event_stock_used_${event.name.replace(/\s+/g, '_')}`,
      { summary: usageSummary(), filters: [...usageFilters(), ...periodFilters(cols)], highlights: highlightsForUsage(usageHeaders, usageRowsOut) }
    )
  }

  const handleUsageExport = (fmt) => (fmt === 'csv' ? handleUsageTable('csv') : handleUsageReport(fmt))

  // Excel and CSV share the same rows (as objects); `fmt` picks the writer
  const handleExportTable = (allTxns, exportFrom, exportTo, fmt = 'csv') => {
    const inRange = filterByDateRange(allTxns, 'createdAt', exportFrom, exportTo)
    const data = keepShownObjects(inRange.map((t) => {
      const item = itemsById.get(t.itemId)
      const unit = getUnit(t.unitId)
      return {
        Date: formatDateTime(t.createdAt),
        Type: t.type,
        Item: txnItemLabel(t, item),
        SKU: item?.sku || '',
        Period: periodLabel(t.eventPhase),
        Quantity: t.unitQuantity,
        Unit: unit?.abbreviation || '',
        'Base Qty': t.quantity,
        Recipient: t.recipient || '',
        Department: t.department || '',
        Notes: t.notes || '',
        By: t.performedBy,
      }
    }), LOG_KEYS, lcols.show)
    if (data.length === 0) return 'No transactions in the selected date range.'
    return tableWriters[fmt](data, `event_${event.name.replace(/\s+/g, '_')}`, {
      fromDate: exportFrom,
      toDate: exportTo,
      prefiltered: true,
      highlights: highlightsForTransactionRows(Object.keys(data[0]), data.map((r) => Object.values(r))),
      title: `Event Stock - ${event.name}`,
      summary: [
        { label: 'Event status', value: event.status },
        { label: 'Event dates', value: eventDatesLabel(event.startDate, event.endDate) },
        ...transactionsOverview(inRange),
      ],
      filters: [`Event: ${event.name}`],
    })
  }

  // The compact report layout, as a PDF or an Excel sheet
  const handleExportReport = (allTxns, exportFrom, exportTo, fmt = 'pdf') => {
    const list = filterByDateRange(allTxns, 'createdAt', exportFrom, exportTo)
    if (list.length === 0) return 'No transactions in the selected date range.'
    const allHeaders = ['Date', 'Type', 'Item', 'Period', 'Qty', 'Unit', 'Recipient', 'Dept', 'By']
    const allRows = list.map((t) => {
      const item = itemsById.get(t.itemId)
      const unit = getUnit(t.unitId)
      return [
        formatDateTime(t.createdAt),
        t.type,
        txnItemLabel(t, item),
        periodLabel(t.eventPhase),
        t.unitQuantity,
        unit?.abbreviation || '',
        t.recipient || '',
        t.department || '',
        t.performedBy,
      ]
    })
    const { headers, rows } = keepShown(allHeaders, allRows, LOG_KEYS, lcols.show) // only the columns switched on
    const write = fmt === 'xlsx' ? exportRowsToXLSX : exportToPDF
    return write(`Event Stock — ${event.name}`, headers, rows, `event_${event.name.replace(/\s+/g, '_')}`, {
      fromDate: exportFrom,
      toDate: exportTo,
      highlights: highlightsForTransactionRows(headers, rows),
      summary: [
        { label: 'Event status', value: event.status },
        { label: 'Event dates', value: eventDatesLabel(event.startDate, event.endDate) },
        ...transactionsOverview(list),
      ],
      filters: [`Event: ${event.name}`],
    })
  }

  // The files cover EVERY ledger line. They are read from the server page by page when the export is confirmed, and only
  // used once the number of lines received is proven equal to the server's total: if that cannot be proven the export
  // stops with a message instead of producing a file that quietly leaves lines out.
  const handleExport = async (fmt, from, to) => {
    let all
    try {
      all = await fetchAllPages((offset, limit) => api.getEventTransactionsPage(id, { limit, offset }), { pageSize: EXPORT_PAGE })
    } catch (err) {
      console.error(err)
      return err?.message || 'Could not read the whole transaction history, so nothing was exported. Please try again.'
    }
    return fmt === 'csv' ? handleExportTable(all, from, to, 'csv') : handleExportReport(all, from, to, fmt)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4">
        <Link
          to="/events"
          className="mt-1 flex items-center gap-1 rounded-lg px-2 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700"
        >
          <ArrowLeft className="h-5 w-5" /> <span className="hidden sm:inline">Events</span>
        </Link>
        <div className="flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Calendar className="h-5 w-5 text-primary-500" />
                <h1 className="page-title">{event.name}</h1>
                <StatusBadge status={event.status}>{event.status}</StatusBadge>
              </div>
              <p className="mt-1 text-sm text-slate-500">{event.description}</p>
              <p className="mt-1 text-xs text-slate-400">
                📍 {event.location} · {formatDate(event.startDate)}
                {event.endDate !== event.startDate && ` → ${formatDate(event.endDate)}`}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        <div className="card p-4">
          <p className="text-xs font-medium uppercase text-slate-400">Items used</p>
          <p className="mt-1 text-2xl font-bold">{usageLoading || usageError ? '–' : usageRows.length}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs font-medium uppercase text-slate-400">Issue entries</p>
          <p className="mt-1 text-2xl font-bold">{usageLoading || usageError ? '–' : issueEntries}</p>
        </div>
        <div className="card col-span-2 p-4 sm:col-span-1">
          <p className="text-xs font-medium uppercase text-slate-400">Return entries</p>
          <p className="mt-1 text-2xl font-bold">{usageLoading || usageError ? '–' : returnEntries}</p>
        </div>
      </div>

      <div role="tablist" aria-label="Event details view" className="flex gap-1 overflow-x-auto border-b border-slate-200">
        {[['stock', 'Stock used'], ['requests', 'Requested vs Issued']].map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`tab-${value}`}
            aria-selected={tab === value}
            aria-controls={`panel-${value}`}
            onClick={() => {
              setTab(value)
              // remember the tab in the address, so Back from an item returns to it (no navigation, so no scroll jump)
              const { pathname, search } = window.location
              window.history.replaceState(window.history.state, '', `${pathname}${search}${value === 'requests' ? '#requests' : ''}`)
            }}
            className={`-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
              tab === value ? 'border-primary-600 text-primary-700' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            {label}
            {value === 'requests' && alerts > 0 && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-700">{alerts} over</span>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="panel-requests" aria-labelledby="tab-requests" hidden={tab !== 'requests'}>
        <EventRequestsCard key={event.id} event={event} requests={requests} />
      </div>

      <div role="tabpanel" id="panel-stock" aria-labelledby="tab-stock" hidden={tab !== 'stock'} className={tab === 'stock' ? 'space-y-6' : ''}>

      {/* Stock usage summary (the dashboard's event cards link straight here: /events/:id#stock-used) */}
      <div className="card scroll-mt-4" id={EVENT_STOCK_ANCHOR}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="font-semibold">Stock Used for this Event</h2>
          <div className="flex flex-wrap items-center gap-2">
            <ColumnPicker small note="Exports (CSV, Excel, PDF) use the columns ticked here." columns={USAGE_COLUMNS} visible={ucols.visible} onChange={ucols.setVisible} onReset={ucols.reset} onSelectAll={ucols.selectAll} />
            <ExportButton small title="Export stock used" disabled={usageLoading || !!usageError || shownUsage.length === 0} onExport={handleUsageExport} />
          </div>
        </div>
        {!usageLoading && !usageError && usageRows.length > 0 && (
          <div className="space-y-2 border-b border-slate-100 px-5 py-3">
            <SearchBar
              value={usageSearch}
              onChange={setUsageSearch}
              placeholder="Search item name or SKU to see how much was used…"
            />
            {usageQuery && (
              <p className="text-xs text-slate-500" aria-live="polite">
                {shownUsage.length} of {usageRows.length} items
                {matchNet && shownUsage.length > 0 && (
                  <>
                    {' · '}Net used for matches:{' '}
                    <span className="font-semibold text-slate-700">
                      {shownUsage.length === 1 ? shownUsage[0].netText : `${matchNet.total} ${matchNet.unit}`}
                    </span>
                  </>
                )}
              </p>
            )}
          </div>
        )}
        {usageLoading ? (
          <RowsSkeleton rows={4} label="Loading stock used" />
        ) : usageError ? (
          <p className="px-5 py-10 text-center text-sm text-red-500" role="alert">{usageError}</p>
        ) : usageRows.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-400">
            No stock has been issued for this event yet
          </p>
        ) : shownUsage.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-5 py-10 text-center text-sm text-slate-400">
            <SearchX className="h-6 w-6" />
            <p>No items match “{usageSearch.trim()}”</p>
            <button type="button" className="text-primary-600 hover:underline" onClick={() => setUsageSearch('')}>
              Clear search
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="table-stack w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-medium">Item</th>
                  {ucols.show('type') && (
                    <th className="px-4 py-3 font-medium">Type</th>
                  )}
                  {ucols.show('issued') && (
                    <th className="px-4 py-3 font-medium text-right">Issued</th>
                  )}
                  {ucols.show('returned') && (
                    <th className="px-4 py-3 font-medium text-right">Returned</th>
                  )}
                  {ucols.show('net') && (
                    <th className="px-4 py-3 font-medium text-right">Net used</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedUsage.map((row) => (
                  <tr key={row.key} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      {row.item ? (
                        <Link
                          to={`/inventory/${row.item.id}`}
                          className="font-medium text-primary-600 hover:underline"
                        >
                          {row.label}
                        </Link>
                      ) : (
                        'Unknown'
                      )}
                      <p className="text-xs text-slate-400">{row.item?.sku}</p>
                    </td>
                    {ucols.show('type') && (
                      <td className="px-4 py-3">
                        <StatusBadge status={row.componentId ? 'component' : row.item?.itemType || 'consumable'}>
                          {row.componentId ? 'piece' : row.item?.itemType || 'consumable'}
                        </StatusBadge>
                      </td>
                    )}
                    {ucols.show('issued') && (
                      <td className="px-4 py-3 text-right tabular-nums">{row.issuedText}</td>
                    )}
                    {ucols.show('returned') && (
                      <td className="px-4 py-3 text-right tabular-nums text-sky-600">
                        {row.returnedText}
                      </td>
                    )}
                    {ucols.show('net') && (
                      <td className="px-4 py-3 text-right font-medium tabular-nums">
                        {row.netText}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {usagePages > 1 && (
          <div className="px-4 pb-4">
            <Pagination page={currentUsagePage} totalPages={usagePages} onPageChange={setUsagePage} />
          </div>
        )}
      </div>

      {/* Full transaction log */}
      <div className="card scroll-mt-4" ref={logTopRef}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="font-semibold">Transaction Log</h2>
          <div className="flex flex-wrap items-center gap-2">
            <ColumnPicker small note="Exports (CSV, Excel, PDF) use the columns ticked here." columns={LOG_COLUMNS} visible={lcols.visible} onChange={lcols.setVisible} onReset={lcols.reset} onSelectAll={lcols.selectAll} />
            <ExportButton
              small
              title="Export event transactions"
              withRange
              rangeLabel="Transaction date"
              disabled={logLoading || !!logError || logTotal === 0}
              onExport={handleExport}
            />
          </div>
        </div>

        {logError ? (
          <p className="px-5 py-10 text-center text-sm text-red-500" role="alert">{logError}</p>
        ) : logLoading && logRows.length === 0 ? (
          <RowsSkeleton rows={5} label="Loading transactions" />
        ) : logTotal === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-400">No transactions</p>
        ) : (
          <div className={`overflow-x-auto ${logLoading ? 'opacity-60' : ''}`} aria-busy={logLoading}>
            <table className="table-stack w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {lcols.show('date') && (
                    <th className="px-4 py-3 font-medium">Date</th>
                  )}
                  {lcols.show('type') && (
                    <th className="px-4 py-3 font-medium">Type</th>
                  )}
                  <th className="px-4 py-3 font-medium">Item</th>
                  {lcols.show('qty') && (
                    <th className="px-4 py-3 font-medium text-right">Qty</th>
                  )}
                  {lcols.show('person') && (
                    <th className="px-4 py-3 font-medium">Recipient</th>
                  )}
                  {lcols.show('dept') && (
                    <th className="px-4 py-3 font-medium">Dept</th>
                  )}
                  {lcols.show('notes') && (
                    <th className="px-4 py-3 font-medium">Notes</th>
                  )}
                  {lcols.show('by') && (
                    <th className="px-4 py-3 font-medium">By</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logRows.map((t) => {
                  const item = itemsById.get(t.itemId)
                  const unit = getUnit(t.unitId)
                  return (
                    <tr key={t.id} className="hover:bg-slate-50">
                      {lcols.show('date') && (
                        <td className="whitespace-nowrap px-4 py-3 text-slate-500">
                          {formatDateTime(t.createdAt)}
                          <BackdatedBadge txn={t} />
                        </td>
                      )}
                      {lcols.show('type') && (
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {t.type === 'return' ? (
                              <RotateCcw className="h-4 w-4 text-sky-500" />
                            ) : (
                              <ArrowUpFromLine className="h-4 w-4 text-amber-500" />
                            )}
                            <StatusBadge status={t.type}>{t.type}</StatusBadge>
                          </div>
                        </td>
                      )}
                      <td className="px-4 py-3">
                        {item ? (
                          <Link
                            to={`/inventory/${item.id}`}
                            className="text-primary-600 hover:underline"
                          >
                            {txnItemLabel(t, item)}
                          </Link>
                        ) : (
                          '—'
                        )}
                        {t.eventPhase && (
                          <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                            {periodLabel(t.eventPhase)}
                          </span>
                        )}
                      </td>
                      {lcols.show('qty') && (
                        <td className="px-4 py-3 text-right tabular-nums">
                          {item?.itemType === 'kit'
                            ? `${t.quantity} ${t.componentId ? 'pcs' : t.quantity === 1 ? 'set' : 'sets'}`
                            : `${t.unitQuantity} ${unit?.abbreviation || ''}`}
                        </td>
                      )}
                      {lcols.show('person') && (
                        <td className="px-4 py-3">{t.recipient || '—'}</td>
                      )}
                      {lcols.show('dept') && (
                        <td className="px-4 py-3">{t.department || '—'}</td>
                      )}
                      {lcols.show('notes') && (
                        <td className="px-4 py-3 text-slate-500">{t.notes || '—'}</td>
                      )}
                      {lcols.show('by') && (
                        <td className="px-4 py-3 text-slate-500">{t.performedBy}</td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {!logError && logTotal > 0 && (
          <div className="space-y-3 px-4 pb-4 pt-3">
            <p className="text-xs text-slate-500" aria-live="polite">
              Showing {logStart + 1}–{Math.min(logStart + LOG_PER_PAGE, logTotal)} of {logTotal.toLocaleString()} transactions
            </p>
            <Pagination page={currentLogPage} totalPages={logPages} onPageChange={changeLogPage} />
          </div>
        )}
      </div>
      </div>
    </div>
  )
}
