import ColumnPicker from '../components/ColumnPicker'
import { useColumnChoice } from '../hooks/useColumnChoice'
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ClipboardCheck, Plus, EyeOff } from 'lucide-react'
import { api } from '../utils/api'
import { usePermissions } from '../hooks/usePermissions'
import { useInventory } from '../context/InventoryContext'
import Modal from '../components/Modal'
import Field from '../components/Field'
import EmptyState from '../components/EmptyState'
import { STATUS_LABEL, STATUS_STYLE, dayLabel, defaultCountDate, todayLocal } from '../utils/stockCount'

const COLUMNS = [
  { key: 'count', label: 'Count', locked: true },
  { key: 'date', label: 'Date' },
  { key: 'status', label: 'Status' },
  { key: 'items', label: 'Items counted' },
  { key: 'diff', label: 'Differences' },
  { key: 'adjusted', label: 'Adjusted' },
  { key: 'by', label: 'By' },
]

export default function StockCountsPage() {
  const cols = useColumnChoice('stock_counts', COLUMNS)
  const { canManage: canApprove, canOperateStock } = usePermissions()
  const navigate = useNavigate()
  const { categories = [] } = useInventory() || {}
  const [counts, setCounts] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ name: '', countDate: defaultCountDate(), blind: true, category: '', notes: '' })
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')

  const load = useCallback(() => {
    return api.getStockCounts().then((r) => { setCounts(r.counts); setError('') }).catch((e) => setError(e.message)).finally(() => setLoading(false))
  }, [])
  useEffect(() => { load() }, [load])

  const active = counts.find((c) => c.status === 'open' || c.status === 'submitted')

  const start = async (e) => {
    e.preventDefault()
    setBusy(true)
    setFormError('')
    try {
      const r = await api.startStockCount({ ...form, category: form.category || undefined, name: form.name || undefined, notes: form.notes || undefined })
      navigate(`/stock-count/${r.count.id}`)
    } catch (err) {
      setFormError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Stock Count</h1>
          <p className="page-subtitle">
            Count what is physically in store, review the differences, give each one a reason, and a manager approves
            the adjustments. Stock out on issue is not part of the count.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ColumnPicker columns={COLUMNS} visible={cols.visible} onChange={cols.setVisible} onReset={cols.reset} onSelectAll={cols.selectAll} />
          {!active && canOperateStock && (
            <button className="btn-primary" onClick={() => { setFormError(''); setOpen(true) }}>
              <Plus className="h-4 w-4" /> Start a count
            </button>
          )}
        </div>
      </div>

      {error && <div role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      {active && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <span>
            <strong>{active.name}</strong> is {active.status === 'open' ? 'being counted' : 'waiting for review'} – {active.countedLines} of {active.totalLines} items counted.
          </span>
          <Link to={`/stock-count/${active.id}`} className="btn-primary">Continue</Link>
        </div>
      )}

      <div className="card overflow-hidden">
        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading…</div>
        ) : counts.length === 0 ? (
          <EmptyState icon={ClipboardCheck} title="No stock counts yet" description="Start one at month end to compare the shelves with the system." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-clean table-stack w-full text-sm">
              <thead>
                <tr>
                  <th className="text-left">Count</th>
                  {cols.show('date') && (
                    <th className="text-left">Date</th>
                  )}
                  {cols.show('status') && (
                    <th className="text-left">Status</th>
                  )}
                  {cols.show('items') && (
                    <th className="text-right">Items</th>
                  )}
                  {cols.show('diff') && (
                    <th className="text-right">Differences</th>
                  )}
                  {cols.show('adjusted') && (
                    <th className="text-right">Adjusted</th>
                  )}
                  {cols.show('by') && (
                    <th className="text-left">By</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {counts.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3">
                      <Link to={`/stock-count/${c.id}`} className="font-medium text-primary-700 hover:underline">{c.name}</Link>
                      {c.category && <span className="ml-2 text-xs text-slate-500">{c.category} only</span>}
                    </td>
                    {cols.show('date') && (
                      <td className="whitespace-nowrap px-4 py-3">{dayLabel(c.countDate)}</td>
                    )}
                    {cols.show('status') && (
                      <td className="px-4 py-3"><span className={`badge ${STATUS_STYLE[c.status]}`}>{STATUS_LABEL[c.status]}</span></td>
                    )}
                    {cols.show('items') && (
                      <td className="px-4 py-3 text-right tabular-nums">{c.countedLines}/{c.totalLines}</td>
                    )}
                    {cols.show('diff') && (
                      <td className="px-4 py-3 text-right tabular-nums">{c.varianceLines ?? <span className="text-slate-400" title="Hidden while a blind count is in progress">–</span>}</td>
                    )}
                    {cols.show('adjusted') && (
                      <td className="px-4 py-3 text-right tabular-nums">{c.status === 'closed' ? c.adjustedLines : ''}</td>
                    )}
                    {cols.show('by') && (
                      <td className="px-4 py-3 text-slate-600">{c.closedBy || c.submittedBy || c.startedBy}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title="Start a stock count" size="md" busy={busy}>
        <form onSubmit={start} className="space-y-4">
          {formError && <div role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{formError}</div>}
          <Field label="Name" optional hint="Leave blank to name it after the month, e.g. “Stock count – November 2026”.">
            <input className="input" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Count date" hint="The day the stock is counted, normally the last day of the month.">
            <input type="date" className="input" required max={todayLocal()} value={form.countDate} onChange={(e) => setForm({ ...form, countDate: e.target.value })} />
          </Field>
          <Field label="Items to count" optional hint="All items of this site, or one category (e.g. a cycle count).">
            <select className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="">All items</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={form.blind} onChange={(e) => setForm({ ...form, blind: e.target.checked })} />
            <span>
              <span className="flex items-center gap-1 font-medium"><EyeOff className="h-4 w-4" aria-hidden="true" /> Blind count (recommended)</span>
              <span className="text-slate-500">Counters do not see the system quantity, so they count what is really on the shelf. Differences appear once the count is submitted.</span>
            </span>
          </label>
          <Field label="Notes" optional>
            <input className="input" value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
          <p className="text-xs text-slate-500">
            Tip: record any receipts and issues up to the count date first, and avoid issuing while counting. Anything that moves after an item is counted is kept; only the difference is adjusted.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
            <button className="btn-primary" disabled={busy}>{busy ? 'Starting…' : 'Start counting'}</button>
          </div>
        </form>
      </Modal>
      {!canApprove && <p className="text-xs text-slate-500">Differences are approved by a manager.</p>}
      {!canOperateStock && <p className="text-xs text-slate-500">Counts are taken by staff or an administrator; you review and approve them once submitted.</p>}
    </div>
  )
}
