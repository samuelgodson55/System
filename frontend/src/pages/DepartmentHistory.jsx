import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { format, subDays, startOfMonth, parseISO } from 'date-fns'
import {
  Building2, Users, RefreshCw, SearchX, ArrowUpFromLine, RotateCcw, X, Boxes, Wrench, Layers, Sigma,
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useUrlParams, toPage } from '../hooks/useUrlParams'
import { api } from '../utils/api'
import ServerExportButtons from '../components/ServerExportButtons'
import StatusBadge from '../components/StatusBadge'
import EmptyState from '../components/EmptyState'
import SearchBar from '../components/SearchBar'
import Pagination from '../components/Pagination'
import DateInput from '../components/DateInput'
import ColumnPicker from '../components/ColumnPicker'
import { RowsSkeleton } from '../components/Skeleton'
import DepartmentManagerModal from '../components/DepartmentManagerModal'
import PeopleManagerModal from '../components/PeopleManagerModal'

const PAGE_SIZE = 15
const iso = (d) => format(d, 'yyyy-MM-dd')

const TYPE_LABEL = {
  consumable: 'Consumables',
  reusable: 'Reusable',
  kit: 'Kits',
}
const TYPE_ORDER = ['consumable', 'reusable', 'kit']
const TYPE_ICON = { consumable: Boxes, reusable: Wrench, kit: Layers }
const THEAD = 'bg-slate-50 text-xs uppercase tracking-wide text-slate-500'
const TH = 'whitespace-nowrap px-4 py-2.5 font-medium'
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

function qtyLabel(e) {
  if (e.itemType === 'kit') {
    return `${e.quantity} ${e.componentId ? 'pcs' : e.quantity === 1 ? 'set' : 'sets'}`
  }
  const unit = e.unitAbbr ? ` ${e.unitAbbr}` : ''
  const base = e.baseUnitAbbr ? ` ${e.baseUnitAbbr}` : ''
  const main = `${e.unitQuantity}${unit}`
  return e.unitId && e.unitQuantity !== e.quantity ? `${main} (= ${e.quantity}${base})` : main
}

/** A quantity from the item roll-up (always in the item's base unit; kits in sets or pieces). */
function totalLabel(row, n) {
  const unit = row.itemType === 'kit' ? (row.componentId ? 'pcs' : 'sets') : row.baseUnitAbbr
  return `${fmtNum(n)}${unit ? ` ${unit}` : ''}`
}

const entryName = (e) => (e.componentName ? `${e.componentName} (${e.itemName})` : e.itemName)

function sourceLabel(e) {
  if (e.eventName) return `Event: ${e.eventName}`
  if (e.source === 'event') return 'Event'
  if (e.source === 'site') return 'Site'
  if (e.source === 'reissued') return 'Reissued (recovered)'
  return e.source || '—'
}

function fmtNum(n) {
  if (n == null || Number.isNaN(n)) return '0'
  const v = Math.round(Number(n) * 1e6) / 1e6
  return Number.isInteger(v) ? String(v) : String(v)
}

const typeBadgeClass = (t) =>
  t === 'consumable' ? 'bg-amber-50 text-amber-800' : t === 'reusable' ? 'bg-sky-50 text-sky-800' : 'bg-violet-50 text-violet-800'

