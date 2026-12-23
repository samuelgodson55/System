import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDownToLine, Building2, ChevronDown, ChevronRight, Clock, Package, Pencil, Recycle, CheckCircle2, Truck, Wrench } from 'lucide-react'
import { api } from '../utils/api'
import { useUrlParams, toPage, oneOf } from '../hooks/useUrlParams'
import { usePermissions } from '../hooks/usePermissions'
import { useAuth } from '../context/AuthContext'
import { useConfirm } from '../components/ConfirmProvider'
import { useInventory } from '../context/InventoryContext'
import { formatDate, formatDateTime } from '../utils/format'
import { fmtQty } from '../utils/units'
import { newRequestId } from '../utils/bulk'
import { toast } from '../utils/toast'
import { exportToCSV, exportRowsToXLSX, exportToPDF } from '../utils/export'
import { NO_DEPARTMENT_LABEL, CONDITIONS, OUTCOMES, actionable, kitReissuable, kindLabel, waitingLabel, waitingTone, detailsLine } from '../utils/replacedParts'
import SearchBar from '../components/SearchBar'
import Pagination from '../components/Pagination'
import EmptyState from '../components/EmptyState'
import ExportButton from '../components/ExportButton'
import OutcomeModal from '../components/replaced/OutcomeModal'
import KitReissueModal from '../components/replaced/KitReissueModal'
import { AssessModal, RepairReturnModal } from '../components/replaced/SplitModals'
import EditReceiptModal from '../components/replaced/EditReceiptModal'
import CompleteRecordsModal from '../components/replaced/CompleteRecordsModal'
import { useDepartmentNames } from '../components/DepartmentReceiptFields'

const PAGE = 20
const VIEWS = ['waiting', 'repairs', 'departments', 'kits', 'cleared']
/** "Reusable 2, For disposal 1": the decisions of one receipt on one line. */
const decisionText = (c = {}) => CONDITIONS.filter((x) => c[x.value] > 0).map((x) => `${x.label} ${fmtQty(c[x.value])}`).join(', ')
const AGES = [['0', 'Any time'], ['14', '2+ weeks'], ['30', '30+ days'], ['60', '60+ days'], ['90', '90+ days']]

/** "Showing 21–40 of 63": tells the person where they are in a paged list even when there is only one page. */
const rangeText = (page, size, total, shown) => (total ? `Showing ${(page - 1) * size + 1}–${(page - 1) * size + shown} of ${total}` : '')

