import { useCallback, useEffect, useState } from 'react'
import { Pencil, Check, X } from 'lucide-react'
import { api } from '../utils/api'
import Modal from './Modal'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/**
 * Rename a department for everyone in it at once (admin only). Every saved person in it and every
 * past issue/return record filed under it follows the new name. If the new name is already another
 * department, the two are merged after a confirmation. Only the department label changes:
 * quantities, items, dates and stock levels are never touched.
 */
export default function DepartmentManagerModal({ open, onClose, onRenamed }) {
  const [departments, setDepartments] = useState([])
  const [loading, setLoading] = useState(false)
  const [editing, setEditing] = useState(null) // department name being renamed
  const [draft, setDraft] = useState('')
  const [applyToHistory, setApplyToHistory] = useState(true)
  const [mergeAsk, setMergeAsk] = useState(null) // { from, existing }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setDepartments(await api.getDepartments())
    } catch (e) {
      setError(e.message || 'Could not load departments')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) {
      setEditing(null)
      setMergeAsk(null)
      setApplyToHistory(true)
      setError('')
      setNotice('')
      load()
    }
  }, [open, load])

  const startEdit = (d) => {
    setEditing(d.name)
    setDraft(d.name)
    setMergeAsk(null)
    setError('')
    setNotice('')
  }

  const save = async (d, merge = false) => {
    if (busy) return // a second Enter press while saving must not send the request twice
    const to = draft.trim().replace(/\s+/g, ' ')
    if (!to) return setError('Department name is required')
    if (to === d.name) return setEditing(null)
    setBusy(true)
    setError('')
    try {
      const res = await api.renameDepartment({ from: d.name, to, merge, applyToHistory })
      setEditing(null)
      setMergeAsk(null)
      setNotice(
        `${res.merged ? 'Merged into' : 'Renamed to'} “${res.department}”: ${plural(res.peopleUpdated, 'person', 'people')}` +
          (res.ledgerLinesUpdated ? ` and ${plural(res.ledgerLinesUpdated, 'past record', 'past records')} updated.` : ' updated.')
      )
      await load()
      onRenamed?.(d.name, res)
    } catch (e) {
      if (e.code === 'DEPARTMENT_EXISTS') setMergeAsk({ from: d, existing: e.data?.existing })
      else setError(e.message || 'Could not rename the department')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Manage departments" size="md">
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          Renaming a department updates every person in it and their past records, across all sites. Rename it to an
          existing department to merge the two. Only the department name changes, never quantities or stock.
        </p>

        {error && <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
        {notice && <div className="rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{notice}</div>}

        {mergeAsk && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p>
              “{mergeAsk.existing?.name || draft}” already exists. Merge “{mergeAsk.from.name}” into it? Everyone in “
              {mergeAsk.from.name}” moves there and “{mergeAsk.from.name}” disappears.
            </p>
            <div className="mt-2 flex gap-2">
              <button className="btn-primary" disabled={busy} onClick={() => save(mergeAsk.from, true)}>
                Merge
              </button>
              <button className="btn-secondary" disabled={busy} onClick={() => setMergeAsk(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <ul className="max-h-[50vh] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          {loading && departments.length === 0 && <li className="px-4 py-6 text-center text-sm text-slate-400">Loading…</li>}
          {!loading && departments.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-slate-400">No departments yet</li>
          )}
          {departments.map((d) => (
            <li key={d.name} className="flex items-center gap-2 px-3 py-2">
              {editing === d.name ? (
                <form
                  className="flex flex-1 items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    save(d)
                  }}
                >
                  <input
                    className="input py-1.5"
                    value={draft}
                    maxLength={120}
                    autoFocus
                    onChange={(e) => {
                      setDraft(e.target.value)
                      setMergeAsk(null)
                    }}
                    aria-label={`New name for ${d.name}`}
                  />
                  <button type="submit" className="rounded p-1.5 text-emerald-600 hover:bg-emerald-50" disabled={busy} title="Save">
                    <Check className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-slate-400 hover:bg-slate-100"
                    onClick={() => {
                      setEditing(null)
                      setMergeAsk(null)
                    }}
                    title="Cancel"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </form>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{d.name}</span>
                  <span className="shrink-0 text-xs text-slate-400">
                    {plural(d.people, 'person', 'people')} · {plural(d.ledgerLines, 'record', 'records')}
                  </span>
                  <button
                    className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    onClick={() => startEdit(d)}
                    title="Rename"
                    aria-label={`Rename ${d.name}`}
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>

        {editing && (
          <label className="flex items-start gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={applyToHistory}
              onChange={(e) => setApplyToHistory(e.target.checked)}
            />
            <span>
              Also rename it on past issue and return records (recommended, so what people hold stays together). Untick
              to change only the department offered from now on.
            </span>
          </label>
        )}

        <div className="flex justify-end">
          <button className="btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  )
}
