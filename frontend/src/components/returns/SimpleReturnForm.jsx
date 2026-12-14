import { useState } from 'react'
import { RotateCcw, Info } from 'lucide-react'
import { useInventory } from '../../context/InventoryContext'
import { useAuth } from '../../context/AuthContext'
import UnitSelect from '../UnitSelect'
import { defaultUnitId } from '../../utils/units'
import { CONSUMABLE_REASONS, baseUnitLabel, joinNotes } from '../../utils/returns'
import { formatDate } from '../../utils/format'
import { enterFlow } from '../../hooks/useEnterFlow'
import Field from '../Field'
import Select from '../Select'
import BackdateField from '../BackdateField'
import { occurredFields, momentError } from '../../utils/occurredAt'
import { useModalDirty } from '../Modal'
import { useFormErrors } from '../../hooks/useFormErrors'
import { useUndoToast } from '../../hooks/useUndoToast'
import { lineLabel } from '../../utils/format'

/**
 * Return form for a plain item (reusable or consumable): how much comes back, in which unit.
 * Consumables also ask why, because they are normally used up – the typical case is the wrong
 * item having been issued (gloves handed out, face masks wanted instead).
 */
export default function SimpleReturnForm({ item, balance, onCancel, onDone, onUndone }) {
  const { units, addTransaction, convertToBase, unitFactor } = useInventory()
  const { user } = useAuth()
  const isConsumable = item.itemType === 'consumable'
  const unitName = baseUnitLabel(item, units)

  const [unitId, setUnitId] = useState(defaultUnitId(item, units))
  // Reusables usually come back in full, so start there. Consumables start empty so the
  // quantity is always a deliberate entry.
  const [qty, setQty] = useState(isConsumable ? '' : String(balance.outstanding))
  const [reason, setReason] = useState(isConsumable ? CONSUMABLE_REASONS[0] : '')
  const [notes, setNotes] = useState('')
  const [when, setWhen] = useState(null) // admin only: record as of an earlier date & time (null = now)
  const [err, setErr] = useState('') // a refusal from the server
  const [busy, setBusy] = useState(false)
  const { errors, formRef, fail, clear } = useFormErrors()
  const notify = useUndoToast()

  const startQty = isConsumable ? '' : String(balance.outstanding)
  useModalDirty(!busy && (qty !== startQty || notes.trim() !== ''))

  const factor = (unitId && unitFactor(unitId, item)) || 1
  const maxInUnit = Math.floor((balance.outstanding / factor + 1e-6) * 10000) / 10000
  const unitAbbr = units.find((u) => u.id === unitId)?.abbreviation

  // A whole number of the chosen unit may not cover the balance exactly (88 pcs in 12-packs),
  // in which case fall back to the base unit.
  const returnAll = () => {
    const inUnit = balance.outstanding / factor
    if (factor === 1 || Math.abs(inUnit - Math.round(inUnit)) < 1e-6) {
      setQty(String(factor === 1 ? balance.outstanding : Math.round(inUnit)))
    } else {
      setUnitId(item.baseUnitId || defaultUnitId(item, units))
      setQty(String(balance.outstanding))
    }
    clear('qty')
  }

  // shown beside the field as the number is typed
  const typed = Number(qty)
  const liveError =
    qty !== '' && typed > 0 && convertToBase(typed, unitId, item) > balance.outstanding + 1e-6
      ? `Only ${balance.outstanding} ${unitName} can come back${factor !== 1 ? ` (${maxInUnit}${unitAbbr ? ` ${unitAbbr}` : ''} in the selected unit)` : ''}`
      : ''

  const submit = async (e) => {
    e.preventDefault()
    setErr('')
    if (momentError(when)) return setErr(momentError(when))
    const n = Number(qty)
    const baseQty = convertToBase(n, unitId, item)
    if (qty === '') return fail({ qty: 'Enter how many are coming back' })
    if (!(n > 0) || !(baseQty > 0)) return fail({ qty: 'Quantity must be greater than 0' })
    if (liveError) return fail({ qty: liveError })
    clear()
    setBusy(true)
    try {
      // Do not send source/eventId – the server attributes the return to the
      // original issue context(s) via FIFO so event history and SOURCE stay correct.
      const saved = await addTransaction({
        itemId: item.id,
        type: 'return',
        quantity: baseQty,
        unitId,
        unitQuantity: n,
        recipient: balance.recipient,
        department: balance.department || '',
        notes: joinNotes(isConsumable ? `Reason: ${reason}` : '', notes),
        ...occurredFields(when),
        performedBy: user?.name || 'Unknown',
      })
      const label = lineLabel(n, unitAbbr || unitName, item.name)
      notify({
        message: (
          <>
            <strong>{balance.recipient}</strong> returned <strong>{label}</strong>
          </>
        ),
        ids: item.itemType === 'kit' ? null : saved?.ids,
        predictions: [{ itemId: item.id, type: 'return', quantity: baseQty }],
        undoneMessage: `Undone – ${label} is out with ${balance.recipient} again.`,
        onUndone,
      })
      onDone({ qty: n, unit: unitAbbr || unitName, consumable: isConsumable })
    } catch (e2) {
      setErr(e2.message || 'Return failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form ref={formRef} noValidate onSubmit={submit} onKeyDown={enterFlow} className="space-y-4">
      <div className="rounded-lg bg-slate-50 px-4 py-3 text-sm">
        <p><span className="text-slate-500">Item:</span> <strong>{item.name}</strong></p>
        <p className="mt-1">
          <span className="text-slate-500">From:</span> <strong>{balance.recipient}</strong>
          {balance.department ? ` · ${balance.department}` : ''}
        </p>
        <p className="mt-1">
          <span className="text-slate-500">{isConsumable ? 'Issued (not yet returned):' : 'Outstanding:'}</span>{' '}
          <strong className="text-amber-700">{balance.outstanding} {unitName}</strong>
          {isConsumable && balance.lastIssuedAt && (
            <span className="text-xs text-slate-400"> · last issued {formatDate(balance.lastIssuedAt)}</span>
          )}
        </p>
      </div>

      {isConsumable && (
        <p className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Only take back items that are unused and fit to go back on the shelf. They are added
            to stock again, and the return is recorded against {balance.recipient}.
          </span>
        </p>
      )}

      {err && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}

      <Field
        label={`Quantity returning${unitAbbr ? ` (${unitAbbr})` : ''}`}
        required
        error={errors.qty || liveError}
        action={{ label: `Use ${maxInUnit}`, onClick: () => { setQty(String(maxInUnit)); clear('qty') } }}
      >
        <input
          type="number"
          min="0.0001"
          step="any"
          inputMode="decimal"
          className="input"
          value={qty}
          onChange={(e) => {
            setQty(e.target.value)
            clear('qty')
          }}
          placeholder={`Max ${maxInUnit}`}
          autoFocus
        />
      </Field>
      <button type="button" className="-mt-2 text-xs text-primary-600 hover:underline" onClick={returnAll}>
        Return all ({balance.outstanding} {unitName})
      </button>

      <Field label="Unit">
        <UnitSelect item={item} units={units} value={unitId} onChange={(id) => { setUnitId(id); clear('qty') }} />
      </Field>

      {isConsumable && (
        <Field label="Reason">
          <Select className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
            {CONSUMABLE_REASONS.map((r) => <option key={r}>{r}</option>)}
          </Select>
        </Field>
      )}

      <BackdateField value={when} onChange={setWhen} />

      <div>
        <label className="mb-1 block text-sm font-medium">Notes</label>
        <textarea
          className="input"
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={isConsumable ? 'e.g. Wanted face masks instead' : 'Optional notes…'}
        />
      </div>

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={busy}>
          <RotateCcw className="h-4 w-4" />
          {busy ? 'Saving…' : 'Confirm return'}
        </button>
      </div>
    </form>
  )
}
