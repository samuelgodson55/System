import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowRightLeft, CheckCircle, Users } from 'lucide-react'
import { api } from '../utils/api'
import Modal from './Modal'
import SearchBar from './SearchBar'
import SwitchDepartmentModal from './SwitchDepartmentModal'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const SHOW_LIMIT = 150
const GROUP_LIMIT = 50 // suggestion cards shown at once; merging some reveals the rest

const tidy = (n) => n === n.trim().replace(/\s+/g, ' ')

/**
 * Which of these people to keep by default: one whose name has no stray spaces, then the one with the most
 * records (ties: first in the list). The admin can always pick another before confirming.
 */
const defaultKeep = (people) =>
  people.reduce((best, p) => {
    if (tidy(p.name) !== tidy(best.name)) return tidy(p.name) ? p : best
    return p.lines > best.lines ? p : best
  }, people[0])

/**
 * Merge people who were entered more than once by mistake (admin only), like "Manage departments" does for
 * departments. Likely duplicates are suggested at the top; any people can also be ticked in the list below.
 * Merging moves every past issue/return record to the person you keep and removes the others from the list.
 * Only the name label changes: quantities, items, dates and stock levels are never touched.
 */
export default function PeopleManagerModal({ open, onClose, onMerged, onSwitched }) {
  const [people, setPeople] = useState([])
  const [groups, setGroups] = useState([])
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState([]) // ids ticked in the list
  const [pending, setPending] = useState(null) // { keepId, ids: [every id incl. keepId] } awaiting confirmation
  const [keepDept, setKeepDept] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [switching, setSwitching] = useState(null) // people being switched to another department

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const { people: list, duplicates: dups } = await api.getPeopleWithDuplicates()
      setPeople(list)
      setGroups(dups)
    } catch (e) {
      setError(e.message || 'Could not load people')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) {
      setSearch('')
      setPicked([])
      setPending(null)
      setKeepDept(true)
      setError('')
      setNotice('')
      setSwitching(null)
      load()
    }
  }, [open, load])

  // bring the confirmation into view: the lists below it can be long
  const confirmRef = useRef(null)
  useEffect(() => {
    if (pending) confirmRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [pending?.keepId, pending?.ids.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people])

  const filtered = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return people
    return people.filter((p) => {
      const hay = `${p.name} ${p.department}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
  }, [people, search])

  const toggle = (id) => {
    setPending(null)
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))
  }

  const review = (ids, keepId) => {
    setError('')
    setNotice('')
    setPending({ ids, keepId })
  }

  const pendingPeople = pending ? pending.ids.map((id) => byId.get(id)).filter(Boolean) : []
  const keep = pending ? byId.get(pending.keepId) : null
  const others = pendingPeople.filter((p) => p.id !== pending?.keepId)
  const recordsMoving = others.reduce((n, p) => n + p.lines, 0)
  // the department choice only matters when the people are filed under different departments
  const departments = new Set(pendingPeople.map((p) => p.department.toLowerCase()).filter(Boolean))
  const differingDepartments = departments.size > 1 || (keep && !keep.department && departments.size > 0)

  const confirm = async () => {
    if (busy || !pending || !keep) return
    setBusy(true)
    setError('')
    try {
      const res = await api.mergePeople({
        intoId: keep.id,
        fromIds: others.map((p) => p.id),
        applyToHistory: keepDept,
      })
      setNotice(
        `Merged ${plural(res.merged, 'person', 'people')} into “${res.recipient.name}”: ` +
          `${plural(res.ledgerLinesUpdated, 'record', 'records')} now sit under one name.`
      )
      setPending(null)
      setPicked([])
      await load()
      onMerged?.(res)
    } catch (e) {
      setError(e.message || 'Could not merge these people')
      // someone else may have changed the list: refresh so the next attempt starts from the truth
      if (/no longer exists/i.test(e.message || '')) {
        setPending(null)
        setPicked([])
        load()
      }
    } finally {
      setBusy(false)
    }
  }

  const pickedPeople = picked.map((id) => byId.get(id)).filter(Boolean)

  return (
    <>
    <Modal open={open} onClose={onClose} busy={busy} title="Manage people" size="lg">
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          Entered the same person twice? Merge them into one. Every past issue and return record moves to the person you
          keep, so what they hold adds up in one place. Only the name changes, never quantities or stock.
        </p>

        {error && <div role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
        {notice && (
          <div role="status" className="flex items-start gap-2 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
            <CheckCircle className="mt-0.5 h-4 w-4 shrink-0" /> {notice}
          </div>
        )}

        {pending && keep && (
          <div ref={confirmRef} className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <label className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium">
              Keep this one:
              <select
                className="input w-auto max-w-full py-1 text-xs"
                value={keep.id}
                onChange={(e) => setPending({ ...pending, keepId: e.target.value })}
              >
                {pendingPeople.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}{p.department ? ` · ${p.department}` : ''} · {plural(p.lines, 'record', 'records')}
                  </option>
                ))}
              </select>
            </label>
            <p>
              Merge {others.map((p) => `“${p.name}”`).join(', ')} into <strong>“{keep.name}”</strong>?{' '}
              {recordsMoving > 0
                ? `${plural(recordsMoving, 'past record', 'past records')} will be filed under “${keep.name}”`
                : 'They have no past records'}
              {' '}and {others.length === 1 ? 'that name disappears' : 'those names disappear'} from the list.
            </p>
            {differingDepartments && (
              <label className="mt-2 flex items-start gap-2 text-xs">
                <input type="checkbox" className="mt-0.5" checked={keepDept} onChange={(e) => setKeepDept(e.target.checked)} />
                <span>
                  Also file all their records under {keep.department ? `“${keep.department}”` : 'one department'} (recommended: one
                  person, one department).
                </span>
              </label>
            )}
            <div className="mt-3 flex gap-2">
              <button type="button" className="btn-primary" disabled={busy} onClick={confirm}>
                {busy ? 'Merging…' : 'Merge'}
              </button>
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => setPending(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <section aria-labelledby="dup-heading">
          <h3 id="dup-heading" className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <AlertTriangle className="h-4 w-4 text-amber-500" /> Possible duplicates
            {groups.length > 0 && <span className="font-normal text-slate-400">({groups.length})</span>}
          </h3>
          {loading && groups.length === 0 ? (
            <p className="rounded-lg border border-slate-200 px-4 py-4 text-center text-sm text-slate-400">Looking…</p>
          ) : groups.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 px-4 py-4 text-center text-sm text-slate-400">
              No likely duplicates found. You can still pick people from the list below.
            </p>
          ) : (
            <ul className="max-h-56 space-y-2 overflow-y-auto pr-0.5">
              {groups.slice(0, GROUP_LIMIT).map((g) => {
                const keepDefault = defaultKeep(g.people)
                return (
                  <li key={g.people.map((p) => p.id).join('-')} className="rounded-lg border border-slate-200 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-slate-400">{g.reason}</p>
                      <button
                        type="button"
                        className="btn-secondary px-2.5 py-1 text-xs"
                        onClick={() => review(g.people.map((p) => p.id), keepDefault.id)}
                      >
                        Review merge
                      </button>
                    </div>
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">
                      {g.people.map((p) => (
                        <li key={p.id} className="rounded-md bg-slate-50 px-2 py-1 text-xs text-slate-700 ring-1 ring-slate-200">
                          <span className="font-medium">{p.name}</span>
                          <span className="text-slate-400">
                            {p.department ? ` · ${p.department}` : ''} · {plural(p.lines, 'record', 'records')}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </li>
                )
              })}
            </ul>
          )}
          {groups.length > GROUP_LIMIT && (
            <p className="mt-1 text-xs text-slate-400">Showing the first {GROUP_LIMIT} of {groups.length} suggestions. Merge some to see the rest.</p>
          )}
        </section>

        <section aria-labelledby="all-heading">
          <h3 id="all-heading" className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <Users className="h-4 w-4 text-slate-400" /> All people
            <span className="font-normal text-slate-400">({people.length})</span>
          </h3>
          <SearchBar value={search} onChange={setSearch} placeholder="Search by name or department…" ariaLabel="Search people" />

          <ul className="mt-2 max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
            {loading && people.length === 0 && <li className="px-4 py-6 text-center text-sm text-slate-400">Loading…</li>}
            {!loading && filtered.length === 0 && (
              <li className="px-4 py-6 text-center text-sm text-slate-400">
                {people.length === 0 ? 'No people yet' : 'Nobody matches your search'}
              </li>
            )}
            {filtered.slice(0, SHOW_LIMIT).map((p) => (
              <li key={p.id} className="flex items-center hover:bg-slate-50">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-3 py-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slate-300"
                    checked={picked.includes(p.id)}
                    onChange={() => toggle(p.id)}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{p.name}</span>
                  <span className="hidden max-w-[10rem] shrink-0 truncate text-xs text-slate-400 sm:block">{p.department || 'No department'}</span>
                  <span className="shrink-0 text-xs tabular-nums text-slate-400">{plural(p.lines, 'record', 'records')}</span>
                </label>
                <button
                  type="button"
                  className="btn-ghost mr-2 shrink-0 px-2 py-1 text-xs"
                  aria-label={`Switch ${p.name} to another department`}
                  onClick={() => setSwitching([p])}
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Switch</span>
                </button>
              </li>
            ))}
          </ul>
          {filtered.length > SHOW_LIMIT && (
            <p className="mt-1 text-xs text-slate-400">Showing the first {SHOW_LIMIT} of {filtered.length}. Search to narrow the list.</p>
          )}

          {pickedPeople.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
              <p className="text-sm text-slate-600">
                {pickedPeople.length === 1 ? '1 selected (tick another to merge)' : `${pickedPeople.length} selected`}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-ghost px-2.5 py-1.5 text-xs" onClick={() => { setPicked([]); setPending(null) }}>
                  Clear
                </button>
                <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => setSwitching(pickedPeople)}>
                  <ArrowRightLeft className="h-3.5 w-3.5" /> Switch department
                </button>
                {pickedPeople.length > 1 && (
                  <button
                    type="button"
                    className="btn-primary px-3 py-1.5 text-xs"
                    onClick={() => review(pickedPeople.map((p) => p.id), defaultKeep(pickedPeople).id)}
                  >
                    Review merge
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        <div className="flex justify-end">
          <button type="button" className="btn-primary" onClick={onClose} disabled={busy}>
            Done
          </button>
        </div>
      </div>

    </Modal>
    <SwitchDepartmentModal
      people={switching}
      onClose={() => setSwitching(null)}
      onSwitched={(res) => {
        setPicked([])
        setPending(null)
        load()
        ;(onSwitched || onMerged)?.(res)
      }}
    />
    </>
  )
}
