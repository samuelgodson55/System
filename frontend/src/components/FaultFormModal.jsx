import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Ban, AlertTriangle, PackageX, HelpCircle } from 'lucide-react'
import Modal from './Modal'
import { api } from '../utils/api'
import { useInventory } from '../context/InventoryContext'
import { hasComponents } from '../utils/kits'
import { refreshFaultSummary } from '../utils/faults'
import Select from './Select'
import useListNavigation from '../hooks/useListNavigation'
import SearchBar from './SearchBar'
import { enterFlow } from '../hooks/useEnterFlow'
import { makeMatcher } from '../utils/search'
import { KINDS, isLost, storeCount, canDeduct } from '../utils/faultKinds'
import { useAuth } from '../context/AuthContext'
import { canOperateStock } from '../utils/permissions'
import { newRequestId } from '../utils/bulk'

const KIND_ICON = { fault: AlertTriangle, missing: PackageX, unaccounted: HelpCircle }

const empty = {
  kind: 'fault', itemId: '', componentId: '', description: '', usability: 'usable', workaround: '', quantityAffected: '1', foundWith: '', reduceStock: false,
}

/**
 * Report a new fault / missing item / unaccounted item, or edit an existing record.
 *  - `item` pre-selects (and locks) the item, `fault` switches to edit mode (the kind is then fixed).
 *  - `defaultKind` is what a new report starts as.
 *  - faults: usability "usable" = can still be issued (say how); "unusable" = out of service.
 *  - missing / unaccounted: what is gone, how many, and who had it last.
 */
