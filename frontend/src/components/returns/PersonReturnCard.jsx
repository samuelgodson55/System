import { useState } from 'react'
import { RotateCcw, Wrench, ChevronRight, Minus, Plus, SlidersHorizontal } from 'lucide-react'
import { useInventory } from '../../context/InventoryContext'
import { usePermissions } from '../../hooks/usePermissions'
import { useUndoToast } from '../../hooks/useUndoToast'
import { CONSUMABLE_REASONS, piecesOut, plural } from '../../utils/returns'
import { formatDate } from '../../utils/format'
import { occurredFields, momentError } from '../../utils/occurredAt'
import BackdateField from '../BackdateField'
import StatusBadge from '../StatusBadge'
import Select from '../Select'
import ItemLink from './ItemLink'
import OutstandingQuantity from './OutstandingQuantity'

const PREVIEW_LINES = 8
const tidy = (n) => Math.round(n * 1e8) / 1e8

function Check({ checked, mixed = false, onChange, label }) {
  return (
    <input
      type="checkbox"
      checked={checked}
      ref={(el) => { if (el) el.indeterminate = mixed }}
      onChange={onChange}
      aria-label={label}
      // Enter on a tickbox must not save the return
      onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }}
      className="h-5 w-5 shrink-0 cursor-pointer rounded accent-primary-600"
    />
  )
}

function QuantityStepper({ line, value, onChange, invalid }) {
  const step = (d) => onChange(String(tidy(Math.min(line.outstanding, Math.max(0, (Number(value) || 0) + d)))))
  const btn = 'flex h-8 w-8 items-center justify-center text-slate-500 hover:bg-slate-100 disabled:opacity-30'
  return (
    <div className="flex items-center gap-2">
      <div className={`flex overflow-hidden rounded-lg border bg-white ${invalid ? 'border-red-400' : 'border-slate-300'}`}>
        <button type="button" className={btn} onClick={() => step(-1)} disabled={!(Number(value) > 0)} aria-label={`One fewer ${line.itemName}`}>
          <Minus className="h-3.5 w-3.5" />
        </button>
        <input
          type="number"
          inputMode="decimal"
          min="0"
          max={line.outstanding}
          step="any"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={(e) => e.target.select()}
          aria-label={`Quantity of ${line.itemName} coming back`}
          aria-invalid={invalid}
          className="h-8 w-14 border-x border-slate-200 text-center text-sm tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        />
        <button type="button" className={btn} onClick={() => step(1)} disabled={Number(value) >= line.outstanding} aria-label={`One more ${line.itemName}`}>
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      <span className="whitespace-nowrap text-xs text-slate-500">of {line.outstanding} {line.unit}</span>
    </div>
  )
}

/**
 * One person's outstanding items as a checklist: tick what is in front of you, then return it all
 * with one button. The card stays where it is, so whatever is still out can be returned next.
 * "Options" on a line opens the full form (another unit, or single pieces of a kit).
 */