/** Columns of the Movements table. `locked` ones are always shown; `off` ones start hidden (Columns button). */
const MOVEMENT_COLUMNS = [
  {
    key: 'when', label: 'When', cell: 'whitespace-nowrap text-slate-600',
    render: (e) => (e.createdAt ? format(parseISO(e.createdAt), 'dd MMM yyyy HH:mm') : '—'),
  },
  { key: 'movement', label: 'Movement', render: (e) => <StatusBadge status={e.type} /> },
  { key: 'stockType', label: 'Stock type', render: (e) => <TypePill type={e.itemType} /> },
  {
    key: 'item', label: 'Item', locked: true,
    render: (e) => (
      <>
        <Link to={`/inventory/${e.itemId}`} className="font-medium text-slate-900 hover:text-primary-700">
          {entryName(e)}
        </Link>
        {e.itemSku ? <span className="ml-1.5 text-xs text-slate-400">{e.itemSku}</span> : null}
      </>
    ),
  },
  { key: 'qty', label: 'Qty', cell: 'whitespace-nowrap font-medium text-slate-800', render: (e) => qtyLabel(e) },
  { key: 'recipient', label: 'Recipient', cell: 'text-slate-700', render: (e) => e.recipient || '—' },
  { key: 'department', label: 'Department', cell: 'text-slate-600', render: (e) => e.department || '—' },
  { key: 'source', label: 'Source', cell: 'text-slate-500', render: (e) => sourceLabel(e) },
  { key: 'by', label: 'Performed by', off: true, cell: 'text-slate-600', render: (e) => e.performedBy || '—' },
  { key: 'notes', label: 'Notes', off: true, cell: 'min-w-[12rem] max-w-xs text-slate-600', render: (e) => e.notes || '—' },
]
const COLUMN_KEYS = MOVEMENT_COLUMNS.map((c) => c.key)
const DEFAULT_COLUMNS = MOVEMENT_COLUMNS.filter((c) => !c.off).map((c) => c.key)
const COLUMNS_STORAGE = 'department_history_columns'

function loadColumns() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLUMNS_STORAGE) || 'null')
    const valid = Array.isArray(raw) ? raw.filter((k) => COLUMN_KEYS.includes(k)) : []
    return valid.length ? valid : DEFAULT_COLUMNS
  } catch {
    return DEFAULT_COLUMNS
  }
}
function saveColumns(keys) {
  try {
    localStorage.setItem(COLUMNS_STORAGE, JSON.stringify(keys))
  } catch {
    /* the choice just is not remembered */
  }
}

/**
 * Period report: issue & return history for a department (or all), classified by stock type.
 * URL-driven filters so a specific department/period can be bookmarked or shared.
 */
