import { useEffect, useMemo, useState } from 'react'
import { Pencil, Trash2, Check, X, Plus, Lock, LockOpen, Recycle } from 'lucide-react'
import { api } from '../utils/api'
import { useInventory } from '../context/InventoryContext'
import Modal from './Modal'
import SearchBar from './SearchBar'
import CategoryMergeReview, { defaultKeep } from './CategoryMergeReview'
import MergeSuggestions from './MergeSuggestions'
import { useConfirm } from './ConfirmProvider'

/**
 * Fix or tidy categories: rename one (every item in it follows), fold a mistyped one into the
 * correct one (merge, after a review; likely duplicates are suggested), add an empty one, or remove one nothing uses. Stock numbers, SKUs and
 * history are never touched.
 *
 * `holdOnly` (managers): the same list, but only the issue-hold padlock. Renaming, merging, adding and
 * removing categories are administrator tasks (the server refuses them for managers).
 */
export default function CategoryManagerModal({ open, onClose, onRenamed, holdOnly = false }) {
  const confirm = useConfirm()
  const { categoryRecords, refreshCategories, setCategoryIssueHold } = useInventory()
  const [editingId, setEditingId] = useState(null)
  const [draft, setDraft] = useState('')
  const [newName, setNewName] = useState('')
  const [pending, setPending] = useState(null) // { ids, keepId } awaiting review
  const [picked, setPicked] = useState([]) // ids ticked in the list
  const [groups, setGroups] = useState([]) // likely duplicates [{ reason, ids }]
  const [search, setSearch] = useState('')
  const [holdAsk, setHoldAsk] = useState(null) // { category, reason } – putting a whole category on issue hold
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (open) {
      setEditingId(null)
      setPending(null)
      setPicked([])
      setSearch('')
      setHoldAsk(null)
      setNewName('')
      setError('')
      setNotice('')
    }
  }, [open])

  const byId = useMemo(() => new Map(categoryRecords.map((c) => [c.id, c])), [categoryRecords])
  const resolve = (ids) => ids.map((id) => byId.get(id)).filter(Boolean)
  const pickedCategories = resolve(picked)
  const shown = categoryRecords.filter((c) => c.name.toLowerCase().includes(search.trim().toLowerCase()))

  // suggestions only change when the names do, not when a hold or item count does
  const namesKey = categoryRecords.map((c) => `${c.id}:${c.name}`).join('|')
  useEffect(() => {
    if (!open || holdOnly) return
    let live = true
    api.getDuplicateCategories()
      .then((g) => live && setGroups(g))
      .catch(() => live && setGroups([])) // suggestions are a convenience: merging by hand still works
    return () => { live = false }
  }, [open, holdOnly, namesKey])

  const review = (ids, keepId = defaultKeep(resolve(ids))?.id) => {
    setError('')
    setNotice('')
    setHoldAsk(null)
    setEditingId(null)
    setPending({ ids, keepId })
  }

  const merge = async () => {
    const keep = byId.get(pending?.keepId)
    const others = resolve(pending?.ids || []).filter((c) => c.id !== keep?.id)
    if (busy || !keep || !others.length) return
    setBusy(true)
    setError('')
    let res
    try {
      res = await api.mergeCategories({ intoId: keep.id, fromIds: others.map((c) => c.id) })
    } catch (e) {
      setError(e.message || 'Could not merge these categories')
      if (/no longer exists/i.test(e.message || '')) {
        setPending(null)
        setPicked([])
        await refreshCategories().catch(() => {})
      }
      setBusy(false)
      return
    }
    setPending(null)
    setPicked([])
    setNotice(
      `Merged ${others.length} categor${others.length === 1 ? 'y' : 'ies'} into “${res.name}” ` +
        `(${res.itemsUpdated} item${res.itemsUpdated === 1 ? '' : 's'} moved).`
    )
    try {
      await refreshCategories()
      others.forEach((c) => onRenamed?.(c.name, res.name))
    } catch {
      setError('The merge was saved, but the list could not be refreshed. Reload the page.')
    } finally {
      setBusy(false)
    }
  }

  const run = async (fn, okMessage) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
      await refreshCategories()
      if (okMessage) setNotice(okMessage)
      return true
    } catch (e) {
      setError(e.message || 'Something went wrong')
      return false
    } finally {
      setBusy(false)
    }
  }

  const startEdit = (c) => {
    setEditingId(c.id)
    setDraft(c.name)
    setPending(null)
    setError('')
    setNotice('')
  }

  const saveRename = async (c) => {
    const name = draft.trim().replace(/\s+/g, ' ')
    if (!name) return setError('Category name is required')
    if (name === c.name) return setEditingId(null)
    setBusy(true)
    setError('')
    try {
      const res = await api.renameCategory(c.id, name)
      await refreshCategories()
      onRenamed?.(c.name, res.name)
      setEditingId(null)
      setNotice(`Renamed to “${res.name}” (${res.itemsUpdated} item${res.itemsUpdated === 1 ? '' : 's'} updated).`)
    } catch (e) {
      if (e.code === 'CATEGORY_EXISTS') {
        // renaming onto another category is a merge: same review as everywhere else, keeping the existing one
        review([c.id, e.data?.existing?.id], e.data?.existing?.id)
      } else {
        setError(e.message || 'Could not rename the category')
      }
    } finally {
      setBusy(false)
    }
  }

  const add = async (e) => {
    e.preventDefault()
    const name = newName.trim()
    if (!name) return
    const ok = await run(() => api.createCategory(name), `Category “${name}” is ready to use.`)
    if (ok) setNewName('')
  }

  // Hold / release issuing for every item in the category (and any item added to it later)
  const applyHold = async (c, held, reason) => {
    const ok = await run(
      () => setCategoryIssueHold(c.id, held, reason),
      held
        ? `“${c.name}” is on hold – none of its items can be issued.`
        : `“${c.name}” released – its items can be issued again.`
    )
    if (ok) setHoldAsk(null)
  }

  const toggleHold = async (c) => {
    if (c.issueHold) {
      if (!(await confirm({
        title: 'Release this category?',
        message: `Every item in “${c.name}” can be issued again, except any you hold individually.`,
        confirmLabel: 'Release',
      }))) return
      applyHold(c, false)
    } else {
      setHoldAsk({ category: c, reason: '' })
      setPending(null)
    }
  }

  // Recovered-parts register (admin): items in this category are tracked by department and disposal / exchange
  const toggleTracking = async (c) => {
    if (c.trackReturns) {
      if (!(await confirm({
        title: 'Stop tracking this category?',
        message: `“${c.name}” will no longer appear in the Recovered Parts register. Stock and history are not changed.`,
        confirmLabel: 'Stop tracking',
      }))) return
    }
    run(
      () => api.setCategoryTracking(c.id, !c.trackReturns),
      c.trackReturns
        ? `“${c.name}” is no longer tracked as recovered parts.`
        : `“${c.name}” is now tracked as recovered parts – see Stock → Recovered Parts.${c.issueHold ? '' : ' Tip: also use the padlock so these parts cannot be issued by mistake.'}`
    )
  }

  const remove = async (c) => {
    if (!(await confirm({ title: 'Remove this category?', message: `“${c.name}” is empty, so no items are affected.`, confirmLabel: 'Remove', tone: 'danger' }))) return
    run(() => api.deleteCategory(c.id), `Removed “${c.name}”.`)
  }

  return (
    <Modal open={open} onClose={onClose} busy={busy} title={holdOnly ? 'Category issue holds' : 'Manage categories'} size="md">
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          {holdOnly ? '' : 'Renaming a category updates every item in it. To combine duplicates, tick them and review the merge. '}
          The padlock stops every item in a category being issued (e.g. recovered parts waiting for
          disposal, or items awaiting repair) until you release it.
          {holdOnly ? '' : ' The recycle icon marks a category as recovered parts, so it gets its own register of what is waiting, from which department and for how long.'}
        </p>

        {error && <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
        {notice && <div className="rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{notice}</div>}

        {pending && (
          <CategoryMergeReview
            categories={resolve(pending.ids)}
            keepId={pending.keepId}
            busy={busy}
            onKeep={(keepId) => setPending({ ...pending, keepId })}
            onConfirm={merge}
            onCancel={() => setPending(null)}
          />
        )}

        {holdAsk && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p>
              Put <strong>every item in “{holdAsk.category.name}”</strong> ({holdAsk.category.itemCount}) on hold? They
              can’t be issued until you release them – new items added to this category are held too. Receiving and
              returning keep working.
            </p>
            <input
              className="input mt-2"
              value={holdAsk.reason}
              maxLength={300}
              autoFocus
              placeholder="Reason (optional) – e.g. awaiting repair, or keep until disposal is requested"
              aria-label="Reason for the hold"
              onChange={(e) => setHoldAsk({ ...holdAsk, reason: e.target.value })}
            />
            <div className="mt-2 flex gap-2">
              <button className="btn-primary" disabled={busy} onClick={() => applyHold(holdAsk.category, true, holdAsk.reason.trim())}>
                <Lock className="h-4 w-4" /> Put on hold
              </button>
              <button className="btn-secondary" disabled={busy} onClick={() => setHoldAsk(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {!holdOnly && (
          <MergeSuggestions
            busy={busy}
            onReview={(g) => review(g.ids)}
            groups={groups
              .map((g) => ({ ...g, found: resolve(g.ids) }))
              .filter((g) => g.found.length > 1)
              .map((g) => ({
                key: g.ids.join('-'),
                ids: g.ids,
                reason: g.reason,
                label: g.found.map((c) => `${c.name} (${c.itemCount})`).join(', '),
              }))}
          />
        )}

        {categoryRecords.length > 8 && (
          <SearchBar value={search} onChange={setSearch} placeholder="Search categories…" ariaLabel="Search categories" />
        )}

        <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          {categoryRecords.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-slate-400">No categories yet</li>
          )}
          {categoryRecords.length > 0 && shown.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-slate-400">No category matches your search</li>
          )}
          {shown.map((c) => (
            <li key={c.id} className="flex items-center gap-2 px-3 py-2">
              {editingId === c.id ? (
                <form
                  className="flex flex-1 items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    saveRename(c)
                  }}
                >
                  <input
                    className="input py-1.5"
                    value={draft}
                    maxLength={100}
                    autoFocus
                    onChange={(e) => setDraft(e.target.value)}
                    aria-label={`New name for ${c.name}`}
                  />
                  <button type="submit" className="rounded p-1.5 text-emerald-600 hover:bg-emerald-50" disabled={busy} title="Save">
                    <Check className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-slate-400 hover:bg-slate-100"
                    onClick={() => {
                      setEditingId(null)
                      setPending(null)
                    }}
                    title="Cancel"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </form>
              ) : (
                <>
                  {!holdOnly && (
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 rounded border-slate-300"
                      checked={picked.includes(c.id)}
                      onChange={() => {
                        setPending(null)
                        setPicked((cur) => (cur.includes(c.id) ? cur.filter((x) => x !== c.id) : [...cur, c.id]))
                      }}
                      aria-label={`Select ${c.name} to merge`}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate text-sm font-medium" title={c.issueHold && c.issueHoldReason ? c.issueHoldReason : undefined}>
                    {c.name}
                    {c.trackReturns && (
                      <span className="badge ml-2 bg-sky-100 align-middle text-sky-800" title="Tracked in the Recovered Parts register">
                        <Recycle className="mr-1 h-3 w-3" aria-hidden="true" /> Recovered parts
                      </span>
                    )}
                    {c.issueHold && (
                      <span className="badge ml-2 bg-amber-100 align-middle text-amber-800">
                        <Lock className="mr-1 h-3 w-3" aria-hidden="true" /> On hold
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-xs text-slate-400">
                    {c.itemCount} item{c.itemCount === 1 ? '' : 's'}
                  </span>
                  <button
                    className={`rounded p-1.5 ${c.issueHold ? 'text-slate-700 hover:bg-emerald-50 hover:text-emerald-700' : 'text-slate-400 hover:bg-slate-100 hover:text-slate-600'}`}
                    onClick={() => toggleHold(c)}
                    disabled={busy}
                    title={c.issueHold ? 'On hold – release the whole category' : 'Hold issuing for every item in this category'}
                    aria-label={c.issueHold ? `Release ${c.name} for issue` : `Hold issuing for ${c.name}`}
                  >
                    {c.issueHold ? <Lock className="h-4 w-4" /> : <LockOpen className="h-4 w-4" />}
                  </button>
                  {!holdOnly && (
                  <button
                    className={`rounded p-1.5 ${c.trackReturns ? 'text-sky-700 hover:bg-sky-50' : 'text-slate-400 hover:bg-slate-100 hover:text-slate-600'}`}
                    onClick={() => toggleTracking(c)}
                    disabled={busy}
                    title={c.trackReturns ? 'Tracked as recovered parts – click to stop' : 'Track as recovered parts (returned by departments: assess, reuse, repair, exchange or dispose)'}
                    aria-label={c.trackReturns ? `Stop tracking ${c.name} as recovered parts` : `Track ${c.name} as recovered parts`}
                    aria-pressed={c.trackReturns}
                  >
                    <Recycle className="h-4 w-4" />
                  </button>
                  )}
                  {!holdOnly && (
                  <button
                    className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    onClick={() => startEdit(c)}
                    title="Rename"
                    aria-label={`Rename ${c.name}`}
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  )}
                  {!holdOnly && c.itemCount === 0 && (
                    <button
                      className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      onClick={() => remove(c)}
                      title="Remove (no items use it)"
                      aria-label={`Remove ${c.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>

        {pickedCategories.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
            <p className="text-sm text-slate-600">
              {pickedCategories.length === 1 ? 'Tick at least one more category to merge.' : `${pickedCategories.length} selected`}
            </p>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost px-2.5 py-1.5 text-xs" disabled={busy} onClick={() => { setPicked([]); setPending(null) }}>
                Clear
              </button>
              {pickedCategories.length > 1 && (
                <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={busy} onClick={() => review(pickedCategories.map((c) => c.id))}>
                  Review merge
                </button>
              )}
            </div>
          </div>
        )}

        {!holdOnly && (
        <form onSubmit={add} className="flex gap-2">
          <input
            className="input"
            placeholder="Add a new category"
            value={newName}
            maxLength={100}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button type="submit" className="btn-secondary shrink-0" disabled={busy || !newName.trim()}>
            <Plus className="h-4 w-4" /> Add
          </button>
        </form>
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
