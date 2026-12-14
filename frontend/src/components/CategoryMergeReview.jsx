import { useEffect, useRef } from 'react'
import { AlertTriangle } from 'lucide-react'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const names = (list) => list.map((c) => `“${c.name}”`).join(', ')

/** Keep the one with the most items by default (ties: first). The admin can change it before confirming. */
export const defaultKeep = (categories) =>
  categories.reduce((best, c) => (c.itemCount > best.itemCount ? c : best), categories[0])

/** The review step: what moves, what disappears, and any hold / tracking that changes for some items. */
export default function CategoryMergeReview({ categories, keepId, busy, onKeep, onConfirm, onCancel }) {
  const ref = useRef(null)
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [keepId, categories.length])

  const keep = categories.find((c) => c.id === keepId)
  const others = categories.filter((c) => c.id !== keepId)
  if (!keep || !others.length) return null

  const total = categories.reduce((n, c) => n + c.itemCount, 0)
  const moving = total - keep.itemCount
  // a hold or tracking on ANY of them applies to the merged category, so say whose items gain it
  const gains = (flag) =>
    categories.some((c) => c[flag]) ? categories.filter((c) => !c[flag] && c.itemCount > 0) : []
  const newlyHeld = gains('issueHold')
  const newlyTracked = gains('trackReturns')

  return (
    <div ref={ref} className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <label className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium">
        Keep this one:
        <select className="input w-auto max-w-full py-1 text-xs" value={keep.id} disabled={busy} onChange={(e) => onKeep(e.target.value)}>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({plural(c.itemCount, 'item', 'items')})
            </option>
          ))}
        </select>
      </label>
      <p>
        Merge {names(others)} into <strong>“{keep.name}”</strong>? {plural(moving, 'item moves', 'items move')} (all
        sites), leaving {plural(total, 'item', 'items')} in “{keep.name}”.{' '}
        {others.length === 1 ? 'The other category is' : 'The other categories are'} removed. Quantities, SKUs and
        history stay as they are.
      </p>
      {newlyHeld.length > 0 && (
        <p className="mt-2 flex gap-1.5 font-medium">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          Issue hold will now also cover items from {names(newlyHeld)}.
        </p>
      )}
      {newlyTracked.length > 0 && (
        <p className="mt-2 flex gap-1.5 font-medium">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          Items from {names(newlyTracked)} will join the Recovered Parts register.
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn-primary" disabled={busy} onClick={onConfirm}>
          {busy ? 'Merging…' : 'Merge'}
        </button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}
