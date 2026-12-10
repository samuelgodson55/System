import { useEffect, useState } from 'react'
import { Lock, LockOpen, AlertCircle } from 'lucide-react'
import Modal from './Modal'
import Field from './Field'
import { useInventory } from '../context/InventoryContext'
import { toast } from '../utils/toast'
import { formatDate } from '../utils/format'

/**
 * Admin dialog: stop an item being issued, or release it (e.g. repair finished, or disposal requested).
 *
 * The three states of an item's own setting:
 *   hold     – cannot be issued
 *   release  – CAN be issued even though its category is on hold
 *   inherit  – follows its category (the default for every item)
 * Only the hold fields change – stock and history are untouched, and returns are never blocked.
 */
export default function IssueHoldModal({ open, onClose, item }) {
  const { setItemIssueHold } = useInventory()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (open) {
      setReason('')
      setError('')
    }
  }, [open, item?.id])

  if (!item) return null
  const h = item.issueHold || {}
  const held = !!item.issueHeld
  const catHeld = !!h.categoryHeld

  const apply = async (mode) => {
    setBusy(true)
    setError('')
    try {
      await setItemIssueHold(item.id, mode, reason.trim() || undefined)
      toast.success(
        mode === 'hold' ? (
          <><strong>{item.name}</strong> is on hold – it can’t be issued.</>
        ) : mode === 'release' ? (
          <><strong>{item.name}</strong> released – it can be issued again.</>
        ) : (
          <><strong>{item.name}</strong> now follows its category.</>
        )
      )
      onClose()
    } catch (e) {
      setError(e.message || 'Could not change the hold')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={held ? 'Release or keep on hold' : 'Hold issuing'} size="md" busy={busy}>
      <div className="space-y-4">
        <div className="rounded-lg bg-slate-50 px-4 py-3">
          <p className="font-medium">{item.name}</p>
          <p className="text-xs text-slate-500">
            {item.sku} · {item.category}
          </p>
          {held ? (
            <p className="mt-2 flex items-start gap-2 text-sm text-slate-700">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {h.source === 'category' ? <>On hold because its category <strong>{item.category}</strong> is on hold.</> : 'On hold.'}
                {h.reason ? <> Reason: {h.reason}.</> : null}
                {h.source === 'item' && h.setBy ? <> Set by {h.setBy}{h.setAt ? ` on ${formatDate(h.setAt)}` : ''}.</> : null}
              </span>
            </p>
          ) : h.mode === 'release' ? (
            <p className="mt-2 text-sm text-emerald-700">
              Released for issue{h.setBy ? ` by ${h.setBy}` : ''}{h.setAt ? ` on ${formatDate(h.setAt)}` : ''}
              {h.note ? ` – ${h.note}` : ''}.
            </p>
          ) : (
            <p className="mt-2 text-sm text-slate-600">Can be issued normally.</p>
          )}
        </div>

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {error}
          </div>
        )}

        <Field
          label={held ? 'Note for the release' : 'Why is it on hold?'}
          optional
          hint={held ? 'e.g. “Repair completed, checked by Samuel” or “Disposal requested, ref 1042”' : 'e.g. “Awaiting repair of the tyre” or “Recovered part – keep until disposal is requested”'}
        >
          <input
            className="input"
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Optional"
          />
        </Field>

        <p className="text-xs text-slate-500">
          Receiving and returning are never blocked – only issuing. Nothing else about the item changes.
        </p>

        <div className="flex flex-wrap justify-end gap-2">
          <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          {held ? (
            <button className="btn-primary" onClick={() => apply('release')} disabled={busy}>
              <LockOpen className="h-4 w-4" /> Release for issue
            </button>
          ) : (
            <>
              {h.mode === 'release' && catHeld && (
                <button className="btn-secondary" onClick={() => apply('inherit')} disabled={busy}>
                  Follow category (hold)
                </button>
              )}
              <button className="btn-danger" onClick={() => apply('hold')} disabled={busy}>
                <Lock className="h-4 w-4" /> Put on hold
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
