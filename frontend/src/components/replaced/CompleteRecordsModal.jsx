import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { api } from '../../utils/api'
import { newRequestId } from '../../utils/bulk'
import { NO_DEPARTMENT_LABEL } from '../../utils/replacedParts'
import { fmtQty } from '../../utils/units'
import Modal from '../Modal'
import DateInput from '../DateInput'
import { localToday } from '../../utils/eventPeriod'

/**
 * Admin: fill in the records of every part that has no department yet, in one go.
 * Two kinds of row:
 *   - an earlier receipt booked without a department  -> its details are completed
 *   - stock on the shelf with NO receipt at all        -> a record is added for it (the stock figure is NOT changed)
 * Rows left without a department are skipped, so it can be done a few at a time.
 */
export default function CompleteRecordsModal({ open, departments, onClose, onSaved }) {
  const [rows, setRows] = useState(null)
  const [vals, setVals] = useState({})
  const [fillAll, setFillAll] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [rowErrors, setRowErrors] = useState({})
  const requestId = useRef(newRequestId())
  const listId = 'complete-records-depts'

  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    setRows(null); setVals({}); setFillAll(''); setError(''); setLoadError(''); setRowErrors({})
    requestId.current = newRequestId()
    ;(async () => {
      try {
        const out = []
        for (let p = 1; ; p++) {
          const r = await api.getReplacedParts({ page: p, limit: 200 })
          for (const it of r.items) {
            for (const b of it.batches) {
              if (!b.department) out.push({ key: b.id, kind: 'receipt', receiptId: b.id, name: it.name, sku: it.sku, unit: it.unit, qty: b.remaining, note: `Received ${b.receivedAt ? b.receivedAt.slice(0, 10) : ''}`, date: b.receivedAt ? b.receivedAt.slice(0, 10) : '', equipment: b.equipment || '', reference: b.reference || '', handedBy: b.handedBy || '' })
            }
            if (it.unrecorded > 0) out.push({ key: `u-${it.itemId}`, kind: 'opening', itemId: it.itemId, name: it.name, sku: it.sku, unit: it.unit, qty: it.unrecorded, note: 'No receipt on record', date: '', equipment: '', reference: '', handedBy: '' })
          }
          if (p * 200 >= r.total) break
        }
        if (cancelled) return
        setRows(out)
        setVals(Object.fromEntries(out.map((r) => [r.key, { department: '', equipment: r.equipment, reference: r.reference, handedBy: r.handedBy, date: r.date, qty: String(r.qty) }])))
      } catch (e) {
        if (!cancelled) setLoadError(e.message || 'Could not load the parts')
      }
    })()
    return () => { cancelled = true }
  }, [open])

  const set = (key, patch) => { setVals((v) => ({ ...v, [key]: { ...v[key], ...patch } })); setRowErrors(({ [key]: _x, ...rest }) => rest) }
  const filled = useMemo(() => (rows || []).filter((r) => vals[r.key]?.department.trim()), [rows, vals])

  const applyAll = () => {
    const d = fillAll.trim()
    if (!d) return
    setVals((v) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.department.trim() ? x : { ...x, department: d }])))
  }

  const save = async () => {
    if (busy || !filled.length) return
    const entries = filled.map((r) => {
      const v = vals[r.key]
      const base = { department: v.department, equipment: v.equipment, reference: v.reference, handedBy: v.handedBy }
      // a date is sent only when it was set or changed, so an untouched receipt keeps its exact time
      const dateChanged = v.date && v.date !== r.date
      if (r.kind === 'receipt') return { receiptId: r.receiptId, ...base, ...(dateChanged ? { receivedAt: v.date } : {}) }
      return { itemId: r.itemId, quantity: Number(v.qty), ...base, ...(v.date ? { receivedAt: v.date } : {}) }
    })
    setBusy(true); setError(''); setRowErrors({})
    try {
      const res = await api.completeReplacedRecords({ requestId: requestId.current, entries })
      requestId.current = newRequestId()
      onSaved(res)
    } catch (e) {
      const list = e.data?.lineErrors
      if (Array.isArray(list) && list.length) {
        const map = {}
        for (const le of list) if (filled[le.index]) map[filled[le.index].key] = le.message
        setRowErrors(map)
        setError(e.message)
      } else if (!e.status) setError('The connection dropped, so we cannot tell whether this was saved. Press Save again – it will not be recorded twice.')
      else setError(e.message || 'Could not save')
    } finally { setBusy(false) }
  }

  return (
    <Modal open={open} onClose={onClose} title="Complete records" size="lg" busy={busy}>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          Fill in where parts came from. Only rows with a department are saved, so you can do a few at a time.
          Quantities and stock never change here; for parts with no receipt, a record is added for the stock already in the store.
        </p>
        {error && <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {error}</div>}
        {loadError && <p role="alert" className="text-sm text-red-600">{loadError}</p>}
        {!rows && !loadError && <p className="py-8 text-center text-sm text-slate-400">Loading…</p>}
        {rows && rows.length === 0 && <p className="py-8 text-center text-sm text-slate-500">Every part already has its details. Nothing to complete.</p>}
        {rows && rows.length > 0 && (
          <>
            <datalist id={listId}>{departments.map((d) => <option key={d} value={d} />)}</datalist>
            <div className="flex flex-wrap items-end gap-2 rounded-lg bg-slate-50 p-3">
              <div className="min-w-[180px] flex-1">
                <label className="mb-1 block text-xs font-medium text-slate-600">Same department for every blank row</label>
                <input className="input" list={listId} value={fillAll} maxLength={120} onChange={(e) => setFillAll(e.target.value)} placeholder="e.g. Generator" />
              </div>
              <button type="button" className="btn-secondary" onClick={applyAll} disabled={!fillAll.trim()}>Apply</button>
            </div>
            <ul className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
              {rows.map((r) => {
                const v = vals[r.key]
                const msg = rowErrors[r.key]
                return (
                  <li key={r.key} className={`rounded-lg border p-3 ${msg ? 'border-red-300 bg-red-50/40' : v.department.trim() ? 'border-primary-200 bg-primary-50/30' : 'border-slate-200'}`}>
                    <p className="text-sm font-medium">{r.name}</p>
                    <p className="text-xs text-slate-400">{r.sku} · {r.kind === 'receipt' ? `${fmtQty(r.qty)} ${r.unit || ''} · ${r.note}` : `${r.note} (${NO_DEPARTMENT_LABEL})`}</p>
                    {msg && <p role="alert" className="mt-1 text-xs font-medium text-red-600">{msg}</p>}
                    <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      <input className="input" list={listId} placeholder="Department *" aria-label={`Department for ${r.name}`} value={v.department} maxLength={120} onChange={(e) => set(r.key, { department: e.target.value })} />
                      <input className="input" placeholder="Equipment" aria-label="Equipment" value={v.equipment} maxLength={160} onChange={(e) => set(r.key, { equipment: e.target.value })} />
                      <input className="input" placeholder="Work order / reference" aria-label="Reference" value={v.reference} maxLength={120} onChange={(e) => set(r.key, { reference: e.target.value })} />
                      <input className="input" placeholder="Handed in by" aria-label="Handed in by" value={v.handedBy} maxLength={200} onChange={(e) => set(r.key, { handedBy: e.target.value })} />
                      <label className="flex items-center gap-2 text-xs text-slate-500">Received
                        <DateInput className="input" max={localToday()} value={v.date} aria-label={`Date received for ${r.name}`} onChange={(e) => set(r.key, { date: e.target.value })} />
                      </label>
                      {r.kind === 'opening' && (
                        <label className="flex items-center gap-2 text-xs text-slate-500">Quantity
                          <input type="number" min="0.0001" max={r.qty} step="any" className="input" value={v.qty} onChange={(e) => set(r.key, { qty: e.target.value })} />
                        </label>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          </>
        )}
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-slate-400">{rows ? `${filled.length} of ${rows.length} ready to save` : ''}</span>
          <div className="flex gap-3">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="button" className="btn-primary" onClick={save} disabled={busy || !filled.length}>{busy ? 'Saving…' : `Save ${filled.length || ''} record${filled.length === 1 ? '' : 's'}`}</button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
