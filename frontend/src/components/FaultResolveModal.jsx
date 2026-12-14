import { useEffect, useRef, useState } from 'react'
import Modal from './Modal'
import { api } from '../utils/api'
import { refreshFaultSummary } from '../utils/faults'
import { faultTarget, isLost, isReturned, resolutionsFor, canOfferAddBack, addBackAmount } from '../utils/faultKinds'
import { useAuth } from '../context/AuthContext'
import { useInventory } from '../context/InventoryContext'
import { canOperateStock } from '../utils/permissions'
import { newRequestId } from '../utils/bulk'

/**
 * Close a record. Stock changes only when "add back" is ticked, and only for stock this record took off.
 *  - fault: repaired / replaced / written off / no fault
 *  - missing or unaccounted: RETURN it (found, or replaced), write it off, or record it as an error.
 *    Part of the quantity can come back; whatever is left stays open as the same record.
 */
export default function FaultResolveModal({ fault, onClose, onSaved }) {
  const lost = isLost(fault?.kind)
  const [resolution, setResolution] = useState('repaired')
  const [quantity, setQuantity] = useState('')
  const [returnedBy, setReturnedBy] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [addBack, setAddBack] = useState(false)
  const [deduct, setDeduct] = useState(false)
  const { user } = useAuth()
  const { refreshItem } = useInventory()
  const requestId = useRef('')

  useEffect(() => {
    setResolution(isLost(fault?.kind) ? 'found' : 'repaired')
    setQuantity(fault ? String(fault.quantityAffected) : '')
    setReturnedBy(''); setNotes(''); setError(''); setSaving(false); setAddBack(false); setDeduct(false)
    requestId.current = newRequestId()
  }, [fault])

  const returning = lost && isReturned(resolution)
  const total = Number(fault?.quantityAffected || 0)
  const qty = Number(quantity)
  const partial = lost && quantity !== '' && qty > 0 && qty < total

  const held = Number(fault?.stockHeld || 0)
  const mayStock = canOperateStock(user?.role)
  const offerAddBack = canOfferAddBack(fault, resolution) && mayStock
  const backQty = addBackAmount(fault, quantity)
  const offerDeduct = resolution === 'written_off' && !(held > 0) && mayStock
  const deductQty = lost && qty > 0 ? qty : total

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (lost) {
      if (!(qty > 0)) return setError('Enter how many came back')
      if (qty > total) return setError(`Only ${total} ${fault.unit} are recorded`)
    }
    setSaving(true)
    try {
      const body = { resolution, notes }
      if (lost) {
        body.quantity = qty
        if (returning) body.returnedBy = returnedBy
      }
      const putBack = offerAddBack && addBack
      const takeOff = offerDeduct && deduct
      Object.assign(body, { addBack: putBack, reduceStock: takeOff, requestId: requestId.current })
      const saved = await api.resolveFault(fault.id, body)
      refreshFaultSummary()
      if (putBack || takeOff) refreshItem(fault.itemId).catch(() => {})
      onSaved?.(saved)
      onClose()
    } catch (err) {
      setError(err.message || 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  const cta = !lost ? 'Mark resolved' : returning ? (partial ? 'Return part' : 'Return') : partial ? 'Close part' : 'Close record'

  return (
    <Modal open={!!fault} onClose={onClose} title={lost ? 'Return or close' : 'Resolve fault'} size="sm">
      {fault && (
        <form onSubmit={submit} className="space-y-4">
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
            <p className="font-medium">{faultTarget(fault)}</p>
            <p className="text-slate-500">{fault.description}</p>
          </div>
          {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
          <label className="block text-sm font-medium text-slate-700">
            What happened?
            <select className="input mt-1" value={resolution} onChange={(e) => { setResolution(e.target.value); setAddBack(false); setDeduct(false) }}>
              {resolutionsFor(fault.kind).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          {lost && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium text-slate-700">
                {returning ? 'How many came back?' : 'How many does this cover?'} <span className="font-normal text-slate-400">({fault.unit} of {total})</span>
                <input className="input mt-1" type="number" min="0.0001" max={total} step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              </label>
              {returning && (
                <label className="block text-sm font-medium text-slate-700">
                  Brought back by <span className="font-normal text-slate-400">(optional)</span>
                  <input className="input mt-1" maxLength={200} value={returnedBy} placeholder="Person or event" onChange={(e) => setReturnedBy(e.target.value)} />
                </label>
              )}
            </div>
          )}
          {partial && (
            <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800">
              {total - qty} {fault.unit} will stay on the list as still {fault.kind === 'missing' ? 'missing' : 'unaccounted'}.
            </p>
          )}
          {offerAddBack && (
            <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${addBack ? 'border-emerald-400 bg-emerald-50' : 'border-slate-300'}`}>
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={addBack} onChange={(e) => setAddBack(e.target.checked)} />
              <span className="text-slate-700">
                <strong>Also add {backQty} {fault.unit} back to stock</strong>
                <span className="block text-xs text-slate-500">
                  {held} {fault.unit} was taken off for this record. Leave unticked if the stock number is already right.
                </span>
              </span>
            </label>
          )}
          {held > 0 && !mayStock && resolution !== 'written_off' && (
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
              {held} {fault.unit} is off stock for this record. A staff member or administrator can add it back (Reopen, then Return).
            </p>
          )}
          {offerDeduct && (
            <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${deduct ? 'border-rose-400 bg-rose-50' : 'border-slate-300'}`}>
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={deduct} onChange={(e) => setDeduct(e.target.checked)} />
              <span className="text-slate-700">
                <strong>Also reduce stock by {deductQty} {fault.unit}</strong>
                <span className="block text-xs text-slate-500">Leave unticked if they are issued out or already off the stock number.</span>
              </span>
            </label>
          )}
          {resolution === 'written_off' && (held > 0 || !mayStock) && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {held > 0
                ? `${held} ${fault.unit} was already taken off stock for this record, and stays off.`
                : 'This only closes the record. A staff member or administrator can change the stock number.'}
            </p>
          )}
          {returning && !(held > 0) && (
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
              This records that the {resolution === 'replaced' ? 'replacement is' : 'item is'} back. It does not change the stock number: if the count was lowered when it went missing, add it back with a stock count or Edit on the item page.
            </p>
          )}
          <label className="block text-sm font-medium text-slate-700">
            Notes <span className="font-normal text-slate-400">(optional)</span>
            <textarea className="input mt-1" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : cta}</button>
          </div>
        </form>
      )}
    </Modal>
  )
}
