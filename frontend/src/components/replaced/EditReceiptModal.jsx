import { useEffect, useState } from 'react'
import { api } from '../../utils/api'
import Modal from '../Modal'
import Field from '../Field'
import DateInput from '../DateInput'
import { localToday } from '../../utils/eventPeriod'

/** Admin: fill in who an earlier receipt came from. Changes descriptive text only – never quantities or stock. */
export default function EditReceiptModal({ batch, itemName, departments, onClose, onSaved }) {
  const [f, setF] = useState({ department: '', equipment: '', reference: '', handedBy: '', receivedAt: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (batch) {
      setF({ department: batch.department || '', equipment: batch.equipment || '', reference: batch.reference || '', handedBy: batch.handedBy || '', receivedAt: batch.receivedAt ? batch.receivedAt.slice(0, 10) : '' })
      setError('')
    }
  }, [batch])
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))
  const save = async (e) => {
    e.preventDefault()
    if (!f.department.trim()) return setError('Enter the department the parts came from')
    setBusy(true)
    try {
      const orig = batch.receivedAt ? batch.receivedAt.slice(0, 10) : ''
      // the date is sent only if it was changed, so the receipt keeps its exact time otherwise
      await api.updateReplacedReceipt(batch.id, { ...f, receivedAt: f.receivedAt !== orig ? f.receivedAt : undefined })
      onSaved()
    } catch (err) {
      setError(err.message || 'Could not save')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open={!!batch} onClose={onClose} title="Complete receipt details" busy={busy}>
      <form onSubmit={save} className="space-y-4" noValidate>
        <p className="text-sm text-slate-500">
          {itemName}: only the details below change – the quantity and stock stay exactly as they are.
        </p>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <Field label="Department" required>
          <input className="input" list="edit-receipt-depts" value={f.department} maxLength={120} onChange={set('department')} autoFocus />
        </Field>
        <datalist id="edit-receipt-depts">{departments.map((d) => <option key={d} value={d} />)}</datalist>
        <Field label="Equipment" optional><input className="input" value={f.equipment} maxLength={160} onChange={set('equipment')} /></Field>
        <Field label="Work order / reference" optional><input className="input" value={f.reference} maxLength={120} onChange={set('reference')} /></Field>
        <Field label="Handed in by" optional><input className="input" value={f.handedBy} maxLength={200} onChange={set('handedBy')} /></Field>
        <Field label="Date received" optional hint="Correct it if the parts were really handed in on another day; the waiting time follows it">
          <DateInput className="input" max={localToday()} value={f.receivedAt} onChange={set('receivedAt')} />
        </Field>
        <div className="flex justify-end gap-3">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save details'}</button>
        </div>
      </form>
    </Modal>
  )
}
