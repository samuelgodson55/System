import { useState, useMemo, useEffect, useDeferredValue, Fragment } from 'react'
import { Link } from 'react-router-dom'
import { useUrlParams, toPage, oneOf } from '../hooks/useUrlParams'
import {
  Plus, Package, Pencil, Trash2, ChevronRight, ChevronDown,
  ArrowUpFromLine, ChevronsUpDown, Tags, AlertTriangle, Lock, LockOpen, Upload,
} from 'lucide-react'
import { usePermissions } from '../hooks/usePermissions'
import { useInventory } from '../context/InventoryContext'
import SearchBar from '../components/SearchBar'
import Pagination from '../components/Pagination'
import ItemFormModal from '../components/ItemFormModal'
import ImportStockModal from '../components/ImportStockModal'
import CategoryManagerModal from '../components/CategoryManagerModal'
import ColumnPicker from '../components/ColumnPicker'
import StatusBadge from '../components/StatusBadge'
import FaultBadge from '../components/FaultBadge'
import IssueHoldBadge from '../components/IssueHoldBadge'
import IssueHoldModal from '../components/IssueHoldModal'
import EmptyState from '../components/EmptyState'
import { exportRowsToXLSX, exportToPDF, filterByDateRange, tableWriters } from '../utils/export'
import ExportButton from '../components/ExportButton'
import { inventoryOverview, inventoryFilters } from '../utils/exportSummary'
import { highlightsForInventory } from '../utils/highlight'
import { formatDate } from '../utils/format'
import { componentLabel, hasComponents } from '../utils/kits'
import { baseAbbr, usesSystemBase, fmtQty } from '../utils/units'
import Select from '../components/Select'
import { useConfirm } from '../components/ConfirmProvider'
import { toast } from '../utils/toast'
import { SkeletonTable } from '../components/Skeleton'
import { isLowStock } from '../utils/lowStock'
import { tokenize } from '../utils/search'
import { buildKitIndex, matchItems } from '../utils/kitSearch'

const PAGE_SIZE = 8
const NO_PIECES = []
const URL_DEFAULTS = { q: '', piece: '', page: '1', category: '', type: '', lowStock: '' }

const COLUMNS_STORAGE_KEY = 'inventory_visible_columns'

const qtyCell = (item, value, units = []) => (
  <>
    {fmtQty(value)}
    {item.itemType === 'kit' ? (
      <span className="ml-1 text-xs font-normal text-slate-400">sets</span>
    ) : !usesSystemBase(item, units) ? (
      // items counted in litres, kg ... show it; items counted in pieces look exactly as before
      <span className="ml-1 text-xs font-normal text-slate-400">{baseAbbr(item, units)}</span>
    ) : null}
  </>
)

// Pieces of a kit that are in store but not inside a complete set
const looseNote = (i) =>
  i.itemType === 'kit' && i.loosePieces > 0 ? (
    <span className="block text-xs font-normal text-slate-400">+ {i.loosePieces} loose pcs</span>
  ) : null

