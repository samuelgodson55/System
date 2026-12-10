import { useMemo } from 'react'
import Field from './Field'
import Select from './Select'
import { EVENT_PERIODS, periodLabel, suggestPeriod } from '../utils/eventPeriod'

/**
 * Optional "Period" picker shown under the Event picker on the issue forms.
 * Leaving it as "Not specified" is always fine: the Event Planner then works the period out from the issue time.
 * A suggestion from the event's dates is shown as a hint with a one-tap "Use" (it is never applied silently).
 *   value / onChange(value)   '' | 'setup' | 'event' | 'teardown'
 *   event                     the selected event object (for the suggestion), or undefined
 */
export default function EventPeriodField({ value, onChange, event }) {
  // recomputed only when the event changes: a pure string comparison, no request, no timer
  const suggested = useMemo(() => suggestPeriod(event), [event])
  const showSuggestion = suggested && suggested !== value
  return (
    <Field
      label="Period"
      optional
      hint={
        showSuggestion ? (
          <>
            Looks like <strong>{periodLabel(suggested)}</strong> right now, from the event&apos;s dates and times.{' '}
            <button type="button" onClick={() => onChange(suggested)} className="font-semibold text-primary-700 underline hover:no-underline">
              Use {periodLabel(suggested)}
            </button>
          </>
        ) : (
          'Helps the Event Planner learn what each stage of an event uses. Safe to leave blank.'
        )
      }
    >
      <Select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Not specified</option>
        {EVENT_PERIODS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </Select>
    </Field>
  )
}
