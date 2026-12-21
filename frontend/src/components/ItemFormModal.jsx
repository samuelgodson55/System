import { useEffect, useRef, useState } from 'react'
import { useInventory } from '../context/InventoryContext'
import { usePermissions } from '../hooks/usePermissions'
import Modal from './Modal'
import KitComponentsEditor from './KitComponentsEditor'
import ItemUnitsPicker from './ItemUnitsPicker'
import ChangeBaseUnitModal from './ChangeBaseUnitModal'
import CategorySelect from './CategorySelect'
import CategoryManagerModal from './CategoryManagerModal'
import { baseAbbr, suggestPerBase } from '../utils/units'
import Select from './Select'
import { enterFlow } from '../hooks/useEnterFlow'
import Field from './Field'
import { useFormErrors } from '../hooks/useFormErrors'
import { useCloseGuard } from '../hooks/useCloseGuard'
import { toast } from '../utils/toast'
import { AlertCircle } from 'lucide-react'

const emptyForm = {
  sku: '',
  name: '',
  description: '',
  category: '',
  quantity: 0,
  baseUnitId: '',
  unitIds: [],
  unitFactors: {},
  unitsPerBase: {},
  reorderLevel: 10,
  location: '',
  itemType: 'consumable',
  piecesPerSet: '',
  kitNotes: '',
  components: [],
}

/** Form values for an existing item, or the blank form (base unit pre-ticked) for a new one. */
function buildForm(item, units) {
  if (!item) {
    const baseUnitId = units.find((u) => u.isBase)?.id || ''
    return { ...emptyForm, baseUnitId, unitIds: baseUnitId ? [baseUnitId] : [] }
  }
  // Units of an item that is not counted in pieces which are a part of its base unit (Piece = 1/48 pack):
  // shown and saved as "48 per pack". Old items saved before this existed hold a rounded decimal
  // (0.0208); when that is clearly 1/N the form pre-fills N so one Save repairs it.
  const sysBaseItem = units.find((x) => x.id === item.baseUnitId)?.isBase ?? true
  const perBase = {}
  if (!sysBaseItem) {
    for (const [uid, n] of Object.entries(item.unitsPerBase || {})) perBase[uid] = String(n)
    for (const [uid, f] of Object.entries(item.unitFactors || {})) {
      if (uid === item.baseUnitId || perBase[uid] !== undefined) continue
      const n = suggestPerBase(f)
      if (n) perBase[uid] = String(n)
    }
  }
  return {
    sku: item.sku,
    name: item.name,
    description: item.description,
    category: item.category || '',
    // The form always works with the TOTAL owned (in store + out with people), matching the
    // "Total Qty" on the Inventory list. Kits: total sets owned. Others: totalQuantity.
    quantity: item.itemType === 'kit' && item.totalSets != null
      ? item.totalSets
      : (item.totalQuantity ?? item.quantity),
    baseUnitId: item.baseUnitId,
    unitIds: item.unitIds?.length ? item.unitIds : [item.baseUnitId],
    // Items counted in pieces: show only factors that differ from the unit's default as
    // overrides. Items counted in something else (litres ...): the defaults are in pieces and
    // mean nothing, so every stored factor is shown.
    unitFactors: Object.fromEntries(
      Object.entries(item.unitFactors || {}).filter(([uid, f]) => {
        if (uid === item.baseUnitId) return false
        const u = units.find((x) => x.id === uid)
        if (!u) return false
        const sysBase = units.find((x) => x.id === item.baseUnitId)?.isBase ?? true
        if (!sysBase && perBase[uid] !== undefined) return false
        return sysBase ? !u.isBase && Number(u.conversionFactor) !== Number(f) : true
      })
    ),
    unitsPerBase: perBase,
    reorderLevel: item.reorderLevel,
    location: item.location,
    itemType: item.itemType || 'consumable',
    piecesPerSet: item.piecesPerSet ?? '',
    kitNotes: item.kitNotes ?? '',
    components: (item.components || []).map((c) => ({
      id: c.id, name: c.name, quantityPerKit: c.quantityPerKit, notes: c.notes || '',
    })),
  }
}

/**
 * Add / edit an inventory item. Pass `item` to edit it, or leave it empty to create one.
 * Shared by the Inventory list and the item page so both edit exactly the same way.
 */