// Every column the inventory table can show. `text` is the plain value used for Excel/CSV/PDF export.
const COLUMNS = [
  { key: 'sku', label: 'SKU', text: (i) => i.sku,
    td: 'whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-500', render: (i) => i.sku },
  { key: 'name', label: 'Name', locked: true, text: (i) => i.name, td: 'px-4 py-3',
    render: (i, ctx) => (
      <div className="flex items-center gap-1.5">
        {hasComponents(i) ? (
          <button
            type="button"
            onClick={() => ctx.toggle(i.id)}
            className="-ml-1 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-expanded={ctx.isOpen(i)}
            title={ctx.isOpen(i) ? 'Hide contents' : 'Show contents'}
          >
            {ctx.isOpen(i) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        ) : null}
        <Link to={`/inventory/${i.id}`} className="font-medium text-primary-600 hover:underline">
          {i.name}
        </Link>
        <FaultBadge itemId={i.id} />
        <IssueHoldBadge item={i} />
        {hasComponents(i) && (
          <span className="text-xs text-slate-400">{i.components.length} pieces listed</span>
        )}
      </div>
    ) },
  { key: 'category', label: 'Category', text: (i) => i.category,
    td: 'px-4 py-3 text-slate-600', render: (i) => i.category },
  { key: 'type', label: 'Type', text: (i) => i.itemType || 'consumable', td: 'px-4 py-3',
    render: (i) => (
      <StatusBadge status={i.itemType || 'consumable'}>{i.itemType || 'consumable'}</StatusBadge>
    ) },
  { key: 'available', label: 'Available Qty', right: true, text: (i) => i.quantity,
    td: 'px-4 py-3 text-right font-medium tabular-nums',
    render: (i, ctx) => (<>{qtyCell(i, i.quantity, ctx.units)}{looseNote(i)}</>) },
  { key: 'outstanding', label: 'Issued Out', right: true, text: (i) => i.outstanding ?? 0,
    td: 'px-4 py-3 text-right tabular-nums text-slate-600',
    render: (i, ctx) => (
      <>
        {qtyCell(i, i.outstanding ?? 0, ctx.units)}
        {i.itemType === 'kit' && i.piecesOut > 0 ? (
          <span className="block text-xs font-normal text-slate-400">{i.piecesOut} pcs out</span>
        ) : null}
      </>
    ) },
  { key: 'total', label: 'Total Qty', right: true, text: (i) => i.totalQuantity ?? i.quantity,
    td: 'px-4 py-3 text-right font-medium tabular-nums', render: (i, ctx) => qtyCell(i, i.totalQuantity ?? i.quantity, ctx.units) },
  { key: 'status', label: 'Status', text: (i) => (isLowStock(i) ? 'Low' : 'OK'),
    td: 'px-4 py-3',
    render: (i) =>
      isLowStock(i) ? (
        <StatusBadge status="low">Low</StatusBadge>
      ) : (
        <StatusBadge status="ok">OK</StatusBadge>
      ) },
  { key: 'hold', label: 'Issue Hold', text: (i) => (i.issueHeld ? 'On hold' : ''),
    td: 'px-4 py-3 text-slate-500', render: (i) => (i.issueHeld ? 'On hold' : '') },
  { key: 'reorderLevel', label: 'Reorder Level', right: true, text: (i) => i.reorderLevel,
    td: 'px-4 py-3 text-right tabular-nums text-slate-600', render: (i) => i.reorderLevel },
  { key: 'location', label: 'Location', text: (i) => i.location,
    td: 'px-4 py-3 text-slate-500', render: (i) => i.location },
  { key: 'updated', label: 'Last Updated', text: (i) => formatDate(i.updatedAt),
    td: 'px-4 py-3 text-slate-500', render: (i) => formatDate(i.updatedAt) },
]

// phone layout (see .table-stack in index.css): the name is the card's title, the SKU needs no caption
const cellAttrs = (c) => (c.key === 'name' ? { 'data-primary': true } : c.key === 'sku' ? {} : { 'data-label': c.label })

const DEFAULT_COLUMNS = ['sku', 'name', 'category', 'type', 'available', 'status', 'location']

// How each column is filled for a kit's component row (one piece of a kit).
// Pieces are counted in pieces, not sets; they inherit category and location from the kit.
const COMPONENT_CELLS = {
  sku: () => '',
  name: (c, kit) => componentLabel(c, kit),
  category: (_c, kit) => kit.category,
  type: () => 'component',
  available: (c) => c.available,
  outstanding: (c) => c.outstanding,
  total: (c) => c.available + c.outstanding,
  status: () => '',
  reorderLevel: () => '',
  location: (_c, kit) => kit.location,
  updated: () => '',
}

const componentText = (key, c, kit) => COMPONENT_CELLS[key]?.(c, kit) ?? ''

function renderComponentCell(col, c, kit) {
  const v = componentText(col.key, c, kit)
  if (col.key === 'type') return <StatusBadge status="component">piece</StatusBadge>
  if (col.key === 'name') {
    return (
      <span className="pl-6 text-slate-700">
        <span className="mr-1 text-slate-300">↳</span>
        {v}
        {c.quantityPerKit > 1 && (
          <span className="ml-1.5 text-xs text-slate-400">{c.quantityPerKit} per set</span>
        )}
      </span>
    )
  }
  if (col.key === 'available' || col.key === 'outstanding' || col.key === 'total') {
    return (
      <>
        {v}
        <span className="ml-1 text-xs font-normal text-slate-400">pcs</span>
        {col.key === 'available' && c.loose > 0 && (
          // what is left in store, and how much of it is outside a complete set
          <span className="block text-xs font-normal text-slate-400">
            {c.available - c.loose} in sets + {c.loose} loose
          </span>
        )}
      </>
    )
  }
  return v
}

function loadVisibleColumns() {
  try {
    const saved = JSON.parse(localStorage.getItem(COLUMNS_STORAGE_KEY))
    if (Array.isArray(saved)) {
      const valid = saved.filter((k) => COLUMNS.some((c) => c.key === k))
      if (valid.length) return valid
    }
  } catch {
    /* ignore corrupt or unavailable storage */
  }
  return DEFAULT_COLUMNS
}

export default function InventoryList() {
  const confirm = useConfirm()
  const { items, units, categories, deleteItem, loading: inventoryLoading } = useInventory()
  const { isAdmin, canManage, canOperateStock } = usePermissions()
  // search, filters and page live in the address bar: shareable, bookmarkable, Back-button friendly
  const [urlState, setUrl] = useUrlParams(URL_DEFAULTS)
  const search = urlState.q
  const pieceSearch = urlState.piece
  const page = toPage(urlState.page)
  const categoryFilter = urlState.category
  const typeFilter = oneOf(urlState.type, ['consumable', 'reusable', 'kit'], '')
  const lowOnly = ['1', 'true'].includes(urlState.lowStock)
  const setSearch = (v) => setUrl({ q: v, page: 1 }, { replace: true })
  const setPieceSearch = (v) => setUrl({ piece: v, page: 1 }, { replace: true })
  const setPage = (n) => setUrl({ page: n })
  const setCategoryFilter = (v) => setUrl({ category: typeof v === 'function' ? v(categoryFilter) : v, page: 1 }, { replace: true })
  const setTypeFilter = (v) => setUrl({ type: v, page: 1 }, { replace: true })
  const setLowOnly = (on) => setUrl({ lowStock: on, page: 1 }, { replace: true })
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [holdItem, setHoldItem] = useState(null) // item whose issue hold is being changed (admin)
  const [importing, setImporting] = useState(false) // the bulk stock import dialog
  const [managingCategories, setManagingCategories] = useState(false)

  // a category filter that was renamed / merged away would otherwise show an empty list
  useEffect(() => {
    if (!inventoryLoading && categories.length > 0 && categoryFilter && !categories.some((c) => c.toLowerCase() === categoryFilter.toLowerCase())) {
      setCategoryFilter('')
    }
  }, [categories, categoryFilter, inventoryLoading])
  const [visibleCols, setVisibleCols] = useState(loadVisibleColumns)
  const [openKits, setOpenKits] = useState(() => new Set())

  useEffect(() => {
    try {
      localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(visibleCols))
    } catch {
      /* storage unavailable — choice just won't persist */
    }
  }, [visibleCols])

  // Name is always shown; keep table order stable regardless of tick order
  const shownColumns = COLUMNS.filter((c) => c.locked || visibleCols.includes(c.key))

  // typing stays instant; the (large) list re-filters at low priority
  const deferredSearch = useDeferredValue(search)
  const deferredPieceSearch = useDeferredValue(pieceSearch)
  // Every word typed must match, in any order (so "screwdriver precision 80" finds
  // "Precision Screwdriver Set (80-in-1)"); capitals and accents are ignored
  const tokens = useMemo(() => tokenize(deferredSearch), [deferredSearch])
  const pieceTokens = useMemo(() => tokenize(deferredPieceSearch), [deferredPieceSearch])
  // text is lower-cased / de-accented once per item list, not on every keystroke and every row
  const searchIndex = useMemo(() => buildKitIndex(items), [items])
  // item id -> { own, pieces, pieceHits } for every item that passes the two search boxes (see utils/kitSearch.js).
  // A kit that matched on its own is never expanded by the search; a kit listed *because of* a piece is
  // opened and shows only that piece(s); the kit-piece box always shows the pieces it found.
  const matches = useMemo(() => matchItems(searchIndex, tokens, pieceTokens), [searchIndex, tokens, pieceTokens])
  const searching = tokens.length > 0 || pieceTokens.length > 0
  const hasKits = useMemo(() => items.some(hasComponents), [items])

  const filtered = useMemo(() => {
    let list = items
    if (searching) {
      list = list.filter((i) => matches.has(i.id))
      // items that match directly come before kits listed only because of a piece inside
      if (tokens.length && !pieceTokens.length) {
        list = [...list].sort((a, b) => Number(matches.get(b.id).own) - Number(matches.get(a.id).own))
      }
    }
    if (categoryFilter) {
      const cf = categoryFilter.toLowerCase()
      list = list.filter((i) => (i.category || '').trim().toLowerCase() === cf)
    }
    if (typeFilter) list = list.filter((i) => (i.itemType || 'consumable') === typeFilter)
    // same rule the server uses for the dashboard's low-stock list
    if (lowOnly) list = list.filter(isLowStock)
    return list
  }, [items, matches, searching, tokens, pieceTokens, categoryFilter, typeFilter, lowOnly])

  // ids of those pieces, for highlighting their rows
  const foundIds = useMemo(
    () => new Map([...matches].filter(([, m]) => m.pieces.length).map(([id, m]) => [id, new Set(m.pieces.map((c) => c.id))])),
    [matches]
  )
  // pieces the search found inside a kit (empty when the kit is not listed because of a piece)
  const foundPieces = (item) => matches.get(item.id)?.pieces ?? NO_PIECES
  // what a kit shows when expanded: everything if opened by hand, else just what the search found
  const visiblePieces = (item) => (openKits.has(item.id) ? item.components : foundPieces(item))
  // what an export lists under a kit: only the pieces found when the kit-piece box is used
  const exportPieces = (item) => (pieceTokens.length ? foundPieces(item) : item.components)
  // number of pieces found by the kit-piece box, across the listed kits
  const piecesFound = useMemo(
    () => (pieceTokens.length ? filtered.reduce((n, i) => n + (matches.get(i.id)?.pieceHits || 0), 0) : 0),
    [filtered, matches, pieceTokens]
  )

  const kitsWithParts = filtered.filter(hasComponents)
  const allOpen = kitsWithParts.length > 0 && kitsWithParts.every((k) => openKits.has(k.id))
  const toggleKit = (id) =>
    setOpenKits((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  const toggleAll = () => setOpenKits(allOpen ? new Set() : new Set(kitsWithParts.map((k) => k.id)))
  // A kit is open when expanded by hand, or when the search matched one of its pieces
  const isOpen = (item) => openKits.has(item.id) || foundPieces(item).length > 0
  const rowCtx = { toggle: toggleKit, isOpen, units }

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE)
  // keep the page valid when deleting/filtering leaves fewer pages
  useEffect(() => {
    if (!inventoryLoading && page > 1 && page > totalPages) setUrl({ page: Math.max(1, totalPages) }, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, totalPages, inventoryLoading])
  const paged = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  const openCreate = () => {
    setEditing(null)
    setModalOpen(true)
  }

  const openEdit = (item) => {
    if (!isAdmin) return // editing is admin-only (the server enforces this too)
    setEditing(item)
    setModalOpen(true)
  }

  const handleDelete = async (id) => {
    if (!isAdmin) return
    const target = items.find((i) => i.id === id)
    const ok = await confirm({
      title: target ? `Delete “${target.name}”?` : 'Delete this item?',
      message: 'This deletes the item AND its whole stock history. It cannot be undone.',
      confirmLabel: 'Delete item',
      tone: 'danger',
    })
    if (!ok) return
    try {
      await deleteItem(id)
      toast.success(target ? `Deleted “${target.name}”.` : 'Item deleted.')
    } catch (err) {
      toast.error(`Could not delete${target ? ` “${target.name}”` : ''}: ${err.message || 'the server refused it'}`)
    }
  }

  // Export what's on screen: same columns as the table, plus the optional date range (on last-updated)
  const exportItems = (exportFrom, exportTo) =>
    filterByDateRange(filtered, 'updatedAt', exportFrom, exportTo)

  // Kits are followed by one row per piece so the export shows what is inside each kit
  const exportRows = (exportFrom, exportTo) =>
    exportItems(exportFrom, exportTo).flatMap((i) => [
      { cells: shownColumns.map((c) => c.text(i)), kind: hasComponents(i) ? 'group' : 'item' },
      ...(hasComponents(i)
        ? exportPieces(i).map((comp) => ({
            cells: shownColumns.map((c) => componentText(c.key, comp, i)),
            kind: 'child',
          }))
        : []),
    ])

  // Overview shown at the top of every inventory export: headline counts + the filters that produced the list
  const exportMeta = (exportFrom, exportTo) => ({
    title: 'Inventory Report',
    summary: inventoryOverview(exportItems(exportFrom, exportTo)),
    filters: inventoryFilters({ search: search.trim(), pieceSearch: pieceSearch.trim(), category: categoryFilter, type: typeFilter, lowOnly }),
  })

  // Excel and CSV share the same rows (as objects); `fmt` picks the writer
  const handleExportTable = (exportFrom, exportTo, fmt = 'csv') => {
    const list = exportRows(exportFrom, exportTo)
    if (list.length === 0) return 'No items match the selected date range (filtered on last updated).'
    const data = list.map(({ cells }) => Object.fromEntries(shownColumns.map((c, idx) => [c.label, cells[idx]])))
    const labels = shownColumns.map((c) => c.label)
    return tableWriters[fmt](data, 'inventory', {
      fromDate: exportFrom,
      toDate: exportTo,
      prefiltered: true,
      highlights: highlightsForInventory(labels, list.map((r) => r.cells), list.map((r) => r.kind)),
      ...exportMeta(exportFrom, exportTo),
    })
  }

  const handleExportPDF = (exportFrom, exportTo) => {
    const list = exportRows(exportFrom, exportTo)
    if (list.length === 0) return 'No items match the selected date range (filtered on last updated).'
    const rows = list.map(({ cells }) => cells)
    // kits are bold group rows with their pieces underneath
    const rowKinds = list.map((r) => r.kind)
    const labels = shownColumns.map((c) => c.label)
    return exportToPDF('Inventory Report', labels, rows, 'inventory', {
      fromDate: exportFrom,
      toDate: exportTo,
      rowKinds,
      highlights: highlightsForInventory(labels, rows, rowKinds),
      ...exportMeta(exportFrom, exportTo),
    })
  }

  const handleExportXLSX = (exportFrom, exportTo) => {
    const list = exportRows(exportFrom, exportTo)
    if (list.length === 0) return 'No items match the selected date range (filtered on last updated).'
    // same layout as the PDF: kits are bold group rows with their pieces underneath
    const labels = shownColumns.map((c) => c.label)
    const cellRows = list.map((r) => r.cells)
    const rowKinds = list.map((r) => r.kind)
    return exportRowsToXLSX('Inventory Report', labels, cellRows, 'inventory', {
      fromDate: exportFrom,
      toDate: exportTo,
      rowKinds,
      highlights: highlightsForInventory(labels, cellRows, rowKinds),
      ...exportMeta(exportFrom, exportTo),
    })
  }

  const handleExport = (fmt, from, to) => {
    if (fmt === 'pdf') return handleExportPDF(from, to)
    if (fmt === 'xlsx') return handleExportXLSX(from, to)
    return handleExportTable(from, to, 'csv')
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="page-title">Inventory</h1>
          <p className="page-subtitle">
            {filtered.length} items
            {pieceTokens.length > 0 && ` · ${piecesFound} matching ${piecesFound === 1 ? 'piece' : 'pieces'} in kits`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {kitsWithParts.length > 0 && (
            <button onClick={toggleAll} className="btn-secondary" title="Show or hide the pieces inside kits">
              <ChevronsUpDown className="h-4 w-4" /> {allOpen ? 'Collapse kits' : 'Expand kits'}
            </button>
          )}
          {canManage && (
            <button
              onClick={() => setManagingCategories(true)}
              className="btn-secondary"
              title={isAdmin ? 'Rename, merge or add categories' : 'Hold or release issuing for a whole category'}
            >
              <Tags className="h-4 w-4" /> Categories
            </button>
          )}
          <ColumnPicker
            columns={COLUMNS}
            visible={visibleCols}
            onChange={setVisibleCols}
            onReset={() => setVisibleCols(DEFAULT_COLUMNS)}
          />
          <ExportButton title="Export inventory" withRange rangeLabel="Last updated date" onExport={handleExport} />
          {canOperateStock && (
            <button onClick={() => setImporting(true)} className="btn-secondary" title="Add many items at once from an Excel or CSV file">
              <Upload className="h-4 w-4" /> Import
            </button>
          )}
          {canOperateStock && (
            <button onClick={openCreate} className="btn-primary">
              <Plus className="h-4 w-4" /> Add Item
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="flex-1">
            <SearchBar
              value={search}
              onChange={(v) => {
                setSearch(v)
              }}
              placeholder="Search by name, SKU, category, location…"
            />
          </div>
          <Select
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value)
            }}
            className="input w-full sm:w-40"
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Select
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value)
            }}
            className="input w-full sm:w-36"
          >
            <option value="">All types</option>
            <option value="consumable">Consumable</option>
            <option value="reusable">Reusable</option>
            <option value="kit">Kit / Tool set</option>
          </Select>
          <button
            type="button"
            onClick={() => setLowOnly(!lowOnly)}
            aria-pressed={lowOnly}
            title="Show only items at or below their reorder level"
            className={`inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium ${
              lowOnly
                ? 'border-amber-300 bg-amber-50 text-amber-800'
                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <AlertTriangle className="h-4 w-4" /> Low stock only
          </button>
        </div>
        {(hasKits || pieceSearch) && (
          // kit pieces: lists only kits holding a matching piece, with what is left in store of each
          <SearchBar
            value={pieceSearch}
            onChange={setPieceSearch}
            placeholder="Search pieces inside kits and tool sets – see what is left in store…"
            ariaLabel="Search kit pieces"
          />
        )}
      </div>

      <div className="card overflow-hidden">
        {paged.length === 0 && inventoryLoading ? (
          <SkeletonTable rows={8} cols={5} />
        ) : paged.length === 0 ? (
          <EmptyState
            icon={Package}
            title="No items found"
            description={
              pieceTokens.length
                ? 'No kit has a piece matching that. Check the spelling or clear the kit piece search.'
                : canOperateStock ? 'Try adjusting your search or add a new item.' : 'Try adjusting your search.'
            }
            action={
              canOperateStock ? (
                <button onClick={openCreate} className="btn-primary">
                  <Plus className="h-4 w-4" /> Add Item
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-stack w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {shownColumns.map((c) => (
                    <th
                      key={c.key}
                      className={`px-4 py-3 font-medium ${c.right ? 'text-right' : ''}`}
                    >
                      {c.label}
                    </th>
                  ))}
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paged.map((item) => (
                  <Fragment key={item.id}>
                  <tr className="hover:bg-slate-50">
                    {shownColumns.map((c) => (
                      <td key={c.key} className={c.td} {...cellAttrs(c)}>
                        {c.render(item, rowCtx)}
                      </td>
                    ))}
                    <td className="px-4 py-3" data-actions>
                      <div className="flex justify-end gap-1">
                        {!canOperateStock ? null : item.issueHeld ? (
                          <span
                            className="cursor-not-allowed rounded p-1.5 text-slate-300"
                            title="On hold – can't be issued until a manager or administrator releases it"
                            aria-label="Issue (on hold)"
                          >
                            <ArrowUpFromLine className="h-4 w-4" />
                          </span>
                        ) : (
                          <Link
                            to={`/issue?item=${item.id}`}
                            className="rounded p-1.5 text-slate-400 hover:bg-amber-50 hover:text-amber-600"
                            title={hasComponents(item) ? 'Issue (whole kit or pieces)' : 'Issue'}
                          >
                            <ArrowUpFromLine className="h-4 w-4" />
                          </Link>
                        )}
                        {canManage && (
                            <button
                              onClick={() => setHoldItem(item)}
                              className={`rounded p-1.5 ${
                                item.issueHeld
                                  ? 'text-slate-700 hover:bg-emerald-50 hover:text-emerald-700'
                                  : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                              }`}
                              title={item.issueHeld ? 'On hold – release for issue' : 'Hold issuing'}
                              aria-label={item.issueHeld ? `Release ${item.name} for issue` : `Hold issuing of ${item.name}`}
                            >
                              {item.issueHeld ? <Lock className="h-4 w-4" /> : <LockOpen className="h-4 w-4" />}
                            </button>
                        )}
                        {isAdmin && (
                          <>
                            <button
                              onClick={() => openEdit(item)}
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                              title="Edit"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                            <button
                              onClick={() => handleDelete(item.id)}
                              className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                              title="Delete"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                  {hasComponents(item) && isOpen(item) &&
                    // opened by hand: all pieces; opened by the search: only the matching ones
                    visiblePieces(item).map((comp) => {
                      const hit = foundIds.get(item.id)?.has(comp.id) === true
                      return (
                        <tr
                          key={comp.id}
                          className={`text-slate-600 ${hit ? 'bg-amber-50/60' : 'bg-slate-50/60'} hover:bg-slate-100/70`}
                        >
                          {shownColumns.map((c) => (
                            <td
                              key={c.key}
                              className={c.td.replace('py-3', 'py-2')}
                              {...cellAttrs(c)}
                            >
                              {renderComponentCell(c, comp, item)}
                            </td>
                          ))}
                          <td className="px-4 py-2" data-actions>
                            <div className="flex justify-end">
                              {!canOperateStock ? null : item.issueHeld ? (
                                <span className="cursor-not-allowed rounded p-1.5 text-slate-300" title="On hold – can't be issued">
                                  <ArrowUpFromLine className="h-4 w-4" />
                                </span>
                              ) : (
                                <Link
                                  to={`/issue?item=${item.id}&component=${comp.id}`}
                                  className="rounded p-1.5 text-slate-400 hover:bg-amber-50 hover:text-amber-600"
                                  title={`Issue ${componentLabel(comp, item)}`}
                                >
                                  <ArrowUpFromLine className="h-4 w-4" />
                                </Link>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="px-4 py-3">
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      </div>

      <CategoryManagerModal
        holdOnly={!isAdmin}
        open={canManage && managingCategories}
        onClose={() => setManagingCategories(false)}
        onRenamed={(from, to) =>
          setCategoryFilter((f) => (f && f.toLowerCase() === from.toLowerCase() ? to : f))
        }
      />
      <IssueHoldModal open={canManage && !!holdItem} onClose={() => setHoldItem(null)} item={holdItem && (items.find((i) => i.id === holdItem.id) || holdItem)} />
      <ImportStockModal open={canOperateStock && importing} onClose={() => setImporting(false)} />
      <ItemFormModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        item={editing}
      />
    </div>
  )
}
