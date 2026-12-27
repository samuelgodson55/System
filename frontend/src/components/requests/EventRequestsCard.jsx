import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ClipboardList, Pencil } from 'lucide-react'
import { useInventory } from '../../context/InventoryContext'
import { usePermissions } from '../../hooks/usePermissions'
import { useSite } from '../../context/SiteContext'
import { exportRowsToXLSX, exportToPDF, tableWriters } from '../../utils/export'
import { inRequestUnit, sortByUrgency, statusMeta, REQUEST_STATUS } from '../../utils/stockRequests'
import { baseAbbr, fmtQty } from '../../utils/units'
import { toast } from '../../utils/toast'
import { makeMatcher } from '../../utils/search'
import SearchBar from '../SearchBar'
import Modal from '../Modal'
import ExportButton from '../ExportButton'
import { RowsSkeleton } from '../Skeleton'
import RequestStatusBadge from './RequestStatusBadge'
import RequestListEditor from './RequestListEditor'

/** "Requested vs Issued" on the event page. */
export default function EventRequestsCard({ event, requests }) {
  const { items, units } = useInventory()
  const { canOperateStock } = usePermissions()
  const { activeSite } = useSite()
  const { data, error, loading, reload, setData } = requests
  const [editing, setEditing] = useState(false)
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState('') // '' = everything, a request status, or 'unrequested'
  const canEdit = canOperateStock && activeSite?.isActive !== false
  const itemsById = new Map(items.map((i) => [i.id, i]))
  const rows = sortByUrgency(data?.rows || [])

  const words = (row) => {
    const item = itemsById.get(row.itemId)
    if (row.requested === null) {
      const unit = units.find((u) => u.id === row.unitId)
      return { requested: `${fmtQty(row.unitQuantity)} ${unit?.abbreviation || ''}`.trim(), issued: '–', returned: '–', left: '–' }
    }
    const say = (v) => inRequestUnit(v, row, item, units)
    const left = row.requested - row.net
    return {
      requested: say(row.requested),
      issued: say(row.net),
      returned: row.returned > 0 ? say(row.returned) : '',
      left: left >= -1e-6 ? `${say(Math.max(0, left))} left` : `${say(-left)} over`,
    }
  }
  const extraQty = (x) => {
    const item = itemsById.get(x.itemId)
    const parts = []
    if (x.net > 0) parts.push(`${fmtQty(x.net)} ${item?.itemType === 'kit' ? 'sets' : item ? baseAbbr(item, units) : ''}`.trim())
    if (x.loosePieces > 0) parts.push(`${x.loosePieces} loose pieces`)
    return parts.join(' + ')
  }

  const exportList = (fmt) => {
    const headers = ['Item', 'SKU', 'Requested', 'Issued (net)', 'Returned', 'Balance', 'Used %', 'Status', 'Note']
    const out = [
      ...rows.map((r) => {
        const w = words(r)
        return [r.name, r.sku, w.requested, w.issued, w.returned, w.left, r.percent ?? '', statusMeta(r.status).label, r.note]
      }),
      ...data.extras.map((x) => [x.name, x.sku, '', extraQty(x), '', '', '', 'Not requested', '']),
    ]
    const file = `event_requests_${event.name.replace(/\s+/g, '_')}`
    const options = { title: `Requested vs Issued - ${event.name}`, filters: [`Event: ${event.name}`, `Warning level: ${data.warnAt}%`] }
    if (fmt === 'csv') {
      return tableWriters.csv(out.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i]]))), file, { ...options, prefiltered: true })
    }
    const write = fmt === 'xlsx' ? exportRowsToXLSX : exportToPDF
    return write(`Requested vs Issued — ${event.name}`, headers, out, file, { filters: options.filters })
  }

  const counts = data?.summary
  const chips = counts
    ? [
        ...Object.keys(REQUEST_STATUS).map((k) => ({ key: k, count: counts[k], label: REQUEST_STATUS[k].label.toLowerCase(), badge: REQUEST_STATUS[k].badge })),
        { key: 'unrequested', count: counts.unrequested, label: 'not requested', badge: 'bg-amber-100 text-amber-800' },
      ].filter((c) => c.count > 0)
    : []
  // a filter whose last line has gone (after an issue or an edit) falls back to everything
  const filter = chips.some((c) => c.key === picked) ? picked : ''
  const match = makeMatcher(search.trim())
  const found = (r) => !match || match([r.name, r.sku])
  const shownRows = rows.filter((r) => (!filter || r.status === filter) && found(r))
  const shownExtras = !filter || filter === 'unrequested' ? (data?.extras || []).filter(found) : []
  return (
    <div className="card scroll-mt-4" id="requests">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <h2 className="font-semibold">Requested vs Issued</h2>
        <div className="flex flex-wrap items-center gap-2">
          {rows.length > 0 && <ExportButton small title="Export requested vs issued" onExport={exportList} />}
          {canEdit && data && (
            <button type="button" className="btn-secondary btn-sm" onClick={() => setEditing(true)}>
              <Pencil className="h-4 w-4" /> {rows.length ? 'Edit request list' : 'Add request list'}
            </button>
          )}
        </div>
      </div>

      {error ? (
        <div role="alert" className="px-5 py-8 text-center text-sm text-red-500">
          {error}{' '}
          <button type="button" className="text-primary-600 underline" onClick={reload}>
            Try again
          </button>
        </div>
      ) : loading ? (
        <RowsSkeleton rows={3} label="Loading request list" />
      ) : !rows.length ? (
        <div className="flex flex-col items-center gap-2 px-5 py-8 text-center text-sm text-slate-400">
          <ClipboardList className="h-6 w-6" aria-hidden="true" />
          <p>No request list yet. Add what was asked for to be warned as you approach it.</p>
        </div>
      ) : (
        <>
          <div className="space-y-3 border-b border-slate-100 px-5 py-3">
            <SearchBar value={search} onChange={setSearch} placeholder="Search by item name or SKU…" />
            <div className="flex flex-wrap gap-2 text-xs" role="group" aria-label="Show only">
              {chips.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  aria-pressed={filter === c.key}
                  onClick={() => setPicked(filter === c.key ? '' : c.key)}
                  className={`rounded-full px-3 py-1.5 font-medium ring-current hover:ring-1 focus-visible:ring-2 ${c.badge} ${filter === c.key ? 'ring-2' : ''}`}
                >
                  {c.count} {c.label}
                </button>
              ))}
              {(filter || match) && (
                <button
                  type="button"
                  className="px-2 py-1.5 font-medium text-primary-600 hover:underline"
                  onClick={() => {
                    setPicked('')
                    setSearch('')
                  }}
                >
                  Show all
                </button>
              )}
            </div>
          </div>
          {!shownRows.length && !shownExtras.length && <p className="px-5 py-8 text-center text-sm text-slate-400">No items match</p>}
          <ul className="divide-y divide-slate-100">
            {shownRows.map((r) => {
              const w = words(r)
              return (
                <li key={r.itemId} className="space-y-1.5 px-5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {itemsById.has(r.itemId) ? (
                      <Link to={`/inventory/${r.itemId}`} className="text-sm font-medium text-primary-600 hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      <span className="text-sm font-medium">{r.name}</span>
                    )}
                    <RequestStatusBadge status={r.status} />
                  </div>
                  {r.percent !== null && (
                    <div
                      className="h-2 overflow-hidden rounded-full bg-slate-100"
                      role="progressbar"
                      aria-label={`${r.name}: share of the request issued`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.min(100, r.percent)}
                      aria-valuetext={`${r.percent}%`}
                    >
                      <div className={`h-full ${statusMeta(r.status).bar}`} style={{ width: `${Math.min(100, r.percent)}%` }} />
                    </div>
                  )}
                  <p className="text-xs tabular-nums text-slate-500">
                    {r.status === 'unknown' ? (
                      `Requested ${w.requested}. ${r.problem === 'item' ? 'This item no longer exists.' : 'This unit is no longer set up for the item.'} Edit the list to fix it.`
                    ) : (
                      <>
                        <span className="font-semibold text-slate-700">{w.issued}</span> issued of {w.requested} ({r.percent}%) · {w.left}
                        {w.returned && ` · ${w.returned} returned`}
                        {r.loosePieces > 0 && ` · plus ${r.loosePieces} loose pieces, not counted`}
                      </>
                    )}
                    {r.note && ` · ${r.note}`}
                  </p>
                </li>
              )
            })}
          </ul>
          {shownExtras.length > 0 && (
            <div className="border-t border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-900">
              <p className="font-medium">Issued to this event but not requested</p>
              <ul className="mt-1 space-y-0.5 text-xs">
                {shownExtras.map((x) => (
                  <li key={x.itemId} className="flex justify-between gap-3">
                    <span>{x.name}</span>
                    <span className="shrink-0 tabular-nums">{extraQty(x)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.updatedBy && (
            <p className="border-t border-slate-100 px-5 py-2 text-xs text-slate-400">
              Request list last changed by {data.updatedBy} on {new Date(data.updatedAt).toLocaleString()}
            </p>
          )}
        </>
      )}

      <Modal open={editing} onClose={() => setEditing(false)} title={`Request list: ${event.name}`} size="lg">
        <RequestListEditor
          eventId={event.id}
          data={data}
          onCancel={() => setEditing(false)}
          onSaved={(saved) => {
            setData(saved)
            setEditing(false)
            toast.success('Request list saved')
          }}
        />
      </Modal>
    </div>
  )
}
