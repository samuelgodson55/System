import { Lock } from 'lucide-react'

/**
 * "On hold" marker for stock that must not be issued (e.g. recovered parts waiting for a disposal request).
 * Shows nothing for an item that can be issued. The tooltip carries the reason and who set it.
 */
export default function IssueHoldBadge({ item, className = '' }) {
  if (!item?.issueHeld) return null
  const h = item.issueHold || {}
  const why = h.reason ? ` – ${h.reason}` : ''
  const src = h.source === 'category' ? 'Category on hold' : 'On hold'
  return (
    <span
      className={`badge bg-amber-100 text-amber-800 ${className}`}
      title={`${src}${why}. Issuing is blocked until an administrator releases it.`}
    >
      <Lock className="mr-1 h-3 w-3" aria-hidden="true" /> On hold
    </span>
  )
}

