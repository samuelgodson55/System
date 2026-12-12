import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { format } from 'date-fns'
import { ChevronDown, ChevronRight, History, ScrollText, ShieldAlert, X } from 'lucide-react'
import { api } from '../utils/api'
import { useUrlParams, toPage } from '../hooks/useUrlParams'
import { usePageTitle } from '../hooks/usePageTitle'
import { formatDateTime } from '../utils/format'
import ServerExportButtons from '../components/ServerExportButtons'
import SearchBar from '../components/SearchBar'
import DateInput from '../components/DateInput'
import Pagination from '../components/Pagination'
import EmptyState from '../components/EmptyState'
import { RowsSkeleton } from '../components/Skeleton'

const PAGE_SIZE = 25
const DEFAULTS = { from: '', to: '', category: '', action: '', actor: '', outcome: '', q: '', entityType: '', entityId: '', page: '1' }

const ROLE_STYLE = {
  admin: 'bg-violet-100 text-violet-800',
  manager: 'bg-sky-100 text-sky-800',
  staff: 'bg-slate-100 text-slate-700',
}
const AREA_STYLE = {
  users: 'bg-violet-50 text-violet-700 ring-violet-200',
  sites: 'bg-teal-50 text-teal-700 ring-teal-200',
  items: 'bg-blue-50 text-blue-700 ring-blue-200',
  catalogue: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  events: 'bg-pink-50 text-pink-700 ring-pink-200',
  stock: 'bg-orange-50 text-orange-700 ring-orange-200',
  counts: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  people: 'bg-cyan-50 text-cyan-700 ring-cyan-200',
  faults: 'bg-amber-50 text-amber-800 ring-amber-200',
  settings: 'bg-slate-50 text-slate-700 ring-slate-200',
  backups: 'bg-rose-50 text-rose-700 ring-rose-200',
}

/** Records that still exist can be opened; a deletion points at nothing. */
const recordLink = (e) => {
  if (!e.entityId || e.action.endsWith('.deleted')) return null
  if (e.entityType === 'item') return `/inventory/${e.entityId}`
  if (e.entityType === 'event') return `/events/${e.entityId}`
  if (e.entityType === 'count') return `/stock-count/${e.entityId}`
  return null
}

const humanKey = (k) => {
  const t = String(k).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

const show = (v) => (v === null || v === undefined || v === '' ? '(empty)' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v))

