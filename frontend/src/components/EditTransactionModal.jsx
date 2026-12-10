import { useEffect, useState } from 'react'
import { api } from '../utils/api'
import Modal, { useModalDirty } from './Modal'
import Field from './Field'

/**
 * Admin: edit descriptive fields on a ledger line.
 * Quantity, type, item and stock are never changed – only labels / notes / who / where.
 */
export default function EditTransactionModal({ txn, item, events = [], departments = [], onClose, onSaved }) {
  const [f, setF] = useState({
    recipient: '',
    department: '',
    vendor: '',
    notes: '',
    source: '',
    equipment: '',
    reference: '',
    counterparty: '',
    eventId: '',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dirty, setDirty] = useState(false)

  useEffect(() => {
    if (!txn) return
    setF({
      recipient: txn.recipient || '',
      department: txn.department || '',
      vendor: txn.vendor || '',
      notes: txn.notes || '',
      source: txn.source || '',
      equipment: txn.equipment || '',
      reference: txn.reference || '',
      counterparty: txn.counterparty || '',
      eventId: txn.eventId || '',
    })
    setError('')
    setDirty(false)
  }, [txn])

  useModalDirty(dirty)

  if (!txn) return null

  const set = (k) => (e) => {
    setF((x) => ({ ...x, [k]: e.target.value }))
    setDirty(true)
  }

  const isDisposal = ['disposed', 'exchanged', 'repair'].includes(txn.source) // no recipient
  const isRegisterLine = isDisposal || ['department', 'repaired', 'reissued'].includes(txn.source) // recovered-parts register lines keep their source
  const isIssueOrReturn = (txn.type === 'issue' || txn.type === 'return') && !isDisposal
  const isReceive = txn.type === 'receive'

  const save = async (e) => {
    e.preventDefault()
    if (isIssueOrReturn && !f.recipient.trim()) {
      return setError('Issue and return entries need a recipient')
    }
    setBusy(true)
    setError('')
    try {
      const body = {
        ...(isDisposal ? {} : { recipient: f.recipient.trim() || null }),
        department: f.department.trim() || null,
        vendor: f.vendor.trim() || null,
        notes: f.notes.trim() || null,
        ...(isRegisterLine ? {} : { source: f.source.trim() || null }),
        equipment: f.equipment.trim() || null,
        reference: f.reference.trim() || null,
        counterparty: f.counterparty.trim() || null,
        eventId: f.eventId || null,
      }
      await api.updateTransaction(txn.id, body)
      setDirty(false)
      onSaved?.()
      onClose?.()
    } catch (err) {
      setError(err.message || 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  const typeLabel = txn.type === 'receive' ? 'receipt' : txn.type === 'issue' ? 'issue' : 'return'
  const qtyLabel = `${txn.unitQuantity}${item?.itemType === 'kit' ? (txn.componentId ? ' pcs' : ' sets') : ''}`

  return (
    <Modal open={!!txn} onClose={onClose} title={`Edit ${typeLabel} details`} busy={busy} dirty={dirty} size="md">
      <form onSubmit={save} className="space-y-4" noValidate>
        <p className="text-sm text-slate-500">
          {item?.name || 'Item'}: only the details below change. The quantity ({qtyLabel}) and stock stay exactly as they are.
          To correct a wrong quantity or the wrong item, delete this entry (stock is put back) and record a new one.
        </p>
        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        {!isDisposal && (isIssueOrReturn || f.recipient) && (
          <Field label="Recipient" required={isIssueOrReturn}>
            <input className="input" value={f.recipient} maxLength={200} onChange={set('recipient')} autoFocus={!isReceive} />
          </Field>
        )}

        <Field label="Department" optional={txn.source !== 'department'} required={txn.source === 'department'}>
          <input className="input" list="edit-txn-depts" value={f.department} maxLength={120} onChange={set('department')} />
        </Field>
        <datalist id="edit-txn-depts">
          {departments.map((d) => (
            <option key={d} value={d} />
          ))}
        </datalist>

        {isReceive && (
          <Field label="Vendor / source" optional>
            <input className="input" value={f.vendor} maxLength={200} onChange={set('vendor')} autoFocus />
          </Field>
        )}

        {!isRegisterLine && (
          <Field label="Source code" optional hint="e.g. purchase, transfer">
            <input className="input" value={f.source} maxLength={30} onChange={set('source')} />
          </Field>
        )}

        {events.length > 0 && (
          <Field label="Event" optional>
            <select className="input" value={f.eventId} onChange={set('eventId')}>
              <option value="">— none —</option>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name}
                </option>
              ))}
            </select>
          </Field>
        )}

        <Field label="Equipment" optional>
          <input className="input" value={f.equipment} maxLength={160} onChange={set('equipment')} />
        </Field>
        <Field label="Work order / reference" optional>
          <input className="input" value={f.reference} maxLength={120} onChange={set('reference')} />
        </Field>
        <Field label="Handed in by / counterparty" optional>
          <input className="input" value={f.counterparty} maxLength={200} onChange={set('counterparty')} />
        </Field>
        <Field label="Notes" optional>
          <textarea className="input min-h-[72px]" value={f.notes} maxLength={2000} onChange={set('notes')} />
        </Field>

        <div className="flex justify-end gap-3 pt-1">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save details'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
