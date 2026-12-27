import { keepShown, keepShownObjects, keyMap } from '../utils/tableColumns'
import { isLowStock } from '../utils/lowStock'
import { useEffect, useMemo, useState } from 'react'
import { ledgerWord } from '../utils/faultKinds'
import { useParams, Link, useNavigate } from 'react-router-dom'
import { usePermissions } from '../hooks/usePermissions'
import {
  ArrowLeft,
  Trash2,
  Pencil,
  ArrowDownToLine,
  ArrowUpFromLine,
  RotateCcw,
  Boxes,
  PackageCheck,
  Lock,
  LockOpen,
  History,
  ArrowRightLeft,
  X,
} from 'lucide-react'
import { useInventory } from '../context/InventoryContext'
import { api } from '../utils/api'
import StatusBadge from '../components/StatusBadge'
import IssueHoldBadge from '../components/IssueHoldBadge'
import IssueHoldModal from '../components/IssueHoldModal'
import EditTransactionModal from '../components/EditTransactionModal'
import ColumnPicker from '../components/ColumnPicker'
import { useColumnChoice } from '../hooks/useColumnChoice'
import MoveToPlaceModal from '../components/MoveToPlaceModal'
import { isMovable, placeOf } from '../utils/ledgerPlace'
import BackdatedBadge from '../components/BackdatedBadge'
import { formatDateTime } from '../utils/format'
import { exportRowsToXLSX, exportToPDF, filterByDateRange, tableWriters } from '../utils/export'
import { highlightsForTransactionRows } from '../utils/highlight'
import { transactionsOverview } from '../utils/exportSummary'
import ExportButton from '../components/ExportButton'
import ItemFormModal from '../components/ItemFormModal'
import { hasComponents, resolvePieceFilter, pieceFilterLabel, removedPieceLabel, PIECE_ALL, PIECE_WHOLE } from '../utils/kits'
import useKitPieceEvents from '../hooks/useKitPieceEvents'
import KitPieceEvents from '../components/KitPieceEvents'
import { useUrlParams } from '../hooks/useUrlParams'
import { unitsForItem, baseAbbr, fmtQty, stockBreakdown } from '../utils/units'
import ItemFaultsPanel from '../components/ItemFaultsPanel'
import ItemCountAdjustments from '../components/ItemCountAdjustments'
import FaultBadge from '../components/FaultBadge'
import Select from '../components/Select'
import Pagination from '../components/Pagination'
import SearchBar from '../components/SearchBar'
import { usePageTitle } from '../hooks/usePageTitle'
import { RecordNotFound } from '../components/StatusPage'
import { useConfirm } from '../components/ConfirmProvider'
import { toast } from '../utils/toast'
import { PageSkeleton, RowsSkeleton } from '../components/Skeleton'
import { makeMatcher } from '../utils/search'

// Item history columns. Date, type, quantity and (for admins) the tick box and actions always stay.
const HISTORY_COLUMNS = [
  { key: 'date', label: 'Date', locked: true },
  { key: 'type', label: 'Type', locked: true },
  { key: 'piece', label: 'Piece (kits)' },
  { key: 'qty', label: 'Qty', locked: true },
  { key: 'recipient', label: 'Recipient' },
  { key: 'dept', label: 'Department' },
  { key: 'source', label: 'Issued for / source' },
  { key: 'details', label: 'Details' },
  { key: 'by', label: 'Recorded by' },
]

// export column -> "Show columns" switch (columns without one are always exported)
const HISTORY_KEYS = keyMap({
  Date: 'date', Type: 'type', Piece: 'piece', Quantity: 'qty', Unit: 'qty', 'Base Qty': 'qty', Qty: 'qty',
  Recipient: 'recipient', Department: 'dept', Dept: 'dept', Source: 'source', Event: 'source',
  Vendor: 'details', Notes: 'details', By: 'by',
})

const URL_DEFAULTS = { piece: PIECE_ALL }
const KIT_PAGE_SIZE = 10
const HISTORY_PAGE_SIZE = 10
const PIECE_EVENTS_PAGE_SIZE = 10
const EXPORT_CHUNK = 2000

