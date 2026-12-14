import { useCallback, useEffect, useState } from 'react'
import { useUrlParams, toPage, oneOf } from '../hooks/useUrlParams'
import { AlertTriangle, Ban, HelpCircle, PackageCheck, PackageX, Plus, ShieldCheck } from 'lucide-react'
import { api } from '../utils/api'
import { useAuth } from '../context/AuthContext'
import { refreshFaultSummary } from '../utils/faults'
import SearchBar from '../components/SearchBar'
import Pagination from '../components/Pagination'
import EmptyState from '../components/EmptyState'
import ServerExportButtons from '../components/ServerExportButtons'
import FaultCard from '../components/FaultCard'
import FaultFormModal from '../components/FaultFormModal'
import FaultResolveModal from '../components/FaultResolveModal'
import FaultReopenModal from '../components/FaultReopenModal'
import { useConfirm } from '../components/ConfirmProvider'

const PAGE = 20
const KIND_VALUES = ['fault', 'missing', 'unaccounted']
const TABS = [['', 'All'], ['fault', 'Faults'], ['missing', 'Missing'], ['unaccounted', 'Unaccounted']]
const EMPTY_SUMMARY = {
  open: 0, usable: 0, unusable: 0, resolved: 0, faults: 0, missing: 0, unaccounted: 0,
  resolvedFaults: 0, resolvedMissing: 0, resolvedUnaccounted: 0,
}

