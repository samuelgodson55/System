import { useCallback, useEffect, useState } from 'react'
import { Pencil, Check, X } from 'lucide-react'
import { api } from '../utils/api'
import Modal from './Modal'
import SearchBar from './SearchBar'
import MergeSuggestions from './MergeSuggestions'
import DepartmentMergeReview, { defaultKeep } from './DepartmentMergeReview'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/**
 * Rename a department for everyone in it at once (admin only). Every saved person in it and every
 * past issue/return record filed under it follows the new name. If the new name is already another
 * department, or several are ticked (likely duplicates are suggested), they are merged after a review. Only the department label changes:
 * quantities, items, dates and stock levels are never touched.
 */
export default function DepartmentManagerModal({ open, onClose, onRenamed, onMerged }) {
  const [departments, setDepartments] = useState([])
  const [loading, setLoading] = useState(false)
  const [editing, setEditing] = useState(null) // department name being renamed
  const [draft, setDraft] = useState('')
  const [applyToHistory, setApplyToHistory] = useState(true)
  const [pending, setPending] = useState(null) // { names, keepName } awaiting review
  const [picked, setPicked] = useState([]) // names ticked in the list
  const [groups, setGroups] = useState([]) // likely duplicates [{ reason, names }]
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const { departments: list, duplicates: dups } = await api.getDepartmentsWithDuplicates()
      setDepartments(list)
      setGroups(dups)
    } catch (e) {
      setError(e.message || 'Could not load departments')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) {
      setEditing(null)
      setPending(null)
      setPicked([])
      setSearch('')
      setApplyToHistory(true)
      setError('')
      setNotice('')
      load()
    }
  }, [open, load])

  const startEdit = (d) => {
    setEditing(d.name)
    setDraft(d.name)
    setPending(null)
    setError('')
    setNotice('')
  }

  const find = (name) => departments.find((d) => d.name.toLowerCase() === String(name).toLowerCase())
  const resolve = (names) => names.map(find).filter(Boolean)
  const pickedDepartments = resolve(picked)
  const shown = departments.filter((d) => d.name.toLowerCase().includes(search.trim().toLowerCase()))

  const review = (names, keepName) => {
    const found = resolve(names)
    if (found.length < 2) return
    setError('')
    setNotice('')
    setEditing(null)
    setPending({ names: found.map((d) => d.name), keepName: find(keepName)?.name || defaultKeep(found).name })
  }

  const merge = async () => {
    if (busy || !pending) return
    const from = pending.names.filter((n) => n !== pending.keepName)
    setBusy(true)
    setError('')
    try {
      const res = await api.mergeDepartments({ into: pending.keepName, from, applyToHistory })
      setPending(null)
      setPicked([])
      setNotice(
        `Merged into “${res.department}”: ${plural(res.peopleUpdated, 'person', 'people')} and ` +
          `${plural(res.ledgerLinesUpdated, 'past record', 'past records')} updated.`
      )
      await load()
      onMerged?.(from, res)
    } catch (e) {
      setError(e.message || 'Could not merge these departments')
      if (/no longer exists|not found/i.test(e.message || '')) {
        setPending(null)
        setPicked([])
        load()
      }
    } finally {
      setBusy(false)
    }
  }

  const save = async (d) => {
    if (busy) return // a second Enter press while saving must not send the request twice
    const to = draft.trim().replace(/\s+/g, ' ')
    if (!to) return setError('Department name is required')
    if (to === d.name) return setEditing(null)
    setBusy(true)
    setError('')
    try {
      const res = await api.renameDepartment({ from: d.name, to, applyToHistory })
      setEditing(null)
      setNotice(
        `Renamed to “${res.department}”: ${plural(res.peopleUpdated, 'person', 'people')}` +
          (res.ledgerLinesUpdated ? ` and ${plural(res.ledgerLinesUpdated, 'past record', 'past records')} updated.` : ' updated.')
      )
      await load()
      onRenamed?.(d.name, res)
    } catch (e) {
      if (e.code === 'DEPARTMENT_EXISTS') review([d.name, e.data?.existing?.name], e.data?.existing?.name)
      else setError(e.message || 'Could not rename the department')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} busy={busy} title="Manage departments" size="md">
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          Renaming a department updates every person in it and their past records, across all sites. To combine duplicates, tick
          them and review the merge. Only the department name changes, never quantities or stock.
        </p>

        {error && <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
        {notice && <div className="rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{notice}</div>}

        {pending && (
          <DepartmentMergeReview
            departments={resolve(pending.names)}
            keepName={pending.keepName}
            applyToHistory={applyToHistory}
            busy={busy}
            onKeep={(keepName) => setPending({ ...pending, keepName })}
            onHistory={setApplyToHistory}
            onConfirm={merge}
            onCancel={() => setPending(null)}
          />
        )}

        <MergeSuggestions
          busy={busy}
          onReview={(g) => review(g.names)}
          groups={groups
            .map((g) => ({ ...g, found: resolve(g.names) }))
            .filter((g) => g.found.length > 1)
            .map((g) => ({
              key: g.names.join('|'),
              names: g.names,
              reason: g.reason,
              label: g.found.map((d) => `${d.name} (${plural(d.ledgerLines, 'record', 'records')})`).join(', '),
            }))}
        />

        {departments.length > 8 && (
          <SearchBar value={search} onChange={setSearch} placeholder="Search departments…" ariaLabel="Search departments" />
        )}

        <ul className="max-h-[50vh] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          {loading && departments.length === 0 && <li className="px-4 py-6 text-center text-sm text-slate-400">Loading…</li>}
          {!loading && departments.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-slate-400">No departments yet</li>
          )}
          {departments.length > 0 && shown.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-slate-400">No department matches your search</li>
          )}
          {shown.map((d) => (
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
                    onChange={(e) => setDraft(e.target.value)}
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
                      setPending(null)
                    }}
                    title="Cancel"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </form>
              ) : (
                <>
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 rounded border-slate-300"
                    checked={picked.includes(d.name)}
                    disabled={busy}
                    onChange={() => {
                      setPending(null)
                      setPicked((cur) => (cur.includes(d.name) ? cur.filter((x) => x !== d.name) : [...cur, d.name]))
                    }}
                    aria-label={`Select ${d.name} to merge`}
                  />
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

        {pickedDepartments.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
            <p className="text-sm text-slate-600">
              {pickedDepartments.length === 1 ? 'Tick at least one more department to merge.' : `${pickedDepartments.length} selected`}
            </p>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost px-2.5 py-1.5 text-xs" disabled={busy} onClick={() => { setPicked([]); setPending(null) }}>
                Clear
              </button>
              {pickedDepartments.length > 1 && (
                <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={busy} onClick={() => review(picked)}>
                  Review merge
                </button>
              )}
            </div>
          </div>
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
