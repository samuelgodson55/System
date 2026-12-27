import { useState } from 'react'
import DateInput from '../DateInput'
import { api } from '../../utils/api'
import { toast } from '../../utils/toast'
import { useSite } from '../../context/SiteContext'
import { useInventory } from '../../context/InventoryContext'
import { useDueReminders } from '../../hooks/useDueReminders'
import { DUE_CHANGED, dueText } from '../../utils/due'
import { addDaysStr } from '../../utils/occurredAt'

/** Everything still out that has a return date: overdue first, then due soon, then later. */
export default function DueList({ onReturn, refreshKey }) {
  const { siteKey } = useSite()
  const { items } = useInventory()
  const data = useDueReminders(true, siteKey, `${refreshKey}:${items.length}`)
  const [editing, setEditing] = useState(null) // { key, date }
  const [busy, setBusy] = useState(false)

  const save = async (line, dueDate) => {
    setBusy(true)
    try {
      await api.setDueDate(line.ids, dueDate)
      setEditing(null)
      window.dispatchEvent(new Event(DUE_CHANGED))
      toast.success(dueDate ? 'Return date changed.' : 'Return date removed.')
    } catch (e) {
      toast.error(e.message || 'Could not change the date')
    } finally {
      setBusy(false)
    }
  }

  // open the same "Confirm return" dialog the other tabs use
  const startReturn = async (line) => {
    try {
      // narrowed to this person and item, and read page by page so a common name can't push it out of reach
      const search = `${line.recipient} ${line.itemName}`
      let found
      for (let page = 1, more = true; more && !found; page++) {
        const res = await api.getOutstandingOverview({ search, type: 'expected', page, limit: 50 })
        found = res.groups.flatMap((g) => g.lines).find(
          (l) => l.itemId === line.itemId && l.recipient === line.recipient && l.department === line.department
        )
        more = page * res.limit < res.total
      }
      if (found) onReturn(found)
      else toast.error('Use the “Everything out” tab to return this one.')
    } catch (e) {
      toast.error(e.message || 'Could not open the return')
    }
  }

  if (!data.loaded) return <p className="text-sm text-slate-500">{data.error ? 'Could not load the return dates. Check your connection.' : 'Loading…'}</p>
  if (!data.lines.length) {
    return <div className="card p-5 text-sm text-slate-500">Nothing with a return date is out. Add one under “Return by” when you issue stock.</div>
  }

  const groups = [
    ['Overdue', 'text-red-700', data.lines.filter((l) => l.days < 0)],
    ['Due soon', 'text-amber-700', data.lines.filter((l) => l.days >= 0 && l.days <= data.soonDays)],
    ['Later', 'text-slate-700', data.lines.filter((l) => l.days > data.soonDays)],
  ]
  return (
    <div className="space-y-5">
      {groups.filter(([, , lines]) => lines.length).map(([title, tone, lines]) => (
        <section key={title}>
          <h2 className={`mb-2 text-sm font-semibold ${tone}`}>{title} ({lines.length})</h2>
          <ul className="card divide-y divide-slate-100">
            {lines.map((l) => (
              <li key={l.key} className="space-y-2 px-4 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 text-sm">
                    <p className="font-medium">
                      {l.itemName}: {[l.quantity > 0 && `${l.quantity} ${l.unit}`, ...l.pieces.map((p) => `${p.quantity} × ${p.name}`)].filter(Boolean).join(', ')}
                    </p>
                    <p className="text-slate-500">{l.recipient}{l.department && `, ${l.department}`}</p>
                    <p className={`font-medium ${tone}`}>{dueText(l)}</p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className="btn-secondary btn-sm" onClick={() => setEditing({ key: l.key, date: l.days < 0 ? '' : l.dueDate })}>Change date</button>
                    <button type="button" className="btn-secondary btn-sm" onClick={() => startReturn(l)}>Return</button>
                  </div>
                </div>
                {editing?.key === l.key && (
                  <div className="flex flex-wrap items-center gap-2">
                    <DateInput aria-label="New return date" value={editing.date} min={addDaysStr(0)} onChange={(e) => setEditing({ key: l.key, date: e.target.value })} />
                    <button type="button" className="btn-secondary btn-sm" disabled={busy || !editing.date} onClick={() => save(l, editing.date)}>Save</button>
                    <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => save(l, null)}>Remove date</button>
                    <button type="button" className="btn-secondary btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
