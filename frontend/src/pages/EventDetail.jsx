import { keepShown, keepShownObjects, keyMap } from '../utils/tableColumns'
import { useEffect, useRef, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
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
  const [logPage, setLogPage] = useState(1)
  const logTopRef = useRef(null)

  // a different event starts on its first page with a clean search
  useEffect(() => {
    setUsagePage(1)
    setUsageSearch('')
    setLogPage(1)
  }, [id])

  // a new search starts on the first page
  useEffect(() => {
    setUsagePage(1)
  }, [usageSearch])

  const event = events.find((e) => e.id === id)
  usePageTitle(event?.name)
  const [txns, setTxns] = useState([])
  const [txnsLoading, setTxnsLoading] = useState(true)
  const [txnsError, setTxnsError] = useState('')
  useEffect(() => {
    let live = true
    // clear the previous event's rows straight away so they never show under the new event
    setTxns([])
    setTxnsError('')
    setTxnsLoading(true)
    api
      .getEventTransactions(id)
      .then((rows) => live && setTxns(Array.isArray(rows) ? rows : []))
      .catch((err) => {
        console.error(err)
        if (live) setTxnsError(err?.message || 'Could not load transactions')
      })
      .finally(() => live && setTxnsLoading(false))
    return () => {
      live = false
    }
  }, [id])

  if (!event) {
    if (inventoryLoading) {
      return (
        <PageSkeleton variant="detail" />
      )
    }
    return <RecordNotFound what="Event" listPath="/events" listLabel="Back to events" />
  }

  // Aggregate issued quantities per item (issue - return)
  // Kits: sets and single pieces are counted separately, and the per-piece lines that a
  // whole-kit issue writes (parentTxnId) are skipped so nothing is counted twice.
  const usageMap = {}
  txns.forEach((t) => {
    if (t.parentTxnId) return
    const key = `${t.itemId}:${t.componentId || ''}`
    if (!usageMap[key]) {
      usageMap[key] = { itemId: t.itemId, componentName: t.componentName, componentId: t.componentId, issued: 0, returned: 0, txns: [] }
    }
    if (t.type === 'issue') usageMap[key].issued += t.quantity
    if (t.type === 'return') usageMap[key].returned += t.quantity
    usageMap[key].txns.push(t)
  })

  const usageRows = Object.entries(usageMap).map(([key, data]) => {
    const item = items.find((i) => i.id === data.itemId)
    const kit = item?.itemType === 'kit'
    const unitLabel = kit ? (data.componentId ? 'pcs' : 'sets') : baseAbbr(item, units)
    const opts = { kit, unitLabel }
    const periods = splitUsageByPeriod(data.txns)
    return {
      // what people read: the units the stock was recorded in, with the base unit in brackets
      issuedText: describeEntered(data.txns.filter((t) => t.type === 'issue'), item, units, opts),
      returnedText: describeEntered(data.txns.filter((t) => t.type === 'return'), item, units, opts),
      netText: describeQty(data.issued - data.returned, item, units, opts),
      periodText: Object.fromEntries(Object.entries(periods).map(([k, v]) => [k, v > 0 ? describeQty(v, item, units, opts) : '–'])),
      key,
      label: txnItemLabel(data, item),
      unitLabel,
      item,
      issued: data.issued,
      returned: data.returned,
      net: data.issued - data.returned,
      periods, // net used per period, for the export
      txns: data.txns,
    }
  })

  // ---- "Stock Used for this Event": paging + export (always covers every row, not just the current page) ----
  const usageType = (r) => (r.componentId ? 'piece' : r.item?.itemType || 'consumable')
  const usageQuery = normaliseQuery(usageSearch)
  // Search by item name, SKU, type or piece name; the summary cards above always count the whole event
  const shownUsage = filterBySearch(usageRows, usageQuery, (r) => [r.label, r.item?.name, r.item?.sku, usageType(r), r.unitLabel])
  const usagePages = Math.max(1, Math.ceil(shownUsage.length / USAGE_PER_PAGE))
  const currentUsagePage = Math.min(usagePage, usagePages) // stays valid if the list shrinks
  const pagedUsage = shownUsage.slice((currentUsagePage - 1) * USAGE_PER_PAGE, currentUsagePage * USAGE_PER_PAGE)
  // ---- Transaction Log paging (display only; exports below use the full `txns` list) ----
  const logPages = Math.max(1, Math.ceil(txns.length / LOG_PER_PAGE))
  const currentLogPage = Math.min(logPage, logPages) // stays valid if the list shrinks
  const logStart = (currentLogPage - 1) * LOG_PER_PAGE
  const pagedTxns = txns.slice(logStart, logStart + LOG_PER_PAGE)
  const changeLogPage = (p) => {
    setLogPage(p)
    // keep the reader at the top of the log instead of leaving them at the bottom of a shorter page
    logTopRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  // Counts, not quantities: packs, pieces and litres cannot be added into one meaningful total
  const issueEntries = txns.filter((t) => t.type === 'issue' && !t.parentTxnId).length
  const returnEntries = txns.filter((t) => t.type === 'return' && !t.parentTxnId).length
  // Combined figures for the rows matching the search (only when they share one unit)
  const matchNet = usageQuery ? sumIfSameUnit(shownUsage, (r) => r.net, (r) => r.unitLabel) : null
  const usageFilters = () => [`Event: ${event.name}`, ...(usageQuery ? [`Search: "${usageQuery}"`] : [])]
  const usageSummary = () => {
    return [
      { label: 'Event status', value: event.status },
      { label: 'Event dates', value: eventDatesLabel(event.startDate, event.endDate) },
      { label: 'Items used', value: shownUsage.length },
      { label: 'Issue entries', value: shownUsage.reduce((n, r) => n + r.txns.filter((t) => t.type === 'issue').length, 0) },
      { label: 'Return entries', value: shownUsage.reduce((n, r) => n + r.txns.filter((t) => t.type === 'return').length, 0) },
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
      `event_stock_used_${event.name}`,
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
      `event_stock_used_${event.name}`,
      { summary: usageSummary(), filters: [...usageFilters(), ...periodFilters(cols)], highlights: highlightsForUsage(usageHeaders, usageRowsOut) }
    )
  }

  const handleUsageExport = (fmt) => (fmt === 'csv' ? handleUsageTable('csv') : handleUsageReport(fmt))

  // Excel and CSV share the same rows (as objects); `fmt` picks the writer
  const handleExportTable = (exportFrom, exportTo, fmt = 'csv') => {
    const data = keepShownObjects(filterByDateRange(txns, 'createdAt', exportFrom, exportTo).map((t) => {
      const item = items.find((i) => i.id === t.itemId)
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
        ...transactionsOverview(filterByDateRange(txns, 'createdAt', exportFrom, exportTo)),
      ],
      filters: [`Event: ${event.name}`],
    })
  }

  // The compact report layout, as a PDF or an Excel sheet
  const handleExportReport = (exportFrom, exportTo, fmt = 'pdf') => {
    const list = filterByDateRange(txns, 'createdAt', exportFrom, exportTo)
    if (list.length === 0) return 'No transactions in the selected date range.'
    const allHeaders = ['Date', 'Type', 'Item', 'Period', 'Qty', 'Unit', 'Recipient', 'Dept', 'By']
    const allRows = list.map((t) => {
      const item = items.find((i) => i.id === t.itemId)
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
    return write(`Event Stock — ${event.name}`, headers, rows, `event_${event.name}`, {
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

  const handleExport = (fmt, from, to) =>
    fmt === 'csv' ? handleExportTable(from, to, 'csv') : handleExportReport(from, to, fmt)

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
          <p className="mt-1 text-2xl font-bold">{usageRows.length}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs font-medium uppercase text-slate-400">Issue entries</p>
          <p className="mt-1 text-2xl font-bold">
            {issueEntries}
          </p>
        </div>
        <div className="card col-span-2 p-4 sm:col-span-1">
          <p className="text-xs font-medium uppercase text-slate-400">Return entries</p>
          <p className="mt-1 text-2xl font-bold">
            {returnEntries}
          </p>
        </div>
      </div>

      {/* Stock usage summary */}
      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="font-semibold">Stock Used for this Event</h2>
          <div className="flex flex-wrap items-center gap-2">
            <ColumnPicker small note="Exports (CSV, Excel, PDF) use the columns ticked here." columns={USAGE_COLUMNS} visible={ucols.visible} onChange={ucols.setVisible} onReset={ucols.reset} onSelectAll={ucols.selectAll} />
            <ExportButton small title="Export stock used" disabled={shownUsage.length === 0} onExport={handleUsageExport} />
          </div>
        </div>
        {usageRows.length > 0 && (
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
        {usageRows.length === 0 ? (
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
              disabled={txns.length === 0}
              onExport={handleExport}
            />
          </div>
        </div>

        {txnsLoading ? (
          <RowsSkeleton rows={5} label="Loading transactions" />
        ) : txnsError ? (
          <p className="px-5 py-10 text-center text-sm text-red-500" role="alert">{txnsError}</p>
        ) : txns.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-400">No transactions</p>
        ) : (
          <div className="overflow-x-auto">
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
                {pagedTxns.map((t) => {
                  const item = items.find((i) => i.id === t.itemId)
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
        {!txnsLoading && !txnsError && txns.length > 0 && (
          <div className="space-y-3 px-4 pb-4 pt-3">
            <p className="text-xs text-slate-500" aria-live="polite">
              Showing {logStart + 1}–{Math.min(logStart + LOG_PER_PAGE, txns.length)} of {txns.length} transactions
            </p>
            <Pagination page={currentLogPage} totalPages={logPages} onPageChange={changeLogPage} />
          </div>
        )}
      </div>
    </div>
  )
}
