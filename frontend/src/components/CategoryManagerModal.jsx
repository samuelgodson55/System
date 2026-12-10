import { useEffect, useState } from 'react'
import { Pencil, Trash2, Check, X, Plus, Lock, LockOpen, Recycle } from 'lucide-react'
import { api } from '../utils/api'
import { useInventory } from '../context/InventoryContext'
import Modal from './Modal'
import { useConfirm } from './ConfirmProvider'

/**
 * Fix or tidy categories: rename one (every item in it follows), fold a mistyped one into the
 * correct one (merge), add an empty one, or remove one nothing uses. Stock numbers, SKUs and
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
  const [mergeAsk, setMergeAsk] = useState(null) // { id, name, existing }
  const [holdAsk, setHoldAsk] = useState(null) // { category, reason } – putting a whole category on issue hold
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (open) {
      setEditingId(null)
      setMergeAsk(null)
      setHoldAsk(null)
      setNewName('')
      setError('')
      setNotice('')
    }
  }, [open])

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
    setMergeAsk(null)
    setError('')
    setNotice('')
  }

  const saveRename = async (c, merge = false) => {
    const name = draft.trim().replace(/\s+/g, ' ')
    if (!name) return setError('Category name is required')
    if (name === c.name) return setEditingId(null)
    setBusy(true)
    setError('')
    try {
      const res = await api.renameCategory(c.id, name, merge)
      await refreshCategories()
      onRenamed?.(c.name, res.name)
      setEditingId(null)
      setMergeAsk(null)
      setNotice(
        res.merged
          ? `Merged into “${res.name}” (${res.itemsUpdated} item${res.itemsUpdated === 1 ? '' : 's'} moved).`
          : `Renamed to “${res.name}” (${res.itemsUpdated} item${res.itemsUpdated === 1 ? '' : 's'} updated).`
      )
    } catch (e) {
      if (e.code === 'CATEGORY_EXISTS') {
        setMergeAsk({ category: c, existing: e.data?.existing })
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
      setMergeAsk(null)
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
    <Modal open={open} onClose={onClose} title={holdOnly ? 'Category issue holds' : 'Manage categories'} size="md">
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          {holdOnly ? '' : 'Renaming a category updates every item in it. If a name was mistyped, rename it to the correct one and the items are merged. '}
          The padlock stops every item in a category being issued (e.g. recovered parts waiting for
          disposal, or items awaiting repair) until you release it.
          {holdOnly ? '' : ' The recycle icon marks a category as recovered parts, so it gets its own register of what is waiting, from which department and for how long.'}
        </p>

        {error && <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
        {notice && <div className="rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{notice}</div>}

        {mergeAsk && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p>
              “{mergeAsk.existing?.name || draft}” already exists. Merge “{mergeAsk.category.name}” into it?
              All {mergeAsk.category.itemCount} item{mergeAsk.category.itemCount === 1 ? '' : 's'} will move
              there and “{mergeAsk.category.name}” will disappear.
            </p>
            <div className="mt-2 flex gap-2">
              <button className="btn-primary" disabled={busy} onClick={() => saveRename(mergeAsk.category, true)}>
                Merge
              </button>
              <button className="btn-secondary" disabled={busy} onClick={() => setMergeAsk(null)}>
                Cancel
              </button>
            </div>
          </div>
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

        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {categoryRecords.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-slate-400">No categories yet</li>
          )}
          {categoryRecords.map((c) => (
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
                      setMergeAsk(null)
                    }}
                    title="Cancel"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </form>
              ) : (
                <>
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
