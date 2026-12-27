import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from '../utils/toast'
import { isLowStock } from '../utils/lowStock'
import { useSearchParams } from 'react-router-dom'
import { ArrowUpFromLine, Wrench, Package, PackageOpen, Info, AlertCircle, Lock } from 'lucide-react'
import useListNavigation from '../hooks/useListNavigation'
import { useInventory } from '../context/InventoryContext'
import { useAuth } from '../context/AuthContext'
import SearchBar from '../components/SearchBar'
import StatusBadge from '../components/StatusBadge'
import IssueHoldBadge from '../components/IssueHoldBadge'
import UnitSelect from '../components/UnitSelect'
import IssueFaultWarning from '../components/IssueFaultWarning'
import RecipientCombobox from '../components/RecipientCombobox'
import RecipientEditModal from '../components/RecipientEditModal'
import { useRecipients } from '../hooks/useRecipients'
import { defaultUnitId, baseAbbr, fmtQty, factorFor } from '../utils/units'
import { componentLabel, hasComponents } from '../utils/kits'
import BulkStockForm from '../components/bulk/BulkStockForm'
import { enterFlow } from '../hooks/useEnterFlow'
import Select from '../components/Select'
import Field from '../components/Field'
import EventPeriodField from '../components/EventPeriodField'
import IssueRequestAdvisory from '../components/requests/IssueRequestAdvisory'
import BackdateField from '../components/BackdateField'
import DueDateField from '../components/DueDateField'
import { BAD_DUE_DATE, hasBadDueDate } from '../utils/due'
import { occurredFields, momentError, describeMoment } from '../utils/occurredAt'
import { useFormErrors } from '../hooks/useFormErrors'
import { useUnsavedChanges } from '../hooks/useUnsavedChanges'
import { useUndoToast } from '../hooks/useUndoToast'
import { lineLabel } from '../utils/format'
import { kitUndoIds } from '../utils/kitUndo'
import { purposeText } from '../utils/issuePurpose'
import { makeMatcher, matchesAllWords } from '../utils/search'

const emptyForm = {
  unitId: '',
  unitQuantity: '',
  source: 'site',
  eventId: '',
  eventPhase: '', // optional period of the event: '' | 'setup' | 'event' | 'teardown'
  recipient: '',
  department: '',
  notes: '',
  dueDate: '', // optional "return by" date
}

/** Complete sets that must be opened to take these pieces (mirrors the server rule). */
function setsToOpen(kit, qty) {
  let open = 0
  for (const c of kit.components) {
    const k = Number(qty[c.id]) || 0
    const short = k - c.loose
    if (k > 0 && short > 0) open = Math.max(open, Math.ceil(short / c.quantityPerKit))
  }
  return open
}

