import { useEffect, useMemo, useRef, useState } from 'react'
import { ClipboardPaste, MessageSquarePlus, Trash2 } from 'lucide-react'
import { useInventory } from '../../context/InventoryContext'
import { api } from '../../utils/api'
import { defaultUnitId, unitsForItem } from '../../utils/units'
import { parseBulkText } from '../../utils/bulk'
import { makeMatcher } from '../../utils/search'
import { useModalDirty } from '../Modal'
import { enterFlow } from '../../hooks/useEnterFlow'
import SearchBar from '../SearchBar'
import UnitSelect from '../UnitSelect'

/** The form inside the "Request list" dialog. Saving replaces the event's list; it never touches stock. */
export default function RequestListEditor({ eventId, data, onSaved, onCancel }) {
  const { items, units } = useInventory()
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const [lines, setLines] = useState(() =>
    (data?.rows || []).map((r) => ({ itemId: r.itemId, name: r.name, unitId: r.unitId || '', qty: String(r.unitQuantity), note: r.note || '' }))
  )
  const [warnAt, setWarnAt] = useState(String(data?.warnAt || 80))
  const [search, setSearch] = useState('')
  const [pasting, setPasting] = useState(false)
  const [text, setText] = useState('')
  const [problems, setProblems] = useState([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  useModalDirty(dirty)
  const [open, setOpen] = useState(() => !data?.rows?.length)
  const [active, setActive] = useState(0)
  const [noteFor, setNoteFor] = useState('')
  const searchBox = useRef(null)
  const qtyInputs = useRef(new Map())

  const change = (next) => {
    setLines(next)
    setDirty(true)
    setError('')
  }
  const newLine = (item, unitId, qty = '') => ({ itemId: item.id, name: item.name, unitId: unitId || defaultUnitId(item, units), qty, note: '' })

  const match = makeMatcher(search.trim())
  const listed = new Set(lines.map((l) => l.itemId))
  // like Issue stock: items can be browsed before typing; while browsing, only those not yet listed are offered
  const found = (match ? items.filter((i) => match([i.name, i.sku])) : items.filter((i) => !listed.has(i.id))).slice(0, 8)
  const current = Math.min(active, Math.max(0, found.length - 1))

  // keep the arrow-key highlight in view inside the scrolling results
  useEffect(() => {
    if (open) searchBox.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  }, [open, current])

  const focusQty = (itemId) =>
    setTimeout(() => {
      const el = qtyInputs.current.get(itemId)
      el?.focus({ preventScroll: true })
      el?.select()
      el?.scrollIntoView({ block: 'center' })
    })
  const focusSearch = () => searchBox.current?.querySelector('input')?.focus()

  // pick an item, type its quantity, press Enter, and you are back in the search box for the next one
  const add = (item) => {
    if (!listed.has(item.id)) change([newLine(item), ...lines]) // newest on top, right under the search box
    setSearch('')
    setActive(0)
    setOpen(false)
    focusQty(item.id)
  }

  const onSearchKey = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      setActive(Math.max(0, Math.min(found.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter') {
      e.preventDefault() // never saves a half-built list
      if ((open || match) && found[current]) add(found[current])
    } else if (e.key === 'Escape' && open && !search) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
  }

  const applyPaste = () => {
    const { rows, bad } = parseBulkText(text)
    const bySku = new Map(items.filter((i) => i.sku).map((i) => [i.sku.trim().toLowerCase(), i]))
    const byName = new Map(items.map((i) => [i.name.trim().toLowerCase(), i]))
    const report = bad.map((b) => `Line ${b.line}: “${b.text}”: expected “name or SKU, quantity”`)
    const next = lines.map((l) => ({ ...l }))
    for (const r of rows) {
      const key = r.ident.toLowerCase()
      const item = bySku.get(key) || byName.get(key)
      if (!item) {
        report.push(`Line ${r.line}: no item called “${r.ident}”. Add it with the search box.`)
        continue
      }
      let unitId = defaultUnitId(item, units)
      if (r.unit && item.itemType !== 'kit') {
        const u = unitsForItem(item, units).find((x) => [x.abbreviation, x.name].some((t) => t.toLowerCase() === r.unit.toLowerCase()))
        if (!u) {
          report.push(`Line ${r.line}: ${item.name} can’t be counted in “${r.unit}”`)
          continue
        }
        unitId = u.id
      }
      const existing = next.find((l) => l.itemId === item.id)
      if (!existing) next.push(newLine(item, unitId, String(r.qty)))
      else if (item.itemType === 'kit' || existing.unitId === unitId) existing.qty = String(Math.round(((Number(existing.qty) || 0) + r.qty) * 10000) / 10000)
      else report.push(`Line ${r.line}: ${item.name} is already listed in a different unit`)
    }
    change(next)
    setProblems(report)
    setText('')
    setPasting(report.length > 0)
  }

  const save = async (e) => {
    e.preventDefault()
    const blank = lines.find((l) => !(Number(l.qty) > 0))
    if (blank) {
      focusQty(blank.itemId)
      return setError('Enter a quantity greater than 0 on every line, or remove it')
    }
    const level = Number(warnAt)
    if (!Number.isInteger(level) || level < 1 || level > 100) return setError('The warning level must be a whole number from 1 to 100')
    setSaving(true)
    setError('')
    try {
      const saved = await api.saveEventRequests(eventId, {
        version: data?.version || 0,
        warnAt: level,
        lines: lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId || null, unitQuantity: Number(l.qty), note: l.note })),
      })
      setDirty(false)
      onSaved(saved)
    } catch (err) {
      setError(err.message || 'Could not save the request list')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} onKeyDown={enterFlow} noValidate className="space-y-4">
      <p className="text-sm text-slate-600">
        Enter the total asked for over the whole event (add set-up and event-day requests together). This records the request only; it does not move any stock.
      </p>

      {/* stays in view however long the list gets */}
      <div
        ref={searchBox}
        className="sticky top-[3.5rem] z-[5] -mx-4 bg-white px-4 py-2 sm:-mx-5 sm:px-5"
        onClick={(e) => e.target.tagName === 'INPUT' && setOpen(true)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
      >
        <SearchBar
          value={search}
          onChange={(v) => {
            setSearch(v)
            setActive(0)
            setOpen(true)
          }}
          placeholder="Search by name or SKU to add an item…"
          inputProps={{ onKeyDown: onSearchKey }}
        />
        {open && (
          <ul className="mt-1 max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 shadow-lg">
            {found.map((i, n) => (
              <li key={i.id}>
                <button
                  type="button"
                  tabIndex={-1}
                  data-active={n === current || undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(i)}
                  className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm ${n === current ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{i.name}</span>
                    <span className="block text-xs text-slate-400">{i.sku}</span>
                  </span>
                  {listed.has(i.id) && <span className="shrink-0 text-xs text-primary-600">On the list, edit quantity</span>}
                </button>
              </li>
            ))}
            {!found.length && <li className="px-3 py-3 text-sm text-slate-400">No items match</li>}
          </ul>
        )}
      </div>

      <div>
        <button type="button" className="btn-secondary btn-sm" onClick={() => setPasting((v) => !v)} aria-expanded={pasting}>
          <ClipboardPaste className="h-4 w-4" /> Paste a list
        </button>
        {pasting && (
          <div className="mt-2 space-y-2">
            <textarea
              className="input font-mono"
              rows={4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={'Tissue paper, 9, bag\nWaste bag, 3, carton'}
              aria-label="One item per line: name or SKU, quantity, unit"
            />
            <p className="text-xs text-slate-500">One per line: name or SKU, quantity, unit (optional). Columns copied from Excel work too.</p>
            <button type="button" className="btn-secondary btn-sm" onClick={applyPaste} disabled={!text.trim()}>
              Add these
            </button>
            {problems.length > 0 && (
              <ul role="alert" className="list-disc rounded-lg bg-amber-50 py-2 pl-7 pr-3 text-xs text-amber-900">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {lines.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-400">No items on the list</p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {lines.map((l, n) => {
            const item = itemsById.get(l.itemId)
            const patch = (p) => change(lines.map((x, k) => (k === n ? { ...x, ...p } : x)))
            return (
              <li key={l.itemId} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <p className="min-w-0 flex-1 basis-full text-sm font-medium sm:basis-0">
                  {item?.name || l.name}
                  {!item && <span className="ml-2 text-xs font-normal text-red-600">deleted item: remove this line</span>}
                </p>
                <input
                  ref={(el) => (el ? qtyInputs.current.set(l.itemId, el) : qtyInputs.current.delete(l.itemId))}
                  type="number"
                  min="0.0001"
                  step="any"
                  inputMode="decimal"
                  enterKeyHint="next"
                  className="input !w-24 text-right"
                  value={l.qty}
                  onChange={(e) => patch({ qty: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return
                    e.preventDefault()
                    focusSearch()
                  }}
                  placeholder="Qty"
                  aria-label={`Requested quantity of ${item?.name || l.name}`}
                />
                <div className="min-w-0 flex-1 sm:w-40 sm:flex-none">
                  {!item ? null : item.itemType === 'kit' ? (
                    <p className="text-sm text-slate-500">whole sets</p>
                  ) : (
                    <UnitSelect item={item} units={units} value={l.unitId} onChange={(unitId) => patch({ unitId })} aria-label={`Unit for ${item.name}`} />
                  )}
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    const row = e.currentTarget.closest('li')
                    setNoteFor(l.itemId)
                    setTimeout(() => row.querySelector('input[aria-label^="Note for"]')?.focus())
                  }}
                  className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                  aria-label={`Add a note for ${item?.name || l.name}`}
                  title="Add a note"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => change(lines.filter((_, k) => k !== n))}
                  className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
                  aria-label={`Remove ${item?.name || l.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
                {(l.note || noteFor === l.itemId) && (
                  <input
                    autoFocus={noteFor === l.itemId}
                    className="input basis-full"
                    value={l.note}
                    maxLength={200}
                    onChange={(e) => patch({ note: e.target.value })}
                    placeholder="Note (optional)"
                    aria-label={`Note for ${item?.name || l.name}`}
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}

      <label className="flex flex-wrap items-center gap-2 text-sm">
        Warn me when issued reaches
        <input
          type="number"
          min="1"
          max="100"
          step="1"
          inputMode="numeric"
          className="input w-20 text-right"
          value={warnAt}
          onChange={(e) => {
            setWarnAt(e.target.value)
            setDirty(true)
          }}
        />
        % of the request
      </label>

      {/* Save is always reachable, without scrolling to the end of the list */}
      <div className="sticky bottom-0 -mx-4 space-y-2 border-t border-slate-100 bg-white px-4 py-3 sm:-mx-5 sm:px-5">
        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="flex items-center justify-end gap-3">
          <span className="mr-auto text-sm text-slate-500" aria-live="polite">
            {lines.length} item{lines.length === 1 ? '' : 's'}
          </span>
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save request list'}
          </button>
        </div>
      </div>
    </form>
  )
}