export default function DepartmentHistory() {
  const today = iso(new Date())
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin' // renaming departments / merging people rewrites past records: admin only
  const [managing, setManaging] = useState(null) // 'departments' | 'people' | null
  const [urlState, setUrl] = useUrlParams({
    from: '',
    to: '',
    department: '',
    itemType: '',
    type: '',
    q: '',
    view: 'movements',
    page: '1',
  })
  const from = /^\d{4}-\d{2}-\d{2}$/.test(urlState.from) ? urlState.from : ''
  const to = /^\d{4}-\d{2}-\d{2}$/.test(urlState.to) ? urlState.to : ''
  const department = (urlState.department || '').trim()
  const itemType = ['consumable', 'reusable', 'kit'].includes(urlState.itemType) ? urlState.itemType : ''
  const type = ['issue', 'return'].includes(urlState.type) ? urlState.type : ''
  const search = (urlState.q || '').trim()
  const view = urlState.view === 'items' ? 'items' : 'movements'
  const page = toPage(urlState.page)

  const setFilters = (patch, opts) => setUrl({ ...patch, page: patch.page ?? 1 }, opts || { replace: true })
  const setPage = (n) => setUrl({ page: n }, { replace: true })

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [deptList, setDeptList] = useState([])
  const [reloadKey, setReloadKey] = useState(0)
  const [debouncedSearch, setDebouncedSearch] = useState(search)
  // the department box is typed into freely; the report follows once typing pauses (not on every keystroke)
  const [deptText, setDeptText] = useState(department)
  const [showAllDepts, setShowAllDepts] = useState(false)
  const [visibleCols, setVisibleCols] = useState(loadColumns)
  const changeColumns = (keys) => {
    // always keep the locked column(s); keep the table's own column order
    const next = COLUMN_KEYS.filter((k) => keys.includes(k) || MOVEMENT_COLUMNS.find((c) => c.key === k)?.locked)
    setVisibleCols(next)
    saveColumns(next)
  }
  const shownColumns = MOVEMENT_COLUMNS.filter((c) => visibleCols.includes(c.key) || c.locked)

  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', [])

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300)
    return () => clearTimeout(t)
  }, [search])

  useEffect(() => setDeptText(department), [department])
  useEffect(() => {
    if (deptText.trim() === department) return undefined
    const t = setTimeout(() => setFilters({ department: deptText.trim() }), 400)
    return () => clearTimeout(t)
  }, [deptText]) // eslint-disable-line react-hooks/exhaustive-deps

  // Department suggestions: from saved recipients (available to every role). Admin-only
  // /recipients/departments is not required for the report itself.
  const loadDeptList = useCallback(() => {
    api
      .getRecipients()
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : rows?.recipients || []
        const names = list.map((r) => r?.department).filter(Boolean)
        setDeptList([...new Set(names)].sort((a, b) => a.localeCompare(b)))
      })
      .catch(() => setDeptList([]))
  }, [])
  useEffect(() => { loadDeptList() }, [loadDeptList])

  // after departments were renamed/merged or people merged: refresh suggestions and the report itself
  const refreshAfterEdit = () => {
    loadDeptList()
    setReloadKey((k) => k + 1)
  }

  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    api
      .getDepartmentHistory({
        from: from || undefined,
        to: to || undefined,
        department: department || undefined,
        itemType: itemType || undefined,
        type: type || undefined,
        search: debouncedSearch || undefined,
        view: view === 'items' ? 'items' : undefined,
        page,
        limit: PAGE_SIZE,
        tz,
      })
      .then((res) => {
        if (!live) return
        const total = res.total || 0
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
        if (page > pages) {
          setPage(pages)
          return
        }
        setData(res)
      })
      .catch((e) => {
        if (!live) return
        setData(null)
        setError(e.message || 'Failed to load department history')
      })
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [from, to, department, itemType, type, debouncedSearch, view, page, tz, reloadKey])

  const presets = useMemo(() => {
    const d = new Date()
    return [
      { label: 'All time', from: '', to: '' },
      { label: 'Today', from: today, to: today },
      { label: 'Last 7 days', from: iso(subDays(d, 6)), to: today },
      { label: 'Last 30 days', from: iso(subDays(d, 29)), to: today },
      { label: 'This month', from: iso(startOfMonth(d)), to: today },
    ]
  }, [today])

  const summary = data?.summary
  const entries = data?.entries || []
  const items = data?.items || []
  const total = data?.total || 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const activeDepts = data?.departments || []

  const departmentOptions = useMemo(() => {
    const set = new Set(deptList)
    for (const d of activeDepts) {
      if (d.name && d.name !== '(no department)') set.add(d.name)
    }
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [deptList, activeDepts])

  const hasFilters = !!(from || to || department || itemType || type || search)
  const clearFilters = () => {
    setDeptText('')
    setFilters({ from: '', to: '', department: '', itemType: '', type: '', q: '' })
  }
  // the export covers EVERY matching line (not just this page) and uses the same filters as the report
  const exportParams = {
    from: from || undefined,
    to: to || undefined,
    department: department || undefined,
    itemType: itemType || undefined,
    type: type || undefined,
    search: search || undefined,
  }

  const initialLoad = loading && !data // later loads keep the table on screen (dimmed) instead of flashing a skeleton
  const isEmpty = view === 'items' ? !items.length : !entries.length

  return (
    <div className="space-y-5">
      <header className="page-header">
        <div className="min-w-0">
          <h1 className="page-title">Department history</h1>
          <p className="page-subtitle">
            What each department collected and returned over a period, grouped by stock type.
          </p>
        </div>
        <div className="page-actions">
          {isAdmin && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Manage names">
              <button type="button" className="btn-secondary" onClick={() => setManaging('departments')}>
                <Building2 className="h-4 w-4" /> Manage departments
              </button>
              <button type="button" className="btn-secondary" onClick={() => setManaging('people')}>
                <Users className="h-4 w-4" /> Manage people
              </button>
            </div>
          )}
          <ServerExportButtons
            dataset="department-history"
            title="department history"
            params={exportParams}
            disabled={!total}
            
          />
        </div>
      </header>

      {/* ---- filters ---- */}
      <section className="card" aria-label="Filters">
        <div className="space-y-4 p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-800">Filters</h2>
            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" /> Clear all
              </button>
            )}
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:gap-6">
            <div>
              <p className="mb-1 text-xs font-medium text-slate-500">Period</p>
              <div className="inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-slate-100 p-1" role="group" aria-label="Period presets">
                {presets.map((p) => {
                  const active = from === p.from && to === p.to
                  return (
                    <button
                      key={p.label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setFilters({ from: p.from, to: p.to })}
                      className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                        active ? 'bg-white text-primary-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {p.label}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="grid max-w-md grid-cols-[1fr_auto_1fr] items-end gap-2">
              <div>
                <p className="mb-1 text-xs font-medium text-slate-500">From</p>
                <DateInput aria-label="From" value={from} max={to || today} onChange={(e) => setFilters({ from: e.target.value })} />
              </div>
              <span className="pb-2 text-slate-300" aria-hidden="true">→</span>
              <div>
                <p className="mb-1 text-xs font-medium text-slate-500">To</p>
                <DateInput aria-label="To" value={to} min={from || undefined} max={today} onChange={(e) => setFilters({ to: e.target.value })} />
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="dh-department" className="mb-1 block text-xs font-medium text-slate-500">Department</label>
              <input
                id="dh-department"
                list="dept-history-list"
                className="input"
                value={deptText}
                placeholder="All departments"
                autoComplete="off"
                onChange={(e) => setDeptText(e.target.value)}
              />
              <datalist id="dept-history-list">
                {departmentOptions.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </div>
            <div>
              <label htmlFor="dh-type" className="mb-1 block text-xs font-medium text-slate-500">Stock type</label>
              <select id="dh-type" className="input" value={itemType} onChange={(e) => setFilters({ itemType: e.target.value })}>
                <option value="">All types</option>
                <option value="consumable">Consumables</option>
                <option value="reusable">Reusable</option>
                <option value="kit">Kits</option>
              </select>
            </div>
            <div>
              <label htmlFor="dh-movement" className="mb-1 block text-xs font-medium text-slate-500">Movement</label>
              <select id="dh-movement" className="input" value={type} onChange={(e) => setFilters({ type: e.target.value })}>
                <option value="">Issues &amp; returns</option>
                <option value="issue">Issues only</option>
                <option value="return">Returns only</option>
              </select>
            </div>
            <div>
              <span className="mb-1 block text-xs font-medium text-slate-500">Search</span>
              <SearchBar
                value={urlState.q || ''}
                onChange={(v) => setFilters({ q: v })}
                placeholder="Item, person, dept, event…"
                ariaLabel="Search movements"
              />
            </div>
          </div>
        </div>

        {!department && activeDepts.length > 0 && (
          <div className="rounded-b-xl border-t border-slate-100 bg-slate-50/70 px-4 py-3">
            <p className="mb-2 text-xs font-medium text-slate-500">Active in this period</p>
            <div className="flex flex-wrap gap-1.5">
              {(showAllDepts ? activeDepts : activeDepts.slice(0, 12)).map((d) => (
                <button
                  key={d.name}
                  type="button"
                  onClick={() => setFilters({ department: d.name })}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 shadow-sm hover:border-primary-300 hover:bg-primary-50"
                >
                  <Building2 className="h-3 w-3 text-slate-400" />
                  {d.name}
                  <span className="tabular-nums text-slate-400">{d.lines}</span>
                </button>
              ))}
              {activeDepts.length > 12 && (
                <button
                  type="button"
                  onClick={() => setShowAllDepts((v) => !v)}
                  className="rounded-full px-2.5 py-1 text-xs font-medium text-primary-700 hover:bg-primary-50"
                >
                  {showAllDepts ? 'Show fewer' : `Show all ${activeDepts.length}`}
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* ---- summary ---- */}
      {summary && (
        <section aria-label="Summary" className={`grid grid-cols-2 gap-3 xl:grid-cols-4 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {TYPE_ORDER.map((key) => {
            const b = summary[key] || {}
            const active = itemType === key
            const Icon = TYPE_ICON[key]
            const stillOut = (b.issued || 0) - (b.returned || 0)
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilters({ itemType: active ? '' : key })}
                title={active ? 'Click to show all stock types' : `Show only ${TYPE_LABEL[key].toLowerCase()}`}
                className={`card flex h-full flex-col p-4 text-left transition ${
                  active ? 'ring-2 ring-primary-500' : 'hover:border-slate-300 hover:shadow'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${typeBadgeClass(key)}`}>
                    <Icon className="h-4 w-4" />
                  </span>
                  <p className="text-sm font-semibold text-slate-800">{TYPE_LABEL[key]}</p>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-3">
                  <Metric icon={ArrowUpFromLine} label="Issued" value={fmtNum(b.issued)} lines={b.issueLines} />
                  <Metric icon={RotateCcw} label="Returned" value={fmtNum(b.returned)} lines={b.returnLines} />
                </dl>
                <p className="mt-auto border-t border-slate-100 pt-3 text-xs text-slate-500">
                  {key === 'kit' ? (
                    <>Sets only. Loose pieces: {fmtNum(b.issuedPieces)} out, {fmtNum(b.returnedPieces)} back</>
                  ) : key === 'reusable' ? (
                    <>Still out: <span className={`font-medium tabular-nums ${stillOut > 0 ? 'text-amber-700' : 'text-slate-700'}`}>{fmtNum(stillOut)}</span></>
                  ) : (
                    <>Normally used up; only unused stock comes back</>
                  )}
                </p>
              </button>
            )
          })}
          <div className="card flex h-full flex-col border-primary-100 bg-primary-50/40 p-4">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary-100 text-primary-700">
                <Sigma className="h-4 w-4" />
              </span>
              <p className="text-sm font-semibold text-primary-900">Total</p>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <dt className="text-xs text-primary-700/80">Issue lines</dt>
                <dd className="text-2xl font-semibold tabular-nums text-primary-900">{summary.total?.issueLines || 0}</dd>
              </div>
              <div>
                <dt className="text-xs text-primary-700/80">Return lines</dt>
                <dd className="text-2xl font-semibold tabular-nums text-primary-900">{summary.total?.returnLines || 0}</dd>
              </div>
            </dl>
            <p className="mt-auto border-t border-primary-100 pt-3 text-xs text-primary-700/80">
              {summary.total?.lines || 0} ledger lines. Quantities in different units are not added together.
            </p>
          </div>
        </section>
      )}

      {/* ---- results ---- */}
      <section className="card overflow-hidden" aria-label="Results">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-100 px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-medium" role="group" aria-label="View">
              {[['movements', 'Movements'], ['items', 'By item']].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => setFilters({ view: key })}
                  className={`rounded-md px-3 py-1 transition-colors ${view === key ? 'bg-white text-primary-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-sm font-medium text-slate-700" aria-live="polite">
              {initialLoad ? 'Loading…' : view === 'items' ? plural(total, 'item', 'items') : plural(total, 'line', 'lines')}
              {department ? <span className="ml-1 font-normal text-slate-500">for {department}</span> : null}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {view === 'movements' && (
              <ColumnPicker
                columns={MOVEMENT_COLUMNS.map((c) => ({ key: c.key, label: c.label, locked: c.locked }))}
                visible={visibleCols}
                onChange={changeColumns}
                onReset={() => changeColumns(DEFAULT_COLUMNS)}
                onSelectAll={() => changeColumns(COLUMN_KEYS)}
                label="Table columns"
              />
            )}
            <button
              type="button"
              className="btn-ghost px-2.5 py-2"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loading}
              title="Refresh"
              aria-label="Refresh"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {initialLoad ? (
          <div className="p-4">
            <RowsSkeleton rows={6} />
          </div>
        ) : isEmpty ? (
          <EmptyState
            icon={SearchX}
            title="No movements found"
            description={
              hasFilters
                ? 'Try widening the period or clearing a filter.'
                : 'Issue or return stock to a department to see history here.'
            }
          />
        ) : (
          <div className={`transition-opacity ${loading ? 'opacity-60' : ''}`}>
            <div className="overflow-x-auto">
              {view === 'items' ? (
                <table className="table-stack min-w-full text-left text-sm">
                  <thead className={THEAD}>
                    <tr>
                      <th className={TH}>Item</th>
                      <th className={TH}>Stock type</th>
                      <th className={TH}>Issued</th>
                      <th className={TH}>Returned</th>
                      <th className={TH} title="Issued minus returned: still with the department (consumables are used up)">Net out</th>
                      <th className={TH}>Lines</th>
                      <th className={TH}>Last movement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((r) => (
                      <tr key={`${r.itemId}-${r.componentId || ''}`} className="hover:bg-slate-50/80">
                        <td className="px-4 py-2.5">
                          <Link to={`/inventory/${r.itemId}`} className="font-medium text-slate-900 hover:text-primary-700">
                            {entryName(r)}
                          </Link>
                          {r.itemSku ? <span className="ml-1.5 text-xs text-slate-400">{r.itemSku}</span> : null}
                        </td>
                        <td className="px-4 py-2.5"><TypePill type={r.itemType} /></td>
                        <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-slate-800">{totalLabel(r, r.issued)}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-slate-800">{totalLabel(r, r.returned)}</td>
                        <td className={`whitespace-nowrap px-4 py-2.5 font-medium tabular-nums ${r.net > 0 && r.itemType !== 'consumable' ? 'text-amber-700' : 'text-slate-800'}`}>
                          {totalLabel(r, r.net)}
                        </td>
                        <td className="px-4 py-2.5 tabular-nums text-slate-500">{r.lines}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-slate-500">
                          {r.lastAt ? format(parseISO(r.lastAt), 'dd MMM yyyy HH:mm') : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="table-stack min-w-full text-left text-sm">
                  <thead className={THEAD}>
                    <tr>
                      {shownColumns.map((c) => (
                        <th key={c.key} className={TH}>{c.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {entries.map((e) => (
                      <tr key={e.id} className="hover:bg-slate-50/80">
                        {shownColumns.map((c) => (
                          <td key={c.key} className={`px-4 py-2.5 ${c.cell || ''}`}>{c.render(e)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {totalPages > 1 && (
              <div className="border-t border-slate-100 px-4 py-3">
                <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
              </div>
            )}
          </div>
        )}
      </section>

      {isAdmin && (
        <>
          <DepartmentManagerModal
            open={managing === 'departments'}
            onClose={() => setManaging(null)}
            onRenamed={(oldName, res) => {
              // keep an active department filter pointing at the renamed department
              if (department && department.toLowerCase() === oldName.toLowerCase()) {
                setDeptText(res.department)
                setFilters({ department: res.department })
              }
              refreshAfterEdit()
            }}
            onMerged={(fromNames, res) => {
              // if the filtered department was merged away, show the one it went into
              if (department && fromNames.some((n) => n.toLowerCase() === department.toLowerCase())) {
                setDeptText(res.department)
                setFilters({ department: res.department })
              }
              refreshAfterEdit()
            }}
          />
          <PeopleManagerModal open={managing === 'people'} onClose={() => setManaging(null)} onMerged={refreshAfterEdit} />
        </>
      )}
    </div>
  )
}

/** One big number with its label and the number of ledger lines behind it. */
function Metric({ icon: Icon, label, value, lines }) {
  return (
    <div>
      <dt className="flex items-center gap-1 text-xs text-slate-500">
        <Icon className="h-3 w-3" /> {label}
      </dt>
      <dd className="text-2xl font-semibold tabular-nums text-slate-900">{value}</dd>
      <dd className="text-xs tabular-nums text-slate-400">{plural(lines || 0, 'line', 'lines')}</dd>
    </div>
  )
}

function TypePill({ type }) {
  return (
    <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${typeBadgeClass(type)}`}>
      {TYPE_LABEL[type] || type}
    </span>
  )
}
