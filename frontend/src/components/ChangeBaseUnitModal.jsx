import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowRight, ShieldCheck } from 'lucide-react'
import Modal from './Modal'
import Select from './Select'
import { api, adoptUnitsEpoch } from '../utils/api'
import { useInventory } from '../context/InventoryContext'

const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 6 })

/**
 * Admin: count an item that already has stock history in a different unit (pieces -> packs, litres -> drums ...).
 * Nothing is guessed on the screen: every figure shown comes from a dry run of the server's own conversion, which is
 * rolled back. "Convert" then runs exactly that.
 */
export default function ChangeBaseUnitModal({ open, onClose, item, onChanged }) {
  const { units, refreshItem } = useInventory()
  const [toUnitId, setToUnitId] = useState('')
  const [direction, setDirection] = useState('newInOld') // newInOld: 1 NEW = x OLD   |   oldInNew: 1 OLD = x NEW
  const [amount, setAmount] = useState('')
  const [needsRatio, setNeedsRatio] = useState(false)
  const [preview, setPreview] = useState(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const ticket = useRef(0)

  const from = units.find((u) => u.id === item?.baseUnitId)
  const to = units.find((u) => u.id === toUnitId)

  useEffect(() => {
    if (!open) return
    setToUnitId(''); setAmount(''); setDirection('newInOld'); setNeedsRatio(false); setPreview(null); setProblem('')
  }, [open, item?.id])

  const body = () => {
    const b = { fromUnitId: item.baseUnitId, toUnitId }
    const n = Number(amount)
    if (needsRatio && amount !== '' && n > 0) b[direction === 'newInOld' ? 'oldPerNew' : 'newPerOld'] = n
    return b
  }

  // Ask the server what the change would do, whenever the choice (or the typed ratio) changes.
  useEffect(() => {
    if (!open || !toUnitId) return undefined
    if (needsRatio && !(Number(amount) > 0)) { setPreview(null); setProblem(''); return undefined }
    const mine = ++ticket.current
    setBusy(true)
    const timer = setTimeout(async () => {
      try {
        const r = await api.changeItemBaseUnit(item.id, { ...body(), dryRun: true })
        if (mine !== ticket.current) return
        setPreview(r.summary); setProblem('')
      } catch (e) {
        if (mine !== ticket.current) return
        setPreview(null)
        if (e.data?.needsRatio) { setNeedsRatio(true); setProblem('') } else setProblem(e.message)
      } finally {
        if (mine === ticket.current) setBusy(false)
      }
    }, 300)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, toUnitId, amount, direction, needsRatio])

  const choose = (id) => { setToUnitId(id); setAmount(''); setNeedsRatio(false); setPreview(null); setProblem('') }

  const convert = async () => {
    if (!preview || saving) return
    setSaving(true); setProblem('')
    try {
      const r = await api.changeItemBaseUnit(item.id, body())
      adoptUnitsEpoch(r.summary?.epoch) // this screen made the change itself: it stays current (unless someone else converted too)
      const fresh = await refreshItem(item.id).catch(() => r.item)
      onChanged?.(fresh || r.item, r.summary)
    } catch (e) {
      setProblem(e.message || 'Could not change the unit')
    } finally {
      setSaving(false)
    }
  }

  if (!item) return null
  const options = units.filter((u) => u.id !== item.baseUnitId)

  return (
    <Modal open={open} onClose={onClose} busy={saving} title="Change what this item is counted in" size="md">
      <div className="space-y-4 text-sm">
        <p className="text-slate-600">
          <strong>{item.name}</strong> is counted in <strong>{from ? `${from.name} (${from.abbreviation})` : 'its current unit'}</strong>.
          Choose the new unit: the stock, the reorder level and every past entry are converted together, so the history stays true.
          What people typed in the past (“5 cartons”, “96 pieces”) is not changed.
        </p>

        <div>
          <label className="mb-1 block font-medium">Count it in</label>
          <Select className="input" value={toUnitId} onChange={(e) => choose(e.target.value)}>
            <option value="">Choose a unit…</option>
            {options.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.abbreviation})</option>)}
          </Select>
        </div>

        {needsRatio && to && from && (
          <div className="rounded-lg border border-slate-200 p-3">
            <p className="mb-2 font-medium">How do the two units relate?</p>
            <div className="flex flex-wrap items-center gap-2">
              {direction === 'newInOld' ? <span>1 {to.name} =</span> : <span>1 {from.name} =</span>}
              <input
                type="number" min="0" step="any" inputMode="decimal" className="input w-28" value={amount} autoFocus
                onChange={(e) => setAmount(e.target.value)} aria-label="Conversion"
              />
              <span>{direction === 'newInOld' ? from.name : to.name}</span>
            </div>
            <button type="button" className="mt-2 text-xs text-primary-600 hover:underline" onClick={() => { setDirection((d) => (d === 'newInOld' ? 'oldInNew' : 'newInOld')); setAmount('') }}>
              Enter it the other way round
            </button>
          </div>
        )}

        {problem && (
          <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {problem}
          </div>
        )}

        {busy && !preview && <p className="text-slate-400">Checking…</p>}

        {preview && (
          <div className="space-y-2 rounded-lg bg-primary-50 p-4" aria-live="polite">
            <p className="font-medium text-primary-800">{preview.sentence}</p>
            <p className="flex flex-wrap items-center gap-2">
              Stock in store: <strong>{fmt(preview.quantity.before)} {preview.from.abbreviation}</strong>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              <strong>{fmt(preview.quantity.after)} {preview.to.abbreviation}</strong>
            </p>
            <p className="text-slate-600">
              {preview.ledgerLines} history line{preview.ledgerLines === 1 ? '' : 's'}
              {preview.faultRecords ? `, ${preview.faultRecords} fault / missing record${preview.faultRecords === 1 ? '' : 's'}` : ''}
              {' '}and the reorder level will be converted. {preview.from.name} stays available as a unit of this item.
            </p>
          </div>
        )}

        <div className="flex items-start gap-2 text-xs text-slate-500">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            It is all-or-nothing and recorded in the audit trail. Screens other people already have open are refreshed for them the
            next time they save, so nothing is written in the old unit. Consider taking a backup first (Backups page).
            Converting back is possible at any time.
          </span>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="btn-primary" onClick={convert} disabled={!preview || saving}>
            {saving ? 'Converting…' : 'Convert and switch'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
