import { useEffect, useRef } from 'react'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const tidy = (n) => n === n.trim().replace(/\s+/g, ' ')
const size = (d) => d.people + d.ledgerLines

/** Keep a tidily written name first, then the most used. The admin can change it before confirming. */
export const defaultKeep = (departments) =>
  departments.reduce((best, d) => {
    if (tidy(d.name) !== tidy(best.name)) return tidy(d.name) ? d : best
    return size(d) > size(best) ? d : best
  }, departments[0])

export default function DepartmentMergeReview({ departments, keepName, applyToHistory, busy, onKeep, onHistory, onConfirm, onCancel }) {
  const ref = useRef(null)
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [keepName, departments.length])

  const keep = departments.find((d) => d.name === keepName)
  const others = departments.filter((d) => d.name !== keepName)
  if (!keep || !others.length) return null
  const people = others.reduce((n, d) => n + d.people, 0)
  const records = others.reduce((n, d) => n + d.ledgerLines, 0)

  return (
    <div ref={ref} className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <label className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium">
        Keep this one:
        <select className="input w-auto max-w-full py-1 text-xs" value={keepName} disabled={busy} onChange={(e) => onKeep(e.target.value)}>
          {departments.map((d) => (
            <option key={d.name} value={d.name}>
              {d.name} ({plural(d.people, 'person', 'people')}, {plural(d.ledgerLines, 'record', 'records')})
            </option>
          ))}
        </select>
      </label>
      <p>
        Merge {others.map((d) => `“${d.name}”`).join(', ')} into <strong>“{keep.name}”</strong>?{' '}
        {plural(people, 'person moves', 'people move')}
        {applyToHistory
          ? `, and ${plural(records, 'past record is', 'past records are')} relabelled (all sites).`
          : `. ${plural(records, 'past record keeps', 'past records keep')} the old name, so departments with records stay in the list.`}{' '}
        Quantities and stock are not changed.
      </p>
      <label className="mt-2 flex items-start gap-2 text-xs">
        <input type="checkbox" className="mt-0.5" checked={applyToHistory} disabled={busy} onChange={(e) => onHistory(e.target.checked)} />
        <span>Also rename past issue and return records (recommended).</span>
      </label>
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
