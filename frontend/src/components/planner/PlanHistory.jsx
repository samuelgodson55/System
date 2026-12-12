import { useCallback, useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { api } from '../../utils/api'
import { toast } from '../../utils/toast'

const signed = (n) => (n > 0 ? `+${n}` : String(n))

/**
 * "How earlier plans compared": the plans people saved, set beside the Cleaners number recorded after each event.
 * Loaded only when opened (and again after a plan is saved), so it costs nothing until someone looks. Read-only apart from
 * removing a saved plan. Any failure is shown in place and never affects the planner.
 */
export default function PlanHistory({ saveState, onChanged }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    try {
      setData(await api.getCleaningLog())
      setError('')
    } catch (e) {
      setError(e?.message || 'unknown error')
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => { if (open) load() }, [open, load, saveState])

  const remove = async (id) => {
    try {
      await api.deleteCleaningLog(id)
      await load()
      onChanged?.()
    } catch (e) {
      toast.error(e?.message || 'Could not remove that plan')
    }
  }

  const rows = data?.rows || []
  const sum = data?.summary
  return (
    <details className="mt-3 text-xs text-slate-600" onToggle={(e) => setOpen(e.currentTarget.open)} data-testid="plan-history">
      <summary className="cursor-pointer font-medium text-slate-700">How earlier plans compared with what events needed</summary>
      <div className={`mt-2 ${busy ? 'opacity-60' : ''}`}>
        {error && <p className="text-amber-700" role="alert">Could not load the saved plans ({error}).</p>}
        {data?.unreadable && <p className="text-amber-700" role="alert">The saved plans could not be read. Nothing was changed; ask an administrator to check them.</p>}
        {data && !rows.length && !error && <p>No plans saved yet. Save a plan above, then record the event’s numbers afterwards (Record event numbers) and it shows up here.</p>}
        {sum?.compared > 0 && (
          <p className="mb-2 text-slate-700" data-testid="plan-history-summary">
            {sum.compared} compared. On average the plan was {Math.abs(sum.meanPct)}% {sum.meanPct > 0 ? 'short' : sum.meanPct < 0 ? 'over' : 'spot on'}; {sum.within10Pct}% were within 10%.
            {sum.waiting > 0 && ` ${sum.waiting} more ${sum.waiting === 1 ? 'is' : 'are'} waiting for the event’s numbers.`}
          </p>
        )}
        {data?.oftenLeftOut?.length > 0 && (
          <p className="mb-2 text-slate-700">Places events used that plans left out: {data.oftenLeftOut.map((l) => `${l.name} (${l.count}×)`).join(', ')}.</p>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-left">
              <thead className="text-slate-500">
                <tr><th className="py-1 pr-2 font-medium">Event</th><th className="px-2 text-right font-medium">Planned</th><th className="px-2 text-right font-medium">Recorded</th><th className="px-2 text-right font-medium">Off by</th><th className="px-2 font-medium">Left out</th><th /></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-primary-100 align-top">
                    <td className="py-1 pr-2 text-slate-800">{r.name}{r.date ? <span className="text-slate-400"> · {r.date}</span> : null}</td>
                    <td className="px-2 text-right tabular-nums">{r.planned}</td>
                    <td className="px-2 text-right tabular-nums">{r.actual ?? <span className="text-slate-400">{r.status === 'waiting' ? 'not yet' : '–'}</span>}</td>
                    <td className="px-2 text-right tabular-nums">{r.diff === null ? '' : `${signed(r.diff)}${r.pct !== null ? ` (${signed(r.pct)}%)` : ''}`}</td>
                    <td className="px-2">{r.leftOut.map((l) => l.name).join(', ')}</td>
                    <td className="pl-2 text-right">
                      <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => remove(r.id)} aria-label={`Remove the saved plan for ${r.name}`}><Trash2 className="h-3.5 w-3.5" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  )
}