export default function ItemDetail() {
  const confirm = useConfirm()
  const hcols = useColumnChoice('item_history', HISTORY_COLUMNS)
  const { id } = useParams()
  const navigate = useNavigate()
  const { isAdmin, canManage: canManageHold, canOperateStock } = usePermissions()
  const { items, getUnit, unitFactor, events, deleteItem, deleteTransaction, units, repackKit, loading: inventoryLoading } =
    useInventory()
  // Which piece's history is shown (kits). Kept in the address bar (?piece=…) so a piece's history can be
  // bookmarked, shared and survives a refresh; resolvePieceFilter() ignores anything that is not in this kit.
  const [urlParams, setUrlParams] = useUrlParams(URL_DEFAULTS)
  const [repackError, setRepackError] = useState('')
  const [repacking, setRepacking] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [holdOpen, setHoldOpen] = useState(false)
  const [editTxn, setEditTxn] = useState(null) // ledger line open in EditTransactionModal
  const [txnActionBusy, setTxnActionBusy] = useState(null) // id currently being deleted
  const [departments, setDepartments] = useState([])
  const [moveLines, setMoveLines] = useState(null) // ledger lines open in MoveToPlaceModal
  const [selected, setSelected] = useState(() => new Set()) // admin: ticked history lines
  const [reloadTick, setReloadTick] = useState(0) // bump to re-read the visible history page

  const item = items.find((i) => i.id === id)
  usePageTitle(item?.name)
  // History is paged on the server: only the visible page (HISTORY_PAGE_SIZE rows) is ever downloaded.
  const [history, setHistory] = useState({ rows: [], total: 0 })
  const [historyPage, setHistoryPage] = useState(1)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')
  // Search within this item's history (name, department, notes…). The server does the matching, so every page is searched.
  const [historyText, setHistoryText] = useState('') // what is in the box
  const [historySearch, setHistorySearch] = useState('') // what was last asked for (follows the box after a short pause)
  useEffect(() => {
    const t = setTimeout(() => {
      setHistorySearch(historyText.trim())
      setHistoryPage(1)
    }, 300)
    return () => clearTimeout(t)
  }, [historyText])
  const [kitPage, setKitPage] = useState(1)
  const [kitSearch, setKitSearch] = useState('')
  // Anything that changes what is in store (sets, loose pieces, pieces out) must reload the history
  const stamp = `${item?.updatedAt || ''}:${item?.quantity ?? ''}:${item?.loosePieces ?? ''}:${item?.piecesOut ?? ''}`
  const isKit = hasComponents(item)
  // "Sets opened & repacked" (no ledger line, so read from its own endpoint). The same read also tells us which pieces were
  // removed from the kit but kept their history, so their history can still be picked.
  const [eventsPage, setEventsPage] = useState(1)
  const [eventsPiece, setEventsPiece] = useState('') // the piece the list below was last asked for
  const pieceEvents = useKitPieceEvents({ itemId: id, enabled: isKit, piece: eventsPiece, page: eventsPage, pageSize: PIECE_EVENTS_PAGE_SIZE, stamp })
  const removedPieces = pieceEvents.removedPieces
  const pieceFilter = isKit ? resolvePieceFilter(urlParams.piece, item.components, removedPieces) : PIECE_ALL
  const pieceFiltered = pieceFilter !== PIECE_ALL
  const filteredPiece = item?.components?.find((c) => c.id === pieceFilter) || null // set only when ONE piece is chosen
  const removedPiece = removedPieces.find((c) => c.id === pieceFilter) || null // ... or ONE piece that is no longer in the kit
  const setPieceFilter = (value, opts = { replace: true }) => setUrlParams({ piece: value }, opts)
  // "History" button on a piece row: filter to that piece and bring the history into view
  const showPieceHistory = (componentId) => {
    setPieceFilter(componentId, { replace: false })
    requestAnimationFrame(() => document.getElementById('item-history')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  // Another item or another piece filter starts again from the first page
  useEffect(() => {
    setHistoryPage(1)
    setKitPage(1)
    setKitSearch('')
    setHistoryText('')
    setHistorySearch('')
  }, [id])
  useEffect(() => setHistoryPage(1), [pieceFilter])
  // the opened / repacked list follows the chosen piece ('all' and 'whole kit' both show the kit-level lines)
  useEffect(() => {
    setEventsPiece(pieceFilter === PIECE_ALL || pieceFilter === PIECE_WHOLE ? '' : pieceFilter)
    setEventsPage(1)
  }, [pieceFilter, id])
  useEffect(() => {
    if (pieceEvents.lastPage) setEventsPage(pieceEvents.lastPage)
  }, [pieceEvents.lastPage])
  useEffect(() => setSelected(new Set()), [id, historyPage, pieceFilter, historySearch])
  useEffect(() => setKitPage(1), [kitSearch])

  // Department names for the edit-details datalist (admin only)
  useEffect(() => {
    if (!isAdmin) return undefined
    let live = true
    api
      .getDepartments()
      .then((list) => {
        if (!live) return
        const names = Array.isArray(list)
          ? list.map((d) => (typeof d === 'string' ? d : d?.name || d?.department)).filter(Boolean)
          : []
        setDepartments([...new Set(names)].sort((a, b) => a.localeCompare(b)))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [isAdmin])

  useEffect(() => {
    let live = true
    setHistoryLoading(true)
    setHistoryError('')
    api
      .getTransactions({
        itemId: id,
        withTotal: 1,
        ...(isKit && pieceFilter !== 'all' ? { piece: pieceFilter } : {}),
        ...(historySearch ? { search: historySearch } : {}),
        limit: HISTORY_PAGE_SIZE,
        offset: (historyPage - 1) * HISTORY_PAGE_SIZE,
      })
      .then((res) => {
        if (!live) return
        const total = res.total || 0
        const pages = Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE))
        if (historyPage > pages) return setHistoryPage(pages)
        setHistory({ rows: res.transactions || [], total })
      })
      .catch((e) => live && setHistoryError(e.message || 'Failed to load history'))
      .finally(() => live && setHistoryLoading(false))
    return () => {
      live = false
    }
  }, [id, stamp, historyPage, pieceFilter, historySearch, isKit, reloadTick])
  const txns = history.rows
  const movableRows = txns.filter((t) => isMovable(t))
  const selectedRows = txns.filter((t) => selected.has(t.id))
  const allTicked = movableRows.length > 0 && movableRows.every((t) => selected.has(t.id))
  const toggleRow = (tid) =>
    setSelected((s) => {
      const n = new Set(s)
      n.has(tid) ? n.delete(tid) : n.add(tid)
      return n
    })
  const historyPages = Math.max(1, Math.ceil(history.total / HISTORY_PAGE_SIZE))

  // Kit lines are paged in the browser (they all arrive with the item); a search box narrows long kits
  const kitLines = useMemo(() => {
    const all = item?.components || []
    const match = makeMatcher(kitSearch)
    return match ? all.filter((c) => match([c.name])) : all
  }, [item?.components, kitSearch])
  const kitPages = Math.max(1, Math.ceil(kitLines.length / KIT_PAGE_SIZE))
  const safeKitPage = Math.min(kitPage, kitPages)
  const kitRows = kitLines.slice((safeKitPage - 1) * KIT_PAGE_SIZE, safeKitPage * KIT_PAGE_SIZE)

  // Exports cover the whole date range, not just the visible page: fetched on demand in chunks
  const fetchAllForExport = async (from, to) => {
    const rows = []
    for (let offset = 0; ; offset += EXPORT_CHUNK) {
      const chunk = await api.getTransactions({
        itemId: id,
        ...(isKit && pieceFilter !== 'all' ? { piece: pieceFilter } : {}),
        ...(historySearch ? { search: historySearch } : {}), // a searched list exports what it lists
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(from || to ? { tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } : {}), // a day = the viewer's own day
        limit: EXPORT_CHUNK,
        offset,
      })
      rows.push(...chunk)
      if (chunk.length < EXPORT_CHUNK) return rows
    }
  }
  const pieceLabel = (t) => (t.componentName ? t.componentName : 'Whole kit')
  const qtyText = (t, unit) =>
    isKit
      ? `${t.quantity} ${t.componentId ? 'pcs' : t.quantity === 1 ? 'set' : 'sets'}`
      : `${t.unitQuantity} ${unit?.abbreviation || ''}`

  if (!item) {
    // the stock list is still downloading: do not flash "not found" for a valid link
    if (inventoryLoading) {
      return (
        <PageSkeleton variant="detail" />
      )
    }
    return <RecordNotFound what="Item" listPath="/inventory" listLabel="Back to inventory" />
  }

  // Only leave the page once the server has really deleted it (it refuses, e.g., while the item is
  // still issued out, and staff accounts cannot delete at all) and show the reason instead of failing silently.
  const handleDelete = async () => {
    const ok = await confirm({
      title: `Delete “${item.name}”?`,
      message: 'This deletes the item AND its whole stock history. It cannot be undone.',
      confirmLabel: 'Delete item',
      tone: 'danger',
    })
    if (!ok) return
    try {
      await deleteItem(item.id, { optimistic: false }) // this screen shows the item: it must not flash "not found" while waiting
      toast.success(`Deleted “${item.name}”.`)
      navigate('/inventory', { replace: true }) // replace: Back must not return to the deleted item
    } catch (err) {
      toast.error(`Could not delete “${item.name}”: ${err.message || 'the server refused it'}`)
    }
  }

  /**
   * Admin: remove a ledger line and reverse its effect on stock. A kit line is removed together with the rest of its entry
   * (the set line and its pieces); the server refuses what it cannot reverse safely and says why.
   */
  const handleDeleteTxn = async (t) => {
    const isKitLine = item.itemType === 'kit' || t.componentId || t.parentTxnId
    const unit = getUnit(t.unitId)
    const qty = isKitLine
      ? `${t.unitQuantity ?? t.quantity} ${t.componentId ? 'pcs' : Number(t.quantity) === 1 ? 'set' : 'sets'}`
      : `${t.unitQuantity} ${unit?.abbreviation || ''}`.trim()
    const ok = await confirm({
      title: `Delete this ${t.type}?`,
      message: isKitLine
        ? `This removes the ${t.type} of ${qty} from the history and puts the sets and pieces back where they were before this entry. If it was saved together with other lines (a whole kit and its pieces), those lines are removed with it, together with any “set opened / repacked” note they caused. The audit log keeps a record of the deletion. This cannot be undone from the screen – if you only need to fix a name, department or note, use Edit details instead.`
        : `This removes the ${t.type} of ${qty} from the history and puts the stock back where it was before this entry. The audit log keeps a record of the deletion. This cannot be undone from the screen – if you only need to fix a name, department or note, use Edit details instead.`,
      confirmLabel: 'Delete entry',
      tone: 'danger',
    })
    if (!ok) return
    setTxnActionBusy(t.id)
    try {
      const result = await deleteTransaction(t.id, item.id)
      const gone = new Set(result?.deletedIds?.length ? result.deletedIds : [t.id])
      // Force history reload even if stock numbers did not change (e.g. edge cases)
      setHistory((h) => {
        const rows = h.rows.filter((r) => !gone.has(r.id))
        return { ...h, rows, total: Math.max(0, h.total - (h.rows.length - rows.length)) }
      })
      toast.success(gone.size > 1 ? `Deleted the ${t.type} and its ${gone.size - 1} related line${gone.size === 2 ? '' : 's'}; stock was corrected.` : `Deleted the ${t.type}; stock was corrected.`)
    } catch (err) {
      toast.error(err.message || 'Could not delete that entry')
    } finally {
      setTxnActionBusy(null)
    }
  }

  // Excel and CSV share the same rows (as objects); `fmt` picks the writer
  const handleExportTable = async (exportFrom, exportTo, fmt = 'csv') => {
    let all
    try {
      all = await fetchAllForExport(exportFrom, exportTo)
    } catch (e) {
      return e.message || 'Could not load the history to export.'
    }
    const data = keepShownObjects(filterByDateRange(all, 'createdAt', exportFrom, exportTo).map((t) => {
      const unit = getUnit(t.unitId)
      const evt = events.find((e) => e.id === t.eventId)
      return {
        Date: formatDateTime(t.createdAt),
        Type: t.type,
        ...(isKit ? { Piece: pieceLabel(t) } : {}),
        Quantity: t.unitQuantity,
        Unit: unit?.abbreviation || '',
        'Base Qty': t.quantity,
        Source: t.source,
        Recipient: t.recipient || '',
        Department: t.department || '',
        Event: evt?.name || '',
        Vendor: t.vendor || '',
        Notes: t.notes || '',
        By: t.performedBy,
      }
    }), HISTORY_KEYS, hcols.show)
    if (data.length === 0) return 'No transactions in the selected date range.'
    return tableWriters[fmt](data, `history_${item.sku}`, {
      fromDate: exportFrom,
      toDate: exportTo,
      prefiltered: true,
      highlights: highlightsForTransactionRows(Object.keys(data[0]), data.map((r) => Object.values(r))),
      title: `History - ${item.name}${pieceFiltered ? ` - ${pieceFilterLabel(pieceFilter, item.components, removedPieces)}` : ''}`,
      summary: [
        { label: 'SKU', value: item.sku },
        { label: 'Category', value: item.category },
        ...transactionsOverview(filterByDateRange(all, 'createdAt', exportFrom, exportTo)),
      ],
      filters: [`Item: ${item.name} (${item.sku})`, ...(historySearch ? [`Search: "${historySearch}"`] : []), ...(pieceFiltered ? [`Piece: ${pieceFilterLabel(pieceFilter, item.components, removedPieces)}`] : [])],
    })
  }

  // The compact report layout, as a PDF or an Excel sheet
  const handleExportReport = async (exportFrom, exportTo, fmt = 'pdf') => {
    let all
    try {
      all = await fetchAllForExport(exportFrom, exportTo)
    } catch (e) {
      return e.message || 'Could not load the history to export.'
    }
    const list = filterByDateRange(all, 'createdAt', exportFrom, exportTo)
    if (list.length === 0) return 'No transactions in the selected date range.'
    const allHeaders = ['Date', 'Type', ...(isKit ? ['Piece'] : []), 'Qty', 'Unit', 'Recipient', 'Dept', 'Source', 'Notes', 'By']
    const allRows = list.map((t) => {
      const unit = getUnit(t.unitId)
      return [
        formatDateTime(t.createdAt),
        t.type,
        ...(isKit ? [pieceLabel(t)] : []),
        t.unitQuantity,
        unit?.abbreviation || '',
        t.recipient || '',
        t.department || '',
        t.source,
        t.notes || '',
        t.performedBy,
      ]
    })
    const { headers, rows } = keepShown(allHeaders, allRows, HISTORY_KEYS, hcols.show) // only the columns switched on
    const write = fmt === 'xlsx' ? exportRowsToXLSX : exportToPDF
    return write(`History — ${item.name}${pieceFiltered ? ` — ${pieceFilterLabel(pieceFilter, item.components, removedPieces)}` : ''}`, headers, rows, `history_${item.sku}`, {
      fromDate: exportFrom,
      toDate: exportTo,
      highlights: highlightsForTransactionRows(headers, rows),
      summary: [
        { label: 'SKU', value: item.sku },
        { label: 'Category', value: item.category },
        ...transactionsOverview(list),
      ],
      filters: [`Item: ${item.name} (${item.sku})`, ...(historySearch ? [`Search: "${historySearch}"`] : []), ...(pieceFiltered ? [`Piece: ${pieceFilterLabel(pieceFilter, item.components, removedPieces)}`] : [])],
    })
  }

  const handleExport = (fmt, from, to) =>
    fmt === 'csv' ? handleExportTable(from, to, 'csv') : handleExportReport(from, to, fmt)

  // Stock expressed in every unit that applies to this item. The item's own base unit is the
  // one the stock number is stored in (factor 1, whatever its default factor says); every other
  // unit uses the item's factor (base units per ONE of that unit): qty = stock / factor.
  const stockQty = Number(item.quantity) || 0
  const conversions = unitsForItem(item, units).map((u) => {
    const isItemBase = item.baseUnitId ? u.id === item.baseUnitId : u.isBase
    const f = isItemBase ? 1 : Number(unitFactor(u.id, item))
    const qty = Number.isFinite(f) && f > 0 ? stockQty / f : null
    return { id: u.id, name: u.name, abbr: u.abbreviation, isItemBase, qty }
  })
  const fmtConv = (n) =>
    n == null ? '—' : (Math.round(n * 100) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })
  const convLabel = (c) => {
    const exact = c.qty != null && Math.abs(c.qty - Math.round(c.qty * 100) / 100) < 1e-6
    const plural = c.qty === 1 ? c.name : c.name.endsWith('s') ? c.name : `${c.name}s`
    return `${c.isItemBase || exact ? '' : '≈ '}${fmtConv(c.qty)} ${plural}`
  }

  const typeIcon = (type) => {
    if (type === 'receive') return <ArrowDownToLine className="h-4 w-4 text-emerald-500" />
    if (type === 'return') return <RotateCcw className="h-4 w-4 text-sky-500" />
    return <ArrowUpFromLine className="h-4 w-4 text-amber-500" />
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4">
        <Link
          to="/inventory"
          className="mt-1 flex items-center gap-1 rounded-lg px-2 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700"
        >
          <ArrowLeft className="h-5 w-5" /> <span className="hidden sm:inline">Inventory</span>
        </Link>
        <div className="flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-mono text-xs text-slate-400">{item.sku}</p>
              <div className="flex items-center gap-2">
                <h1 className="page-title">{item.name}</h1>
                <StatusBadge status={item.itemType || 'consumable'}>
                  {item.itemType || 'consumable'}
                </StatusBadge>
                <FaultBadge itemId={item.id} link={false} />
                <IssueHoldBadge item={item} />
              </div>
              <p className="mt-1 text-sm text-slate-500">{item.description}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canOperateStock && (
                item.issueHeld ? (
                  <span
                    className="btn-primary pointer-events-none opacity-50"
                    aria-disabled="true"
                    title="On hold – can't be issued until a manager releases it"
                  >
                    <ArrowUpFromLine className="h-4 w-4" /> Issue
                  </span>
                ) : (
                  <Link to={`/issue?item=${item.id}`} className="btn-primary">
                    <ArrowUpFromLine className="h-4 w-4" /> Issue
                  </Link>
                )
              )}
              {canManageHold && (
                <button onClick={() => setHoldOpen(true)} className="btn-secondary">
                  {item.issueHeld ? <LockOpen className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
                  {item.issueHeld ? 'Release hold' : 'Hold issuing'}
                </button>
              )}
              {isAdmin && (
                <>
                  <Link to={`/audit-log?entityType=item&entityId=${item.id}`} className="btn-secondary">
                    <History className="h-4 w-4" /> Change history
                  </Link>
                  <button onClick={() => setEditOpen(true)} className="btn-secondary">
                    <Pencil className="h-4 w-4" /> Edit
                  </button>
                  <button onClick={handleDelete} className="btn-danger">
                    <Trash2 className="h-4 w-4" /> Delete
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {item.issueHeld && (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <p className="font-medium">
              On hold – this item can’t be issued{item.issueHold?.source === 'category' ? ` (its category “${item.category}” is on hold)` : ''}.
            </p>
            <p className="text-amber-800">
              {item.issueHold?.reason ? `${item.issueHold.reason}. ` : ''}
              {canManageHold
                ? 'Use “Release hold” once the reason no longer applies (for example, the repair is done or disposal has been requested).'
                : 'A manager can release it once the reason no longer applies (for example, the repair is done or disposal has been requested).'}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <div className="card col-span-2 p-4 sm:col-span-1">
          <p className="text-xs font-medium uppercase text-slate-400">
            {item.itemType === 'kit' ? 'Complete sets in store' : 'Available in store'}
          </p>
          <p className="mt-1 text-2xl font-bold">
            {fmtQty(item.quantity)}{' '}
            <span className="text-sm font-normal text-slate-400">
              {item.itemType === 'kit' ? 'sets' : baseAbbr(item, units)}
            </span>
          </p>
          {!isKit && stockBreakdown(item, units) && (
            <p className="mt-0.5 text-xs font-medium text-slate-600">= {stockBreakdown(item, units)}</p>
          )}
          {isKit && (
            <p className="mt-0.5 text-xs text-slate-500">
              {item.totalSets != null ? `${item.totalSets} owned in total · ` : ''}{item.outstanding} {item.outstanding === 1 ? 'set' : 'sets'} out
              {item.piecesOut > 0 ? ` · ${item.piecesOut} ${item.piecesOut === 1 ? 'piece' : 'pieces'} out` : ''}
              {item.loosePieces > 0 ? ` · ${item.loosePieces} loose ${item.loosePieces === 1 ? 'piece' : 'pieces'} in store` : ''}
            </p>
          )}
          {!isKit && (
            <p className="mt-0.5 text-xs text-slate-500">
              {fmtQty(item.totalQuantity ?? item.quantity)} {baseAbbr(item, units)} owned in total
              {item.outstanding > 0 ? ` · ${fmtQty(item.outstanding)} ${baseAbbr(item, units)} out with people` : ''}
            </p>
          )}
          {isLowStock(item) && (
            <StatusBadge status="low">Below reorder level</StatusBadge>
          )}
        </div>
        <div className="card min-w-0 p-3 sm:p-4">
          <p className="text-xs font-medium uppercase text-slate-400">Category</p>
          <p className="mt-1 text-base font-semibold sm:text-lg">{item.category}</p>
        </div>
        <div className="card min-w-0 p-3 sm:p-4">
          <p className="text-xs font-medium uppercase text-slate-400">Location</p>
          <p className="mt-1 text-base font-semibold sm:text-lg">{item.location || '—'}</p>
        </div>
        <div className="card col-span-2 p-3 sm:col-span-1 sm:p-4">
          <p className="text-xs font-medium uppercase text-slate-400">Reorder Level</p>
          <p className="mt-1 text-base font-semibold sm:text-lg">
            {fmtQty(item.reorderLevel)} {item.itemType === 'kit' ? 'sets' : baseAbbr(item, units)}
          </p>
        </div>
      </div>

      {isKit && (
        <div className="card">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-2">
              <Boxes className="h-5 w-5 text-indigo-500" />
              <h2 className="font-semibold">What is in the kit</h2>
              <span className="text-xs text-slate-400">
                {item.components.length} lines · {item.componentPieces} pieces per set
                {item.piecesPerSet && item.piecesPerSet !== item.componentPieces
                  ? ` (kit says ${item.piecesPerSet})`
                  : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {/* always there (it used to appear only for kits of more than 10 lines) */}
              <div className="w-full sm:w-60">
                <SearchBar
                  value={kitSearch}
                  onChange={setKitSearch}
                  placeholder="Search pieces in this kit…"
                  ariaLabel="Search pieces in this kit"
                />
              </div>
              {!canOperateStock ? null : item.issueHeld ? (
                <span className="btn-secondary pointer-events-none text-xs opacity-50" aria-disabled="true">
                  <ArrowUpFromLine className="h-3.5 w-3.5" /> Issue
                </span>
              ) : (
                <Link to={`/issue?item=${item.id}`} className="btn-secondary text-xs">
                  <ArrowUpFromLine className="h-3.5 w-3.5" /> Issue
                </Link>
              )}
            </div>
          </div>

          {kitSearch.trim() && (
            <p className="border-b border-slate-100 px-5 py-2 text-xs text-slate-500" role="status">
              {kitLines.length} of {item.components.length} {item.components.length === 1 ? 'piece' : 'pieces'} match
              “{kitSearch.trim()}”
            </p>
          )}

          {canOperateStock && item.repackableSets > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-100 bg-amber-50 px-5 py-3 text-sm text-amber-900">
              <p>
                Loose pieces in store are enough to make{' '}
                <strong>{item.repackableSets} complete {item.repackableSets === 1 ? 'set' : 'sets'}</strong>.
              </p>
              <button
                className="btn-secondary text-xs"
                disabled={repacking}
                onClick={async () => {
                  setRepackError('')
                  setRepacking(true)
                  try {
                    await repackKit(item.id, item.repackableSets)
                  } catch (e) {
                    setRepackError(e.message)
                  } finally {
                    setRepacking(false)
                  }
                }}
              >
                <PackageCheck className="h-3.5 w-3.5" />
                {repacking ? 'Repacking…' : 'Repack into sets'}
              </button>
            </div>
          )}
          {repackError && <p className="px-5 py-2 text-sm text-red-600">{repackError}</p>}
          {item.loosePieces > 0 && (
            <p className="border-b border-slate-100 px-5 py-2 text-xs text-slate-500">
              <strong>In store</strong> = pieces inside the {fmtQty(item.quantity)} complete {item.quantity === 1 ? 'set' : 'sets'} + loose pieces
              left over from a set that was opened. Loose pieces join back into complete sets automatically
              once a full set's worth is back in store.
            </p>
          )}

          <div className="overflow-x-auto">
            <table className="table-stack w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-medium">Piece</th>
                  <th className="px-4 py-3 text-right font-medium">Per set</th>
                  <th className="px-4 py-3 text-right font-medium">In store</th>
                  <th className="px-4 py-3 text-right font-medium">Loose</th>
                  <th className="px-4 py-3 text-right font-medium">Issued out</th>
                  <th className="px-4 py-3 font-medium">Notes</th>
                  <th className="px-4 py-3 text-right font-medium" aria-label="History"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {kitRows.map((c) => (
                  <tr key={c.id} className={c.id === pieceFilter ? 'bg-primary-50/60' : 'hover:bg-slate-50'}>
                    <td className="px-4 py-2.5">
                      {!canOperateStock || item.issueHeld ? (
                        <span className="font-medium text-slate-700" title={item.issueHeld ? "On hold – can't be issued" : undefined}>{c.name}</span>
                      ) : (
                        <Link
                          to={`/issue?item=${item.id}&component=${c.id}`}
                          className="font-medium text-primary-600 hover:underline"
                          title="Issue this piece"
                        >
                          {c.name}
                        </Link>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">{c.quantityPerKit}</td>
                    <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                      {c.available}
                      {c.loose > 0 && (
                        <span className="block text-xs font-normal text-slate-400">
                          {c.available - c.loose} in sets + {c.loose} loose
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">{c.loose}</td>
                    <td className={`px-4 py-2.5 text-right tabular-nums ${c.outstanding ? 'font-medium text-amber-700' : 'text-slate-400'}`}>
                      {c.outstanding}
                    </td>
                    <td className="px-4 py-2.5 text-slate-500">{c.notes || ''}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary-700 hover:bg-primary-50"
                        title={`See every issue, return and receipt of ${c.name}`}
                        aria-label={`History of ${c.name}`}
                        aria-pressed={c.id === pieceFilter}
                        onClick={() => showPieceHistory(c.id)}
                      >
                        <History className="h-3.5 w-3.5" /> History
                      </button>
                    </td>
                  </tr>
                ))}
                {kitRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-400">
                      No pieces match “{kitSearch}”
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="px-5 pb-4">
            <Pagination page={safeKitPage} totalPages={kitPages} onPageChange={setKitPage} />
          </div>
        </div>
      )}

      <ItemFaultsPanel key={`faults-${item.baseUnitId}`} item={item} pieceFilter={pieceFilter} removedPieces={removedPieces} />
      <ItemCountAdjustments key={`adjustments-${item.baseUnitId}`} itemId={item.id} />

      <div className={`card p-5 ${item.itemType === 'kit' ? 'hidden' : ''}`}>
        <h2 className="mb-3 font-semibold">Unit Conversions</h2>
        <div className="flex flex-wrap gap-3">
          {conversions.map((c) => (
            <div
              key={c.id}
              className={`rounded-lg px-4 py-2 ${c.isItemBase ? 'bg-primary-50' : 'bg-slate-100'}`}
              title={c.isItemBase ? 'Unit this item is counted in' : undefined}
            >
              <span className={`text-sm font-medium ${c.isItemBase ? 'text-primary-700' : 'text-slate-700'}`}>
                {convLabel(c)}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div id="item-history" className="card scroll-mt-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="font-semibold">Issuance, Receiving & Returns History</h2>
          <div className="flex flex-wrap items-center gap-2">
            {isKit && (
              <Select
                className="input w-auto py-1 text-xs"
                value={pieceFilter}
                onChange={(e) => setPieceFilter(e.target.value)}
                title="Show history for"
              >
                <option value="all">All pieces</option>
                <option value="whole">Whole kit only</option>
                {item.components.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
                {removedPieces.map((c) => (
                  <option key={c.id} value={c.id}>{removedPieceLabel(c)}</option>
                ))}
              </Select>
            )}
            <ColumnPicker small note="Exports (CSV, Excel, PDF) use the columns ticked here." columns={HISTORY_COLUMNS.filter((c) => c.key !== 'piece' || isKit)} visible={hcols.visible} onChange={hcols.setVisible} onReset={hcols.reset} onSelectAll={hcols.selectAll} />
            <ExportButton small title="Export history" scope={historySearch ? [`Only entries matching "${historySearch}"`] : undefined} withRange rangeLabel="Transaction date" onExport={handleExport} />
          </div>
        </div>

        {isKit && pieceFiltered && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-primary-100 bg-primary-50 px-5 py-3 text-sm" role="status">
            <div className="min-w-0">
              <p className="text-primary-900">
                Showing history for <strong>{pieceFilterLabel(pieceFilter, item.components, removedPieces)}</strong>
                {!historyLoading && !historyError && (
                  <span className="text-primary-700"> · {history.total} {history.total === 1 ? 'entry' : 'entries'}</span>
                )}
              </p>
              {filteredPiece ? (
                <p className="mt-0.5 text-xs text-primary-800/80">
                  {filteredPiece.quantityPerKit} per set · {filteredPiece.available} in store
                  {filteredPiece.loose > 0 ? ` (${filteredPiece.loose} loose)` : ''} · {filteredPiece.outstanding} issued out
                </p>
              ) : removedPiece ? (
                <p className="mt-0.5 text-xs text-primary-800/80">This piece was removed from the kit. Its history is kept.</p>
              ) : (
                <p className="mt-0.5 text-xs text-primary-800/80">Complete-set movements only; single pieces are left out.</p>
              )}
            </div>
            <button type="button" className="btn-secondary text-xs" onClick={() => setPieceFilter(PIECE_ALL)}>
              <X className="h-3.5 w-3.5" /> Show all pieces
            </button>
          </div>
        )}

        <div className="border-b border-slate-100 px-5 py-3">
          <SearchBar value={historyText} onChange={setHistoryText} placeholder="Search name, department, notes…" ariaLabel="Search this item's history" />
          {historySearch && !historyLoading && !historyError && (
            <p className="mt-1.5 text-xs text-slate-500" role="status">{history.total} matching {history.total === 1 ? 'entry' : 'entries'}</p>
          )}
        </div>

        {historyError ? (
          <p className="px-5 py-10 text-center text-sm text-red-600">{historyError}</p>
        ) : txns.length === 0 && historyLoading ? (
          <RowsSkeleton rows={5} label="Loading history" />
        ) : txns.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-400">
            {historySearch ? `Nothing in this history matches "${historySearch}"` : pieceFiltered ? 'Nothing has been issued, returned or received for this selection yet' : 'No transactions yet'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            {isAdmin && selectedRows.length > 0 && (
              <div className="sticky left-0 flex flex-wrap items-center gap-3 border-b border-primary-100 bg-primary-50 px-5 py-2.5 text-sm">
                <span className="font-medium text-primary-900">{selectedRows.length} selected</span>
                <button type="button" className="btn-primary inline-flex items-center gap-1.5 py-1 text-xs" onClick={() => setMoveLines(selectedRows)}>
                  <ArrowRightLeft className="h-3.5 w-3.5" /> Move to event / site
                </button>
                <button type="button" className="inline-flex items-center gap-1 text-xs text-slate-600 hover:underline" onClick={() => setSelected(new Set())}>
                  <X className="h-3.5 w-3.5" /> Clear
                </button>
              </div>
            )}
            {isAdmin && selectedRows.length === 0 && movableRows.some((t) => !t.eventId && t.type === 'issue') && (
              <p className="border-b border-slate-100 bg-slate-50 px-5 py-2 text-xs text-slate-500">
                Issued to the wrong place? Tick the entries (or press <strong>Move</strong> on one) to change it to an event or the site. Nothing is deleted and stock stays the same.
              </p>
            )}
            <table className="table-stack w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {isAdmin && (
                    <th className="w-8 px-3 py-3">
                      <input
                        type="checkbox"
                        aria-label="Select all entries on this page that can be moved"
                        title="Select all that can be moved"
                        disabled={movableRows.length === 0}
                        checked={allTicked}
                        onChange={() => setSelected(allTicked ? new Set() : new Set(movableRows.map((t) => t.id)))}
                      />
                    </th>
                  )}
                  <th className="px-4 py-3 font-medium">Date</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  {isKit && hcols.show('piece') && <th className="px-4 py-3 font-medium">Piece</th>}
                  <th className="px-4 py-3 font-medium text-right">Qty</th>
                  {hcols.show('recipient') && (
                    <th className="px-4 py-3 font-medium">Recipient</th>
                  )}
                  {hcols.show('dept') && (
                    <th className="px-4 py-3 font-medium">Dept</th>
                  )}
                  {hcols.show('source') && (
                    <th className="px-4 py-3 font-medium">{isAdmin ? 'Issued for / source' : 'Source'}</th>
                  )}
                  {hcols.show('details') && (
                    <th className="px-4 py-3 font-medium">Details</th>
                  )}
                  {hcols.show('by') && (
                    <th className="px-4 py-3 font-medium">By</th>
                  )}
                  {isAdmin && <th className="px-4 py-3 font-medium text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {txns.map((t) => {
                  const unit = getUnit(t.unitId)
                  const evt = events.find((e) => e.id === t.eventId)
                  const isKitLine = isKit || t.componentId || t.parentTxnId
                  const busy = txnActionBusy === t.id
                  return (
                    <tr key={t.id} className={selected.has(t.id) ? 'bg-primary-50/60' : 'hover:bg-slate-50'}>
                      {isAdmin && (
                        <td className="w-8 px-3 py-3">
                          {isMovable(t) && (
                            <input
                              type="checkbox"
                              aria-label="Select this entry"
                              checked={selected.has(t.id)}
                              onChange={() => toggleRow(t.id)}
                            />
                          )}
                        </td>
                      )}
                      <td className="whitespace-nowrap px-4 py-3 text-slate-500">
                        {formatDateTime(t.createdAt)}
                        <BackdatedBadge txn={t} />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          {typeIcon(t.type)}
                          <StatusBadge status={t.type}>{ledgerWord(t)}</StatusBadge>
                        </div>
                      </td>
                      {isKit && hcols.show('piece') && (
                        <td className={`px-4 py-3 ${t.componentId ? 'text-slate-600' : 'font-medium'}`}>
                          {t.componentId && t.parentTxnId && <span className="mr-1 text-slate-300">↳</span>}
                          {t.componentId && pieceFilter !== t.componentId ? (
                            <button
                              type="button"
                              className="text-left hover:text-primary-700 hover:underline"
                              title="Show only this piece's history"
                              onClick={() => setPieceFilter(t.componentId)}
                            >
                              {pieceLabel(t)}
                            </button>
                          ) : (
                            pieceLabel(t)
                          )}
                        </td>
                      )}
                      <td className="px-4 py-3 text-right font-medium tabular-nums">
                        {isKit ? (
                          qtyText(t, unit)
                        ) : (
                          <>
                            {t.unitQuantity} {unit?.abbreviation}
                            <span className="ml-1 text-xs text-slate-400">({fmtQty(t.quantity)} {baseAbbr(item, units)})</span>
                          </>
                        )}
                      </td>
                      {hcols.show('recipient') && (
                        <td className="px-4 py-3 text-slate-600">{t.recipient || '—'}</td>
                      )}
                      {hcols.show('dept') && (
                        <td className="px-4 py-3 text-slate-600">{t.department || '—'}</td>
                      )}
                      {hcols.show('source') && (
                        <td className="px-4 py-3">
                          {isMovable(t) ? (
                            (() => {
                              const pl = placeOf(t, events)
                              return (
                                <span
                                  className={`inline-flex max-w-[14rem] items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
                                    pl.kind === 'event' ? 'bg-violet-100 text-violet-800' : 'bg-slate-100 text-slate-700'
                                  }`}
                                >
                                  <span className="truncate">{pl.kind === 'event' ? pl.label : 'Site'}</span>
                                  {pl.period && <span className="shrink-0 opacity-70">· {pl.period}</span>}
                                </span>
                              )
                            })()
                          ) : (
                            <span className="capitalize">{t.source?.replace('_', ' ')}</span>
                          )}
                        </td>
                      )}
                      {hcols.show('details') && (
                        <td className="px-4 py-3 text-slate-500">
                          {t.vendor && <span>Vendor: {t.vendor}</span>}
                          {evt && <span>Event: {evt.name}</span>}
                          {t.notes && (
                            <span className={t.vendor || evt ? 'block text-xs' : ''}>{t.notes}</span>
                          )}
                        </td>
                      )}
                      {hcols.show('by') && (
                        <td className="px-4 py-3 text-slate-500">{t.performedBy}</td>
                      )}
                      {isAdmin && (
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            {isMovable(t) && (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary-700 hover:bg-primary-50"
                                title="Change whether this was for the site or an event"
                                disabled={busy}
                                onClick={() => setMoveLines([t])}
                              >
                                <ArrowRightLeft className="h-3.5 w-3.5" /> Move
                              </button>
                            )}
                            <button
                              type="button"
                              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                              title="Edit details"
                              aria-label="Edit details"
                              disabled={busy}
                              onClick={() => setEditTxn(t)}
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              className="rounded-md p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700"
                              title={isKitLine ? 'Delete entry (sets and pieces put back)' : 'Delete entry (stock corrected)'}
                              aria-label="Delete entry"
                              disabled={busy}
                              onClick={() => handleDeleteTxn(t)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {history.total > HISTORY_PAGE_SIZE && (
          <div className="px-5 pb-4">
            <Pagination page={historyPage} totalPages={historyPages} onPageChange={setHistoryPage} />
          </div>
        )}
      </div>
      {isKit && (
        <KitPieceEvents
          data={pieceEvents}
          pieceLabel={pieceFiltered && pieceFilter !== PIECE_WHOLE ? pieceFilterLabel(pieceFilter, item.components, removedPieces) : ''}
          page={eventsPage}
          pageSize={PIECE_EVENTS_PAGE_SIZE}
          onPageChange={setEventsPage}
        />
      )}
      <IssueHoldModal open={canManageHold && holdOpen} onClose={() => setHoldOpen(false)} item={item} />
      <ItemFormModal open={isAdmin && editOpen} onClose={() => setEditOpen(false)} item={item} />
      {isAdmin && moveLines && (
        <MoveToPlaceModal
          lines={moveLines}
          events={events}
          onClose={() => setMoveLines(null)}
          onMoved={() => {
            setSelected(new Set())
            setReloadTick((n) => n + 1)
          }}
        />
      )}
      {isAdmin && editTxn && (
        <EditTransactionModal
          txn={editTxn}
          item={item}
          events={events}
          departments={departments}
          onMove={(t) => { setEditTxn(null); setMoveLines([t]) }}
          onClose={() => setEditTxn(null)}
          onSaved={() => {
            setReloadTick((n) => n + 1) // re-read the visible history page so edits show at once
            toast.success('Details updated.')
          }}
        />
      )}
    </div>
  )
}
