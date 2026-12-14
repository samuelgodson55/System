import { Clock, X } from 'lucide-react'
import DateInput from './DateInput'
import Field from './Field'
import { usePermissions } from '../hooks/usePermissions'
import {
  MAX_BACKDATE_DAYS, addDaysStr, describeMoment, localDateStr, momentError, suggestedMoment,
} from '../utils/occurredAt'

/**
 * Administrators only: record a stock movement as of an earlier date & time (e.g. stock handed out last night, entered this
 * morning). Staff and managers never see it, and the server refuses the field from anyone but an administrator.
 *
 *   const [when, setWhen] = useState(null)               // null = record it now (the normal case)
 *   <BackdateField value={when} onChange={setWhen} />
 *   body = { ...payload, ...occurredFields(when) }         // from utils/occurredAt
 *
 * The box stays as it is after a save, so a run of late entries from the same night can be entered one after another; a
 * clear amber panel shows while it is on, and "Use the current time" switches it off.
 */
export default function BackdateField({ value, onChange, className = '' }) {
  const { isAdmin } = usePermissions()
  if (!isAdmin) return null

  if (!value) {
    return (
      <div className={className}>
        <button
          type="button"
          onClick={() => onChange(suggestedMoment())}
          className="inline-flex items-center gap-1.5 rounded text-sm font-medium text-primary-700 hover:text-primary-800 hover:underline"
        >
          <Clock className="h-4 w-4" aria-hidden="true" />
          Entering this late? Set the date &amp; time it happened
        </button>
      </div>
    )
  }

  const error = momentError(value)
  const today = localDateStr()
  const when = !error ? describeMoment(value) : ''
  const set = (patch) => onChange({ ...value, ...patch })

  return (
    <div className={`rounded-lg border border-amber-300 bg-amber-50 p-3 ${className}`} role="group" aria-label="Record as of an earlier date and time">
      <div className="mb-2 flex items-start justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-900">
          <Clock className="h-4 w-4" aria-hidden="true" />
          Record as of an earlier date &amp; time
        </p>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="inline-flex items-center gap-1 rounded text-xs font-medium text-amber-900 underline hover:no-underline"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          Use the current time
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Date" error={error && !value.date ? error : ''}>
          {({ id }) => (
            <DateInput id={id} value={value.date} onChange={(e) => set({ date: e.target.value })} min={addDaysStr(-MAX_BACKDATE_DAYS)} max={today} />
          )}
        </Field>
        <Field label="Time" error={error && value.date ? error : ''}>
          {({ id }) => (
            <input
              id={id}
              type="time"
              className="input"
              value={value.time}
              onChange={(e) => set({ time: e.target.value })}
              required
            />
          )}
        </Field>
      </div>

      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn-secondary btn-sm" onClick={() => set({ date: today })}>Today</button>
        <button type="button" className="btn-secondary btn-sm" onClick={() => set({ date: addDaysStr(-1) })}>Yesterday</button>
      </div>

      <p className="mt-2 text-xs text-amber-900">
        {when ? (
          <>
            Reports, history and exports will show this as <strong>{when}</strong>. Stock changes now. The time it was really entered is kept in the audit log.
          </>
        ) : (
          'Choose when it really happened.'
        )}
      </p>
    </div>
  )
}

/** For forms: true while a chosen moment is incomplete / not allowed (block the save and show the message). */
export const backdateBlocked = (value) => !!value && !!momentError(value)
