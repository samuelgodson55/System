import { useEffect, useMemo, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import Modal from '../Modal'
import { useConfirm } from '../ConfirmProvider'
import { useCloseGuard } from '../../hooks/useCloseGuard'
import { api } from '../../utils/api'
import { draftProblems, fromDraft, fullUseHeads, toDraft, uniqueId, withoutLocation } from '../../utils/cleaningPlan'

const numText = (v) => (v === '' ? '' : String(Math.max(0, Math.trunc(Number(v) || 0))))

/**
 * Admin screen for the site's event locations and cleaning plan: the places an event can use, the zones, and the duty
 * posts (cleaners / restroom attendants) each place switches on. Nothing is saved until "Save". The event planner,
 * stock and past events are never touched; saving only replaces this site's plan.
 */
export default function CleaningPlanEditor({ open, onClose, seed, fromTemplate, updatedAt, hasSaved, onSaved, onRemoved }) {
  const confirm = useConfirm()
  const [draft, setDraft] = useState(null)
  const [initial, setInitial] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open || !seed) return
    const d = toDraft(seed)
    setDraft(d)
    setInitial(JSON.stringify(d))
    setError('')
  }, [open, seed])

  const dirty = !!draft && (fromTemplate || JSON.stringify(draft) !== initial)
  const requestClose = useCloseGuard(dirty, onClose, busy) // Cancel asks before throwing typed changes away, like the X
  const heads = useMemo(() => (draft ? fullUseHeads(draft) : { cleaners: 0, attendants: 0, posts: 0 }), [draft])
  const problems = useMemo(() => (draft ? draftProblems(draft) : []), [draft])
  if (!open || !draft) return null

  const patch = (p) => setDraft((d) => ({ ...d, ...p }))
  const setZone = (zi, p) => setDraft((d) => ({ ...d, zones: d.zones.map((z, i) => (i === zi ? { ...z, ...p } : z)) }))
  const setPost = (zi, pi, p) => setDraft((d) => ({ ...d, zones: d.zones.map((z, i) => (i === zi ? { ...z, posts: z.posts.map((x, j) => (j === pi ? { ...x, ...p } : x)) } : z)) }))
  const allPostIds = () => draft.zones.flatMap((z) => z.posts.map((p) => p.id))

  const addLocation = () => patch({ locations: [...draft.locations, { id: uniqueId('new-location', draft.locations.map((l) => l.id), 'location'), name: '', note: '' }] })
  const addZone = () => patch({ zones: [...draft.zones, { id: uniqueId('zone', draft.zones.map((z) => z.id), 'zone'), name: `Zone ${draft.zones.length + 1}`, managers: '1', posts: [] }] })
  const addPost = (zi, restroom) =>
    setZone(zi, {
      posts: [
        ...draft.zones[zi].posts,
        { id: uniqueId(`z${zi + 1}-post`, allPostIds(), 'post'), name: restroom ? 'New restroom — attendants' : 'New duty post', locations: [], ...(restroom ? { restroom: true, male: '1', female: '1' } : { count: '1' }) },
      ],
    })
  const toggleLoc = (zi, pi, id) => {
    const cur = draft.zones[zi].posts[pi].locations
    setPost(zi, pi, { locations: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] })
  }
  const setShift = (i, p) => patch({ shifts: draft.shifts.map((s, j) => (j === i ? { ...s, ...p } : s)) })
  const addShift = () =>
    patch({ shifts: [...draft.shifts, { name: `Shift ${draft.shifts.length + 1}`, start: '07:00', end: '19:00' }], sharedTeams: (draft.sharedTeams || []).map((t) => ({ ...t, perShift: [...t.perShift, '0'] })) })
  const removeShift = (i) => patch({ shifts: draft.shifts.filter((_, j) => j !== i), sharedTeams: (draft.sharedTeams || []).map((t) => ({ ...t, perShift: t.perShift.filter((_, j) => j !== i) })) })
  const setTeam = (i, p) => patch({ sharedTeams: draft.sharedTeams.map((t, j) => (j === i ? { ...t, ...p } : t)) })

  const save = async () => {
    if (problems.length) { setError(problems[0]); return }
    setBusy(true)
    setError('')
    try {
      const res = await api.saveCleaningPlan({ plan: fromDraft(draft), expectedUpdatedAt: updatedAt ?? null })
      await onSaved(res)
      onClose()
    } catch (e) {
      setError(e?.message || 'Could not save the cleaning plan')
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    const ok = await confirm({
      title: 'Remove the cleaning plan?',
      message: 'The Event Planner will stop offering locations for this site. Past events, stock and recorded numbers are not affected. You can load the plan again later.',
      confirmLabel: 'Remove plan',
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      await api.deleteCleaningPlan()
      await onRemoved()
      onClose()
    } catch (e) {
      setError(e?.message || 'Could not remove the cleaning plan')
    } finally {
      setBusy(false)
    }
  }

  const label = 'mb-1 block text-xs font-medium text-slate-600'
  return (
    <Modal open={open} onClose={onClose} title="Event locations & cleaning plan" size="xl" dirty={dirty} busy={busy}>
      <div className="space-y-5 text-sm">
        <p className="text-slate-600">
          The places an event can use, and the duty posts each one switches on. When a planner ticks locations for an event, the cleaning team is worked out from this plan.
          {fromTemplate && <strong className="block text-amber-700">This is the built-in WSC plan (v1.0). Check it, change anything that differs, then press Save. Nothing is stored until you do.</strong>}
        </p>

        <section className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className={label}>Plan name</span><input className="input" value={draft.name} maxLength={100} onChange={(e) => patch({ name: e.target.value })} /></label>
          <label className="block"><span className={label}>Reference <span className="font-normal text-slate-400">(optional)</span></span><input className="input" value={draft.source || ''} maxLength={120} onChange={(e) => patch({ source: e.target.value })} /></label>
        </section>

        <section>
          <h3 className="mb-1 font-semibold text-slate-800">Shifts</h3>
          <p className="mb-2 text-xs text-slate-500">Every shift is staffed with the same team, as the cleaning plan sets out.</p>
          <ul className="space-y-2">
            {draft.shifts.map((s, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                <input className="input w-32" aria-label="Shift name" value={s.name} maxLength={30} onChange={(e) => setShift(i, { name: e.target.value })} />
                <input type="time" className="input w-32" aria-label="Shift start" value={s.start} onChange={(e) => setShift(i, { start: e.target.value })} />
                <span className="text-slate-400">to</span>
                <input type="time" className="input w-32" aria-label="Shift end" value={s.end} onChange={(e) => setShift(i, { end: e.target.value })} />
                {draft.shifts.length > 1 && <button type="button" aria-label={`Remove shift ${s.name}`} className="btn-ghost px-2" onClick={() => removeShift(i)}><Trash2 className="h-4 w-4" /></button>}
              </li>
            ))}
          </ul>
          {draft.shifts.length < 4 && <button type="button" className="btn-secondary mt-2" onClick={addShift}><Plus className="h-4 w-4" /> Add a shift</button>}
        </section>

        <section>
          <h3 className="mb-1 font-semibold text-slate-800">Locations <span className="font-normal text-slate-400">({draft.locations.length})</span></h3>
          <p className="mb-2 text-xs text-slate-500">What a planner ticks. Use the names your events already use for the venue (for example “Main Bowl”), so past events can be matched to them.</p>
          <ul className="space-y-2">
            {draft.locations.map((l) => (
              <li key={l.id} className="flex items-center gap-2">
                <input className="input w-48 shrink-0" aria-label="Location name" value={l.name} maxLength={60} onChange={(e) => patch({ locations: draft.locations.map((x) => (x.id === l.id ? { ...x, name: e.target.value } : x)) })} placeholder="Location name" />
                <input className="input" aria-label="Location note" value={l.note || ''} maxLength={100} onChange={(e) => patch({ locations: draft.locations.map((x) => (x.id === l.id ? { ...x, note: e.target.value } : x)) })} placeholder="Note (optional)" />
                <button type="button" aria-label={`Remove location ${l.name}`} className="btn-ghost shrink-0 px-2" onClick={() => setDraft((d) => withoutLocation(d, l.id))}><Trash2 className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn-secondary mt-2" onClick={addLocation}><Plus className="h-4 w-4" /> Add a location</button>
        </section>

        <section className="space-y-3">
          <h3 className="font-semibold text-slate-800">Zones and duty posts</h3>
          {draft.zones.map((z, zi) => (
            <details key={z.id} className="rounded-lg border border-slate-200 bg-slate-50/50 p-3" open={draft.zones.length <= 2}>
              <summary className="cursor-pointer text-sm font-medium text-slate-800">{z.name || 'Unnamed zone'} <span className="font-normal text-slate-500">· {z.posts.length} post{z.posts.length === 1 ? '' : 's'}</span></summary>
              <div className="mt-3 space-y-3">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="block min-w-[12rem] flex-1"><span className={label}>Zone name</span><input className="input" value={z.name} maxLength={80} onChange={(e) => setZone(zi, { name: e.target.value })} /></label>
                  <label className="block w-28"><span className={label}>Managers / shift</span><input type="number" min="0" className="input" value={z.managers} onChange={(e) => setZone(zi, { managers: numText(e.target.value) })} /></label>
                  <button type="button" className="btn-ghost text-red-600 hover:bg-red-50" onClick={() => setDraft((d) => ({ ...d, zones: d.zones.filter((_, i) => i !== zi) }))}><Trash2 className="h-4 w-4" /> Remove zone</button>
                </div>
                <ul className="space-y-2">
                  {z.posts.map((p, pi) => (
                    <li key={p.id} className="rounded-lg border border-slate-200 bg-white p-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <input className="input min-w-[12rem] flex-1" aria-label="Duty post name" value={p.name} maxLength={100} onChange={(e) => setPost(zi, pi, { name: e.target.value })} />
                        {p.restroom ? (
                          <>
                            <label className="flex items-center gap-1 text-xs text-slate-600">M<input type="number" min="0" className="input w-16" aria-label="Male attendants" value={p.male} onChange={(e) => setPost(zi, pi, { male: numText(e.target.value) })} /></label>
                            <label className="flex items-center gap-1 text-xs text-slate-600">F<input type="number" min="0" className="input w-16" aria-label="Female attendants" value={p.female} onChange={(e) => setPost(zi, pi, { female: numText(e.target.value) })} /></label>
                          </>
                        ) : (
                          <label className="flex items-center gap-1 text-xs text-slate-600"><input type="number" min="0" className="input w-20" aria-label="Cleaners" value={p.count} onChange={(e) => setPost(zi, pi, { count: numText(e.target.value) })} /> cleaners</label>
                        )}
                        <button type="button" aria-label={`Remove post ${p.name}`} className="btn-ghost shrink-0 px-2" onClick={() => setZone(zi, { posts: z.posts.filter((_, j) => j !== pi) })}><Trash2 className="h-4 w-4" /></button>
                      </div>
                      <details className="mt-1.5 text-xs">
                        <summary className={`cursor-pointer ${p.locations.length ? 'text-slate-600' : 'font-medium text-red-600'}`}>
                          Needed when in use: {p.locations.length ? draft.locations.filter((l) => p.locations.includes(l.id)).map((l) => l.name).join(', ') : 'choose at least one location'}
                        </summary>
                        <div className="mt-1 grid gap-x-3 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
                          {draft.locations.map((l) => (
                            <label key={l.id} className="flex cursor-pointer items-center gap-1.5"><input type="checkbox" className="h-3.5 w-3.5" checked={p.locations.includes(l.id)} onChange={() => toggleLoc(zi, pi, l.id)} />{l.name || 'Unnamed'}</label>
                          ))}
                        </div>
                        {!p.restroom && p.locations.length > 1 && (
                          <label className="mt-2 flex cursor-pointer items-start gap-1.5 text-slate-600">
                            <input type="checkbox" className="mt-0.5 h-3.5 w-3.5" checked={!!p.share} onChange={(e) => setPost(zi, pi, { share: e.target.checked })} />
                            <span>One team shared by these places: its size follows how many of them are in use (for example three cinema halls, three cleaners). Otherwise the full number is needed as soon as any one is in use.</span>
                          </label>
                        )}
                      </details>
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-secondary" onClick={() => addPost(zi, false)}><Plus className="h-4 w-4" /> Add a duty post</button>
                  <button type="button" className="btn-secondary" onClick={() => addPost(zi, true)}><Plus className="h-4 w-4" /> Add a restroom</button>
                </div>
              </div>
            </details>
          ))}
          <button type="button" className="btn-secondary" onClick={addZone}><Plus className="h-4 w-4" /> Add a zone</button>
        </section>

        <section>
          <h3 className="mb-1 font-semibold text-slate-800">Shared teams <span className="font-normal text-slate-400">(optional)</span></h3>
          <p className="mb-2 text-xs text-slate-500">Teams that are not tied to a place, such as movers or a roving restock team. They are shown beside the result and never added to it.</p>
          <ul className="space-y-2">
            {(draft.sharedTeams || []).map((t, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                <input className="input w-52" aria-label="Team name" value={t.name} maxLength={60} onChange={(e) => setTeam(i, { name: e.target.value })} placeholder="Team name" />
                {draft.shifts.map((s, si) => (
                  <label key={si} className="flex items-center gap-1 text-xs text-slate-600">{s.name}<input type="number" min="0" className="input w-16" value={t.perShift[si] ?? '0'} onChange={(e) => setTeam(i, { perShift: t.perShift.map((v, k) => (k === si ? numText(e.target.value) : v)) })} /></label>
                ))}
                <button type="button" aria-label={`Remove team ${t.name}`} className="btn-ghost px-2" onClick={() => patch({ sharedTeams: draft.sharedTeams.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
          {(draft.sharedTeams || []).length < 10 && (
            <button type="button" className="btn-secondary mt-2" onClick={() => patch({ sharedTeams: [...(draft.sharedTeams || []), { name: '', perShift: draft.shifts.map(() => '0') }] })}><Plus className="h-4 w-4" /> Add a team</button>
          )}
        </section>

        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          With every location in use this plan needs <strong>{heads.cleaners}</strong> cleaners per shift ({heads.attendants} of them restroom attendants) across {heads.posts} duty posts.
        </p>
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        {!error && problems.length > 0 && <p className="text-xs text-amber-700">{problems[0]}{problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}</p>}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <div className="flex gap-2">
            <button type="button" className="btn-primary" disabled={busy || problems.length > 0} onClick={save}>{busy ? 'Saving…' : 'Save plan'}</button>
            <button type="button" className="btn-secondary" disabled={busy} onClick={requestClose}>Cancel</button>
          </div>
          {hasSaved && <button type="button" className="btn-ghost text-red-600 hover:bg-red-50" disabled={busy} onClick={remove}><Trash2 className="h-4 w-4" /> Remove plan</button>}
        </div>
      </div>
    </Modal>
  )
}
