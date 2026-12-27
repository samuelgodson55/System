import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { api } from '../../utils/api'
import { useInventory } from '../../context/InventoryContext'
import { inRequestUnit, sortByUrgency } from '../../utils/stockRequests'
import RequestStatusBadge from './RequestStatusBadge'

const SHOWN = 4 // lines per event; the rest are one tap away on the event page

/** Dashboard warning: open events with lines near, at or over what was requested. Hidden when there is nothing to say. */
export default function RequestAlerts({ stamp }) {
  const { items, units, pendingWrites } = useInventory()
  const idle = pendingWrites === 0
  const [alerts, setAlerts] = useState([])
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!idle) return undefined // an issue is still saving: check again when it has landed
    let live = true
    api
      .getRequestAlerts()
      .then((res) => {
        if (!live) return
        setAlerts(Array.isArray(res) ? res : [])
        setFailed(false)
      })
      .catch((err) => {
        console.error(err)
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [stamp, idle])

  // silence would read as "all within request", so say when it could not be checked
  if (failed) return <p className="text-sm text-slate-500">Couldn’t check event requests just now.</p>
  if (!alerts.length) return null
  const over = alerts.some((e) => e.rows.some((r) => r.status === 'over'))

  return (
    <section aria-labelledby="request-alerts" className={`card ${over ? 'border-red-300' : 'border-amber-300'}`}>
      <div className="card-header">
        <h2 id="request-alerts" className="card-title flex items-center gap-2">
          <AlertTriangle className={`h-4 w-4 ${over ? 'text-red-600' : 'text-amber-600'}`} aria-hidden="true" />
          Event request warnings
        </h2>
      </div>
      <ul className="divide-y divide-slate-100">
        {alerts.map((e) => {
          const rows = sortByUrgency(e.rows)
          return (
            <li key={e.eventId} className="px-5 py-3">
              <Link to={`/events/${e.eventId}#requests`} className="card-link">
                {e.eventName}
              </Link>
              <ul className="mt-1.5 space-y-1.5">
                {rows.slice(0, SHOWN).map((r) => {
                  const item = items.find((i) => i.id === r.itemId)
                  const say = (v) => inRequestUnit(v, r, item, units)
                  return (
                    <li key={r.itemId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
                      <span className="min-w-0">
                        {r.name}
                        {r.requested !== null && (
                          <span className="ml-2 text-xs tabular-nums text-slate-500">
                            {say(r.net)} of {say(r.requested)}
                          </span>
                        )}
                      </span>
                      <RequestStatusBadge status={r.status} />
                    </li>
                  )
                })}
              </ul>
              <p className="mt-1 text-xs text-slate-500">
                {[
                  rows.length > SHOWN ? `${rows.length - SHOWN} more line${rows.length - SHOWN === 1 ? '' : 's'}` : '',
                  e.extras.length ? `${e.extras.length} item${e.extras.length === 1 ? '' : 's'} issued without being requested` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