export default function ItemFormModal({ open, onClose, item = null, onSaved }) {
  const { units, categories, addItem, updateItem } = useInventory()
  const { isAdmin, canOperateStock } = usePermissions()
  const editing = item
  // Staff and admins can add items; only admins edit existing ones; managers do neither (the server enforces this as well)
  const blocked = item ? !isAdmin : !canOperateStock
  const [form, setForm] = useState(() => buildForm(item, units))
  const baseline = useRef(JSON.stringify(form)) // what the dialog opened with: anything else typed is unsaved
  const { errors, formRef, fail, clear } = useFormErrors()
  const [formError, setFormError] = useState('') // a refusal from the server
  const [saving, setSaving] = useState(false)
  const [managingCategories, setManagingCategories] = useState(false)
  const [changingUnit, setChangingUnit] = useState(false)
  const canConvert = !!editing?.hasHistory && isAdmin && editing.itemType !== 'kit'

  // Start from fresh values every time the dialog is opened
  useEffect(() => {
    if (open) {
      const fresh = buildForm(item, units)
      baseline.current = JSON.stringify(fresh)
      setForm(fresh)
      setFormError('')
      clear()
      setManagingCategories(false)
      setChangingUnit(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id])

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (blocked) return
    setFormError('')
    const isKit = form.itemType === 'kit'
    const hasListedPieces = isKit && form.components.some((c) => c.name.trim())
    const problems = {}
    if (editing && !form.sku.trim()) problems.sku = 'Enter the SKU'
    if (!form.name.trim()) problems.name = 'Enter the item name'
    const qty = Number(form.quantity)
    if (String(form.quantity).trim() === '' || !Number.isFinite(qty)) problems.quantity = 'Enter a quantity (0 or more)'
    else if (qty < 0) problems.quantity = 'Quantity cannot be negative'
    else if (editing && !isKit && editing.itemType !== 'kit' && qty < Number(editing.outstanding || 0)) {
      problems.quantity = `Cannot be less than ${editing.outstanding}, which is currently issued out`
    }
    const reorder = Number(form.reorderLevel)
    if (String(form.reorderLevel).trim() === '' || !Number.isFinite(reorder) || reorder < 0) problems.reorderLevel = 'Enter a reorder level (0 or more)'
    if (!hasListedPieces && !form.baseUnitId) problems.baseUnitId = 'Choose what this item is counted in'
    if (Object.keys(problems).length) return fail(problems)
    clear()
    const components = isKit
      ? form.components
          .filter((c) => c.name.trim())
          .map((c) => ({
            id: c.id,
            name: c.name.trim(),
            quantityPerKit: Number(c.quantityPerKit),
            notes: c.notes || null,
          }))
      : []
    const listed = components.reduce((n, c) => n + c.quantityPerKit, 0)
    const payload = {
      ...form,
      sku: form.sku.trim(),
      category: form.category.trim(),
      // Only send stock when the user actually changed it: stock moves with every receipt /
      // issue, so re-sending the number the form was opened with would overwrite newer changes.
      // (Kits being edited send `totalSets` instead; the server adjusts the shelf count.)
      // Non-kit edits send `totalQuantity`; the server subtracts what is out to get the in-store count.
      quantity: editing ? undefined : Number(form.quantity),
      totalQuantity: editing && editing.itemType !== 'kit' && !isKit
        && Number(form.quantity) !== Number(editing.totalQuantity ?? editing.quantity)
        ? Number(form.quantity) : undefined,
      totalSets: editing && editing.itemType === 'kit' && isKit && editing.totalSets != null
        && Number(form.quantity) !== Number(editing.totalSets) ? Number(form.quantity) : undefined,
      reorderLevel: Number(form.reorderLevel),
      piecesPerSet: isKit && (form.piecesPerSet || listed) ? Number(form.piecesPerSet || listed) : null,
      kitNotes: isKit ? form.kitNotes : null,
      components,
    }
    setSaving(true)
    try {
      const saved = editing ? await updateItem(editing.id, payload) : await addItem(payload)
      toast.success(editing ? <>Saved changes to <strong>{saved?.name || form.name}</strong></> : <>Added <strong>{saved?.name || form.name}</strong> to the inventory</>)
      baseline.current = JSON.stringify(form) // saved: closing needs no "discard?" question
      onClose()
      onSaved?.(saved)
    } catch (err) {
      setFormError(err.message || 'Could not save the item')
    } finally {
      setSaving(false)
    }
  }

  // Changing what the item is counted in: keep the new base ticked and drop factors that were
  // measured against the old one.
  const handleBaseChange = (baseUnitId) =>
    setForm((f) => ({
      ...f,
      baseUnitId,
      unitIds: [...new Set([baseUnitId, ...f.unitIds])],
      unitFactors: {},
      unitsPerBase: {},
    }))

  const dirty = open && JSON.stringify(form) !== baseline.current
  const requestClose = useCloseGuard(dirty, onClose, saving)
  const countedIn = baseAbbr({ baseUnitId: form.baseUnitId }, units)

  // A category was renamed / merged in the manager while this form is open: follow it, so saving
  // the item does not bring the old (mistyped) name back.
  const handleCategoryRenamed = (from, to) =>
    setForm((f) => (f.category.trim().toLowerCase() === from.toLowerCase() ? { ...f, category: to } : f))

  return (
    <>
    <Modal
      open={open && !blocked}
      onClose={onClose}
      dirty={dirty}
      busy={saving}
      title={editing ? 'Edit Item' : 'Add Item'}
      size={form.itemType === 'kit' ? 'lg' : 'md'}
    >
      <form ref={formRef} noValidate onSubmit={handleSubmit} onKeyDown={enterFlow} className="space-y-4">
        {formError && (
          <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {formError}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="SKU"
            required={!!editing}
            error={errors.sku}
            hint={!editing ? 'Leave blank to generate one from the category.' : undefined}
          >
            <input
              className="input"
              value={form.sku}
              maxLength={50}
              onChange={(e) => { setForm({ ...form, sku: e.target.value }); clear('sku') }}
              placeholder={editing ? '' : 'Auto-generated if left blank'}
            />
          </Field>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="block text-sm font-medium">Category</label>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setManagingCategories(true)}
                  className="text-xs text-primary-600 hover:underline"
                >
                  Rename / manage
                </button>
              )}
            </div>
            <CategorySelect
              value={form.category}
              onChange={(category) => setForm((f) => ({ ...f, category }))}
              categories={categories}
            />
          </div>
        </div>
        <Field label="Name" required error={errors.name}>
          <input
            className="input"
            value={form.name}
            onChange={(e) => { setForm({ ...form, name: e.target.value }); clear('name') }}
            autoFocus={!editing}
          />
        </Field>
        <div>
          <label className="mb-1 block text-sm font-medium">Description</label>
          <textarea
            className="input"
            rows={2}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium">Item Type</label>
          <div className="flex flex-wrap gap-2">
            {['consumable', 'reusable', 'kit'].map((t) => (
              <label
                key={t}
                className={`flex flex-1 cursor-pointer items-center justify-center rounded-lg border px-3 py-2.5 text-sm font-medium capitalize transition-colors ${
                  form.itemType === t
                    ? 'border-primary-500 bg-primary-50 text-primary-700'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <input
                  type="radio"
                  name="itemType"
                  value={t}
                  checked={form.itemType === t}
                  onChange={() => setForm({ ...form, itemType: t })}
                  className="sr-only"
                />
                {t === 'kit' ? 'Kit / Tool set' : t}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Reusable & kits can be returned. A kit is a multi-piece tool set (e.g. 80-in-1): list what is inside and each piece can be issued on its own or as the whole set.
          </p>
          {form.itemType === 'kit' && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium">Pieces per set (e.g. the 80 in 80-in-1)</label>
                <input
                  type="number"
                  min="1"
                  className="input"
                  value={form.piecesPerSet}
                  onChange={(e) => setForm({ ...form, piecesPerSet: e.target.value })}
                  placeholder="e.g. 80"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-sm font-medium">Kit contents / notes</label>
                <input
                  className="input"
                  value={form.kitNotes}
                  onChange={(e) => setForm({ ...form, kitNotes: e.target.value })}
                  placeholder="e.g. Phillips, Torx, hex bits, extension rods"
                />
              </div>
              <div className="sm:col-span-2">
                <KitComponentsEditor
                  value={form.components}
                  onChange={(components) => setForm({ ...form, components })}
                  declaredPieces={form.piecesPerSet}
                />
              </div>
            </div>
          )}
        </div>
        {/* Kits that list their pieces are counted in sets/pieces, so units don't apply to them */}
        {!(form.itemType === 'kit' && form.components.some((c) => c.name.trim())) && (
          <>
          <Field
            label="Counted in (base unit)"
            required
            error={errors.baseUnitId}
            hint={
              editing?.hasHistory
                ? canConvert
                  ? 'This item has stock history, so the unit is changed with “Change unit…” below, which converts the history too.'
                  : "This item already has stock history, so what it is counted in can't be changed."
                : 'What the stock number is measured in, e.g. Litre for engine oil. Tick a bigger unit (Drum) below to receive it in that and issue it in litres.'
            }
          >
            <Select
              className="input"
              value={form.baseUnitId}
              onChange={(e) => { handleBaseChange(e.target.value); clear('baseUnitId') }}
              disabled={!!editing?.hasHistory}
            >
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.abbreviation})
                </option>
              ))}
            </Select>
          </Field>
          {canConvert && (
            <button type="button" onClick={() => setChangingUnit(true)} className="-mt-2 text-sm text-primary-600 hover:underline">
              Change unit… (converts the stock and its history)
            </button>
          )}
          <ItemUnitsPicker
            originalUnitIds={editing?.unitIds || []}
            units={units}
            baseUnitId={form.baseUnitId}
            value={form.unitIds}
            onChange={(unitIds) => setForm((f) => ({ ...f, unitIds }))}
            factors={form.unitFactors}
            onFactorsChange={(unitFactors) => setForm((f) => ({ ...f, unitFactors }))}
            perBase={form.unitsPerBase}
            onPerBaseChange={(unitsPerBase) => setForm((f) => ({ ...f, unitsPerBase }))}
          />
          </>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field
            label={form.itemType === 'kit' ? 'Total sets owned' : editing ? `Total quantity (${countedIn})` : `Quantity (${countedIn})`}
            required
            error={errors.quantity}
            hint={
              form.itemType !== 'kit' && editing && Number(editing.outstanding) > 0
                ? `Everything you own, including ${editing.outstanding} currently issued out (${editing.quantity} in store). Can't be less than ${editing.outstanding}.`
                : form.itemType === 'kit'
                  ? `Every set you own, including any that are opened or issued out.${editing?.itemType === 'kit' ? ` Complete sets on the shelf (${editing.quantity}) are worked out for you.` : ''}`
                  : undefined
            }
          >
            <input
              type="number"
              min="0"
              step="any"
              className="input"
              value={form.quantity}
              onChange={(e) => { setForm({ ...form, quantity: e.target.value }); clear('quantity') }}
            />
          </Field>
          <Field label="Reorder Level" required error={errors.reorderLevel}>
            <input
              type="number"
              min="0"
              step="any"
              className="input"
              value={form.reorderLevel}
              onChange={(e) => { setForm({ ...form, reorderLevel: e.target.value }); clear('reorderLevel') }}
            />
          </Field>
          <div>
            <label className="mb-1 block text-sm font-medium">Location</label>
            <input
              className="input"
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={requestClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Item'}
          </button>
        </div>
      </form>
    </Modal>
    {canConvert && (
      <ChangeBaseUnitModal
        open={open && changingUnit}
        onClose={() => setChangingUnit(false)}
        item={editing}
        onChanged={(fresh, summary) => {
          setChangingUnit(false)
          baseline.current = JSON.stringify(form) // the form is stale now (its numbers were in the old unit): close it without a "discard?" question
          toast.success(<>Now counting <strong>{fresh?.name || editing.name}</strong> in <strong>{summary.to.name}</strong></>)
          onClose()
          onSaved?.(fresh)
        }}
      />
    )}
    <CategoryManagerModal
      open={open && !blocked && isAdmin && managingCategories}
      onClose={() => setManagingCategories(false)}
      onRenamed={handleCategoryRenamed}
    />
    </>
  )
}
