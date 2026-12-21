import { useEffect, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { api } from '../../utils/api'
import { newRequestId } from '../../utils/bulk'
import { kitReissuable } from '../../utils/replacedParts'
import { fmtQty } from '../../utils/units'
import { useRecipients } from '../../hooks/useRecipients'
import RecipientCombobox from '../RecipientCombobox'
import Modal from '../Modal'
import Field from '../Field'

/**
 * Reissue kits and kit pieces that a department handed back: the kit counterpart of the "Reissue parts" dialog.
 * Only what a manager assessed as reusable can go out, taken from the record being shown; the server enforces the same rule.
 *   entries   "Kits & pieces" records chosen (as listed by /replaced-parts/kit-receipts); [] = closed
 */
export default function KitReissueModal({ entries, onClose, onDone }) {
  const open = entries.length > 0
  const { recipients, reload } = useRecipients()
  const [qty, setQty] = useState({})
  const [form, setForm] = useState({ recipient: '', department: '', reference: '', notes: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lineErrors, setLineErrors] = useState({})
  const requestId = useRef(newRequestId())
  const set = (patch) => setForm((f) => ({ ...f, ...patch }))

  // reset only when the dialog opens (the list may refresh behind it)
  useEffect(() => {
    if (!open) return
    setQty(Object.fromEntries(entries.map((e) => [e.id, String(kitReissuable(e) || '')])))
    setForm({ recipient: '', department: '', reference: '', notes: '' })
    setError('')
    setLineErrors({})
    requestId.current = newRequestId()
    reload()
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const label = (e) => (e.isPiece ? `${e.pieceName} – ${e.kitName}` : e.kitName)
  const unit = (e) => (e.isPiece ? 'pcs' : 'sets')
  const chosen = entries.filter((e) => String(qty[e.id] ?? '') !== '')
  const problem = (e) => {
    const v = String(qty[e.id] ?? '')
    if (v === '') return ''
    if (!Number.isInteger(Number(v)) || !(Number(v) > 0)) return 'Must be a whole number, more than 0'
    const max = kitReissuable(e)
    return Number(v) > max ? `Only ${fmtQty(max)} available for this` : ''
  }
  const bad = !chosen.length || chosen.some(problem) || !form.recipient.trim()
  const total = chosen.reduce((n, e) => n + (Number(qty[e.id]) || 0), 0)

  const save = async () => {
    if (busy || bad) return
    setBusy(true)
    setError('')
    setLineErrors({})
    const body = {
      requestId: requestId.current,
      ...form,
      lines: chosen.map((e) => ({ itemId: e.itemId, componentId: e.isPiece ? e.componentId : undefined, quantity: Number(qty[e.id]), receiptIds: [e.id] })),
    }
    try {
      const res = await api.reissueReplacedKits(body)
      requestId.current = newRequestId()
      onDone(res)
    } catch (e) {
      const list = e.data?.lineErrors
      if (Array.isArray(list) && list.length) {
        const map = {}
        for (const le of list) if (chosen[le.index]) map[chosen[le.index].id] = le.message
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

  return (
    <Modal open={open} onClose={onClose} title="Reissue kits and pieces" size="lg" busy={busy}>
      <div className="space-y-4">
        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {error}
          </div>
        )}
        <p className="text-sm text-slate-500">
          The kits and pieces go back into service. They show as issued to the recipient and can be returned like any other issue. Only what a manager assessed as reusable can be reissued.
        </p>

        <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          {entries.map((e) => {
            const max = kitReissuable(e)
            const msg = lineErrors[e.id] || problem(e)
            return (
              <li key={e.id} className={`grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_8rem] sm:items-center ${msg ? 'bg-red-50/50' : ''}`}>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{label(e)}</p>
                  <p className="text-xs text-slate-400">
                    {e.sku} · from {e.department || 'an unrecorded department'} · available {fmtQty(max)} {unit(e)}
                    {max <= 0 ? (e.itemHold ? ' – the kit is on hold' : ' – assess as reusable first') : ''}
                  </p>
                  {msg && <p role="alert" className="mt-0.5 text-xs font-medium text-red-600">{msg}</p>}
                </div>
                <input
                  type="number" min="1" step="1" inputMode="numeric"
                  className={`input text-right ${msg ? 'input-error' : ''}`}
                  value={qty[e.id] ?? ''}
                  disabled={max <= 0}
                  aria-label={`Quantity of ${label(e)}`}
                  onChange={(ev) => { setQty({ ...qty, [e.id]: ev.target.value }); setLineErrors(({ [e.id]: _d, ...rest }) => rest) }}
                />
              </li>
            )
          })}
        </ul>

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
        <Field label="Job / work-order no." optional>
          <input className="input" value={form.reference} maxLength={120} onChange={(e) => set({ reference: e.target.value })} />
        </Field>
        <Field label="Notes" optional>
          <textarea className="input" rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>

        <div className="flex justify-end gap-3">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn-primary" onClick={save} disabled={busy || bad}>
            {busy ? 'Saving…' : `Reissue${total ? ` (${fmtQty(total)})` : ''}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}