/** Faults, missing items and unaccounted items: one register, one page. */
export default function FaultsPage() {
  const confirm = useConfirm()
  const { user } = useAuth()
  // filters live in the address bar (shareable / Back-button friendly)
  const [urlState, setUrl] = useUrlParams({ kind: '', status: 'open', usability: '', q: '', page: '1' })
  const kind = oneOf(urlState.kind, KIND_VALUES, '')
  const status = oneOf(urlState.status, ['open', 'resolved', 'all'], 'open')
  const usability = kind === 'missing' || kind === 'unaccounted' ? '' : oneOf(urlState.usability, ['usable', 'unusable'], '')
  const search = urlState.q
  const page = toPage(urlState.page)
  const setKind = (v) => setUrl({ kind: v, usability: '', page: 1 })
  const setStatus = (v) => setUrl({ status: v, page: 1 })
  const setUsability = (v) => setUrl({ usability: v, page: 1 })
  const setSearch = (v) => setUrl({ q: v, page: 1 }, { replace: true })
  const setPage = (n) => setUrl({ page: n })
  const [debounced, setDebounced] = useState(urlState.q.trim())
  const [data, setData] = useState({ faults: [], total: 0, summary: EMPTY_SUMMARY })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ open: false, fault: null })
  const [resolving, setResolving] = useState(null)
  const [reopening, setReopening] = useState(null)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const load = useCallback(() => {
    return api
      .getFaults({ kind, status, usability, search: debounced, page, limit: PAGE })
      .then((r) => { setData(r); setError('') })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [kind, status, usability, debounced, page])

  useEffect(() => { setLoading(true); load() }, [load])

  const act = async (fn) => {
    setError('')
    try { await fn(); refreshFaultSummary(); await load() } catch (e) { setError(e.message) }
  }

  const s = { ...EMPTY_SUMMARY, ...data.summary }
  const go = (patch) => () => setUrl({ kind: '', status: 'open', usability: '', page: 1, ...patch })
  const cards = [
    { label: 'Open faults', value: s.faults, icon: AlertTriangle, color: 'bg-amber-500', on: go({ kind: 'fault' }) },
    { label: 'Out of service', value: s.unusable, icon: Ban, color: 'bg-red-500', on: go({ kind: 'fault', usability: 'unusable' }) },
    { label: 'Missing', value: s.missing, icon: PackageX, color: 'bg-rose-500', on: go({ kind: 'missing' }) },
    { label: 'Unaccounted', value: s.unaccounted, icon: HelpCircle, color: 'bg-violet-500', on: go({ kind: 'unaccounted' }) },
    { label: 'Resolved / returned', value: s.resolved, icon: PackageCheck, color: 'bg-emerald-500', on: go({ status: 'resolved' }) },
  ]
  const totalPages = Math.max(1, Math.ceil(data.total / PAGE))
  const filtered = !!(debounced || usability)
  const noun = { '': 'records', fault: 'faults', missing: 'missing items', unaccounted: 'unaccounted items' }[kind]
  const tabCount = { '': s.open, fault: s.faults, missing: s.missing, unaccounted: s.unaccounted }
  const reportKind = kind || 'fault'

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Faults, Missing &amp; Unaccounted</h1>
          <p className="page-subtitle hidden sm:block">
            One register for items that are <strong>faulty</strong>, <strong>missing</strong> or <strong>unaccounted for</strong>.
            Faulty items marked <em>usable</em> can still be issued; anything missing is recorded until it is found or replaced,
            then <strong>returned</strong> here, in full or in part.
          </p>
        </div>
        <button className="btn-primary w-full sm:w-auto" onClick={() => setForm({ open: true, fault: null })}>
          <Plus className="h-4 w-4" /> Report a problem
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
        {cards.map((c) => (
          <button key={c.label} type="button" onClick={c.on} className="card flex min-w-0 items-center gap-3 p-3 text-left transition hover:shadow-md sm:gap-4 sm:p-5">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl sm:h-12 sm:w-12 ${c.color}`}>
              <c.icon className="h-5 w-5 text-white sm:h-6 sm:w-6" />
            </div>
            <div className="min-w-0">
              <p className="text-xl font-bold leading-tight text-slate-900 sm:text-2xl">{c.value}</p>
              <p className="text-xs leading-tight text-slate-500 sm:text-sm">{c.label}</p>
            </div>
          </button>
        ))}
      </div>

      <div className="card">
        <div role="tablist" aria-label="Type of record" className="flex gap-1 overflow-x-auto border-b border-slate-100 px-3 pt-2 sm:px-4">
          {TABS.map(([v, l]) => {
            const on = kind === v
            return (
              <button key={v || 'all'} type="button" role="tab" aria-selected={on} onClick={() => setKind(v)}
                className={`flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${on ? 'border-primary-600 text-primary-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
                {l}
                {tabCount[v] > 0 && <span className={`rounded-full px-1.5 text-xs ${on ? 'bg-primary-100 text-primary-700' : 'bg-slate-100 text-slate-600'}`}>{tabCount[v]}</span>}
              </button>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3 sm:gap-3 sm:p-4">
          <div className="flex w-full overflow-hidden rounded-lg border border-slate-300 text-sm sm:inline-flex sm:w-auto">
            {[['open', 'Open'], ['resolved', kind === 'missing' || kind === 'unaccounted' ? 'Returned / closed' : 'Resolved'], ['all', 'All']].map(([v, l]) => (
              <button key={v} type="button" onClick={() => setStatus(v)}
                className={`flex-1 px-3 py-2 font-medium sm:flex-none sm:py-1.5 ${status === v ? 'bg-primary-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>
                {l}
              </button>
            ))}
          </div>
          {(kind === '' || kind === 'fault') && (
            <select className="input w-full sm:w-auto" aria-label="Usability" value={usability} onChange={(e) => setUsability(e.target.value)}>
              <option value="">Usable &amp; out of service</option>
              <option value="usable">Usable with fault</option>
              <option value="unusable">Out of service</option>
            </select>
          )}
          <div className="min-w-0 flex-1 basis-full sm:min-w-[200px] sm:basis-0"><SearchBar value={search} onChange={setSearch} placeholder="Search item, SKU, details, person…" /></div>
          <ServerExportButtons
            dataset="faults"
            title="Faults, missing & unaccounted register"
            withRange
            rangeLabel="Reported between"
            params={{ faultStatus: status, kind, usability, search: debounced }}
          />
        </div>

        <div className="space-y-3 p-3 sm:p-4">
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {loading ? (
            <p className="py-10 text-center text-sm text-slate-400">Loading…</p>
          ) : data.faults.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              title={status === 'open' && !filtered ? `No open ${noun}` : `No ${noun} match these filters`}
              description={status === 'open' && !filtered ? 'Everything is in good order.' : undefined}
            />
          ) : (
            data.faults.map((f) => (
              <FaultCard key={f.id} fault={f} showItem isAdmin={user?.role === 'admin'}
                onEdit={(x) => setForm({ open: true, fault: x })}
                onResolve={setResolving}
                onReopen={(x) => (x.stockReturned > 0 ? setReopening(x) : act(() => api.reopenFault(x.id)))}
                onDelete={async (x) => { if (await confirm({ title: 'Delete this record?', message: 'It is removed permanently and cannot be restored.', confirmLabel: 'Delete', tone: 'danger' })) act(() => api.deleteFault(x.id)) }} />
            ))
          )}
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      </div>

      <FaultFormModal open={form.open} fault={form.fault} defaultKind={reportKind} onClose={() => setForm({ open: false, fault: null })}
        onSaved={() => { load() }} />
      <FaultResolveModal fault={resolving} onClose={() => setResolving(null)} onSaved={() => { load() }} />
      <FaultReopenModal fault={reopening} onClose={() => setReopening(null)} onSaved={() => { load() }} />
    </div>
  )
}
