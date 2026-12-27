import { statusMeta } from '../../utils/stockRequests'

export default function RequestStatusBadge({ status }) {
  const meta = statusMeta(status)
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${meta.badge}`}>{meta.label}</span>
}