function SingleIssue() {
  const { items, units, events, addTransaction, issueKit, convertToBase, unitFactor } = useInventory()
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [selectedItem, setSelectedItem] = useState(null)
  const [kitMode, setKitMode] = useState('whole') // 'whole' | 'pieces'
  const [sets, setSets] = useState('1')
  const [pieceQty, setPieceQty] = useState({})
  const [pieceFilter, setPieceFilter] = useState('')
  const [form, setForm] = useState(emptyForm)
  const [when, setWhen] = useState(null) // admin only: record as of an earlier date & time (null = now)
  const [error, setError] = useState('') // a refusal from the server (field problems are shown next to their field)
  const [submitting, setSubmitting] = useState(false)
  // after a save (or "Change") the search box takes focus, so the next item can be typed straight away
  const [focusSearch, setFocusSearch] = useState(false)
  const selectedRef = useRef(null) // what is selected NOW (a background save may fail after the person moved on)
  const { errors, formRef, fail, clear } = useFormErrors()
  const notify = useUndoToast()
  const { recipients, reload: reloadRecipients } = useRecipients()
  const [editingRecipient, setEditingRecipient] = useState(null)

  // department suggestions from what is already saved
  const departments = useMemo(
    () => [...new Set(recipients.map((r) => r.department).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [recipients]
  )

  // A saved recipient has ONE department. It is filled in and locked so the same person can never be
  // issued under two departments (change it via "Edit name" under the recipient).
  const savedRecipient = useMemo(() => {
    const n = form.recipient.trim().toLowerCase()
    return n ? recipients.find((r) => r.name.toLowerCase() === n) || null : null
  }, [recipients, form.recipient])
  const deptLocked = !!savedRecipient?.department
  useEffect(() => {
    if (deptLocked && form.department !== savedRecipient.department) {
      setForm((f) => ({ ...f, department: savedRecipient.department }))
    }
  }, [deptLocked, savedRecipient, form.department])

  selectedRef.current = selectedItem
  const isKit = hasComponents(selectedItem)
  const canHaveDue = !!selectedItem && selectedItem.itemType !== 'consumable'
  // Always read the live record so stock counts stay current after each issue
  const liveItem = selectedItem ? items.find((i) => i.id === selectedItem.id) || selectedItem : null

  const q = search.trim()

  // Rows in the picker: every item, plus the matching pieces of kits when searching
  const rows = useMemo(() => {
    const out = []
    const match = makeMatcher(q)
    for (const item of items) {
      const itemMatch = !match || match([item.name, item.sku])
      const pieces = match && hasComponents(item)
        ? item.components.filter((c) => match([c.name]))
        : []
      if (itemMatch) out.push({ kind: 'item', item })
      for (const c of pieces) out.push({ kind: 'piece', item, comp: c })
    }
    return out
  }, [items, q])

  const activeEvents = events.filter((e) => e.status !== 'completed')

  const handleSelect = (item, presetComponentId = null) => {
    // stock on hold (e.g. recovered parts waiting for disposal) cannot be issued; the server refuses it as well
    if (item?.issueHeld) {
      toast.error(`“${item.name}” is on hold and can’t be issued until an administrator releases it.`)
      return
    }
    setSelectedItem(item)
    setForm((f) => ({
      ...f,
      unitId: defaultUnitId(item, units),
    }))
    setError('')
    clear()
    setSets('1')
    setPieceFilter('')
    if (hasComponents(item)) {
      if (presetComponentId) {
        setKitMode('pieces')
        setPieceQty({ [presetComponentId]: '1' })
      } else {
        setKitMode('whole')
        setPieceQty({})
      }
    }
  }

  const shownRows = rows.slice(0, 30)
  const chooseRow = (row) => handleSelect(row.item, row.kind === 'piece' ? row.comp.id : null)
  const nav = useListNavigation({
    count: shownRows.length,
    isDisabled: (i) => !!shownRows[i]?.item.issueHeld,
    onSelect: (i) => chooseRow(shownRows[i]),
    resetKey: search,
  })

  // Deep link from the Inventory page: /issue?item=ID&component=ID
  useEffect(() => {
    const itemId = params.get('item')
    if (!itemId || selectedItem) return
    const item = items.find((i) => i.id === itemId)
    if (item) {
      handleSelect(item, params.get('component'))
      setParams({}, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, params])

  // Link from Return Stock ("issue something else"): /issue?recipient=NAME&department=DEPT
  useEffect(() => {
    const recipient = params.get('recipient')
    if (!recipient) return
    setForm((f) => ({ ...f, recipient, department: params.get('department') || '' }))
    const next = new URLSearchParams(params)
    next.delete('recipient')
    next.delete('department')
    setParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params])

  const reset = () => {
    clear()
    setError('')
    setForm(emptyForm)
    setSelectedItem(null)
    setSearch('')
    setSets('1')
    setPieceQty({})
    setFocusSearch(true)
  }

  const people = {
    recipient: form.recipient,
    department: form.department,
    source: form.source,
    eventId: form.source === 'event' ? form.eventId : undefined,
    notes: form.notes,
    dueDate: (canHaveDue && form.dueDate) || undefined, // consumables never carry one
    ...occurredFields(when),
  }

  // ---- live checks (shown beside the field while typing, before anything is sent) --------------------------
  const abbr = liveItem && !isKit ? baseAbbr(liveItem, units) : ''
  const stock = liveItem ? Number(liveItem.quantity) : 0
  const factor = liveItem && !isKit && form.unitId ? unitFactor(form.unitId, liveItem) || 1 : 1
  // the most of the chosen unit that can still be issued (whole units of a pack etc. when it does not divide evenly)
  const maxInUnit = Math.floor((stock / factor + 1e-6) * 10000) / 10000
  const qtyNumber = Number(form.unitQuantity)
  const qtyLive = { error: '', warning: '', hint: '' }
  if (liveItem && !isKit && qtyNumber > 0 && form.unitId) {
    const base = convertToBase(qtyNumber, form.unitId, liveItem)
    const left = Math.round((stock - base) * 10000) / 10000
    const unit = units.find((u) => u.id === form.unitId)
    const converted = unit && unit.id !== liveItem.baseUnitId && factorFor(unit, liveItem) !== 1
    if (left < -1e-6) {
      qtyLive.error =
        stock <= 0
          ? `None of this is in store (0 ${abbr})`
          : `Only ${fmtQty(stock)} ${abbr} in store – you are trying to issue ${fmtQty(base)} ${abbr}`
    } else if (Math.abs(left) <= 1e-6) {
      qtyLive.warning = `This issues all the remaining stock – none will be left in store`
    } else if (Number(liveItem.reorderLevel) > 0 && left <= Number(liveItem.reorderLevel)) {
      qtyLive.warning = `Only ${fmtQty(left)} ${abbr} will be left – at or below the reorder level (${fmtQty(liveItem.reorderLevel)})`
    } else {
      qtyLive.hint = (converted ? `= ${fmtQty(base)} ${abbr} · ` : '') + `${fmtQty(left)} ${abbr} will be left in store`
    }
    if (converted && (qtyLive.error || qtyLive.warning)) qtyLive.hint = `= ${fmtQty(base)} ${abbr}`
  }
  const setMax = () => {
    if (maxInUnit > 0) setForm((f) => ({ ...f, unitQuantity: String(maxInUnit) }))
    clear('qty')
  }
  const setsNumber = Number(sets)
  const setsError =
    isKit && kitMode === 'whole' && sets !== '' && Number.isInteger(setsNumber) && setsNumber > liveItem.quantity
      ? liveItem.quantity <= 0
        ? 'No complete sets in store'
        : `Only ${liveItem.quantity} complete ${liveItem.quantity === 1 ? 'set' : 'sets'} in store`
      : ''
  const pieceProblem = (c) => {
    const v = pieceQty[c.id]
    if (v === undefined || v === '') return ''
    const n = Number(v)
    if (!Number.isInteger(n) || n < 0) return 'Use a whole number'
    if (n > c.available) return c.available <= 0 ? 'None in store' : `Only ${c.available} in store`
    return ''
  }

  // Everything that must be right before it is sent. Messages are keyed by field so each shows beside its field.
  const validate = () => {
    const p = {}
    if (isKit) {
      if (kitMode === 'whole') {
        if (!Number.isInteger(setsNumber) || setsNumber < 1) p.sets = 'Enter a whole number of sets (1 or more)'
        else if (setsError) p.sets = setsError
      } else {
        const chosen = liveItem.components.filter((c) => Number(pieceQty[c.id]) > 0)
        if (!chosen.length) p.pieces = 'Enter a quantity for at least one piece'
        for (const c of liveItem.components) {
          const bad = pieceProblem(c)
          if (bad) p[`piece:${c.id}`] = bad
        }
      }
    } else if (form.unitQuantity === '') p.qty = 'Enter how many to issue'
    else if (!(qtyNumber > 0)) p.qty = 'Quantity must be greater than 0'
    else if (qtyLive.error) p.qty = qtyLive.error
    if (!form.recipient.trim()) p.recipient = 'Choose a recipient or type a new name'
    if (!form.department.trim()) p.department = 'Enter the department'
    if (form.source === 'event' && !form.eventId) p.eventId = 'Select the event'
    return p
  }

  // Is there anything typed that would be lost by leaving? (a picked item alone is not worth a warning)
  const dirty =
    !!selectedItem &&
    (form.unitQuantity !== '' ||
      form.recipient.trim() !== '' ||
      form.notes.trim() !== '' ||
      form.eventId !== '' ||
      (!deptLocked && form.department.trim() !== '') ||
      (isKit && (sets !== '1' || Object.values(pieceQty).some((v) => Number(v) > 0))))
  useUnsavedChanges(dirty)

  const eventName = events.find((e) => e.id === form.eventId)?.name

  // same "Undo" banner as a plain item; the server takes the whole kit entry back, pieces and all
  const notifyKit = (res, what, message) =>
    notify({ message, ids: kitUndoIds(res), itemIds: [liveItem.id], undoneMessage: `Undone – ${what} is back in stock.` })

  const submitKit = async () => {
    const kit = liveItem
    const purpose = purposeText(form.source, eventName)
    if (kitMode === 'whole') {
      const res = await issueKit({ itemId: kit.id, mode: 'whole', sets: setsNumber, ...people })
      notifyKit(res, `${setsNumber} ${setsNumber === 1 ? 'set' : 'sets'} of ${kit.name}`,
        <>
          Issued <strong>{setsNumber} {setsNumber === 1 ? 'set' : 'sets'}</strong> of <strong>{kit.name}</strong> to{' '}
          <strong>{form.recipient}</strong> for <strong>{purpose}</strong> – all {kit.componentPieces * setsNumber} pieces are logged against them.
        </>
      )
    } else {
      const lines = kit.components
        .map((c) => ({ componentId: c.id, quantity: Number(pieceQty[c.id]) || 0 }))
        .filter((l) => l.quantity > 0)
      const res = await issueKit({ itemId: kit.id, mode: 'pieces', lines, ...people })
      const total = lines.reduce((n, l) => n + l.quantity, 0)
      notifyKit(res, `${total} ${total === 1 ? 'piece' : 'pieces'} from ${kit.name}`,
        <>
          Issued <strong>{total} {total === 1 ? 'piece' : 'pieces'}</strong> from <strong>{kit.name}</strong> to{' '}
          <strong>{form.recipient}</strong> for <strong>{purpose}</strong>
          {res.setsOpened > 0 && ` (${res.setsOpened} complete ${res.setsOpened === 1 ? 'set was' : 'sets were'} opened)`}.
        </>
      )
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    if (!selectedItem || submitting) return
    if (liveItem?.issueHeld) return setError('This item is on hold and can’t be issued.')
    if (momentError(when)) return setError(momentError(when))
    if (canHaveDue && hasBadDueDate(form.dueDate, 'issue')) return setError(BAD_DUE_DATE)
    const problems = validate()
    if (Object.keys(problems).length) return fail(problems)
    clear()
    setSubmitting(true)
    try {
      if (isKit) {
        await submitKit()
        reset()
        reloadRecipients()
        return
      }
      // Instant: the form clears and the stock figure drops now; the save runs in the background.
      // When the server confirms, a notice with "Undo" appears. If it refuses, the entry is put back (unless the
      // person already started another one) and the reason is shown - nobody is left thinking it went through.
      const qty = qtyNumber
      const baseQty = convertToBase(qty, form.unitId, liveItem)
      const sent = { item: selectedItem, form, search }
      const unitAbbr = units.find((u) => u.id === form.unitId)?.abbreviation
      const payload = {
        itemId: sent.item.id,
        type: 'issue',
        quantity: baseQty,
        unitId: sent.form.unitId,
        unitQuantity: qty,
        ...people,
        eventPhase: form.source === 'event' && form.eventPhase ? form.eventPhase : undefined,
        performedBy: user?.name || 'Unknown',
      }
      const label = lineLabel(qty, unitAbbr, sent.item.name)
      const purpose = purposeText(payload.source, eventName, payload.eventPhase)
      reset()
      addTransaction(payload)
        .then((saved) => {
          reloadRecipients()
          notify({
            message: (
              <>
                Issued <strong>{label}</strong> to <strong>{payload.recipient}</strong> for <strong>{purpose}</strong>
                {payload.occurredAt && <> – recorded as {describeMoment(when)}</>}
              </>
            ),
            ids: saved?.ids,
            predictions: [{ itemId: sent.item.id, type: 'issue', quantity: baseQty }],
            undoneMessage: `Undone – ${label} is back in stock.`,
          })
        })
        .catch((err) => {
          if (!selectedRef.current) {
            setForm(sent.form)
            setSelectedItem(sent.item)
            setSearch(sent.search)
            setError(err.message || 'Failed to issue')
          }
          toast.error(`Not issued – ${sent.item.name}: ${err.message || 'the server refused it'}. Nothing was saved.`)
        })
    } catch (err) {
      setError(err.message || 'Failed to issue')
    } finally {
      setSubmitting(false)
    }
  }

  const qtyLabel = selectedItem?.itemType === 'kit' ? 'sets' : 'units'

  const shownPieces = isKit
    ? liveItem.components.filter((c) => matchesAllWords(pieceFilter, [c.name]))
    : []
  const piecesChosen = isKit
    ? liveItem.components.reduce((n, c) => n + (Number(pieceQty[c.id]) || 0), 0)
    : 0
  const opening = isKit && kitMode === 'pieces' ? setsToOpen(liveItem, pieceQty) : 0

  return (
    <div className="space-y-6">
      {!selectedItem ? (
        <div className="card p-5">
          <label className="mb-2 block text-sm font-medium">Select Item</label>
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder="Search by name or SKU — or a piece inside a kit…"
            autoFocus={focusSearch}
            inputProps={nav.inputProps}
          />
          <div {...nav.listProps} aria-label="Items" className="mt-3 max-h-96 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
            {shownRows.map((row, i) =>
              row.kind === 'item' ? (
                <button
                  key={row.item.id}
                  type="button"
                  {...nav.optionProps(i)}
                  onClick={() => handleSelect(row.item)}
                  disabled={!!row.item.issueHeld}
                  className={`flex w-full items-center justify-between px-4 py-3 text-left disabled:cursor-not-allowed disabled:bg-slate-50 disabled:opacity-60 ${i === nav.active ? 'bg-primary-50' : ''}`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium">{row.item.name}</p>
                      <StatusBadge status={row.item.itemType || 'consumable'}>
                        {row.item.itemType || 'consumable'}
                      </StatusBadge>
                      <IssueHoldBadge item={row.item} />
                      {row.item.itemType === 'kit' && row.item.piecesPerSet && (
                        <span className="inline-flex items-center gap-1 text-xs text-indigo-600">
                          <Wrench className="h-3 w-3" /> {row.item.piecesPerSet}-piece
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400">
                      {row.item.sku}
                      {row.item.issueHeld
                        ? ' · on hold – can’t be issued until released'
                        : hasComponents(row.item) && ' · issue whole or by piece'}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 text-sm tabular-nums ${
                      isLowStock(row.item) ? 'text-red-500' : 'text-slate-500'
                    }`}
                  >
                    {fmtQty(row.item.quantity)} {row.item.itemType === 'kit' ? 'sets' : baseAbbr(row.item, units)}
                  </span>
                </button>
              ) : (
                <button
                  key={`${row.item.id}-${row.comp.id}`}
                  type="button"
                  {...nav.optionProps(i)}
                  onClick={() => handleSelect(row.item, row.comp.id)}
                  disabled={!!row.item.issueHeld}
                  className={`flex w-full items-center justify-between py-3 pl-8 pr-4 text-left disabled:cursor-not-allowed disabled:opacity-60 ${i === nav.active ? 'bg-primary-50' : 'bg-slate-50/60'}`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium">{componentLabel(row.comp, row.item)}</p>
                      <StatusBadge status="component">piece</StatusBadge>
                      <IssueHoldBadge item={row.item} />
                    </div>
                    <p className="text-xs text-slate-400">
                      {row.comp.quantityPerKit} per set · {row.comp.outstanding} out
                    </p>
                  </div>
                  <span className="shrink-0 text-sm tabular-nums text-slate-500">
                    {row.comp.available} pcs
                  </span>
                </button>
              )
            )}
            {rows.length === 0 && (
              <p className="px-4 py-8 text-center text-sm text-slate-400">No items match</p>
            )}
          </div>
        </div>
      ) : (
        <form ref={formRef} noValidate onSubmit={handleSubmit} onKeyDown={enterFlow} className="card space-y-5 p-5">
          <div className="flex items-center justify-between rounded-lg bg-slate-50 px-4 py-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{selectedItem.name}</p>
                <StatusBadge status={selectedItem.itemType || 'consumable'}>
                  {selectedItem.itemType || 'consumable'}
                </StatusBadge>
              </div>
              <p className="text-xs text-slate-400">
                Available: {fmtQty(liveItem.quantity)} {selectedItem.itemType === 'kit' ? 'complete sets' : baseAbbr(liveItem, units)}
                {isKit && liveItem.loosePieces > 0 ? ` + ${liveItem.loosePieces} loose pieces` : ''}
                {selectedItem.itemType === 'kit' && selectedItem.piecesPerSet
                  ? ` · ${selectedItem.piecesPerSet} pieces per set`
                  : ''}
              </p>
              {selectedItem.kitNotes && !isKit && (
                <p className="mt-1 text-xs text-slate-500">Contains: {selectedItem.kitNotes}</p>
              )}
            </div>
            <button type="button" onClick={reset} className="text-sm text-primary-600 hover:underline">
              Change
            </button>
          </div>

          {liveItem?.issueHeld && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
              <span>
                This item is now <strong>on hold</strong>
                {liveItem.issueHold?.reason ? ` (${liveItem.issueHold.reason})` : ''} and can’t be issued. Choose another item, or ask an administrator to release it.
              </span>
            </div>
          )}

          <IssueFaultWarning itemId={selectedItem.id} />

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {error}
            </div>
          )}

          {isKit ? (
            <div className="space-y-4">
              <div>
                <label className="mb-1 block text-sm font-medium">What is being issued?</label>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    ['whole', 'Whole kit', 'Every piece goes out together', Package],
                    ['pieces', 'Individual pieces', 'Only the pieces you pick', PackageOpen],
                  ].map(([value, title, hint, Icon]) => (
                    <label
                      key={value}
                      className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 transition-colors ${
                        kitMode === value
                          ? 'border-primary-500 bg-primary-50'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="kitMode"
                        className="sr-only"
                        checked={kitMode === value}
                        onChange={() => {
                          setKitMode(value)
                          setError('')
                          clear()
                        }}
                      />
                      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary-600" />
                      <span>
                        <span className="block text-sm font-medium">{title}</span>
                        <span className="block text-xs text-slate-500">{hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              {kitMode === 'whole' ? (
                <div className="space-y-3">
                  <Field
                    label="Number of sets"
                    required
                    className="sm:w-1/2"
                    error={errors.sets || setsError}
                    hint={`${liveItem.quantity} complete ${liveItem.quantity === 1 ? 'set' : 'sets'} in store`}
                    action={liveItem.quantity > 0 ? { label: `Use ${liveItem.quantity}`, onClick: () => { setSets(String(liveItem.quantity)); clear('sets') } } : undefined}
                  >
                    <input
                      type="number"
                      min="1"
                      step="1"
                      inputMode="numeric"
                      className="input"
                      value={sets}
                      onChange={(e) => {
                        setSets(e.target.value)
                        clear('sets')
                      }}
                      autoFocus
                    />
                  </Field>
                  <details className="rounded-lg border border-slate-200 text-sm">
                    <summary className="cursor-pointer px-4 py-2.5 font-medium text-slate-700">
                      Everything that goes out with it ({liveItem.componentPieces * (Number(sets) || 1)} pieces)
                    </summary>
                    <ul className="max-h-48 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100 px-4">
                      {liveItem.components.map((c) => (
                        <li key={c.id} className="flex justify-between py-1.5">
                          <span>{c.name}</span>
                          <span className="tabular-nums text-slate-500">
                            × {c.quantityPerKit * (Number(sets) || 1)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label className="text-sm font-medium">Pick the pieces</label>
                    <span className="text-xs text-slate-500">
                      {piecesChosen} {piecesChosen === 1 ? 'piece' : 'pieces'} selected
                    </span>
                  </div>
                  <SearchBar value={pieceFilter} onChange={setPieceFilter} placeholder="Filter pieces…" />
                  {errors.pieces && (
                    <p role="alert" className="flex items-center gap-1.5 text-xs text-red-600">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {errors.pieces}
                    </p>
                  )}
                  <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                    {shownPieces.map((c) => {
                      const val = pieceQty[c.id] ?? ''
                      const problem = errors[`piece:${c.id}`] || pieceProblem(c)
                      return (
                        <div
                          key={c.id}
                          className={`flex items-center justify-between gap-3 px-4 py-2 ${
                            Number(val) > 0 ? 'bg-primary-50/50' : ''
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">
                              {c.name}{' '}
                              <span className="font-normal text-slate-400">({selectedItem.name})</span>
                            </p>
                            <p className="text-xs text-slate-400">
                              {c.available} in store{c.outstanding > 0 ? ` · ${c.outstanding} out` : ''}
                            </p>
                            {problem && (
                              <p id={`piece-${c.id}-msg`} role="alert" className="mt-0.5 flex items-center gap-1 text-xs text-red-600">
                                <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" /> {problem}
                              </p>
                            )}
                          </div>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            inputMode="numeric"
                            placeholder="0"
                            disabled={c.available === 0}
                            className={`input w-20 py-1.5 text-right ${problem ? 'input-error' : ''}`}
                            value={val}
                            onChange={(e) => {
                              setPieceQty({ ...pieceQty, [c.id]: e.target.value })
                              clear('pieces', `piece:${c.id}`)
                            }}
                            aria-label={`Quantity of ${c.name}`}
                            aria-invalid={problem ? true : undefined}
                            aria-describedby={problem ? `piece-${c.id}-msg` : undefined}
                          />
                        </div>
                      )
                    })}
                    {shownPieces.length === 0 && (
                      <p className="px-4 py-6 text-center text-sm text-slate-400">No pieces match</p>
                    )}
                  </div>
                  {opening > 0 && (
                    <p className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      This will open {opening} complete {opening === 1 ? 'set' : 'sets'}; the pieces
                      left behind stay in store as loose pieces and are still counted.
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={`Quantity (${qtyLabel})`}
                required
                error={errors.qty || qtyLive.error}
                warning={qtyLive.warning}
                hint={qtyLive.hint || `${fmtQty(stock)} ${abbr} in store`}
                action={maxInUnit > 0 && (errors.qty || qtyLive.error) ? { label: `Use ${fmtQty(maxInUnit)}`, onClick: setMax } : undefined}
              >
                <input
                  type="number"
                  min="0.0001"
                  step="any"
                  inputMode="decimal"
                  className="input"
                  value={form.unitQuantity}
                  onChange={(e) => {
                    setForm({ ...form, unitQuantity: e.target.value })
                    clear('qty')
                  }}
                  autoFocus
                />
              </Field>
              <Field label="Unit">
                <UnitSelect
                  item={liveItem}
                  units={units}
                  value={form.unitId}
                  onChange={(unitId) => setForm({ ...form, unitId })}
                />
              </Field>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Recipient" required error={errors.recipient}>
              <RecipientCombobox
                value={form.recipient}
                onChange={(recipient) => {
                  setForm((f) => ({ ...f, recipient }))
                  clear('recipient')
                }}
                recipients={recipients}
                onPick={(r, { explicit }) => {
                  setForm((f) => ({
                    ...f,
                    // choosing from the list offers their usual department; just tabbing past a
                    // matching name never overwrites a department that is already filled in
                    department: r.department ? r.department : explicit ? '' : f.department || '',
                  }))
                  clear('department')
                }}
                onEdit={user?.role === 'admin' ? setEditingRecipient : undefined}
              />
            </Field>
            <Field
              label="Department"
              required
              error={errors.department}
              hint={deptLocked ? `${savedRecipient.name}’s department. To change it, use “Edit” under the recipient.` : undefined}
            >
              <input
                className={`input ${deptLocked ? 'bg-slate-50 text-slate-600' : ''}`}
                value={form.department}
                onChange={(e) => {
                  setForm({ ...form, department: e.target.value })
                  clear('department')
                }}
                placeholder="e.g. IT, Maintenance"
                list="issue-departments"
                maxLength={120}
                readOnly={deptLocked}
              />
            </Field>
            <datalist id="issue-departments">
              {departments.map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium">Purpose</label>
            <div className="flex gap-3">
              {['site', 'event'].map((s) => (
                <label
                  key={s}
                  className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border px-4 py-3 text-sm font-medium transition-colors ${
                    form.source === s
                      ? 'border-primary-500 bg-primary-50 text-primary-700'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="source"
                    value={s}
                    checked={form.source === s}
                    onChange={() => {
                      setForm({ ...form, source: s })
                      clear('eventId')
                    }}
                    className="sr-only"
                  />
                  {s === 'site' ? 'Site Use' : 'Event'}
                </label>
              ))}
            </div>
          </div>

          {form.source === 'event' && (
            <Field label="Event" required error={errors.eventId}>
              <Select
                className="input"
                value={form.eventId}
                onChange={(e) => {
                  setForm({ ...form, eventId: e.target.value, eventPhase: '' })
                  clear('eventId')
                }}
              >
                <option value="">Select event…</option>
                {activeEvents.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} ({e.status})
                  </option>
                ))}
              </Select>
            </Field>
          )}

          {form.source === 'event' && form.eventId && !isKit && (
            <EventPeriodField
              value={form.eventPhase}
              onChange={(v) => setForm((f) => ({ ...f, eventPhase: v }))}
              event={activeEvents.find((e) => e.id === form.eventId)}
            />
          )}

          {/* requested vs issued: advice only, the Confirm button and the save are unaffected */}
          {form.source === 'event' && form.eventId && (!isKit || kitMode === 'whole') && (
            <IssueRequestAdvisory
              eventId={form.eventId}
              lines={[{
                itemId: selectedItem.id,
                base: isKit
                  ? setsNumber
                  : qtyNumber > 0 && form.unitId ? convertToBase(qtyNumber, form.unitId, liveItem) : 0,
              }]}
            />
          )}

          {canHaveDue && (
            <DueDateField scope="issue" value={form.dueDate} from={when?.date} onChange={(v) => setForm((f) => ({ ...f, dueDate: v }))} />
          )}

          <BackdateField value={when} onChange={setWhen} />

          <div>
            <label className="mb-1 block text-sm font-medium">Notes</label>
            <textarea
              className="input"
              rows={2}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder={
                selectedItem.itemType === 'kit'
                  ? 'e.g. Complete set / note any missing pieces expected'
                  : 'Optional notes…'
              }
            />
          </div>

          <button type="submit" className="btn-primary w-full" disabled={submitting}>
            <ArrowUpFromLine className="h-4 w-4" />
            {submitting ? 'Issuing…' : 'Confirm Issue'}
          </button>
        </form>
      )}

      <RecipientEditModal
        recipient={editingRecipient}
        onClose={() => setEditingRecipient(null)}
        onSaved={(res, before) => {
          // keep the form pointing at the same person under their corrected name
          setForm((f) =>
            f.recipient.trim().toLowerCase() === before.name.toLowerCase()
              ? { ...f, recipient: res.recipient.name, department: f.department || res.recipient.department || '' }
              : f
          )
          reloadRecipients()
        }}
      />
    </div>
  )
}

const TABS = [
  { id: 'single', label: 'Issue stock' },
  { id: 'bulk', label: 'Bulk issue' },
]

/**
 * Issue Stock page. "Issue stock" is the original single-item flow, unchanged; "Bulk issue" books
 * many items to one recipient in a single all-or-nothing save. Both stay mounted so a half-filled
 * form is not lost when switching tabs.
 */
export default function IssueStock() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('mode') === 'bulk' ? 'bulk' : 'single'
  const setTab = (id) => setParams(id === 'bulk' ? { mode: 'bulk' } : {})
  return (
    <div className={`mx-auto space-y-5 ${tab === 'bulk' ? 'max-w-4xl' : 'max-w-2xl'}`}>
      <div>
        <h1 className="page-title">Issue Stock</h1>
        <p className="page-subtitle">
          Issue items to a recipient for site use or an event – one item, or a whole list at once
        </p>
      </div>

      <div role="tablist" aria-label="Issue view" className="flex gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
              tab === t.id ? 'border-primary-600 text-primary-700' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className={tab === 'single' ? '' : 'hidden'}>
        <SingleIssue />
      </div>
      <div className={tab === 'bulk' ? '' : 'hidden'}>
        <BulkStockForm mode="issue" />
      </div>
    </div>
  )
}