export default function PersonReturnCard({ group, onView, onOptions, onReturned }) {
  const { returnBatch } = useInventory()
  const notify = useUndoToast()
  // itemId -> quantity text. null = all that is out (follows the balance); '' = not entered yet
  const [picked, setPicked] = useState({})
  const { isAdmin } = usePermissions()
  const [expanded, setExpanded] = useState(false)
  const [extra, setExtra] = useState(false)
  const [notes, setNotes] = useState('')
  const [when, setWhen] = useState(null)
  const [reason, setReason] = useState(CONSUMABLE_REASONS[0])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const { lines } = group
  // only what is listed right now counts: a line returned or filtered away is never sent
  const selected = lines.filter((l) => picked[l.itemId] !== undefined)
  const selectable = lines.filter((l) => l.itemType !== 'consumable') // consumables are ticked one by one
  const allTicked = selectable.length > 0 && selectable.every((l) => picked[l.itemId] !== undefined)

  const qtyOf = (l) => picked[l.itemId] ?? String(l.outstanding)
  const closeExtra = () => { setExtra(false); setNotes(''); setWhen(null) } // nothing hidden is ever saved
  const clearAll = () => { setPicked({}); setError(''); closeExtra() }
  const invalid = (l) => {
    if (l.itemType === 'kit') return false
    const n = Number(qtyOf(l))
    return !(n > 0) || n > l.outstanding + 1e-6
  }
  const blocked = selected.some(invalid)
  const hasConsumable = selected.some((l) => l.itemType === 'consumable')

  const startQty = (l) => (l.itemType === 'consumable' ? '' : null)
  const toggle = (l) => {
    setError('')
    setPicked((p) => {
      const next = { ...p }
      if (next[l.itemId] === undefined) next[l.itemId] = startQty(l)
      else delete next[l.itemId]
      return next
    })
  }
  const toggleAll = () => {
    setError('')
    if (allTicked) return setPicked({})
    setExpanded(true) // nothing is returned that cannot be seen
    setPicked((p) => Object.fromEntries([...Object.entries(p), ...selectable.map((l) => [l.itemId, p[l.itemId] !== undefined ? p[l.itemId] : startQty(l)])]))
  }

  const submit = async (e) => {
    e.preventDefault()
    if (busy || !selected.length) return
    if (blocked) return setError('Check the highlighted quantities.')
    if (momentError(when)) return setError(momentError(when))
    setBusy(true)
    setError('')
    try {
      const res = await returnBatch({
        recipient: group.label,
        department: group.sublabel || '',
        lines: selected.map((l) => ({
          itemId: l.itemId,
          // "all of it" is left to the server, so it uses the exact balance
          ...(l.itemType === 'kit' || (l.itemType !== 'consumable' && Number(qtyOf(l)) === l.outstanding)
            ? {}
            : { quantity: Number(qtyOf(l)) }),
          ...(l.itemType === 'consumable' ? { reason } : {}),
        })),
        notes,
        ...occurredFields(when),
      })
      const names = res.returned.map((r) => r.itemName)
      const repacked = res.returned.reduce((t, r) => t + (r.autoRepacked || 0), 0)
      notify({
        message: (
          <>
            <strong>{group.label}</strong> returned <strong>{names.join(', ')}</strong>
            {repacked > 0 && ` · ${plural(repacked, 'complete set', 'complete sets')} repacked`}
            {res.skipped.length > 0 && ` · already returned: ${res.skipped.map((r) => r.itemName).join(', ')}`}
          </>
        ),
        ids: res.undoIds,
        itemIds: res.returned.map((r) => r.itemId),
        undoneMessage: `Undone – it is out with ${group.label} again.`,
        onUndone: onReturned,
      })
      clearAll()
      onReturned({ consumable: hasConsumable, recipient: group.label, department: group.sublabel || '' })
    } catch (err) {
      setError(err.message || 'Return failed')
      if (err.status === 409) onReturned() // the list is out of date
    } finally {
      setBusy(false)
    }
  }

  const shown = expanded ? lines : lines.filter((l, i) => i < PREVIEW_LINES || picked[l.itemId] !== undefined)

  return (
    <form onSubmit={submit} noValidate aria-label={`Return from ${group.label}`} className="rounded-xl border border-slate-200">
      <header className="flex items-center gap-3 rounded-t-xl bg-slate-50 px-4 py-3">
        {selectable.length > 0 ? (
          <Check checked={allTicked} mixed={!allTicked && selected.length > 0} onChange={toggleAll} label={`Select everything from ${group.label}`} />
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={onView}
            aria-haspopup="dialog"
            title={`View everything ${group.label} has out`}
            className="group flex max-w-full items-center gap-0.5 rounded text-left text-sm font-semibold text-primary-700 hover:text-primary-800"
          >
            <span className="truncate group-hover:underline">{group.label}</span>
            <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
          <p className="truncate text-xs text-slate-500">
            {group.sublabel ? `${group.sublabel} · ` : ''}{plural(lines.length, 'item', 'items')} out
          </p>
        </div>
      </header>

      <ul className="divide-y divide-slate-100">
        {shown.map((l) => {
          const on = picked[l.itemId] !== undefined
          const kit = l.itemType === 'kit'
          const stepper = on && !kit && (l.itemType === 'consumable' || l.outstanding !== 1 || invalid(l))
          return (
            <li
              key={l.itemId}
              // tapping anywhere on the row ticks it; the name, inputs and buttons keep their own job
              onClick={(e) => { if (!e.target.closest('a, button, input, [data-keep]')) toggle(l) }}
              className={`flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 transition-colors ${on ? 'bg-primary-50' : 'hover:bg-slate-50'}`}
            >
              <Check checked={on} onChange={() => toggle(l)} label={`Return ${l.itemName}`} />
              <div className="min-w-0 flex-1 basis-40">
                <p className="text-sm font-medium">
                  <ItemLink id={l.itemId}>{l.itemName}</ItemLink>
                  {kit && <Wrench className="ml-1.5 inline h-3.5 w-3.5 text-indigo-500" aria-label="Tool kit" />}
                  {l.itemType === 'consumable' && <span className="ml-1.5"><StatusBadge status="consumable">consumable</StatusBadge></span>}
                </p>
                <p className="text-xs text-slate-500">
                  {l.sku}{l.lastIssuedAt ? ` · issued ${formatDate(l.lastIssuedAt)}` : ''}
                </p>
                {kit && piecesOut(l) > 0 && (
                  <p className="text-xs text-slate-500">{l.components.map((c) => `${c.outstanding} × ${c.name}`).join(', ')}</p>
                )}
              </div>
              <div className="ml-auto flex items-center gap-3">
                {stepper ? (
                  <div data-keep className="cursor-default">
                    <QuantityStepper line={l} value={qtyOf(l)} invalid={invalid(l) && qtyOf(l) !== ''}
                      onChange={(v) => { setError(''); setPicked((p) => ({ ...p, [l.itemId]: v })) }} />
                  </div>
                ) : (
                  <div className="text-right"><OutstandingQuantity line={l} /></div>
                )}
                <button type="button" onClick={() => onOptions(l)} className="btn-ghost btn-sm"
                  title={kit ? 'Return only some pieces or sets' : 'Return in another unit, or with a note'}>
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  {kit ? 'Pieces' : 'Options'}
                </button>
              </div>
            </li>
          )
        })}
      </ul>

      {lines.length > PREVIEW_LINES && (
        <button type="button" onClick={() => setExpanded((v) => !v)}
          className="w-full border-t border-slate-100 px-4 py-2 text-xs font-medium text-primary-700 hover:bg-slate-50">
          {expanded ? 'Show fewer' : `Show all ${lines.length} items`}
        </button>
      )}

      {selected.length > 0 && (
        // sticks to the bottom of the screen while the card is longer than the view
        <div className="sticky bottom-0 z-10 space-y-3 rounded-b-xl border-t border-primary-200 bg-white px-4 py-3 shadow-[0_-4px_12px_-6px_rgba(15,23,42,0.15)]">
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {hasConsumable && (
            <label className="block text-xs font-medium text-slate-600">
              Why are the consumables coming back?
              <Select className="input mt-1" value={reason} onChange={(e) => setReason(e.target.value)}>
                {CONSUMABLE_REASONS.map((r) => <option key={r}>{r}</option>)}
              </Select>
            </label>
          )}
          {extra && (
            <div className="space-y-2">
              <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Note for this return" aria-label="Note" />
              <BackdateField value={when} onChange={setWhen} />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-sm text-slate-600">{selected.length} of {lines.length} selected</span>
            <button type="button" className="btn-ghost btn-sm" aria-expanded={extra} onClick={() => (extra ? closeExtra() : setExtra(true))}>
              {extra ? 'Remove' : 'Add'} {isAdmin ? 'note or date' : 'note'}
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={clearAll} disabled={busy}>Clear</button>
            <button type="submit" className="btn-primary" disabled={busy || blocked}>
              <RotateCcw className="h-4 w-4" />
              {busy ? 'Saving…' : `Return ${plural(selected.length, 'item', 'items')}`}
            </button>
          </div>
        </div>
      )}
    </form>
  )
}
