import { useEffect, useRef, useState } from 'react'
import { api } from '../../utils/api'
import { newRequestId } from '../../utils/bulk'
import { CONDITIONS } from '../../utils/replacedParts'
import { fmtQty } from '../../utils/units'
import Modal from '../Modal'
import Field from '../Field'

const num = (v) => Number(v || 0)

/** Shared shell: one save at a time, safe to press again after a dropped connection. */
function useSave(openKey) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const requestId = useRef(newRequestId())
  useEffect(() => { setError(''); requestId.current = newRequestId() }, [openKey])
  const run = async (call, done) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const res = await call(requestId.current)
      requestId.current = newRequestId()
      done(res)
    } catch (e) {
      setError(e.data?.lineErrors?.[0]?.message || (e.status ? e.message : 'The connection dropped. Press save again – it will not be recorded twice.'))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

function Footer({ busy, disabled, error, onClose, onSave }) {
  return (
    <>
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <div className="flex justify-end gap-3">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="btn-primary" onClick={onSave} disabled={busy || disabled}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </>
  )
}

const QtyInput = (props) => <input type="number" min="0" step="any" inputMode="decimal" className="input text-right" {...props} />

/** Split what is left of one receipt between the possible decisions. target = { itemId, name, batch } */
export function AssessModal({ target, onClose, onDone }) {
  const [split, setSplit] = useState({})
  const { busy, error, run } = useSave(target?.batch.id)
  const options = CONDITIONS.filter((c) => c.value !== 'unassessed')
  useEffect(() => {
    if (target) setSplit(Object.fromEntries(options.map((c) => [c.value, String(target.batch.conditions[c.value] || '')])))
  }, [target?.batch.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!target) return null
  const left = Math.round((target.batch.remaining - options.reduce((n, c) => n + num(split[c.value]), 0)) * 1e6) / 1e6
  const bad = left < 0 || options.some((c) => num(split[c.value]) < 0)
  const save = () => run(
    (requestId) => api.assessReplacedParts({
      requestId,
      lines: [{ itemId: target.itemId, receiptId: target.batch.id, split: Object.fromEntries(options.map((c) => [c.value, num(split[c.value])])) }],
    }),
    onDone
  )
  return (
    <Modal open onClose={onClose} title="Assess parts" busy={busy}>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">{target.name} · {fmtQty(target.batch.remaining)} from {target.batch.department || 'an unrecorded department'}</p>
        <div className="grid grid-cols-2 gap-3">
          {options.map((c) => (
            <Field key={c.value} label={c.label}>
              <QtyInput value={split[c.value] ?? ''} onChange={(e) => setSplit({ ...split, [c.value]: e.target.value })} />
            </Field>
          ))}
        </div>
        <p className={`text-sm ${left < 0 ? 'text-red-600' : 'text-slate-500'}`}>
          {left < 0 ? `That is ${fmtQty(-left)} more than there is.` : `Still awaiting assessment: ${fmtQty(left)}`}
        </p>
        <Footer busy={busy} disabled={bad} error={error} onClose={onClose} onSave={save} />
      </div>
    </Modal>
  )
}

/** Parts coming back from a repairer. repair = an entry of the "With repairer" list. */
export function RepairReturnModal({ repair, canWriteOff, onClose, onDone }) {
  const [form, setForm] = useState({ repaired: '', scrapped: '', notes: '' })
  const { busy, error, run } = useSave(repair?.id)
  useEffect(() => { if (repair) setForm({ repaired: String(repair.quantity), scrapped: '', notes: '' }) }, [repair?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!repair) return null
  const total = num(form.repaired) + num(form.scrapped)
  const bad = !(total > 0) || total > repair.quantity + 1e-6 || num(form.repaired) < 0 || num(form.scrapped) < 0
  const save = () => run((requestId) => api.returnReplacedPartsRepair(repair.id, { requestId, ...form }), onDone)
  return (
    <Modal open onClose={onClose} title="Back from repair" busy={busy}>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">{repair.itemName} · {fmtQty(repair.quantity)} with {repair.repairer || 'the repairer'}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Repaired (reusable)">
            <QtyInput value={form.repaired} onChange={(e) => setForm({ ...form, repaired: e.target.value })} />
          </Field>
          {canWriteOff && (
            <Field label="Beyond repair">
              <QtyInput value={form.scrapped} onChange={(e) => setForm({ ...form, scrapped: e.target.value })} />
            </Field>
          )}
        </div>
        {total > repair.quantity + 1e-6 && <p className="text-sm text-red-600">Only {fmtQty(repair.quantity)} is with the repairer.</p>}
        <Field label="Notes" optional>
          <textarea className="input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        </Field>
        <Footer busy={busy} disabled={bad} error={error} onClose={onClose} onSave={save} />
      </div>
    </Modal>
  )
}