export default function ReplacedParts() {
  const { canManage, canOperateStock, isAdmin } = usePermissions()
  const { user } = useAuth()
  const { reloadItems } = useInventory()
  const confirm = useConfirm()
  const [u, setUrl] = useUrlParams({ view: 'waiting', q: '', dept: '', age: '0', cond: '', kcond: '', kind: '', attn: '', page: '1' })
  const view = oneOf(u.view, VIEWS, 'waiting')
  const age = oneOf(u.age, AGES.map((a) => a[0]), '0')
  const kind = oneOf(u.kind, OUTCOMES.map((o) => o.value), '')
  const cond = oneOf(u.cond, CONDITIONS.map((c) => c.value), '')
  const kcond = oneOf(u.kcond, CONDITIONS.map((c) => c.value), '') // assessment filter of the Kits & pieces tab
  const attn = u.attn === '1' // only the items the menu badge counts
  const page = toPage(u.page)
  const [debounced, setDebounced] = useState(u.q.trim())
  const [data, setData] = useState(null)
  const [cleared, setCleared] = useState(null)
  const [kitRows, setKitRows] = useState(null) // kits and kit pieces handed back by departments, with their assessment
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState({}) // item id -> receipts expanded
  const [picked, setPicked] = useState({}) // item id -> true
  const [acting, setActing] = useState('') // which outcome dialog is open
  const [assessing, setAssessing] = useState(null) // { itemId, name, batch }
  const [repairs, setRepairs] = useState(null)
  const [returning, setReturning] = useState(null) // repair being received back
  const [marking, setMarking] = useState(false)
  const [editing, setEditing] = useState(null) // { batch, itemName }
  const [completing, setCompleting] = useState(false)
  const [kitPicked, setKitPicked] = useState({}) // kit receipt id -> true
  const [assessingKit, setAssessingKit] = useState(null) // { itemId, name, batch } of a kit receipt
  const [reissuingKits, setReissuingKits] = useState([]) // kit records being reissued (the dialog is open while this is not empty)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(u.q.trim()), 300)
    return () => clearTimeout(t)
  }, [u.q])

  // Only the newest request may update the screen: typing in the search box fires several, and a slow older answer
  // must never overwrite a newer one.
  // The filters that apply to the register. Only the In store tab shows their controls, so the By department tab always reads the
  // whole register (a hidden filter left over from another tab must not change its figures).
  const registerParams = useCallback((pageNo, limit) => ({
    search: view === 'waiting' ? debounced : '',
    department: view === 'waiting' ? u.dept : '',
    olderThan: view === 'waiting' ? age : '0',
    condition: view === 'waiting' ? cond : '',
    attention: view === 'waiting' && attn ? 1 : '',
    page: pageNo,
    limit,
  }), [view, debounced, u.dept, age, cond, attn])
  const latest = useRef(0)
  const load = useCallback(async () => {
    const mine = ++latest.current
    try {
      const result = view === 'cleared'
        ? await api.getReplacedPartsCleared({ search: debounced, kind, page, limit: PAGE })
        : view === 'kits' ? await api.getReplacedKitReceipts({ search: debounced, condition: kcond, page, limit: PAGE })
        : view === 'repairs' ? await api.getReplacedPartsRepairs()
          : await api.getReplacedParts(registerParams(page, PAGE))
      if (mine !== latest.current) return
      if (view === 'cleared') setCleared(result)
      else if (view === 'kits') setKitRows(result)
      else if (view === 'repairs') setRepairs(result)
      else setData(result)
      setError('')
    } catch (e) {
      if (mine === latest.current) setError(e.message || 'Could not load')
    } finally {
      if (mine === latest.current) setLoading(false)
    }
  }, [view, debounced, kcond, kind, page, registerParams])
  useEffect(() => { setLoading(true); load() }, [load])
  // a selection belongs to what was on screen: drop it when the list changes
  useEffect(() => { setPicked({}); setKitPicked({}) }, [view, debounced, u.dept, age, cond, kcond, attn, page])
  // after the last row of the last page is acted on, that page no longer exists: step back instead of showing an empty list
  const listTotal = view === 'waiting' ? data?.total : view === 'kits' ? kitRows?.total : view === 'cleared' ? cleared?.total : null
  useEffect(() => {
    if (loading || listTotal === null || listTotal === undefined) return
    const last = Math.max(1, Math.ceil(listTotal / PAGE))
    if (page > last) setUrl({ page: last }, { replace: true })
  }, [loading, listTotal, page]) // eslint-disable-line react-hooks/exhaustive-deps

  const items = data?.items || []
  const shownDepartments = useMemo(() => (data?.departments || []).map((d) => d.name).filter((n) => n !== NO_DEPARTMENT_LABEL), [data])
  const departments = useDepartmentNames(shownDepartments, isAdmin) // the pick-list of the admin dialogs: every department in use
  // under a filter, an action applies only to the receipts being shown
  const filtered = !!(u.dept || cond || age !== '0' || attn)
  const pickedRows = items.filter((i) => picked[i.itemId]).map((i) => ({
    itemId: i.itemId, name: i.name, sku: i.sku, unit: i.unit, conditions: i.conditions,
    ...(filtered ? { receiptIds: i.batches.map((b) => b.id), includeUnrecorded: i.unrecorded > 0 } : {}),
  }))
  const allOnPage = items.length > 0 && items.every((i) => picked[i.itemId])

  const changed = (message) => {
    setPicked({})
    toast.success(message)
    reloadItems().catch(() => {})
    window.dispatchEvent(new Event('recovered-parts-changed')) // refreshes the menu badge
    load()
  }

  const mark = async (condition) => {
    if (marking || !condition) return
    setMarking(true)
    try {
      const res = await api.assessReplacedParts({
        requestId: newRequestId(),
        // under an assessment filter only the portion shown is moved; the rest keeps its assessment
        lines: pickedRows.map((r) => ({ itemId: r.itemId, condition, receiptIds: r.receiptIds, fromCondition: cond || undefined })),
      })
      const unrecorded = items.some((i) => picked[i.itemId] && i.unrecorded > 0)
      changed(`Assessment saved for ${res.count} part${res.count === 1 ? '' : 's'}.${unrecorded ? ' Stock with no record was not changed.' : ''}`)
    } catch (e) {
      toast.error(e.data?.lineErrors?.[0]?.message || e.message || 'Could not save the assessment')
    } finally {
      setMarking(false)
    }
  }

  // Kits and pieces: the same decisions, recorded per receipt line (in sets / pieces). Nothing in stock moves.
  const kitEntries = kitRows?.entries || []
  const kitPickedRows = kitEntries.filter((e) => kitPicked[e.id])
  const allKitsOnPage = kitEntries.length > 0 && kitEntries.every((e) => kitPicked[e.id])
  const markKits = async (condition) => {
    if (marking || !condition) return
    // a decision already made is replaced by this one: say so instead of overwriting quietly
    const replaces = condition !== 'unassessed' && kitPickedRows.some((e) => Object.keys(e.conditions).some((k) => k !== 'unassessed' && k !== condition))
    if (replaces && !(await confirm({
      title: 'Replace earlier assessments?',
      message: 'Some of the selected kits or pieces were already assessed as something else. Marking them will replace that, for the whole record.',
      confirmLabel: 'Replace',
    }))) return
    setMarking(true)
    try {
      const res = await api.assessReplacedKits({ requestId: newRequestId(), lines: kitPickedRows.map((e) => ({ receiptId: e.id, condition })) })
      setKitPicked({})
      toast.success(`Assessment saved for ${res.count} kit record${res.count === 1 ? '' : 's'}.`)
      load()
    } catch (e) {
      toast.error(e.data?.lineErrors?.[0]?.message || e.message || 'Could not save the assessment')
    } finally {
      setMarking(false)
    }
  }

  const exportAll = async (fmt) => {
    const rows = []
    for (let p = 1; ; p++) {
      const r = await api.getReplacedParts(registerParams(p, 200))
      const decision = (c) => CONDITIONS.filter((x) => c[x.value] > 0).map((x) => `${x.label} ${fmtQty(c[x.value])}`).join(', ')
      for (const it of r.items) {
        for (const b of it.batches) rows.push([it.sku, it.name, decision(b.conditions), b.remaining, it.unit || '', b.department || NO_DEPARTMENT_LABEL, b.equipment || '', b.reference || '', b.handedBy || '', formatDate(b.receivedAt), b.ageDays ?? ''])
        if (it.unrecorded) rows.push([it.sku, it.name, 'Awaiting assessment', it.unrecorded, it.unit || '', NO_DEPARTMENT_LABEL, '', '', '', '', ''])
      }
      if (p * 200 >= r.total) break
    }
    if (!rows.length) return 'There is nothing in store to export.'
    const headers = ['SKU', 'Part', 'Assessment', 'In store', 'Unit', 'Department', 'Equipment', 'Reference', 'Handed in by', 'Received', 'Days in store']
    if (fmt === 'pdf') return exportToPDF('Recovered parts in store', headers, rows, 'recovered-parts', {})
    if (fmt === 'xlsx') return exportRowsToXLSX('Recovered parts in store', headers, rows, 'recovered-parts', {})
    return exportToCSV(rows.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i]]))), 'recovered-parts', { prefiltered: true })
  }

  // Export of a paged list: every page (200 at a time) of what the filters on screen show, never just the visible page.
  const exportPaged = async (fetchPage, toRows, headers, title, file, fmt, empty) => {
    const rows = []
    for (let p = 1; ; p++) {
      const r = await fetchPage(p)
      rows.push(...toRows(r.entries))
      if (!r.entries.length || p * 200 >= r.total) break
    }
    if (!rows.length) return empty
    if (fmt === 'pdf') return exportToPDF(title, headers, rows, file, {})
    if (fmt === 'xlsx') return exportRowsToXLSX(title, headers, rows, file, {})
    return exportToCSV(rows.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i]]))), file, { prefiltered: true })
  }
  const exportKits = (fmt) => exportPaged(
    (p) => api.getReplacedKitReceipts({ search: debounced, condition: kcond, page: p, limit: 200 }),
    (list) => list.map((e) => [e.kitName, e.sku, e.isPiece ? 'Piece' : 'Complete set', e.pieceName || '', e.quantity, e.department || NO_DEPARTMENT_LABEL, e.equipment || '', e.reference || '', e.handedBy || '', formatDateTime(e.at), e.recordedBy || '', e.inStore, e.onHold ? 'Yes' : 'No', decisionText(e.conditions), e.notes || '', e.reissued || 0]),
    ['Kit', 'SKU', 'Type', 'Piece', 'Quantity received', 'Department', 'Equipment', 'Reference', 'Handed in by', 'Received', 'Recorded by', 'In store now', 'On hold', 'Assessment', 'Notes', 'Reissued'],
    'Kits and pieces received from departments', 'kits-from-departments', fmt, 'There are no kits or pieces to export.')
  const exportHistory = (fmt) => exportPaged(
    (p) => api.getReplacedPartsCleared({ search: debounced, kind, page: p, limit: 200 }),
    (list) => list.map((e) => [e.itemName, e.sku, kindLabel(e.kind), e.quantity, e.unit || '', e.recipient || '', e.department || '', e.reference || '', e.authorisedBy || '', formatDateTime(e.at), e.recordedBy || '', e.notes || '']),
    ['Part', 'SKU', 'Outcome', 'Quantity', 'Unit', 'Recipient', 'Department', 'Reference', 'Authorised by', 'Date', 'Recorded by', 'Notes'],
    'Recovered parts history', 'recovered-parts-history', fmt, 'There is no history to export.')

  const s = data?.summary
  const cards = [
    { label: 'In store', value: s ? fmtQty(s.quantity) : '–', icon: Package, color: 'bg-sky-500' },
    { label: 'Awaiting assessment', value: s ? fmtQty(s.conditions.unassessed) : '–', icon: Clock, color: 'bg-amber-500' },
    { label: 'Ready to reuse', value: s ? fmtQty(s.conditions.reuse) : '–', icon: CheckCircle2, color: 'bg-emerald-500' },
    { label: 'With repairer', value: s ? fmtQty(s.withRepairer) : '–', icon: Wrench, color: 'bg-violet-500' },
  ]
  const tabs = [['waiting', 'In store'], ['repairs', 'With repairer'], ['departments', 'By department'], ['kits', 'Kits & pieces'], ['cleared', 'History']]
  const availableFor = (k) => pickedRows.some((r) => actionable(k, r.conditions) > 0)
  const notTracking = data && data.tracking.categories.length === 0

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Recovered Parts</h1>
          <p className="page-subtitle hidden sm:block">
            Parts returned by departments that were never issued from the store. Assess each one, then reuse, repair, exchange or dispose of it.
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {canOperateStock && (
            <Link to="/receive?tab=bulk&source=department" className="btn-secondary flex-1 sm:flex-none">
              <ArrowDownToLine className="h-4 w-4" /> Receive from department
            </Link>
          )}
          {isAdmin && (data?.departments || []).some((d) => d.name === NO_DEPARTMENT_LABEL) && (
            <button className="btn-secondary" onClick={() => setCompleting(true)}>
              <Pencil className="h-4 w-4" /> Complete records
            </button>
          )}
          {(view === 'waiting' || view === 'departments') && <ExportButton title="Export parts in store" onExport={exportAll} />}
          {view === 'kits' && <ExportButton title="Export kits and pieces" onExport={exportKits} disabled={!kitRows?.total} />}
          {view === 'cleared' && <ExportButton title="Export history" onExport={exportHistory} disabled={!cleared?.total} />}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="card flex min-w-0 items-center gap-3 p-3 sm:gap-4 sm:p-5">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl sm:h-12 sm:w-12 ${c.color}`}><c.icon className="h-5 w-5 text-white sm:h-6 sm:w-6" /></div>
            <div className="min-w-0"><p className="text-xl font-bold leading-tight text-slate-900 sm:text-2xl">{c.value}</p><p className="text-xs leading-tight text-slate-500 sm:text-sm">{c.label}</p></div>
          </div>
        ))}
      </div>

      <div className="card">
        <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-slate-200 px-2">
          {tabs.map(([v, l]) => (
            <button key={v} role="tab" aria-selected={view === v} onClick={() => setUrl({ view: v, page: 1, kind: '', kcond: '' })}
              className={`-mb-px whitespace-nowrap border-b-2 px-4 py-3 text-sm font-medium ${view === v ? 'border-primary-600 text-primary-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
              {l}
            </button>
          ))}
        </div>

        {(view === 'waiting' || view === 'cleared' || view === 'kits') && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3 sm:gap-3 sm:p-4">
            <div className="min-w-0 flex-1 basis-full sm:min-w-[200px] sm:basis-0">
              <SearchBar value={u.q} onChange={(v) => setUrl({ q: v, page: 1 }, { replace: true })}
                placeholder={view === 'cleared' ? 'Search part, recipient, reference, name…' : view === 'kits' ? 'Search kit, piece, department, equipment, reference…' : 'Search part, equipment, reference, department…'} />
            </div>
            {view === 'waiting' ? (
              <>
                <select className="input w-auto" aria-label="Assessment" value={cond} onChange={(e) => setUrl({ cond: e.target.value, page: 1 })}>
                  <option value="">Any assessment</option>
                  {CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label}{s ? ` (${fmtQty(s.conditions[c.value])})` : ''}</option>)}
                </select>
                <select className="input w-auto" aria-label="Department" value={u.dept} onChange={(e) => setUrl({ dept: e.target.value, page: 1 })}>
                  <option value="">All departments</option>
                  {(data?.departments || []).map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
                </select>
                <select className="input w-auto" aria-label="In store for" value={age} onChange={(e) => setUrl({ age: e.target.value, page: 1 })}>
                  {AGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </>
            ) : view === 'kits' ? (
              <select className="input w-auto" aria-label="Assessment" value={kcond} onChange={(e) => setUrl({ kcond: e.target.value, page: 1 })}>
                <option value="">Any assessment</option>
                {CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            ) : (
              <select className="input w-auto" aria-label="Type" value={kind} onChange={(e) => setUrl({ kind: e.target.value, page: 1 })}>
                <option value="">All outcomes</option>
                {OUTCOMES.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            )}
          </div>
        )}

        <div className="p-4">
          {view === 'waiting' && s && (s.overdueItems > 0 || attn) && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span>
                {attn
                  ? `Showing the ${data.total} item${data.total === 1 ? '' : 's'} that need a decision.`
                  : `${s.overdueItems} item${s.overdueItems === 1 ? ' has' : 's have'} waited 30+ days for a decision (parts assessed as reusable are not counted). This is the number beside the menu entry.`}
              </span>
              <button type="button" className="font-medium text-amber-900 underline" onClick={() => setUrl({ attn: attn ? '' : '1', page: 1 })}>
                {attn ? 'Show everything' : 'Show them'}
              </button>
            </div>
          )}
          {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {loading && (view === 'cleared' ? !cleared : view === 'kits' ? !kitRows : view === 'repairs' ? !repairs : !data) ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p> : view === 'waiting' ? (
            items.length === 0 ? (
              <EmptyState icon={Recycle}
                title={notTracking ? 'No category is set up for recovered parts' : debounced || filtered ? 'Nothing matches these filters' : 'No recovered parts are in store'}
                description={notTracking
                  ? (isAdmin ? 'Open Inventory → Categories and click the recycle icon beside your recovered-parts category.' : 'Ask an administrator to mark the recovered-parts category in Inventory → Categories.')
                  : 'Parts received from a department are listed here to be assessed, reused, repaired, exchanged or disposed of.'} />
            ) : (
              <>
                {(canManage || canOperateStock) && (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={allOnPage} onChange={(e) => setPicked(e.target.checked ? Object.fromEntries(items.map((i) => [i.itemId, true])) : {})} />
                      {pickedRows.length ? `${pickedRows.length} selected` : 'Select all on this page'}
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {canManage && (
                        <select className="input w-auto py-1.5" aria-label="Mark selected as" value="" disabled={!pickedRows.length || marking} onChange={(e) => mark(e.target.value)}>
                          <option value="">Mark as…</option>
                          {CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                        </select>
                      )}
                      {OUTCOMES.filter((o) => (o.value === 'reissued' ? canOperateStock : canManage)).map((o) => (
                        <button key={o.value} className={`${o.value === 'reissued' ? 'btn-primary' : 'btn-secondary'} px-3 py-1.5`}
                          disabled={!availableFor(o.value)} onClick={() => setActing(o.value)}
                          title={o.value === 'reissued' ? 'Only parts assessed as reusable can be reissued' : undefined}>
                          {o.action}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {items.map((i) => (
                    <li key={i.itemId} className="px-4 py-3">
                      <div className="flex items-start gap-3">
                        {(canManage || canOperateStock) && <input type="checkbox" className="mt-1.5" aria-label={`Select ${i.name}`} checked={!!picked[i.itemId]} onChange={(e) => setPicked({ ...picked, [i.itemId]: e.target.checked })} />}
                        <button type="button" className="mt-1 text-slate-400" aria-label={open[i.itemId] ? 'Hide receipts' : 'Show receipts'} aria-expanded={!!open[i.itemId]} onClick={() => setOpen({ ...open, [i.itemId]: !open[i.itemId] })}>
                          {open[i.itemId] ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <Link to={`/inventory/${i.itemId}`} className="block truncate text-sm font-medium text-primary-700 hover:underline">{i.name}</Link>
                          <p className="text-xs text-slate-400">{i.sku}{i.location ? ` · ${i.location}` : ''}</p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {CONDITIONS.filter((c) => i.conditions[c.value] > 0).map((c) => (
                              <span key={c.value} className={`rounded-full px-2 py-0.5 text-xs font-medium ${c.tone}`}>{c.label} · {fmtQty(i.conditions[c.value])}</span>
                            ))}
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {i.departments.map((d) => (
                              <span key={d.name} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{d.name} · {fmtQty(d.quantity)}</span>
                            ))}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-lg font-semibold tabular-nums">{fmtQty(i.pending)} <span className="text-xs font-normal text-slate-400">{i.unit}</span></p>
                          <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${waitingTone(i.oldestDays)}`}>in store {waitingLabel(i.oldestDays)}</span>
                        </div>
                      </div>
                      {open[i.itemId] && (
                        <div className="ml-7 mt-3 space-y-1.5 rounded-lg bg-slate-50 p-3 text-xs sm:ml-12">
                          {i.batches.map((b) => (
                            <div key={b.id} className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-medium text-slate-700">{fmtQty(b.remaining)}{b.remaining !== b.quantity ? ` of ${fmtQty(b.quantity)}` : ''} from {b.department || NO_DEPARTMENT_LABEL}</p>
                                <p className="text-slate-500">
                                  {formatDateTime(b.receivedAt)} ({waitingLabel(b.ageDays)} ago){detailsLine(b) ? ` · ${detailsLine(b)}` : ''}
                                  {b.handedBy ? ` · handed in by ${b.handedBy}` : ''}
                                  {b.source === 'repaired' ? ' · back from repair' : ''}
                                </p>
                                <p className="text-slate-500">{CONDITIONS.filter((c) => b.conditions[c.value] > 0).map((c) => `${c.label} ${fmtQty(b.conditions[c.value])}`).join(' · ')}</p>
                              </div>
                              <div className="flex gap-3">
                                {/* under an assessment filter a batch shows only part of the receipt, so assess from the unfiltered list */}
                                {canManage && !cond && (
                                  <button className="text-primary-600 hover:underline" onClick={() => setAssessing({ itemId: i.itemId, name: i.name, batch: b })}>Assess</button>
                                )}
                                {isAdmin && (
                                  <button className="inline-flex items-center gap-1 text-primary-600 hover:underline" onClick={() => setEditing({ batch: b, itemName: i.name })}>
                                    <Pencil className="h-3 w-3" /> {b.department ? 'Edit details' : 'Add details'}
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                          {i.unrecorded > 0 && (
                            <p className="text-slate-500">{fmtQty(i.unrecorded)} more in store with no receipt on record (opening stock or a stock-count adjustment).</p>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                <Pagination page={page} totalPages={Math.max(1, Math.ceil((data?.total || 0) / PAGE))} onPageChange={(n) => setUrl({ page: n })} />
              </>
            )
          ) : view === 'repairs' ? (
            !repairs?.entries.length ? (
              <EmptyState icon={Wrench} title="Nothing is out for repair" description="Parts sent for repair are listed here until they come back." />
            ) : (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {repairs.entries.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                      <p className="truncate text-sm font-medium">{r.itemName}</p>
                      <p className="text-xs text-slate-500">
                        {[r.repairer && `With ${r.repairer}`, r.reference && `Ref ${r.reference}`, r.department, r.equipment].filter(Boolean).join(' · ')}
                      </p>
                      <p className="text-xs text-slate-400">Sent {formatDate(r.at)} ({waitingLabel(r.ageDays)}){r.notes ? ` · ${r.notes}` : ''}</p>
                    </div>
                    <span className="text-lg font-semibold tabular-nums">{fmtQty(r.quantity)} <span className="text-xs font-normal text-slate-400">{r.unit}</span></span>
                    {canOperateStock && <button className="btn-secondary px-3 py-1.5" onClick={() => setReturning(r)}>Receive back</button>}
                  </li>
                ))}
              </ul>
            )
          ) : view === 'departments' ? (
            (data?.departments || []).length === 0 ? (
              <EmptyState icon={Building2} title="Nothing in store" description="No department has recovered parts in the store." />
            ) : (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {data.departments.map((d) => (
                  <li key={d.name}>
                    <button type="button" className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50" onClick={() => setUrl({ view: 'waiting', dept: d.name, page: 1 })}>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{d.name}</span>
                        <span className="block text-xs text-slate-400">{d.items} part{d.items === 1 ? '' : 's'}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-3">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${waitingTone(d.oldestDays)}`}>oldest {waitingLabel(d.oldestDays)}</span>
                        <span className="w-12 text-right text-lg font-semibold tabular-nums">{fmtQty(d.quantity)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : view === 'kits' ? (
            !kitRows || kitRows.entries.length === 0 ? (
              <EmptyState icon={Package}
                title={kcond || debounced ? 'Nothing matches these filters' : 'No kits or pieces received from a department'}
                description="When a department hands back a whole kit or a single piece of one (Receive Stock → pick the kit → source Department), it is listed here with who returned it and for which equipment, to be assessed." />
            ) : (
              <>
                <p className="mb-1 text-sm text-slate-500">
                  Kits are counted in sets and pieces. Each record of what came back is assessed as it was handed in, the same way as other recovered parts. Assessing only records the decision: it does not change the stock. Only what is assessed as reusable can be reissued from here, oldest first. A kit that is on hold cannot be issued.
                </p>
                {kitRows.summary?.awaiting > 0 && (
                  <p className="mb-1 text-sm text-amber-800">{kitRows.summary.awaiting} of {kitRows.summary.entries} record{kitRows.summary.entries === 1 ? '' : 's'} still awaiting assessment.</p>
                )}
                <p className="mb-3 text-xs text-slate-400">{rangeText(page, PAGE, kitRows.total, kitRows.entries.length)}</p>
                {(canManage || canOperateStock) && (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={allKitsOnPage} onChange={(e) => setKitPicked(e.target.checked ? Object.fromEntries(kitEntries.map((x) => [x.id, true])) : {})} />
                      {kitPickedRows.length ? `${kitPickedRows.length} selected` : 'Select all on this page'}
                    </label>
                    <div className="flex flex-wrap gap-2">
                    {canManage && (
                      <select className="input w-auto py-1.5" aria-label="Mark selected as" value="" disabled={!kitPickedRows.length || marking} onChange={(e) => markKits(e.target.value)}>
                        <option value="">Mark as…</option>
                        {CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                      </select>
                    )}
                    {canOperateStock && (
                      <button type="button" className="btn-primary px-3 py-1.5" disabled={!kitPickedRows.some((e) => kitReissuable(e) > 0)}
                        title="Only kits and pieces assessed as reusable can be reissued" onClick={() => setReissuingKits(kitPickedRows.filter((e) => kitReissuable(e) > 0))}>
                        Reissue
                      </button>
                    )}
                    </div>
                  </div>
                )}
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {kitRows.entries.map((e) => (
                    <li key={e.id} className="flex items-start gap-3 px-4 py-3">
                      {(canManage || canOperateStock) && <input type="checkbox" className="mt-1.5" aria-label={`Select ${e.isPiece ? e.pieceName : e.kitName}`} checked={!!kitPicked[e.id]} onChange={(ev) => setKitPicked({ ...kitPicked, [e.id]: ev.target.checked })} />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{e.isPiece ? `${e.pieceName} – ${e.kitName}` : e.kitName}</p>
                        <p className="text-xs text-slate-500">
                          {e.isPiece ? 'Piece' : 'Complete set'} from {e.department || NO_DEPARTMENT_LABEL}
                          {e.equipment ? ` · ${e.equipment}` : ''}{e.reference ? ` · Ref ${e.reference}` : ''}{e.handedBy ? ` · handed in by ${e.handedBy}` : ''}
                        </p>
                        <p className="text-xs text-slate-400">{formatDateTime(e.at)} · recorded by {e.recordedBy || 'Unknown'}</p>
                        <p className="text-xs text-slate-400">
                          In store now: {fmtQty(e.inStore)} {e.isPiece ? 'loose' : 'complete set(s)'}
                          {e.onHold && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-700">On hold</span>}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {CONDITIONS.filter((c) => e.conditions[c.value] > 0).map((c) => (
                            <span key={c.value} className={`rounded-full px-2 py-0.5 text-xs font-medium ${c.tone}`}>{c.label} · {fmtQty(e.conditions[c.value])}</span>
                          ))}
                          {e.reissued > 0 && (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">Reissued · {fmtQty(e.reissued)}</span>
                          )}
                          {canManage && e.remaining > 0 && (
                            <button type="button" className="text-xs text-primary-600 hover:underline"
                              onClick={() => setAssessingKit({ itemId: e.itemId, name: e.isPiece ? `${e.pieceName} – ${e.kitName}` : e.kitName, batch: { id: e.id, remaining: e.remaining ?? e.quantity, department: e.department, conditions: e.conditions, unit: e.isPiece ? 'pcs' : 'sets' } })}>
                              Assess
                            </button>
                          )}
                          {canOperateStock && kitReissuable(e) > 0 && (
                            <button type="button" className="text-xs font-medium text-primary-600 hover:underline" title="Only what is assessed as reusable can be reissued"
                              onClick={() => setReissuingKits([e])}>
                              Reissue
                            </button>
                          )}
                        </div>
                        {e.notes && <p className="mt-0.5 text-xs italic text-slate-400">“{e.notes}”</p>}
                      </div>
                      <p className="shrink-0 text-sm font-semibold tabular-nums">+{fmtQty(e.quantity)} <span className="text-xs font-normal text-slate-400">{e.isPiece ? 'pcs' : 'sets'}</span></p>
                    </li>
                  ))}
                </ul>
                <Pagination page={page} totalPages={Math.max(1, Math.ceil(kitRows.total / PAGE))} onPageChange={(n) => setUrl({ page: n })} />
              </>
            )
          ) : !cleared || cleared.entries.length === 0 ? (
            <EmptyState icon={Truck} title="Nothing recorded yet" description="Parts reissued, sent for repair, exchanged or disposed of are listed here." />
          ) : (
            <>
              <p className="mb-1 text-sm text-slate-500">{OUTCOMES.map((o) => `${o.label}: ${fmtQty(cleared.summary[o.value] || 0)}`).join(' · ')}</p>
              <p className="mb-3 text-xs text-slate-400">{rangeText(page, PAGE, cleared.total, cleared.entries.length)}</p>
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {cleared.entries.map((e) => (
                  <li key={e.id} className="flex items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{e.itemName}</p>
                      <p className="text-xs text-slate-500">
                        {kindLabel(e.kind)}{e.recipient ? ` to ${e.recipient}${e.department ? ` (${e.department})` : ''}` : ''}{e.reference ? ` · Ref ${e.reference}` : ''}{e.authorisedBy ? ` · ${e.authorisedBy}` : ''}
                      </p>
                      <p className="text-xs text-slate-400">{formatDateTime(e.at)} · recorded by {e.recordedBy || 'Unknown'}</p>
                      {e.notes && <p className="mt-0.5 text-xs italic text-slate-400">“{e.notes}”</p>}
                    </div>
                    <p className="shrink-0 text-sm font-semibold tabular-nums">−{fmtQty(e.quantity)} <span className="text-xs font-normal text-slate-400">{e.unit}</span></p>
                  </li>
                ))}
              </ul>
              <Pagination page={page} totalPages={Math.max(1, Math.ceil(cleared.total / PAGE))} onPageChange={(n) => setUrl({ page: n })} />
            </>
          )}
        </div>
      </div>

      <OutcomeModal kind={acting} rows={pickedRows} userName={user?.name} onClose={() => setActing('')}
        onDone={(res) => { setActing(''); changed(`${res.kindLabel}: ${res.count} part${res.count === 1 ? '' : 's'} recorded.`) }} />
      <AssessModal target={assessing} onClose={() => setAssessing(null)}
        onDone={() => { setAssessing(null); changed('Assessment saved.') }} />
      <KitReissueModal entries={reissuingKits} onClose={() => setReissuingKits([])}
        onDone={(res) => { setReissuingKits([]); setKitPicked({}); changed(`Reissued: ${res.count} kit record${res.count === 1 ? '' : 's'} recorded.`) }} />
      <AssessModal kit target={assessingKit} onClose={() => setAssessingKit(null)}
        onDone={() => { setAssessingKit(null); toast.success('Assessment saved.'); load() }} />
      <RepairReturnModal repair={returning} canWriteOff={canManage} onClose={() => setReturning(null)}
        onDone={() => { setReturning(null); changed('Return from repair recorded.') }} />
      <CompleteRecordsModal open={completing} departments={departments} onClose={() => setCompleting(false)}
        onSaved={(res) => { setCompleting(false); toast.success(`Records completed: ${res.updated + res.created}.`); load() }} />
      <EditReceiptModal batch={editing?.batch} itemName={editing?.itemName} departments={departments} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); toast.success('Receipt details saved.'); load() }} />
    </div>
  )
}
