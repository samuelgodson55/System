import { useEffect, useRef, useState } from 'react'
import Modal from './Modal'
import { api } from '../utils/api'
import { useAuth } from '../context/AuthContext'
import { useInventory } from '../context/InventoryContext'
import { refreshFaultSummary } from '../utils/faults'
import { canOperateStock } from '../utils/permissions'
import { faultTarget } from '../utils/faultKinds'

/**
 * Reopening a record whose stock was added back: the person chooses whether to take it off again.
 * (Records that added nothing back are reopened straight away, as before.)
 */
export default function FaultReopenModal({ fault, onClose, onSaved }) {
  const { user } = useAuth()
  const { refreshItem } = useInventory()
  const [reduce, setReduce] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)

  useEffect(() => { setReduce(false); setError(''); setSaving(false); busy.current = false }, [fault])

  const submit = async (e) => {
    e.preventDefault()
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      await api.reopenFault(fault.id, { reduceAgain: reduce })
      if (reduce) refreshItem(fault.itemId).catch(() => {})
      refreshFaultSummary()
      onSaved?.()
      onClose()
    } catch (err) {
      setError(err.message || 'Could not reopen the record')
      busy.current = false
      setSaving(false)
    }
  }

  return (
    <Modal open={!!fault} onClose={onClose} busy={saving} title="Reopen record" size="sm">
      {fault && (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-slate-600">
            <strong>{faultTarget(fault)}</strong>: {fault.stockReturned} {fault.unit} went back into stock when this was closed.
          </p>
          {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
          {canOperateStock(user?.role) ? (
            <label className="flex items-start gap-2 rounded-lg border border-slate-300 p-3 text-sm text-slate-700">
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={reduce} onChange={(e) => setReduce(e.target.checked)} />
              <span>
                <strong>Also take {fault.stockReturned} {fault.unit} off stock again</strong>
                <span className="block text-xs text-slate-500">Leave unticked if the stock number is already right.</span>
              </span>
            </label>
          ) : (
            <p className="text-xs text-slate-500">The stock number stays as it is (only staff or an administrator can change it).</p>
          )}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Reopen'}</button>
          </div>
        </form>
      )}
    </Modal>
  )
}