export default function FaultFormModal({ open, onClose, item = null, fault = null, defaultKind = 'fault', onSaved }) {
  const { items, getUnit, refreshItem } = useInventory()
  const { user } = useAuth()
  const requestId = useRef('')
  const [f, setF] = useState(empty)
  const [q, setQ] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [baseline, setBaseline] = useState('')

  useEffect(() => {
    if (!open) return
    requestId.current = newRequestId()
    setError('')
    setQ('')
    setSaving(false)
    const start = fault
      ? {
          kind: fault.kind || 'fault', itemId: fault.itemId, componentId: fault.componentId || '', description: fault.description,
          usability: fault.usability, workaround: fault.workaround || '',
          quantityAffected: String(fault.quantityAffected), foundWith: fault.foundWith || '',
        }
      : { ...empty, kind: KINDS.some((k) => k.value === defaultKind) ? defaultKind : 'fault', itemId: item?.id || '' }
    setF(start)
    setBaseline(JSON.stringify(start)) // what the form held when it opened: anything else is unsaved
  }, [open, fault, item, defaultKind])
  const dirty = open && baseline !== '' && JSON.stringify(f) !== baseline

  const chosen = items.find((i) => i.id === f.itemId) || item
  const isKit = hasComponents(chosen)
  const unitText = !chosen ? '' : isKit ? (f.componentId ? 'pieces' : 'sets') : getUnit(chosen.baseUnitId)?.abbreviation || ''
  const locked = !!fault || !!item
  const lost = isLost(f.kind)

  const matches = useMemo(() => {
    const match = makeMatcher(q)
    if (!match) return []
    return items.filter((i) => match([i.name, i.sku])).slice(0, 8)
  }, [items, q])

  const pick = (i) => { set({ itemId: i.id, componentId: '' }); setQ('') }
  const nav = useListNavigation({
    count: matches.length,
    onSelect: (i) => pick(matches[i]),
    resetKey: q,
    open: matches.length > 0,
  })

  // changing what the record is about always clears the stock tick, so it is never carried over unnoticed
  const set = (patch) => setF((p) => ({
    ...p, ...patch, ...('kind' in patch || 'itemId' in patch || 'componentId' in patch ? { reduceStock: false } : {}),
  }))

  const offerReduce = !!chosen && !(Number(fault?.stockHeld) > 0) && canDeduct(f.kind, f.usability) && canOperateStock(user?.role)
  const inStore = storeCount(chosen, f.componentId)
  const howMany = Number(f.quantityAffected || 1)
  const out = !f.componentId ? Number(chosen?.outstanding || 0) : 0

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!f.itemId) return setError(lost ? 'Choose the item that is missing' : 'Choose the item that is faulty')
    if (!f.description.trim()) return setError(lost ? 'Say what is missing and what you know about it' : 'Describe the fault')
    setSaving(true)
    try {
      const body = {
        itemId: f.itemId,
        kind: f.kind,
        componentId: f.componentId || null,
        description: f.description,
        usability: f.usability,
        workaround: f.workaround,
        quantityAffected: Number(f.quantityAffected || 1),
        foundWith: f.foundWith,
      }
      const reduce = offerReduce && f.reduceStock
      Object.assign(body, { reduceStock: reduce, requestId: requestId.current })
      const saved = fault ? await api.updateFault(fault.id, body) : await api.reportFault(body)
      refreshFaultSummary()
      if (reduce) refreshItem(f.itemId).catch(() => {})
      onSaved?.(saved)
      onClose()
    } catch (err) {
      setError(err.message || 'Could not save the fault')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} dirty={dirty} busy={saving} title={fault ? (lost ? 'Edit record' : 'Edit fault') : 'Report a problem'}>
      <form onSubmit={submit} onKeyDown={enterFlow} className="space-y-4">
        {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

        {!fault && (
          <div>
            <p className="mb-1 text-sm font-medium text-slate-700">What kind of problem is it?</p>
            <div className="grid gap-2 sm:grid-cols-3">
              {KINDS.map((k) => {
                const Icon = KIND_ICON[k.value]
                const on = f.kind === k.value
                return (
                  <button key={k.value} type="button" aria-pressed={on} onClick={() => set({ kind: k.value })}
                    className={`rounded-lg border p-2.5 text-left text-sm ${on ? 'border-primary-500 bg-primary-50 ring-1 ring-primary-400' : 'border-slate-300 hover:bg-slate-50'}`}>
                    <span className="flex items-center gap-1.5 font-medium text-slate-800"><Icon className="h-4 w-4" /> {k.label}</span>
                    <span className="mt-0.5 block text-xs text-slate-500">{k.blurb}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700">Item</label>
          {chosen ? (
            <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
              <span><span className="font-medium">{chosen.name}</span> <span className="font-mono text-xs text-slate-400">{chosen.sku}</span></span>
              {!locked && (
                <button type="button" className="text-primary-600 hover:underline" onClick={() => set({ itemId: '', componentId: '' })}>Change</button>
              )}
            </div>
          ) : (
            <div className="relative">
              <SearchBar autoFocus placeholder="Search item name or SKU…" value={q} onChange={setQ} inputProps={nav.inputProps} />
              {matches.length > 0 && (
                <div {...nav.listProps} aria-label="Items" className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
                  {matches.map((i, n) => (
                    <button type="button" key={i.id} {...nav.optionProps(n)}
                      className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm ${n === nav.active ? 'bg-primary-50' : ''}`}
                      onClick={() => pick(i)}>
                      <span>{i.name}</span><span className="font-mono text-xs text-slate-400">{i.sku}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {isKit && (
          <label className="block text-sm font-medium text-slate-700">
            {lost ? 'Which part is it?' : 'Which part is faulty?'}
            <Select className="input mt-1" value={f.componentId} onChange={(e) => set({ componentId: e.target.value })}>
              <option value="">The whole kit / not sure</option>
              {chosen.components.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </label>
        )}

        <label className="block text-sm font-medium text-slate-700">
          {lost ? 'What is missing, and what do you know about it?' : 'What is wrong?'}
          <textarea className="input mt-1" rows={3} maxLength={1000} value={f.description}
            placeholder={f.kind === 'missing' ? 'e.g. Ratchet not in the kit after the Lekki event' : f.kind === 'unaccounted' ? 'e.g. Count shows 2 fewer cable ties than the records explain' : 'e.g. Extension cord: socket on the end is missing'}
            onChange={(e) => set({ description: e.target.value })} />
        </label>

        {!lost && (
        <div>
          <p className="mb-1 text-sm font-medium text-slate-700">Can it still be issued?</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <button type="button" onClick={() => set({ usability: 'usable' })}
              className={`rounded-lg border p-3 text-left text-sm ${f.usability === 'usable' ? 'border-amber-500 bg-amber-50 ring-1 ring-amber-400' : 'border-slate-300 hover:bg-slate-50'}`}>
              <span className="flex items-center gap-1.5 font-medium text-amber-800"><CheckCircle2 className="h-4 w-4" /> Yes, usable with the fault</span>
              <span className="mt-0.5 block text-xs text-slate-500">Stays issuable. Staff see the fault and workaround when issuing.</span>
            </button>
            <button type="button" onClick={() => set({ usability: 'unusable' })}
              className={`rounded-lg border p-3 text-left text-sm ${f.usability === 'unusable' ? 'border-red-500 bg-red-50 ring-1 ring-red-400' : 'border-slate-300 hover:bg-slate-50'}`}>
              <span className="flex items-center gap-1.5 font-medium text-red-700"><Ban className="h-4 w-4" /> No, out of service</span>
              <span className="mt-0.5 block text-xs text-slate-500">Should not be issued until repaired or replaced.</span>
            </button>
          </div>
        </div>
        )}

        {!lost && f.usability === 'usable' && (
          <label className="block text-sm font-medium text-slate-700">
            How can it still be used? <span className="font-normal text-slate-400">(shown when issuing)</span>
            <textarea className="input mt-1" rows={2} maxLength={1000} value={f.workaround}
              placeholder="e.g. Connect the bare ends directly into the socket"
              onChange={(e) => set({ workaround: e.target.value })} />
          </label>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            {lost ? 'How many are missing?' : 'How many are affected?'} {unitText && <span className="font-normal text-slate-400">({unitText})</span>}
            <input className="input mt-1" type="number" min="0.0001" step="any" value={f.quantityAffected}
              onChange={(e) => set({ quantityAffected: e.target.value })} />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            {lost ? 'Last seen with / where' : 'Found with / returned by'} <span className="font-normal text-slate-400">(optional)</span>
            <input className="input mt-1" maxLength={200} value={f.foundWith} placeholder={lost ? 'Person, event or place' : 'Person or event'}
              onChange={(e) => set({ foundWith: e.target.value })} />
          </label>
        </div>

        {offerReduce && (
          <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${f.reduceStock ? 'border-rose-400 bg-rose-50' : 'border-slate-300'}`}>
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={f.reduceStock} onChange={(e) => set({ reduceStock: e.target.checked })} />
            <span className="text-slate-700">
              <strong>Also reduce stock by {howMany > 0 ? howMany : '…'} {unitText}</strong>
              {inStore !== null && <span className="block text-xs text-slate-600">In store now: {inStore}{out > 0 ? ` · issued out: ${out}` : ''}</span>}
              <span className="block text-xs text-slate-500">
                Tick only if the stock number still includes them. Leave unticked if they are issued out,
                or a stock count or edit already took them off.
              </span>
            </span>
          </label>
        )}
        {fault && Number(fault.stockHeld) > 0 && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
            {fault.stockHeld} {fault.unit} was taken off stock for this record, so the quantity can’t go below that and the kit piece can’t be changed.
          </p>
        )}

        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : fault ? 'Save changes' : lost ? `Record ${f.kind === 'missing' ? 'missing item' : 'unaccounted item'}` : 'Report fault'}</button>
        </div>
      </form>
    </Modal>
  )
}
