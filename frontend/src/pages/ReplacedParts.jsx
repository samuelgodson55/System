import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDownToLine, Building2, ChevronDown, ChevronRight, Clock, Package, Pencil, Recycle, CheckCircle2, Truck, Wrench } from 'lucide-react'
import { api } from '../utils/api'
import { useUrlParams, toPage, oneOf } from '../hooks/useUrlParams'
import { usePermissions } from '../hooks/usePermissions'
import { useAuth } from '../context/AuthContext'
import { useInventory } from '../context/InventoryContext'
import { formatDate, formatDateTime } from '../utils/format'
import { fmtQty } from '../utils/units'
import { newRequestId } from '../utils/bulk'
import { toast } from '../utils/toast'
import { exportToCSV, exportRowsToXLSX, exportToPDF } from '../utils/export'
import { NO_DEPARTMENT_LABEL, CONDITIONS, OUTCOMES, actionable, kindLabel, waitingLabel, waitingTone, detailsLine } from '../utils/replacedParts'
import SearchBar from '../components/SearchBar'
import Pagination from '../components/Pagination'
import EmptyState from '../components/EmptyState'
import ExportButton from '../components/ExportButton'
import OutcomeModal from '../components/replaced/OutcomeModal'
import { AssessModal, RepairReturnModal } from '../components/replaced/SplitModals'
import EditReceiptModal from '../components/replaced/EditReceiptModal'
import CompleteRecordsModal from '../components/replaced/CompleteRecordsModal'

const PAGE = 20
const VIEWS = ['waiting', 'repairs', 'departments', 'cleared']
const AGES = [['0', 'Any time'], ['14', '2+ weeks'], ['30', '30+ days'], ['60', '60+ days'], ['90', '90+ days']]

export default function ReplacedParts() {
  const { canManage, canOperateStock, isAdmin } = usePermissions()
  const { user } = useAuth()
  const { reloadItems } = useInventory()
  const [u, setUrl] = useUrlParams({ view: 'waiting', q: '', dept: '', age: '0', cond: '', kind: '', page: '1' })
  const view = oneOf(u.view, VIEWS, 'waiting')
  const age = oneOf(u.age, AGES.map((a) => a[0]), '0')
  const kind = oneOf(u.kind, OUTCOMES.map((o) => o.value), '')
  const cond = oneOf(u.cond, CONDITIONS.map((c) => c.value), '')
  const page = toPage(u.page)
  const [debounced, setDebounced] = useState(u.q.trim())
  const [data, setData] = useState(null)
  const [cleared, setCleared] = useState(null)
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

  useEffect(() => {
    const t = setTimeout(() => setDebounced(u.q.trim()), 300)
    return () => clearTimeout(t)
  }, [u.q])

  // Only the newest request may update the screen: typing in the search box fires several, and a slow older answer
  // must never overwrite a newer one.
  const latest = useRef(0)
  const load = useCallback(async () => {
    const mine = ++latest.current
    try {
      const result = view === 'cleared'
        ? await api.getReplacedPartsCleared({ search: debounced, kind, page, limit: PAGE })
        : view === 'repairs' ? await api.getReplacedPartsRepairs()
          : await api.getReplacedParts({ search: debounced, department: u.dept, olderThan: age, condition: view === 'waiting' ? cond : '', page, limit: PAGE })
      if (mine !== latest.current) return
      if (view === 'cleared') setCleared(result)
      else if (view === 'repairs') setRepairs(result)
      else setData(result)
      setError('')
    } catch (e) {
      if (mine === latest.current) setError(e.message || 'Could not load')
    } finally {
      if (mine === latest.current) setLoading(false)
    }
  }, [view, debounced, u.dept, age, cond, kind, page])
  useEffect(() => { setLoading(true); load() }, [load])
  // a selection belongs to what was on screen: drop it when the list changes
  useEffect(() => { setPicked({}) }, [view, debounced, u.dept, age, cond, page])

  const items = data?.items || []
  const departments = useMemo(() => (data?.departments || []).map((d) => d.name).filter((n) => n !== NO_DEPARTMENT_LABEL), [data])
  // under a filter, an action applies only to the receipts being shown
  const filtered = !!(u.dept || cond || age !== '0')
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

  const exportAll = async (fmt) => {
    const rows = []
    for (let p = 1; ; p++) {
      const r = await api.getReplacedParts({ search: debounced, department: u.dept, olderThan: age, condition: cond, page: p, limit: 200 })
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

  const s = data?.summary
  const cards = [
    { label: 'In store', value: s ? fmtQty(s.quantity) : '–', icon: Package, color: 'bg-sky-500' },
    { label: 'Awaiting assessment', value: s ? fmtQty(s.conditions.unassessed) : '–', icon: Clock, color: 'bg-amber-500' },
    { label: 'Ready to reuse', value: s ? fmtQty(s.conditions.reuse) : '–', icon: CheckCircle2, color: 'bg-emerald-500' },
    { label: 'With repairer', value: s ? fmtQty(s.withRepairer) : '–', icon: Wrench, color: 'bg-violet-500' },
  ]
  const tabs = [['waiting', 'In store'], ['repairs', 'With repairer'], ['departments', 'By department'], ['cleared', 'History']]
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
            <button key={v} role="tab" aria-selected={view === v} onClick={() => setUrl({ view: v, page: 1, kind: '' })}
              className={`-mb-px whitespace-nowrap border-b-2 px-4 py-3 text-sm font-medium ${view === v ? 'border-primary-600 text-primary-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
              {l}
            </button>
          ))}
        </div>

        {(view === 'waiting' || view === 'cleared') && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3 sm:gap-3 sm:p-4">
            <div className="min-w-0 flex-1 basis-full sm:min-w-[200px] sm:basis-0">
              <SearchBar value={u.q} onChange={(v) => setUrl({ q: v, page: 1 }, { replace: true })}
                placeholder={view === 'cleared' ? 'Search part, recipient, reference, name…' : 'Search part, equipment, reference, department…'} />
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
            ) : (
              <select className="input w-auto" aria-label="Type" value={kind} onChange={(e) => setUrl({ kind: e.target.value, page: 1 })}>
                <option value="">All outcomes</option>
                {OUTCOMES.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            )}
          </div>
        )}

        <div className="p-4">
          {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {loading && (view === 'cleared' ? !cleared : view === 'repairs' ? !repairs : !data) ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p> : view === 'waiting' ? (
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
                    <div className="min-w-0 flex-1">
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
          ) : !cleared || cleared.entries.length === 0 ? (
            <EmptyState icon={Truck} title="Nothing recorded yet" description="Parts reissued, sent for repair, exchanged or disposed of are listed here." />
          ) : (
            <>
              <p className="mb-3 text-sm text-slate-500">{OUTCOMES.map((o) => `${o.label}: ${fmtQty(cleared.summary[o.value] || 0)}`).join(' · ')}</p>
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
      <RepairReturnModal repair={returning} canWriteOff={canManage} onClose={() => setReturning(null)}
        onDone={() => { setReturning(null); changed('Return from repair recorded.') }} />
      <CompleteRecordsModal open={completing} departments={departments} onClose={() => setCompleting(false)}
        onSaved={(res) => { setCompleting(false); toast.success(`Records completed: ${res.updated + res.created}.`); load() }} />
      <EditReceiptModal batch={editing?.batch} itemName={editing?.itemName} departments={departments} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); toast.success('Receipt details saved.'); load() }} />
    </div>
  )
}