/** details: primitives as text, lists of objects as a small table, anything else as its JSON. */
function DetailValue({ value }) {
  if (Array.isArray(value) && value.length && value.every((r) => r && typeof r === 'object' && !Array.isArray(r))) {
    const cols = [...new Set(value.flatMap((r) => Object.keys(r)))]
    return (
      <div className="mt-1 max-h-64 overflow-auto rounded-lg border border-slate-200">
        <table className="min-w-full text-xs">
          <thead className="bg-slate-50 text-left text-slate-500">
            <tr>{cols.map((c) => <th key={c} className="px-2 py-1 font-medium">{humanKey(c)}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {value.map((r, i) => (
              <tr key={i}>{cols.map((c) => <td key={c} className="px-2 py-1 text-slate-700">{show(r[c])}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  if (Array.isArray(value)) return <span>{value.map(show).join(', ') || '(none)'}</span>
  if (value && typeof value === 'object') return <code className="break-all text-xs">{JSON.stringify(value)}</code>
  return <span>{show(value)}</span>
}

function EntryDetail({ e, onFocusRecord }) {
  const changes = e.changes ? Object.entries(e.changes) : []
  const details = e.details ? Object.entries(e.details).filter(([, v]) => v !== null && v !== undefined && v !== '') : []
  return (
    <div className="space-y-3 border-t border-slate-100 bg-slate-50/60 px-4 py-3 text-sm">
      {changes.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">What changed</p>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="table-stack min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr><th className="px-3 py-1.5 font-medium">Field</th><th className="px-3 py-1.5 font-medium">Before</th><th className="px-3 py-1.5 font-medium">After</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {changes.map(([field, c]) => (
                  <tr key={field}>
                    <td className="px-3 py-1.5 font-medium text-slate-700">{field}</td>
                    <td className="px-3 py-1.5 text-red-700 [overflow-wrap:anywhere]">{show(c?.from)}</td>
                    <td className="px-3 py-1.5 text-emerald-700 [overflow-wrap:anywhere]">{show(c?.to)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {details.length > 0 && (
        <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[max-content_1fr]">
          {details.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-slate-500">{humanKey(k)}</dt>
              <dd className="min-w-0 text-slate-800 [overflow-wrap:anywhere]"><DetailValue value={v} /></dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500">
        <span>{formatDateTime(e.at)}{e.actor.username ? ` · @${e.actor.username}` : ''}</span>
        {e.siteName && <span>Site: {e.siteName}</span>}
        {e.ip && <span>From {e.ip}</span>}
        <span className="font-mono">#{e.id.slice(0, 8)}</span>
        {e.entityType && e.entityId && (
          <button type="button" className="font-medium text-primary-700 hover:underline" onClick={() => onFocusRecord(e)}>
            All changes to this record
          </button>
        )}
      </div>
      {e.userAgent && <p className="truncate text-xs text-slate-400" title={e.userAgent}>{e.userAgent}</p>}
    </div>
  )
}

export default function AuditLogPage() {
  usePageTitle('Audit Log')
  const [p, setParams] = useUrlParams(DEFAULTS)
  const [meta, setMeta] = useState(null)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(() => new Set())
  const [search, setSearch] = useState(p.q)
  const page = toPage(p.page)
  const today = format(new Date(), 'yyyy-MM-dd')

  useEffect(() => {
    api.getAuditMeta().then(setMeta).catch(() => setMeta({ categories: [], actions: [], actors: [] }))
  }, [])

  // typing in the search box updates the address bar after a short pause
  useEffect(() => {
    if (search === p.q) return undefined
    const t = setTimeout(() => setParams({ q: search, page: 1 }, { replace: true }), 300)
    return () => clearTimeout(t)
  }, [search]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setSearch(p.q), [p.q])

  const filters = useMemo(
    () => ({
      from: p.from || undefined, to: p.to || undefined, category: p.category || undefined, action: p.action || undefined,
      actor: p.actor || undefined, outcome: p.outcome || undefined, search: p.q || undefined,
      entityType: p.entityType || undefined, entityId: p.entityId || undefined,
    }),
    [p.from, p.to, p.category, p.action, p.actor, p.outcome, p.q, p.entityType, p.entityId]
  )

  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    api
      .getAuditLog({ ...filters, page, limit: PAGE_SIZE })
      .then((res) => live && setData(res))
      .catch((e) => live && (setData(null), setError(e.message || 'Could not load the audit log')))
      .finally(() => live && setLoading(false))
    return () => { live = false }
  }, [filters, page])

  const set = (patch) => { setOpen(new Set()); setParams({ ...patch, page: 1 }) }
  const actionsInArea = (meta?.actions || []).filter((a) => !p.category || a.category === p.category)
  const hasFilters = Object.keys(filters).some((k) => filters[k])
  const total = data?.total || 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const entries = data?.entries || []
  const days = (n) => format(new Date(Date.now() - (n - 1) * 86400000), 'yyyy-MM-dd')
  const presets = [
    { label: 'Today', from: today, to: today },
    { label: '7 days', from: days(7), to: today },
    { label: '30 days', from: days(30), to: today },
    { label: 'All time', from: '', to: '' },
  ]
  const toggle = (id) => setOpen((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const focusRecord = (e) => set({ entityType: e.entityType, entityId: e.entityId })

  return (
    <div className="space-y-5">
      <header className="page-header">
        <div className="min-w-0">
          <h1 className="page-title">Audit log</h1>
          <p className="page-subtitle">
            Who changed what, and when: privileged changes by administrators and managers, such as edits, deletions and approvals. Entries are written as the change
            happens and can never be edited or deleted.
          </p>
        </div>
        <div className="page-actions">
          <ServerExportButtons
            dataset="audit-log"
            title="audit log"
            params={filters}
            disabled={!total}
          />
        </div>
      </header>

      <section className="card space-y-4 p-4" aria-label="Filters">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:gap-6">
          <div>
            <p className="mb-1 text-xs font-medium text-slate-500">Period</p>
            <div className="inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-slate-100 p-1" role="group" aria-label="Period presets">
              {presets.map((x) => {
                const active = p.from === x.from && p.to === x.to
                return (
                  <button
                    key={x.label} type="button" aria-pressed={active} onClick={() => set({ from: x.from, to: x.to })}
                    className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors ${active ? 'bg-white text-primary-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    {x.label}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="grid max-w-md grid-cols-[1fr_auto_1fr] items-end gap-2">
            <div>
              <p className="mb-1 text-xs font-medium text-slate-500">From</p>
              <DateInput aria-label="From" value={p.from} max={p.to || today} onChange={(e) => set({ from: e.target.value })} />
            </div>
            <span className="pb-2 text-slate-300" aria-hidden="true">→</span>
            <div>
              <p className="mb-1 text-xs font-medium text-slate-500">To</p>
              <DateInput aria-label="To" value={p.to} min={p.from || undefined} max={today} onChange={(e) => set({ to: e.target.value })} />
            </div>
          </div>
          {hasFilters && (
            <button type="button" className="inline-flex items-center gap-1 self-start rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 lg:self-end" onClick={() => { setSearch(''); set({ ...DEFAULTS }) }}>
              <X className="h-3.5 w-3.5" /> Clear all
            </button>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="al-area" className="mb-1 block text-xs font-medium text-slate-500">Area</label>
            <select id="al-area" className="input" value={p.category} onChange={(e) => set({ category: e.target.value, action: '' })}>
              <option value="">All areas</option>
              {(meta?.categories || []).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="al-action" className="mb-1 block text-xs font-medium text-slate-500">What was done</label>
            <select id="al-action" className="input" value={p.action} onChange={(e) => set({ action: e.target.value })}>
              <option value="">Any action</option>
              {actionsInArea.map((a) => <option key={a.action} value={a.action}>{a.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="al-who" className="mb-1 block text-xs font-medium text-slate-500">Who</label>
            <select id="al-who" className="input" value={p.actor} onChange={(e) => set({ actor: e.target.value })}>
              <option value="">Anyone</option>
              {(meta?.actors || []).map((a) => <option key={a.id} value={a.id}>{a.name || a.username} ({a.role})</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="al-outcome" className="mb-1 block text-xs font-medium text-slate-500">Outcome</label>
            <select id="al-outcome" className="input" value={p.outcome} onChange={(e) => set({ outcome: e.target.value })}>
              <option value="">Everything</option>
              <option value="success">Completed</option>
              <option value="failure">Failed attempts only</option>
            </select>
          </div>
          <div>
            <span className="mb-1 block text-xs font-medium text-slate-500">Search</span>
            <SearchBar value={search} onChange={setSearch} placeholder="Person, item, wording…" ariaLabel="Search the audit log" />
          </div>
        </div>
        {p.entityId && (
          <p className="flex flex-wrap items-center gap-2 rounded-lg bg-primary-50 px-3 py-2 text-sm text-primary-800">
            <History className="h-4 w-4" /> Showing the history of one {p.entityType || 'record'}.
            <button type="button" className="font-medium underline" onClick={() => set({ entityType: '', entityId: '' })}>Show everything</button>
          </p>
        )}
      </section>

      <section className="card overflow-hidden" aria-live="polite">
        <div className="card-header">
          <h2 className="card-title">{loading && !data ? 'Loading…' : `${total.toLocaleString()} ${total === 1 ? 'entry' : 'entries'}`}</h2>
          <p className="text-xs text-slate-500">Newest first</p>
        </div>
        {error ? (
          <div className="m-4 flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          </div>
        ) : loading && !data ? (
          <div className="p-4"><RowsSkeleton rows={8} /></div>
        ) : !entries.length ? (
          <EmptyState
            icon={ScrollText}
            title={hasFilters ? 'Nothing matches these filters' : 'No changes recorded yet'}
            description={hasFilters ? 'Try a wider period or clear a filter.' : 'Changes made by administrators and managers will appear here.'}
          />
        ) : (
          <ul className={`divide-y divide-slate-100 transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {entries.map((e) => {
              const isOpen = open.has(e.id)
              const link = recordLink(e)
              const failed = e.outcome === 'failure'
              return (
                <li key={e.id} className={failed ? 'bg-red-50/40' : ''}>
                  <button
                    type="button" aria-expanded={isOpen} onClick={() => toggle(e.id)}
                    className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500"
                  >
                    {isOpen ? <ChevronDown className="mt-1 h-4 w-4 shrink-0 text-slate-400" /> : <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-slate-400" />}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-medium text-slate-900">{e.actor.name || e.actor.username || 'Unknown'}</span>
                        {e.actor.role && <span className={`badge ${ROLE_STYLE[e.actor.role] || ROLE_STYLE.staff}`}>{e.actor.role}</span>}
                        <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${AREA_STYLE[e.category] || AREA_STYLE.settings}`}>{e.categoryLabel}</span>
                        {failed && <span className="badge bg-red-100 text-red-800">Failed</span>}
                        <span className="text-xs text-slate-500">{formatDateTime(e.at)}</span>
                      </div>
                      <p className="mt-1 text-sm text-slate-700 [overflow-wrap:anywhere]">{e.summary}</p>
                    </div>
                  </button>
                  {isOpen && (
                    <>
                      <EntryDetail e={e} onFocusRecord={focusRecord} />
                      {link && (
                        <div className="border-t border-slate-100 bg-slate-50/60 px-4 pb-3">
                          <Link to={link} className="card-link">Open {e.entityLabel || 'record'}</Link>
                        </div>
                      )}
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <div className="px-4 pb-4">
          <Pagination page={page} totalPages={totalPages} onPageChange={(n) => { setOpen(new Set()); setParams({ page: n }) }} />
        </div>
      </section>
    </div>
  )
}
