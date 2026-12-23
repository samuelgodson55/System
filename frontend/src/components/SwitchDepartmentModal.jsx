import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowRight, Info } from 'lucide-react'
import { api } from '../utils/api'
import { toast } from '../utils/toast'
import Modal from './Modal'
import { enterFlow } from '../hooks/useEnterFlow'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const PREVIEW_DELAY_MS = 350

/**
 * Switch one person - or a whole team - to another department (admin only).
 *
 * The server previews every switch before anything is written: who moves, how many past records follow
 * them, what they still hold, and whether the department is new or looks like a mistyped copy of an
 * existing one. A person has ONE department, so their past records move with them (labels only: no
 * quantities or stock change) and anything they still hold stays returnable. After saving, the notice
 * offers Undo for a few minutes.
 *
 *   people     [{ id, name, department }]  who to switch (the dialog is open while this is non-empty)
 *   onSwitched (result) => void            refresh whatever shows department names
 */
export default function SwitchDepartmentModal({ people, onClose, onSwitched }) {
  const open = !!people?.length
  const [department, setDepartment] = useState('')
  const [known, setKnown] = useState([])
  const [preview, setPreview] = useState(null)
  const [moveHistory, setMoveHistory] = useState(true) // past records follow the person (recommended)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const seq = useRef(0)
  const idsKey = (people || []).map((p) => p.id).join(',')

  useEffect(() => {
    if (!open) return undefined
    setDepartment('')
    setMoveHistory(true)
    setPreview(null)
    setError('')
    let live = true
    api.getDepartments().then((d) => live && setKnown((d || []).map((x) => x.name))).catch(() => {})
    return () => { live = false }
  }, [open, idsKey])

  // preview whatever is typed, once typing pauses; a slow older answer never overwrites a newer one
  useEffect(() => {
    const typed = department.trim()
    setPreview(null)
    if (!open || !typed) { setChecking(false); return undefined }
    setChecking(true)
    const mine = ++seq.current
    const t = setTimeout(async () => {
      try {
        const p = await api.previewDepartmentSwitch(people.map((x) => x.id), typed, moveHistory)
        if (seq.current === mine) { setPreview(p); setError('') }
      } catch (e) {
        if (seq.current === mine) setError(e.message || 'Could not check this department')
      } finally {
        if (seq.current === mine) setChecking(false)
      }
    }, PREVIEW_DELAY_MS)
    return () => clearTimeout(t)
  }, [department, moveHistory, idsKey, open]) // eslint-disable-line react-hooks/exhaustive-deps

  // "leave in the old department" can become unavailable (someone holds items): fall back to moving them
  useEffect(() => {
    if (preview && !preview.canLeaveHistory && !moveHistory) setMoveHistory(true)
  }, [preview, moveHistory])

  const moving = useMemo(() => (preview ? preview.people.filter((p) => !p.unchanged) : []), [preview])
  const canSave = !!preview && !checking && !saving && moving.length > 0
  const single = people?.length === 1

  const undoable = (res) => res.undo
    ? {
        label: 'Undo',
        onClick: async () => {
          try {
            await api.undoDepartmentSwitch(res.undo)
          } catch (e) {
            toast.error(`Could not undo: ${e.message || 'the server refused it'}`)
            return e.status ? undefined : false // no answer: keep Undo for another try
          }
          toast.info('The department switch was taken back.')
          onSwitched?.(null)
        },
      }
    : undefined

  const save = async () => {
    if (!canSave) return
    setSaving(true)
    setError('')
    try {
      const res = await api.switchDepartment({
        ids: people.map((p) => p.id),
        department: preview.department,
        applyToHistory: moveHistory,
        expected: people.map((p) => ({ id: p.id, department: p.department || '' })),
      })
      const who = res.changed === 1 ? `“${res.people.find((p) => p.changed)?.name}”` : plural(res.changed, 'person', 'people')
      toast.success(
        res.changed
          ? `Switched ${who} to “${res.department}” ${res.applyToHistory ? ` (${plural(res.linesUpdated, 'record', 'records')} followed)` : ' (past records left where they were)'}.`
          : `Already in “${res.department}”: nothing to change.`,
        { action: res.changed ? undoable(res) : undefined }
      )
      onSwitched?.(res)
      onClose()
    } catch (e) {
      setError(e.message || 'Could not switch department')
    } finally {
      setSaving(false)
    }
  }

  const fromLabel = (d) => d || 'no department'

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={saving}
      dirty={!!department.trim() && !saving}
      title={single ? 'Switch department' : `Switch ${people?.length} people`}
      size="md"
    >
      <form
        className="space-y-4"
        onKeyDown={enterFlow}
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <p className="text-sm text-slate-500">
          {single ? (
            <>
              <span className="font-medium text-slate-700">{people[0].name}</span> is currently in{' '}
              <span className="font-medium text-slate-700">{fromLabel(people[0].department)}</span>.
            </>
          ) : (
            <>Everyone ticked moves to the department you choose.</>
          )}{' '}
          Only department labels change — never quantities or stock.
        </p>

        {error && <div role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

        <div>
          <label htmlFor="switch-dept" className="mb-1 block text-sm font-medium">Move to department</label>
          <input
            id="switch-dept"
            className="input"
            list="switch-dept-list"
            value={department}
            maxLength={120}
            autoFocus
            autoComplete="off"
            placeholder="Pick one or type a new name"
            onChange={(e) => setDepartment(e.target.value)}
          />
          <datalist id="switch-dept-list">
            {known.map((d) => <option key={d} value={d} />)}
          </datalist>
        </div>

        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium">Their past records</legend>
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="radio" name="switch-history" className="mt-1" checked={moveHistory} onChange={() => setMoveHistory(true)} />
            <span>
              <span className="font-medium text-slate-800">Move with them</span> <span className="text-xs text-emerald-700">(recommended)</span>
              <span className="block text-xs text-slate-500">
                Everything sits under the new department. Anything they still hold stays returnable.
              </span>
            </span>
          </label>
          <label className={`flex items-start gap-2 text-sm ${preview && !preview.canLeaveHistory ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
            <input
              type="radio"
              name="switch-history"
              className="mt-1"
              checked={!moveHistory}
              disabled={!!preview && !preview.canLeaveHistory}
              onChange={() => setMoveHistory(false)}
            />
            <span>
              <span className="font-medium text-slate-800">Leave in the old department</span>
              <span className="block text-xs text-slate-500">
                Past records stay in the old department’s reports; only new issues go to the new one.
                {preview && !preview.canLeaveHistory && ' Not available: someone still has items out, and their return is booked under the old department.'}
              </span>
            </span>
          </label>
        </fieldset>

        {checking && <p className="text-xs text-slate-400">Checking…</p>}

        {preview && (
          <div className="space-y-2" aria-live="polite">
            {preview.isNew ? (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p>“{preview.department}” is a new department.</p>
                  {preview.lookalikes.length > 0 && (
                    <p className="mt-1">
                      Did you mean{' '}
                      {preview.lookalikes.map((n, i) => (
                        <span key={n}>
                          {i > 0 && ', '}
                          <button type="button" className="font-semibold underline" onClick={() => setDepartment(n)}>{n}</button>
                        </span>
                      ))}
                      ?
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Joins the existing department “{preview.department}”
                {preview.peopleAlreadyThere > 0 ? ` (${plural(preview.peopleAlreadyThere, 'person', 'people')} already there)` : ''}.
              </p>
            )}

            <ul className="max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 text-sm">
              {preview.people.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{p.name}</span>
                  {p.unchanged ? (
                    <span className="text-xs text-slate-400">Already in {preview.department}</span>
                  ) : (
                    <span className="flex items-center gap-1 text-xs text-slate-500">
                      {fromLabel(p.department)} <ArrowRight className="h-3 w-3" /> {preview.department}
                      <span className="text-slate-400">
                        · {moveHistory ? `${plural(p.linesToMove, 'record', 'records')} move` : `${plural(p.staying, 'record', 'records')} stay`}
                      </span>
                    </span>
                  )}
                </li>
              ))}
            </ul>

            {preview.totals.held > 0 && (
              <p className="flex items-start gap-2 text-xs text-slate-600">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                {plural(preview.totals.held, 'item', 'items')} still out with {single ? 'them' : 'these people'} will be
                returned under “{preview.department}” from now on.
              </p>
            )}
            {moving.length > 0 && moveHistory && (
              <p className="text-xs text-slate-400">
                Reports for their old {moving.length === 1 && moving[0].department ? 'department' : 'departments'} will no longer
                list these past records.
              </p>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!canSave}>
            {saving
              ? 'Switching…'
              : preview && moving.length === 0
                ? 'Nothing to change'
                : moving.length > 1
                  ? `Switch ${moving.length} people`
                  : 'Switch department'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
