import { useEffect, useMemo, useState } from 'react'
import { Store, CalendarDays } from 'lucide-react'
import { api } from '../utils/api'
import Modal from './Modal'
import Field from './Field'
import Select from './Select'
import EventPeriodField from './EventPeriodField'
import { toast } from '../utils/toast'
import { undoChanges, placeOf } from '../utils/ledgerPlace'

/**
 * Admin: say where issued stock REALLY went – the site or an event (and its period) – for one or many history lines.
 * Nothing is deleted and stock does not change; only the "issued for" of the lines does. When the line was saved together
 * with others (a bulk issue), the other lines are offered underneath so the whole save can be fixed in one go.
 * After saving, the notice has an Undo that puts every line back exactly as it was.
 *
 *   lines     the selected ledger lines (from the item's history)
 *   events    the site's events
 *   onClose / onMoved()
 */
export default function MoveToPlaceModal({ lines, events = [], onClose, onMoved }) {
  const first = lines?.[0]
  const allSite = !!lines?.length && lines.every((t) => !t.eventId)
  const [place, setPlace] = useState(allSite ? 'event' : 'site')
  const [eventId, setEventId] = useState('')
  const [phase, setPhase] = useState('')
  const [siblings, setSiblings] = useState([]) // other lines saved together with the first one
  const [ticked, setTicked] = useState(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const selectedIds = useMemo(() => new Set((lines || []).map((t) => t.id)), [lines])

  // a bulk issue saves all its lines at the same moment: look for the others (only when one line was picked)
  useEffect(() => {
    if (!first || lines.length !== 1) return undefined
    let live = true
    api
      .getTransactionBatch(first.id)
      .then((res) => {
        if (!live) return
        const others = (res.lines || []).filter((l) => !l.isThis && !selectedIds.has(l.id))
        setSiblings(others)
        setTicked(new Set(others.map((l) => l.id))) // fixing the whole save is the usual wish
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [first?.id, lines?.length]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!first) return null
  const eventObj = events.find((e) => e.id === eventId)
  const current = placeOf(first, events)
  const total = lines.length + ticked.size
  const toggle = (id) =>
    setTicked((s) => {
      const n = new Set(s)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })

  const save = async (e) => {
    e.preventDefault()
    if (place === 'event' && !eventId) return setError('Select the event')
    setBusy(true)
    setError('')
    try {
      const to =
        place === 'event'
          ? { source: 'event', eventId, ...(phase ? { eventPhase: phase } : { eventPhase: null }) }
          : { source: 'site' }
      const res = await api.reassignTransactions({ ids: [...selectedIds, ...ticked], to })
      const where = place === 'event' ? eventObj?.name || 'the event' : 'the site'
      toast.success(`Moved ${res.count || total} ${total === 1 ? 'entry' : 'entries'} to ${where}. Stock is unchanged.`, {
        duration: 12000,
        action: {
          label: 'Undo',
          onClick: async () => {
            try {
              await api.reassignTransactions({ changes: undoChanges(res.lines) })
              toast.info('Put back exactly as it was.')
              onMoved?.()
            } catch (err) {
              toast.error(`Could not undo: ${err.message || 'the server refused it'}`)
              return err.status ? undefined : false // no answer: keep Undo for another try
            }
          },
        },
      })
      onMoved?.()
      onClose?.()
    } catch (err) {
      setError(err.message || 'Could not move the entries')
    } finally {
      setBusy(false)
    }
  }

  const choice = (value, Icon, title, sub) => (
    <button
      type="button"
      onClick={() => setPlace(value)}
      aria-pressed={place === value}
      className={`flex flex-1 items-start gap-3 rounded-lg border p-3 text-left transition ${
        place === value ? 'border-primary-500 bg-primary-50 ring-1 ring-primary-500' : 'border-slate-200 hover:bg-slate-50'
      }`}
    >
      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary-600" />
      <span>
        <span className="block text-sm font-semibold">{title}</span>
        <span className="block text-xs text-slate-500">{sub}</span>
      </span>
    </button>
  )

  return (
    <Modal open onClose={onClose} title="Where did this stock go?" busy={busy} size="md">
      <form onSubmit={save} className="space-y-4" noValidate>
        <p className="text-sm text-slate-500">
          Currently: <strong className="text-slate-700">{current.kind === 'event' ? `Event – ${current.label}` : 'Site'}</strong>
          {current.period && ` (${current.period})`}
          {lines.length > 1 && ` · ${lines.length} entries selected`}. Only this changes – nothing is deleted and stock stays exactly as it is.
        </p>
        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          {choice('event', CalendarDays, 'For an event', 'It shows in that event’s stock used')}
          {choice('site', Store, 'For the site', 'General use, not tied to an event')}
        </div>

        {place === 'event' && (
          <>
            <Field label="Event" required>
              <Select className="input" value={eventId} onChange={(e) => setEventId(e.target.value)}>
                <option value="">Select the event…</option>
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                  </option>
                ))}
              </Select>
            </Field>
            <EventPeriodField value={phase} onChange={setPhase} event={eventObj} />
          </>
        )}

        {siblings.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-900">
              {siblings.length} other {siblings.length === 1 ? 'item was' : 'items were'} saved together with this one
            </p>
            <p className="mb-2 text-xs text-amber-800">Ticked items are moved too. Untick any that were meant to stay.</p>
            <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">
              {siblings.map((l) => (
                <li key={l.id}>
                  <label className="flex cursor-pointer items-center gap-2">
                    <input type="checkbox" checked={ticked.has(l.id)} onChange={() => toggle(l.id)} />
                    <span className="min-w-0 flex-1 truncate">{l.itemName}</span>
                    <span className="tabular-nums text-slate-600">
                      {l.unitQuantity} {l.unit}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex justify-end gap-3 pt-1">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Moving…' : `Move ${total} ${total === 1 ? 'entry' : 'entries'}`}
          </button>
        </div>
      </form>
    </Modal>
  )
}
