import { Info, Sparkles } from 'lucide-react'

const plural = (n, one, many) => (n === 1 ? one : many)

/**
 * The cleaning team the locations in use need, straight from the site's cleaning plan: people per zone, per shift and
 * in total, with a way to use that number for "Cleaners" in the plan and e-mail. Shows figures only; saves nothing.
 */
export default function CleaningDeployment({ calc, loading, error, mode, onMode, includeInEmail, onIncludeInEmail }) {
  if (error) return <p className="text-sm text-amber-700" role="alert">The cleaning deployment could not be worked out ({error}). The rest of the planner is not affected.</p>
  if (!calc) return null
  const shifts = calc.shifts || []
  const many = shifts.length > 1
  const zones = (calc.zones || []).filter((z) => z.active)
  const t = calc.totals
  const pct = calc.full?.cleaners ? Math.round((t.cleaners / calc.full.cleaners) * 100) : 0
  const label = (s) => `${s.name} ${s.start}–${s.end}`
  const btn = (active) =>
    `rounded-lg px-3 py-1.5 text-sm ring-1 ${active ? 'bg-primary-600 text-white ring-primary-600' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'}`

  return (
    <div className={`rounded-lg border border-primary-100 bg-primary-50/40 p-3 ${loading ? 'opacity-60' : ''}`} data-testid="cleaning-deployment" aria-busy={loading}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800"><Sparkles className="h-4 w-4 text-primary-600" /> Cleaning deployment for these locations</h3>
        <span className="text-xs text-slate-500">{calc.plan?.name}{calc.plan?.source ? ` · ${calc.plan.source}` : ''}</span>
      </div>

      {t.cleaners === 0 ? (
        <p className="mt-2 text-sm text-slate-600">None of the ticked locations has a duty post in the cleaning plan, so there is nothing to add up.</p>
      ) : (
        <>
          <p className="mt-2 text-sm text-slate-800">
            <strong>{t.cleaners}</strong> {plural(t.cleaners, 'cleaner', 'cleaners')} {many ? 'per shift' : 'on duty'} ({t.areaCleaners} area + {t.attendants.total} restroom {plural(t.attendants.total, 'attendant', 'attendants')}
            {t.attendants.total ? `: ${t.attendants.male}M / ${t.attendants.female}F` : ''}), plus {t.managers} zone {plural(t.managers, 'manager', 'managers')}.
            {many && <> Both shifts together: <strong>{calc.allShifts.cleaners}</strong>.</>}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {pct}% of the full building ({calc.full.cleaners} {many ? 'per shift' : ''}){many ? `. Every shift is staffed the same: ${shifts.map(label).join(' · ')}` : ''}.
          </p>

          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[26rem] text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-2 font-medium">Zone</th>
                  <th className="px-2 text-right font-medium">Area</th>
                  <th className="px-2 text-right font-medium">Restroom</th>
                  <th className="px-2 text-right font-medium">Managers</th>
                  <th className="pl-2 text-right font-medium">Cleaners</th>
                </tr>
              </thead>
              <tbody>
                {zones.map((z) => (
                  <tr key={z.id} className="border-t border-primary-100">
                    <td className="py-1 pr-2 text-slate-800">{z.name}</td>
                    <td className="px-2 text-right tabular-nums">{z.areaCleaners}</td>
                    <td className="px-2 text-right tabular-nums">{z.attendants.total}</td>
                    <td className="px-2 text-right tabular-nums">{z.managers}</td>
                    <td className="pl-2 text-right font-semibold tabular-nums">{z.cleaners}</td>
                  </tr>
                ))}
                <tr className="border-t border-primary-200 font-semibold">
                  <td className="py-1 pr-2">Total {many ? 'per shift' : ''}</td>
                  <td className="px-2 text-right tabular-nums">{t.areaCleaners}</td>
                  <td className="px-2 text-right tabular-nums">{t.attendants.total}</td>
                  <td className="px-2 text-right tabular-nums">{t.managers}</td>
                  <td className="pl-2 text-right tabular-nums">{t.cleaners}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <details className="mt-1 text-xs text-slate-600">
            <summary className="cursor-pointer font-medium text-slate-700">Duty posts ({t.posts})</summary>
            <div className="mt-1 space-y-1.5">
              {zones.map((z) => (
                <div key={z.id}>
                  <p className="font-medium text-slate-700">{z.name}</p>
                  <ul className="ml-4 list-disc">
                    {z.posts.map((p) => (
                      <li key={p.id}>
                        {p.name}: {p.count}
                        {p.restroom ? ` (${p.male}M / ${p.female}F)` : ''}
                        {p.shared && p.locationsInUse < p.locationsTotal ? ` · ${p.locationsInUse} of ${p.locationsTotal} places in use` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </details>

          {calc.sharedTeams?.length > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              Not included (not tied to a place, add by hand if needed):{' '}
              {calc.sharedTeams.map((s) => `${s.name} ${s.perShift.join(' / ')}${many ? ` (${shifts.map((x) => x.name).join(' / ')})` : ''}`).join('; ')}.
            </p>
          )}

          <div className="mt-3 border-t border-primary-100 pt-3">
            <p className="mb-1.5 text-xs font-medium text-slate-700">Use this for “Cleaners” in the plan and the e-mail</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btn(mode === 'shift')} aria-pressed={mode === 'shift'} onClick={() => onMode(mode === 'shift' ? null : 'shift')}>
                {t.cleaners} {many ? 'per shift' : plural(t.cleaners, 'cleaner', 'cleaners')}
              </button>
              {many && (
                <button type="button" className={btn(mode === 'all')} aria-pressed={mode === 'all'} onClick={() => onMode(mode === 'all' ? null : 'all')}>
                  {calc.allShifts.cleaners} across all {shifts.length} shifts
                </button>
              )}
              {mode && <button type="button" className="text-xs text-slate-500 underline" onClick={() => onMode(null)}>Stop using</button>}
            </div>
            {mode && (
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" className="h-4 w-4" checked={includeInEmail} onChange={(e) => onIncludeInEmail(e.target.checked)} />
                Add the zone-by-zone breakdown to the e-mail
              </label>
            )}
            <p className="mt-1 flex gap-1.5 text-xs text-slate-400">
              <Info className="mt-0.5 h-3 w-3 shrink-0" />
              <span>Your past events’ cleaner numbers are still shown (and kept) below for comparison. Editing the Cleaners box yourself switches this off.</span>
            </p>
          </div>
        </>
      )}
      {calc.unknown?.length > 0 && <p className="mt-2 text-xs text-amber-700">{calc.unknown.length} ticked location{calc.unknown.length === 1 ? ' is' : 's are'} no longer in the plan and {calc.unknown.length === 1 ? 'was' : 'were'} ignored.</p>}
    </div>
  )
}
