import { useEffect, useState } from 'react'
import { api } from '../utils/api'
import Modal, { useModalDirty } from './Modal'
import Field from './Field'
import DateInput from './DateInput'
import RecipientCombobox from './RecipientCombobox'
import { useRecipients } from '../hooks/useRecipients'
import { formatDateTime } from '../utils/format'
import { isMovable, placeOf } from '../utils/ledgerPlace'
import { BAD_DUE_DATE, DUE_CHANGED, hasBadDueDate } from '../utils/due'
import { dateToMoment, localDateStr, momentError, momentToDate } from '../utils/occurredAt'

/**
 * Admin: edit descriptive fields on a ledger line, and WHEN it happened.
 * Quantity, type, item and stock are never changed – only labels / notes / who / where / the date & time.
 * Changing the date & time moves the line in every report and history (a kit's lines move together); the time it was really
 * entered is kept, and the change is written to the audit log.
 */
export default function EditTransactionModal({ txn, item, events = [], departments = [], onClose, onSaved, onMove }) {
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
  const [dueDate, setDueDate] = useState('') // issues only: the "return by" date
  const [when, setWhen] = useState({ date: '', time: '' }) // the line's date & time, in the admin's own clock
  const [whenStart, setWhenStart] = useState('')
  const [restore, setRestore] = useState(false) // put back the time it was really entered
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dirty, setDirty] = useState(false)
  // the same saved list the Issue Stock screen offers; not fetched for lines that never show a recipient
  const wantsRecipient = !!txn && !['disposed', 'exchanged', 'repair', 'faulty', 'missing', 'unaccounted'].includes(txn.source) && (txn.type === 'issue' || txn.type === 'return' || !!txn.recipient)
  const { recipients } = useRecipients({ enabled: wantsRecipient })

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
    const m = dateToMoment(txn.createdAt) || { date: '', time: '' }
    setWhen(m)
    setWhenStart(`${m.date} ${m.time}`)
    setRestore(false)
    setDueDate(txn.dueDate || '')
    setError('')
    setDirty(false)
  }, [txn])

  useModalDirty(dirty)

  if (!txn) return null

  const set = (k) => (e) => {
    setF((x) => ({ ...x, [k]: e.target.value }))
    setDirty(true)
  }

  const isDisposal = ['disposed', 'exchanged', 'repair', 'faulty', 'missing', 'unaccounted'].includes(txn.source) // no recipient
  const isRegisterLine = isDisposal || ['department', 'repaired', 'reissued', 'restocked'].includes(txn.source) // register lines keep their source
  const isIssueOrReturn = (txn.type === 'issue' || txn.type === 'return') && !isDisposal
  const isReceive = txn.type === 'receive'
  const placeMovable = isMovable(txn) // site / event is changed with the Move dialog, not typed here
  const place = placeOf(txn, events)

  // a whole-kit issue is dated on its set line, not on the piece lines under it
  const canHaveDue = txn.type === 'issue' && !isDisposal && !txn.parentTxnId && !!item && item.itemType !== 'consumable'

  const whenChanged = !restore && `${when.date} ${when.time}` !== whenStart
  const whenError = whenChanged ? momentError(when) : ''
  const original = txn.recordedAt ? dateToMoment(txn.recordedAt) : null
  const setWhenField = (patch) => {
    setWhen((w) => ({ ...w, ...patch }))
    setRestore(false)
    setDirty(true)
  }

  const save = async (e) => {
    e.preventDefault()
    if (whenError) return setError(whenError)
    if (canHaveDue && hasBadDueDate(dueDate, 'edit')) return setError(BAD_DUE_DATE)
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
        ...(isRegisterLine || placeMovable ? {} : { source: f.source.trim() || null }),
        equipment: f.equipment.trim() || null,
        reference: f.reference.trim() || null,
        counterparty: f.counterparty.trim() || null,
        ...(placeMovable ? {} : { eventId: f.eventId || null }),
        ...(restore ? { restoreOriginalTime: true } : {}),
        ...(whenChanged && momentToDate(when) ? { occurredAt: momentToDate(when).toISOString() } : {}),
        ...(canHaveDue && dueDate !== (txn.dueDate || '') ? { dueDate: dueDate || null } : {}),
      }
      await api.updateTransaction(txn.id, body)
      window.dispatchEvent(new Event(DUE_CHANGED)) // the date, person or time may have changed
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
        {txn.faultId && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Made from Faults &amp; Missing: only the notes can be changed here. Use Return or Reopen on that page for anything else.
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="mb-2 text-sm font-medium">Date &amp; time it happened</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date" error={whenError && !when.date ? whenError : ''}>
              {({ id }) => <DateInput id={id} value={when.date} max={localDateStr()} onChange={(e) => setWhenField({ date: e.target.value })} />}
            </Field>
            <Field label="Time" error={whenError && when.date ? whenError : ''}>
              {({ id }) => <input id={id} type="time" className="input" value={when.time} onChange={(e) => setWhenField({ time: e.target.value })} />}
            </Field>
          </div>
          {txn.recordedAt && (
            <p className="mt-2 text-xs text-slate-600">
              Really entered on <strong>{formatDateTime(txn.recordedAt)}</strong>.{' '}
              {restore ? (
                <span className="font-medium text-amber-800">It will go back to that time when you save.</span>
              ) : (
                original && (
                  <button type="button" className="font-semibold text-primary-700 underline hover:no-underline" onClick={() => { setWhen(original); setRestore(true); setDirty(true) }}>
                    Restore that time
                  </button>
                )
              )}
            </p>
          )}
          {(txn.componentId || txn.parentTxnId || item?.itemType === 'kit') && (
            <p className="mt-1 text-xs text-slate-500">A kit's lines move together, so the whole set shows the new time.</p>
          )}
          {whenChanged && !whenError && <p className="mt-1 text-xs text-amber-800">Reports and history will show the new date &amp; time. Stock is not affected.</p>}
        </div>

        {canHaveDue && (
          <Field label="Return by" optional hint="Clear the box to remove the date">
            {({ id }) => <DateInput id={id} data-due-date="edit" value={dueDate} min={dateToMoment(txn.createdAt)?.date} onChange={(e) => { setDueDate(e.target.value); setDirty(true) }} />}
          </Field>
        )}

        {!isDisposal && (isIssueOrReturn || f.recipient) && (
          <Field label="Recipient" required={isIssueOrReturn}>
            <RecipientCombobox
              value={f.recipient}
              recipients={recipients}
              required={false}
              newHint="New recipient — added to the saved list when you save."
              onChange={(recipient) => {
                setF((x) => (x.recipient === recipient ? x : { ...x, recipient }))
                setDirty((d) => d || recipient !== f.recipient)
              }}
              onPick={(r, { explicit }) => {
                // choosing someone from the list brings their saved department, as when issuing; just tabbing past a
                // matching name never overwrites it, and a person with no saved department keeps what is filled in
                if (!explicit || !r.department) return
                setF((x) => (x.department === r.department ? x : { ...x, department: r.department }))
                setDirty((d) => d || r.department !== f.department)
              }}
            />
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
        {wantsRecipient && item?.itemType === 'kit' && (
          <p className="-mt-2 text-xs text-slate-500">
            A kit entry changes hands as a whole: the recipient and department are changed on the set and on every piece saved with it.
          </p>
        )}

        {isReceive && (
          <Field label="Vendor / source" optional>
            <input className="input" value={f.vendor} maxLength={200} onChange={set('vendor')} autoFocus />
          </Field>
        )}

        {placeMovable && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Issued for</p>
              <p className="truncate text-sm text-slate-600">
                {place.kind === 'event' ? `Event – ${place.label}` : 'The site (not tied to an event)'}
                {place.period && ` · ${place.period}`}
              </p>
            </div>
            {onMove && (
              <button type="button" className="btn-secondary shrink-0 text-sm" onClick={() => onMove(txn)}>
                Change…
              </button>
            )}
          </div>
        )}

        {!isRegisterLine && !placeMovable && (
          <Field label="Source code" optional hint="e.g. purchase, transfer">
            <input className="input" value={f.source} maxLength={30} onChange={set('source')} />
          </Field>
        )}

        {events.length > 0 && !placeMovable && (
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
