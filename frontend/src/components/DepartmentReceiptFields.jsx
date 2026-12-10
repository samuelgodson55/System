import { useEffect, useId, useMemo, useState } from 'react'
import { Recycle } from 'lucide-react'
import { api } from '../utils/api'
import Field from './Field'
import { NO_DEPARTMENT_LABEL } from '../utils/replacedParts'

/**
 * Department names for the pick-list: the ones people are saved under (`known`) plus the ones already used on
 * recovered-parts receipts. Typing a new name still works – this is only a convenience, so a failed load is ignored.
 */
export function useDepartmentNames(known = [], enabled = true) {
  const [fromRegister, setFromRegister] = useState([])
  useEffect(() => {
    if (!enabled) return undefined
    let cancelled = false
    api
      .getReplacedPartsDepartments()
      .then((r) => { if (!cancelled) setFromRegister((r.departments || []).filter((n) => n !== NO_DEPARTMENT_LABEL)) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [enabled])
  return useMemo(() => {
    const seen = new Map()
    for (const d of [...known, ...fromRegister]) {
      const t = String(d || '').trim()
      if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t)
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b))
  }, [known, fromRegister])
}

/**
 * The details that come with parts handed back by a department after a repair:
 * which department, what the part came off, the work-order reference and who handed it in.
 * Only the department is required; the rest make the register easier to follow up later.
 *
 *   value     { department, equipment, reference, handedBy }
 *   onChange  (patch) => void
 *   errors    { department? }
 */
export default function DepartmentReceiptFields({ value, onChange, errors = {}, departments = [], note }) {
  const listId = useId()
  return (
    <div className="space-y-4 rounded-lg border border-sky-100 bg-sky-50/40 p-4">
      <p className="flex items-start gap-2 text-xs text-sky-900">
        <Recycle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          Parts a department returned that were not issued from the store (e.g. taken off equipment during a repair), booked in for record. They wait in the store until management
          assesses them for reuse, repair, exchange or disposal – see <strong>Stock → Recovered Parts</strong>.
        </span>
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Department" required error={errors.department} hint="The department that did the repair">
          <input
            className="input"
            value={value.department}
            maxLength={120}
            list={listId}
            onChange={(e) => onChange({ department: e.target.value })}
            placeholder="e.g. Generator"
          />
        </Field>
        <datalist id={listId}>
          {departments.map((d) => <option key={d} value={d} />)}
        </datalist>
        <Field label="Equipment" optional hint="What the part came off">
          <input
            className="input"
            value={value.equipment}
            maxLength={160}
            onChange={(e) => onChange({ equipment: e.target.value })}
            placeholder="e.g. Generator 3"
          />
        </Field>
        <Field label="Work order / reference" optional>
          <input
            className="input"
            value={value.reference}
            maxLength={120}
            onChange={(e) => onChange({ reference: e.target.value })}
            placeholder="e.g. WO-1042"
          />
        </Field>
        <Field label="Handed in by" optional>
          <input
            className="input"
            value={value.handedBy}
            maxLength={200}
            onChange={(e) => onChange({ handedBy: e.target.value })}
            placeholder="Name of the technician"
          />
        </Field>
      </div>
      {note && <p className="text-xs text-amber-700">{note}</p>}
    </div>
  )
}

export const EMPTY_PARTS = { department: '', equipment: '', reference: '', handedBy: '' }
