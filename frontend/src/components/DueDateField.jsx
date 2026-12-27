import { useId } from 'react'
import DateInput from './DateInput'
import { addDaysStr } from '../utils/occurredAt'

const QUICK = [['Tomorrow', 1], ['In 3 days', 3], ['In 1 week', 7]]

/** Optional "return by" date for an issue. `from` = the day the stock goes out (earlier when back-dated). */
// `scope` tells the forms apart: the single and bulk issue forms are on the page at the same time.
export default function DueDateField({ value, onChange, from, scope, className = '' }) {
  const id = useId()
  const start = from || addDaysStr(0)
  return (
    <div className={className}>
      <label className="mb-1 block text-sm font-medium" htmlFor={id}>
        Return by <span className="font-normal text-slate-400">(optional)</span>
      </label>
      <DateInput id={id} data-due-date={scope} value={value} min={start} onChange={(e) => onChange(e.target.value)} />
      <div className="mt-1.5 flex flex-wrap gap-2">
        {QUICK.map(([label, n]) => (
          <button key={n} type="button" className="btn-secondary btn-sm" onClick={() => onChange(addDaysStr(n))}>{label}</button>
        ))}
        {value && <button type="button" className="btn-secondary btn-sm" onClick={() => onChange('')}>No date</button>}
      </div>
    </div>
  )
}
