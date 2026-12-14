import { Link } from 'react-router-dom'
import { AlertTriangle, HelpCircle, PackageX } from 'lucide-react'
import { useFaultSummary } from '../utils/faults'

/**
 * Small pills for an item's open records; nothing when it has none.
 * Faults: amber = usable, red = something is out of service. Missing: rose. Unaccounted: violet.
 */
export default function FaultBadge({ itemId, link = true }) {
  const { byItem } = useFaultSummary()
  const s = byItem[itemId]
  if (!s || !s.open) return null
  const faults = s.faults ?? s.open // an older server only knows faults
  const bad = s.unusable > 0
  const pill = (cls, Icon, text, title) => (
    <span key={text} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${cls}`} title={title}>
      <Icon className="h-3 w-3" /> {text}
    </span>
  )
  const pills = []
  if (faults > 0) {
    pills.push(pill(bad ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800', AlertTriangle,
      `${faults} ${faults === 1 ? 'fault' : 'faults'}`,
      bad ? `${s.unusable} out of service, ${s.usable} usable with fault` : `${s.usable} usable with fault`))
  }
  if (s.missing > 0) pills.push(pill('bg-rose-100 text-rose-700', PackageX, `${s.missing} missing`, 'Recorded as missing and not yet returned'))
  if (s.unaccounted > 0) pills.push(pill('bg-violet-100 text-violet-700', HelpCircle, `${s.unaccounted} unaccounted`, 'Unaccounted for and not yet resolved'))
  const content = <span className="inline-flex flex-wrap items-center gap-1">{pills}</span>
  return link ? <Link to={`/inventory/${itemId}#faults`}>{content}</Link> : content
}
