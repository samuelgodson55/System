import { AlertTriangle, ClipboardList, OctagonAlert } from 'lucide-react'
import { useInventory } from '../../context/InventoryContext'
import { useEventRequests } from '../../hooks/useEventRequests'
import { batchTotals, inRequestUnit, projectIssue, statusMeta } from '../../utils/stockRequests'

const URGENT = ['over', 'full', 'close', 'unknown']

/**
 * Shown while issuing to an event that has a request list. ADVICE ONLY: it has no inputs, disables nothing and is never
 * consulted by the save, so issuing works exactly as before whether it loads, fails or warns.
 *   lines  [{ itemId, base }]  what is about to be issued (base units / whole sets; base 0 = nothing typed yet)
 */
export default function IssueRequestAdvisory({ eventId, lines }) {
  const { items, units } = useInventory()
  const { data, error } = useEventRequests(eventId)

  if (error) {
    return <p className="text-xs text-slate-500">Couldn’t check this event’s request list just now. You can still issue.</p>
  }
  if (!data?.rows?.length) return null // no list for this event: nothing to compare with

  const rows = new Map(data.rows.map((r) => [r.itemId, r]))
  const notes = []
  for (const [itemId, add] of batchTotals(lines)) {
    const item = items.find((i) => i.id === itemId)
    if (!item) continue
    const row = rows.get(itemId)
    if (!row) {
      notes.push({ itemId, status: 'close', title: `${item.name} is not on this event’s request list` })
      continue
    }
    const { status, after, over } = projectIssue(row, add, data.warnAt)
    if (status === 'unknown') {
      notes.push({ itemId, status, title: `${item.name}: the requested unit can’t be converted. Check the request list.` })
      continue
    }
    const say = (v) => inRequestUnit(v, row, item, units)
    const left = row.requested - after
    notes.push({
      itemId,
      status,
      title:
        status === 'over'
          ? `${item.name}: ${add > 0 ? 'this would be' : 'already'} ${say(over)} OVER the request`
          : status === 'full'
            ? `${item.name}: ${add > 0 ? 'this completes' : 'you have issued'} the whole request`
            : status === 'close'
              ? `${item.name}: close to the request, ${say(left)} left${add > 0 ? ' after this' : ''}`
              : `${item.name}: ${say(left)} of the request left${add > 0 ? ' after this' : ''}`,
      detail:
        `Requested ${say(row.requested)} · already issued ${say(row.net)}` +
        (add > 0 ? ` · after this ${say(after)}` : '') +
        (row.loosePieces > 0 ? ` · plus ${row.loosePieces} loose pieces (not counted)` : ''),
    })
  }
  if (!notes.length) return null
  notes.sort((a, b) => statusMeta(a.status).rank - statusMeta(b.status).rank)

  return (
    <div className="space-y-2" aria-live="polite">
      {notes.map((n) => {
        const Icon = n.status === 'over' ? OctagonAlert : URGENT.includes(n.status) ? AlertTriangle : ClipboardList
        return (
          <div key={n.itemId} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${statusMeta(n.status).box}`}>
            <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium">{n.title}</p>
              {n.detail && <p className="text-xs opacity-80">{n.detail}</p>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
