import { AlertTriangle } from 'lucide-react'

/** "Possible duplicates" cards: groups = [{ key, label, reason }]. Each one only opens the review. */
export default function MergeSuggestions({ groups, busy, onReview }) {
  if (!groups.length) return null
  return (
    <section aria-label="Possible duplicates">
      <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800">
        <AlertTriangle className="h-4 w-4 text-amber-500" /> Possible duplicates
        <span className="font-normal text-slate-400">({groups.length})</span>
      </h3>
      <ul className="max-h-48 space-y-2 overflow-y-auto">
        {groups.map((g) => (
          <li key={g.key} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-slate-700">{g.label}</p>
              <p className="text-xs text-slate-400">{g.reason}</p>
            </div>
            <button type="button" className="btn-secondary shrink-0 px-2.5 py-1 text-xs" disabled={busy} onClick={() => onReview(g)}>
              Review merge
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
