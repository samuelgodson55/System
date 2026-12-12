import { AlertTriangle, BookmarkCheck, Info, Lightbulb, Plus, Sparkles } from 'lucide-react'
import { adjustmentLines, cleanersFor } from '../../utils/cleaningPlan'
import PlanHistory from './PlanHistory'
import DeploymentExport from './DeploymentExport'

const plural = (n, one, many) => (n === 1 ? one : many)

/**
 * The cleaning team the locations in use need, straight from the site's cleaning plan: people per zone, per shift and
 * in total, with a way to use that number for "Cleaners" in the plan and e-mail. Shows figures only; saves nothing.
 */
export default function CleaningDeployment({
  calc, loading, error, mode, onMode, includeInEmail, onIncludeInEmail,
  // optional: gap-filling and plan history. Left out, the card behaves exactly as it did before they existed.
  adj, onAdj, onAddLocations, onSavePlan, saveState, canLink = false, onLogChanged, onDismissRequested,
  // optional: with the site's plan (and the event's details) the card can offer "Download sheet"
  plan, event,
}) {
  if (error) return <p className="text-sm text-amber-700" role="alert">The cleaning deployment could not be worked out ({error}). The rest of the planner is not affected.</p>
  if (!calc) return null
  const shifts = calc.shifts || []
  const many = shifts.length > 1
  const zones = (calc.zones || []).filter((z) => z.active)
  const t = calc.totals
  const pct = calc.full?.cleaners ? Math.round((t.cleaners / calc.full.cleaners) * 100) : 0
  const label = (s) => `${s.name} ${s.start}–${s.end}`
  const cov = calc.coverage || null
  const adjusted = calc.adjusted || null
  const shiftN = cleanersFor(calc, 'shift')
  const allN = cleanersFor(calc, 'all')
  const sentences = adjustmentLines(calc)
  const implied = cov?.implied || []
  const estimated = cov?.estimated || []
  const blankNoEstimate = (cov?.blank || []).filter((b) => !b.estimated)
  const lapses = calc.lapses || null
  const hasGaps = !!(cov && (implied.length || (cov.blank || []).length || cov.teams?.length || lapses?.suggestedUpliftPct || lapses?.ranOverPct))
  const patch = (p) => onAdj && onAdj({ ...adj, ...p })
  const toggleTeam = (i) => patch({ teams: adj.teams.includes(i) ? adj.teams.filter((x) => x !== i) : [...adj.teams, i].sort((a, b) => a - b) })
  const btn = (active) =>
    `rounded-lg px-3 py-1.5 text-sm ring-1 ${active ? 'bg-primary-600 text-white ring-primary-600' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'}`

  return (
    <div className={`rounded-lg border border-primary-100 bg-primary-50/40 p-3 ${loading ? 'opacity-60' : ''}`} data-testid="cleaning-deployment" aria-busy={loading}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800"><Sparkles className="h-4 w-4 text-primary-600" /> Cleaning deployment for these locations</h3>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
          {calc.plan?.name}{calc.plan?.source ? ` · ${calc.plan.source}` : ''}
          {plan && <DeploymentExport calc={calc} plan={plan} event={event} disabled={loading} />}
        </span>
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

          {hasGaps && adj && (
            <div className="mt-3 space-y-3 rounded-lg border border-amber-200 bg-amber-50/50 p-3" data-testid="cleaning-gaps">
              <h4 className="flex items-center gap-2 text-sm font-semibold text-slate-800"><Lightbulb className="h-4 w-4 text-amber-600" /> Gaps in this plan</h4>

              {implied.length > 0 && (
                <div data-testid="gaps-implied">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className="text-xs font-medium text-slate-700">Probably also in use, but not ticked</p>
                    {implied.length > 1 && (
                      <button type="button" className="text-xs font-medium text-primary-600 hover:underline" onClick={() => onAddLocations(implied.map((x) => x.id))}>
                        Add all {implied.length} (+{implied.reduce((n, x) => n + x.addsCleaners, 0)} cleaners)
                      </button>
                    )}
                  </div>
                  <ul className="mt-1 space-y-1.5">
                    {implied.map((x) => (
                      <li key={x.id} className="flex items-start justify-between gap-2 rounded-md bg-white px-2 py-1.5 text-sm ring-1 ring-amber-100">
                        <span className="min-w-0">
                          <span className="font-medium text-slate-800">{x.name}</span>
                          <span className="ml-1.5 text-xs text-slate-500">+{x.addsCleaners} {plural(x.addsCleaners, 'cleaner', 'cleaners')}{x.addsManagers ? `, +${x.addsManagers} ${plural(x.addsManagers, 'manager', 'managers')}` : ''}</span>
                          <span className="block text-xs text-slate-500">{x.reason}{x.also?.length ? ` · also: ${x.also.join('; ')}` : ''}</span>
                        </span>
                        <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary-700 ring-1 ring-primary-200 hover:bg-primary-50" onClick={() => onAddLocations([x.id])} aria-label={`Add ${x.name} to the locations in use`}>
                          <Plus className="h-3 w-3" /> Add
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {estimated.length > 0 && (
                <div data-testid="gaps-estimated">
                  <p className="text-xs font-medium text-slate-700">
                    {estimated.every((e) => e.source === 'sheet')
                      ? 'Asked for on the activation sheet, but not in the plan'
                      : estimated.some((e) => e.source === 'sheet') ? 'No duty post in the plan (ticked, or asked for on the activation sheet)' : `Ticked, but the plan has no duty post for ${estimated.length === 1 ? 'it' : 'them'}`}
                  </p>
                  <ul className="mt-1 space-y-0.5 pl-1 text-xs text-slate-600">
                    {estimated.map((e) => (
                      <li key={e.id} className="flex items-start justify-between gap-2">
                        <span><strong className="text-slate-800">{e.name}</strong>: about {e.cleaners} ({e.confidence} estimate). {e.reason}.</span>
                        {e.source === 'sheet' && onDismissRequested && (
                          <button type="button" className="shrink-0 text-slate-400 hover:text-red-600" onClick={() => onDismissRequested(e.name)} aria-label={`Not needed: remove ${e.name} from the estimates`}>Not needed</button>
                        )}
                      </li>
                    ))}
                  </ul>
                  <label className="mt-1.5 flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                    <input type="checkbox" className="h-4 w-4" checked={adj.estimates} onChange={(e) => patch({ estimates: e.target.checked })} />
                    Include {estimated.length === 1 ? 'this estimate' : 'these estimates'} in the Cleaners number
                  </label>
                </div>
              )}

              {blankNoEstimate.length > 0 && (
                <p className="flex gap-1.5 text-xs text-amber-800" role="status">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{blankNoEstimate.map((b) => b.name).join(', ')} {blankNoEstimate.length === 1 ? 'has' : 'have'} no duty post and no similar area to learn from, so nobody is counted for {blankNoEstimate.length === 1 ? 'it' : 'them'}. Add a duty post under “Edit event locations”, or allow for it by hand.</span>
                </p>
              )}

              {cov.teams?.length > 0 && (
                <div data-testid="gaps-teams">
                  <p className="text-xs font-medium text-slate-700">Teams not tied to a place <span className="font-normal text-slate-500">(left out unless you add them)</span></p>
                  <div className="mt-1 space-y-1">
                    {cov.teams.map((t) => (
                      <label key={t.index} className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                        <input type="checkbox" className="h-4 w-4" checked={adj.teams.includes(t.index)} onChange={() => toggleTeam(t.index)} />
                        <span>Add {t.name}: {t.perShift.join(' / ')}{many ? ` (${shifts.map((x) => x.name).join(' / ')})` : ''}{t.note ? ` · ${t.note}` : ''}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {lapses?.suggestedUpliftPct > 0 && (
                <div data-testid="gaps-uplift" className="rounded-md bg-white p-2 text-xs ring-1 ring-amber-100">
                  <p className="text-slate-700">
                    The last {lapses.compared} plans that were compared with what events really needed ran <strong>{Math.abs(lapses.meanPct)}% short</strong> on cleaners.
                  </p>
                  <label className="mt-1 flex cursor-pointer items-center gap-2 text-slate-700">
                    <input type="checkbox" className="h-4 w-4" checked={adj.uplift === lapses.suggestedUpliftPct} onChange={(e) => patch({ uplift: e.target.checked ? lapses.suggestedUpliftPct : 0 })} />
                    Allow {lapses.suggestedUpliftPct}% extra
                  </label>
                </div>
              )}
              {lapses?.ranOverPct > 0 && (
                <p className="flex gap-1.5 text-xs text-slate-600"><Info className="mt-0.5 h-3 w-3 shrink-0" /> Recent plans ran about {lapses.ranOverPct}% over what events needed. Nothing is taken off automatically: check whether the plan is generous for these locations.</p>
              )}
            </div>
          )}

          {adjusted?.changed && (
            <p className="mt-2 rounded-md bg-primary-100/60 px-2 py-1.5 text-sm text-slate-800" data-testid="cleaning-adjusted">
              With the adjustments: <strong>{shiftN}</strong> {many ? 'on the busiest shift' : plural(shiftN, 'cleaner', 'cleaners')}
              {many && <>, <strong>{allN}</strong> across all {shifts.length} shifts</>} (the plan alone says {t.cleaners}).
              <span className="mt-0.5 block text-xs text-slate-600">{sentences.join(' · ')}</span>
            </p>
          )}

          {(!hasGaps || !adj) && calc.sharedTeams?.length > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              Not included (not tied to a place, add by hand if needed):{' '}
              {calc.sharedTeams.map((s) => `${s.name} ${s.perShift.join(' / ')}${many ? ` (${shifts.map((x) => x.name).join(' / ')})` : ''}`).join('; ')}.
            </p>
          )}

          <div className="mt-3 border-t border-primary-100 pt-3">
            <p className="mb-1.5 text-xs font-medium text-slate-700">Use this for “Cleaners” in the plan and the e-mail</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btn(mode === 'shift')} aria-pressed={mode === 'shift'} onClick={() => onMode(mode === 'shift' ? null : 'shift')}>
                {shiftN} {many ? (adjusted?.perShift?.some((x) => x.cleaners !== shiftN) ? 'on the busiest shift' : 'per shift') : plural(shiftN, 'cleaner', 'cleaners')}
              </button>
              {many && (
                <button type="button" className={btn(mode === 'all')} aria-pressed={mode === 'all'} onClick={() => onMode(mode === 'all' ? null : 'all')}>
                  {allN} across all {shifts.length} shifts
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

          {onSavePlan && (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-primary-100 pt-3" data-testid="cleaning-save-plan">
              <button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50 disabled:opacity-50" disabled={saveState === 'saving'} onClick={onSavePlan}>
                <BookmarkCheck className="h-4 w-4 text-primary-600" /> {saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved. Save again to update' : 'Save this plan to compare later'}
              </button>
              <span className="text-xs text-slate-500">
                {canLink ? 'After the event, record its numbers and the planner compares them with this plan to learn where it fell short.' : 'Pick the event above first, so it can be compared with what really happened.'}
              </span>
            </div>
          )}
        </>
      )}
      {onSavePlan && <PlanHistory saveState={saveState} onChanged={onLogChanged} />}
      {calc.unknown?.length > 0 && <p className="mt-2 text-xs text-amber-700">{calc.unknown.length} ticked location{calc.unknown.length === 1 ? ' is' : 's are'} no longer in the plan and {calc.unknown.length === 1 ? 'was' : 'were'} ignored.</p>}
    </div>
  )
}
