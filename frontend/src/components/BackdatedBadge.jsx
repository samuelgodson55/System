import { Clock } from 'lucide-react'
import { formatDateTime } from '../utils/format'
import { isBackdated } from '../utils/occurredAt'

/** Small marker shown beside the time of a line an administrator recorded as of an earlier moment (nothing otherwise). */
export default function BackdatedBadge({ txn, className = '' }) {
  if (!isBackdated(txn)) return null
  const text = `Entered later, on ${formatDateTime(txn.recordedAt)}`
  return (
    <span
      title={text}
      aria-label={text}
      className={`ml-1.5 inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 align-middle text-[10px] font-medium text-amber-800 ${className}`}
    >
      <Clock className="h-3 w-3" aria-hidden="true" />
      Back-dated
    </span>
  )
}
