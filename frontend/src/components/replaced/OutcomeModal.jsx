import { useEffect, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { api } from '../../utils/api'
import { newRequestId } from '../../utils/bulk'
import { OUTCOMES, actionable } from '../../utils/replacedParts'
import { fmtQty } from '../../utils/units'
import { useRecipients } from '../../hooks/useRecipients'
import RecipientCombobox from '../RecipientCombobox'
import Modal from '../Modal'
import Field from '../Field'

const COPY = {
  reissued: { title: 'Reissue parts', ref: 'Job / work-order no.', note: 'The parts go back into service. They show as issued to the recipient and can be returned like any other issue.' },
  repair: { title: 'Send for repair', ref: 'Repair job no.', who: 'Repairer / workshop', note: 'The parts leave the store until you receive them back under “With repairer”.' },
  exchanged: { title: 'Exchange with supplier', ref: 'Exchange / credit note no.', who: 'Supplier / collected by', note: 'The parts leave the store. Receive any replacement through Receive Stock.' },
  disposed: { title: 'Dispose of parts', ref: 'Approval / disposal ref.', who: 'Authorised by', note: 'The parts leave the store permanently.' },
}

/**
 * Reissue / send for repair / exchange / dispose of the chosen parts. All-or-nothing.
 *   kind   which action ('' = closed)
 *   rows   register rows chosen: [{ itemId, name, sku, unit, conditions, receiptIds?, includeUnrecorded? }]
 */
export default function OutcomeModal({ kind, rows, userName, onClose, onDone }) {
  const open = !!kind
  const copy = COPY[kind] || COPY.disposed
  const { recipients, reload } = useRecipients()
  const [qty, setQty] = useState({})
  const [form, setForm] = useState({ recipient: '', department: '', reference: '', authorisedBy: '', notes: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lineErrors, setLineErrors] = useState({})
  const requestId = useRef(newRequestId())
  const set = (patch) => setForm((f) => ({ ...f, ...patch }))

  // reset only when the dialog opens (the register may refresh behind it)
  useEffect(() => {
    if (!kind) return
    setQty(Object.fromEntries(rows.map((r) => [r.itemId, String(actionable(kind, r.conditions) || '')])))
    setForm({ recipient: '', department: '', reference: '', authorisedBy: kind === 'disposed' ? userName || '' : '', notes: '' })
    setError('')
    setLineErrors({})
    requestId.current = newRequestId()
    reload()
  }, [kind]) // eslint-disable-line react-hooks/exhaustive-deps

  // a blank quantity leaves that part out
  const chosen = rows.filter((r) => String(qty[r.itemId] ?? '') !== '')
  const problem = (r) => {
    const v = String(qty[r.itemId] ?? '')
    if (v === '') return ''
    if (!(Number(v) > 0)) return 'Must be more than 0'
    const max = actionable(kind, r.conditions)
    return Number(v) > max + 1e-6 ? `Only ${fmtQty(max)} available for this` : ''
  }
  const bad = !chosen.length || chosen.some(problem) || (kind === 'reissued' && !form.recipient.trim())
  const total = chosen.reduce((n, r) => n + (Number(qty[r.itemId]) || 0), 0)

  const save = async () => {
    if (busy || bad) return
    setBusy(true)
    setError('')
    setLineErrors({})
    const body = {
      requestId: requestId.current,
      ...form,
      kind,
      lines: chosen.map((r) => ({ itemId: r.itemId, quantity: Number(qty[r.itemId]), receiptIds: r.receiptIds, includeUnrecorded: r.includeUnrecorded })),
    }
    try {
      const res = kind === 'reissued' ? await api.reissueReplacedParts(body) : await api.disposeReplacedParts(body)
      requestId.current = newRequestId()
      onDone(res)
    } catch (e) {
      const list = e.data?.lineErrors
      if (Array.isArray(list) && list.length) {
        const map = {}
        for (const le of list) if (chosen[le.index]) map[chosen[le.index].itemId] = le.message
        setLineErrors(map)
        setError(e.message)
      } else if (!e.status) {
        setError('The connection dropped, so we cannot tell whether this was saved. Press the button again – it will not be recorded twice.')
      } else {
        setError(e.message || 'Could not record this')
      }
    } finally {
      setBusy(false)
    }
  }

  const action = OUTCOMES.find((k) => k.value === kind)?.action || ''
  return (
    <Modal open={open} onClose={onClose} title={copy.title} size="lg" busy={busy}>
      <div className="space-y-4">
        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {error}
          </div>
        )}
        <p className="text-sm text-slate-500">{copy.note}</p>

        <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          {rows.map((r) => {
            const max = actionable(kind, r.conditions)
            const msg = lineErrors[r.itemId] || problem(r)
            return (
              <li key={r.itemId} className={`grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_8rem] sm:items-center ${msg ? 'bg-red-50/50' : ''}`}>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{r.name}</p>
                  <p className="text-xs text-slate-400">
                    {r.sku} · available {fmtQty(max)}{r.unit ? ` ${r.unit}` : ''}
                    {max <= 0 ? (kind === 'reissued' ? ' – assess as reusable first' : ' – assessed for something else') : ''}
                  </p>
                  {msg && <p role="alert" className="mt-0.5 text-xs font-medium text-red-600">{msg}</p>}
                </div>
                <input
                  type="number" min="0.0001" step="any" inputMode="decimal"
                  className={`input text-right ${msg ? 'input-error' : ''}`}
                  value={qty[r.itemId] ?? ''}
                  disabled={max <= 0}
                  aria-label={`Quantity of ${r.name}`}
                  onChange={(e) => { setQty({ ...qty, [r.itemId]: e.target.value }); setLineErrors(({ [r.itemId]: _d, ...rest }) => rest) }}
                />
              </li>
            )
          })}
        </ul>

        {kind === 'reissued' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Recipient" required>
              <RecipientCombobox
                value={form.recipient}
                onChange={(recipient) => set({ recipient })}
                recipients={recipients}
                onPick={(r) => setForm((f) => ({ ...f, department: r.department || f.department }))}
              />
            </Field>
            <Field label="Department" optional>
              <input className="input" value={form.department} maxLength={120} onChange={(e) => set({ department: e.target.value })} />
            </Field>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={copy.ref} optional>
            <input className="input" value={form.reference} maxLength={120} onChange={(e) => set({ reference: e.target.value })} />
          </Field>
          {copy.who && (
            <Field label={copy.who} optional>
              <input className="input" value={form.authorisedBy} maxLength={200} onChange={(e) => set({ authorisedBy: e.target.value })} />
            </Field>
          )}
        </div>
        <Field label="Notes" optional>
          <textarea className="input" rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>

        <div className="flex justify-end gap-3">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn-primary" onClick={save} disabled={busy || bad}>
            {busy ? 'Saving…' : `${action}${total ? ` (${fmtQty(total)})` : ''}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}
