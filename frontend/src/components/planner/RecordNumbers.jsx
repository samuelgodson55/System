import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react'
import { useInventory } from '../../context/InventoryContext'
import { useConfirm } from '../ConfirmProvider'
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { enterFlow } from '../../hooks/useEnterFlow'
import DateInput from '../DateInput'
import { formatDateText } from '../../utils/dateInput'
import SearchBar from '../SearchBar'
import Pagination from '../Pagination'
import { api } from '../../utils/api'
import { toast } from '../../utils/toast'
import { formatDate } from '../../utils/format'
import { CREW_FIELDS, PHASES, clockHours, hoursLabel, phaseHours, phaseProblem, suggestPhase, technicalTotal } from '../../utils/eventPlanner'
import {
  EMPTY_PAYLOAD,
  changesBetween,
  draftFromRecord,
  draftProblem,
  hasStoredValues,
  payloadFromDraft,
  rebaseDraft,
  sameRecord,
  storedCount,
  wholeNumber,
} from '../../utils/recordNumbers'

/**
 * Event Planner > Record event numbers. A searchable list of events, and one editor at a time.
 *
 * Guards against losing a record: nothing is editable until the saved records have loaded; leaving with unsaved
 * changes asks first; a save that would remove values lists them and asks; "Delete record" is separate and asks;
 * the last save or delete can be undone; and a record someone else changed meanwhile is never silently overwritten.
 */

const PAGE_SIZE = 10
const CREW_GROUPS = [
  { title: 'Security, FM and HSE', keys: ['security', 'fm', 'hse', 'firstaid'] },
  { title: 'Technical', keys: ['hvac', 'plumbing', 'electrical', 'generator'] },
  { title: 'Cleaning', keys: ['cleaners'] },
]
const crewLabel = Object.fromEntries(CREW_FIELDS.map((f) => [f.key, f.label.replace(/^Technical: /, '')]))
const dayOf = (e) => (e?.startDate ? String(e.startDate).slice(0, 10) : '')

export default function RecordNumbers({ events, actuals, loaded, loadError, onReload, onDirtyChange }) {
  const { refreshEvents } = useInventory()
  const [openId, setOpenId] = useState('')
  const [filter, setFilter] = useState('') // '' until chosen: see `active` below
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [last, setLast] = useState(null) // the last save / delete, so it can be undone: { event, before, after, deleted }
  const [undoing, setUndoing] = useState(false)

  const groups = useMemo(() => {
    const sorted = [...events].sort((a, b) => dayOf(b).localeCompare(dayOf(a)))
    return {
      todo: sorted.filter((e) => e.status !== 'upcoming' && !(Number(actuals[e.id]?.attendance) > 0)),
      recorded: sorted.filter((e) => actuals[e.id]),
      all: sorted,
    }
  }, [events, actuals])
  const active = filter || (groups.todo.length ? 'todo' : 'recorded')
  const q = search.trim().toLowerCase()
  const matches = groups[active].filter((e) => !q || `${e.name} ${e.location || ''} ${formatDate(e.startDate)}`.toLowerCase().includes(q))
  const totalPages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE))
  const shownPage = Math.min(page, totalPages)

  if (!loaded) {
    return (
      <section className="card space-y-3 p-5">
        {loadError ? (
          <>
            <p className="text-sm text-slate-700">Editing is off until the saved numbers load, so nothing can be overwritten.</p>
            <button type="button" className="btn-secondary" onClick={onReload}><RotateCcw className="h-4 w-4" /> Try again</button>
          </>
        ) : (
          <p className="text-sm text-slate-500" role="status">Loading recorded numbers…</p>
        )}
      </section>
    )
  }

  const finished = async (result) => {
    setLast(result)
    setOpenId('')
    await onReload()
    refreshEvents() // not awaited: lets the issue forms pick up the recorded times
  }

  const undo = async () => {
    setUndoing(true)
    try {
      const rows = await api.getPlannerActuals()
      const current = rows.find((r) => r.eventId === last.event.id)
      if (!sameRecord(current, last.after)) {
        toast.error('This record has been changed since, so it was not undone. Open the event to check it.')
        setLast(null)
        await onReload()
        return
      }
      await api.savePlannerActuals(last.event.id, last.before ? payloadFromDraft(draftFromRecord(last.before)) : EMPTY_PAYLOAD)
      setLast(null)
      await onReload()
      refreshEvents()
      toast.success(`Restored the earlier numbers for ${last.event.name}`)
    } catch (e) {
      toast.error(`Could not undo: ${e?.message || 'the server refused it'}`)
    } finally {
      setUndoing(false)
    }
  }

  const open = events.find((e) => e.id === openId)
  if (open) {
    return <RecordEditor key={open.id} event={open} record={actuals[open.id]} onClose={() => setOpenId('')} onFinished={finished} onDirtyChange={onDirtyChange} />
  }

  const chips = [
    { id: 'todo', label: 'Needs numbers' },
    { id: 'recorded', label: 'Recorded' },
    { id: 'all', label: 'All events' },
  ]
  const emptyText = q
    ? 'No event matches that search.'
    : { todo: 'Every past event has a head-count recorded.', recorded: 'Nothing recorded yet.', all: 'There are no events yet.' }[active]

  return (
    <div className="space-y-4">
      {last && (
        <div className="notice-success flex-wrap items-center justify-between" role="status">
          <span>{last.deleted ? 'Deleted the record for' : 'Saved'} <strong>{last.event.name}</strong>.</span>
          <button type="button" className="btn-secondary btn-sm" disabled={undoing} onClick={undo}>
            <Undo2 className="h-4 w-4" /> {undoing ? 'Undoing…' : last.deleted ? 'Undo delete' : 'Undo save'}
          </button>
        </div>
      )}
      <section className="card">
        <div className="space-y-3 p-4 sm:p-5">
          <div>
            <h2 className="font-semibold text-slate-900">What did the event actually need?</h2>
            <p className="text-sm text-slate-500">
              Choose an event to add or change its numbers. Predictions use active or completed events that had stock issued to them.
            </p>
          </div>
          <SearchBar value={search} onChange={(v) => { setSearch(v); setPage(1) }} placeholder="Search by event, place or date" />
          <div className="flex flex-wrap gap-2" role="group" aria-label="Show events">
            {chips.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={active === c.id}
                onClick={() => { setFilter(c.id); setPage(1) }}
                className={`rounded-full px-3 py-1.5 text-sm ${active === c.id ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}
              >
                {c.label} ({groups[c.id].length})
              </button>
            ))}
          </div>
        </div>
        {matches.length === 0 ? (
          <p className="border-t border-slate-100 px-5 py-4 text-sm text-slate-500">{emptyText}</p>
        ) : (
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {matches.slice((shownPage - 1) * PAGE_SIZE, shownPage * PAGE_SIZE).map((e) => (
              <EventRow
                key={e.id}
                event={e}
                record={actuals[e.id]}
                onOpen={() => { setFilter(active); setLast(null); setOpenId(e.id) }}
              />
            ))}
          </ul>
        )}
        {totalPages > 1 && <div className="px-5 pb-4"><Pagination page={shownPage} totalPages={totalPages} onPageChange={setPage} /></div>}
      </section>
    </div>
  )
}

function EventRow({ event, record, onOpen }) {
  const people = Object.values(record?.crew || {}).reduce((s, v) => s + (Number(v) || 0), 0)
  const periods = PHASES.filter(({ key }) => record?.phases?.[key]).map((d) => d.short)
  const summary = record
    ? [
        record.attendance != null ? `${record.attendance.toLocaleString()} guests` : 'No head-count',
        people ? `${people.toLocaleString()} staff` : 'No crew',
        ...periods,
      ].join(', ')
    : 'Not recorded'
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-slate-50 sm:px-5">
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-slate-800">{event.name}</span>
          <span className="block text-xs text-slate-500">
            {formatDate(event.startDate)}{event.location ? `, ${event.location}` : ''} ({event.status})
          </span>
          <span className={`mt-0.5 block text-xs ${record ? 'text-emerald-700' : 'text-amber-700'}`}>{summary}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 font-medium text-primary-700">
          {record ? 'Edit' : 'Record'} <ChevronRight className="h-4 w-4" />
        </span>
      </button>
    </li>
  )
}

/** A whole-number box. A text input on purpose: a mouse wheel cannot silently change it. */
function Count({ label, value, onChange, hint, placeholder }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-slate-700">{label}</span>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className="input"
        placeholder={placeholder}
        value={value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => onChange(wholeNumber(e.target.value, value))}
      />
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  )
}

function CrewBoxes({ crew, onChange }) {
  return (
    <div className="space-y-4">
      {CREW_GROUPS.map((g) => (
        <fieldset key={g.title}>
          <legend className="mb-2 text-sm font-semibold text-slate-800">
            {g.title}
            {g.title === 'Technical' && <span className="ml-2 font-normal text-slate-500">total {technicalTotal(crew)}</span>}
          </legend>
          <div className="grid grid-cols-2 items-end gap-3 lg:grid-cols-4">
            {g.keys.map((k) => <Count key={k} label={crewLabel[k]} value={crew[k]} onChange={(v) => onChange(k, v)} />)}
          </div>
        </fieldset>
      ))}
    </div>
  )
}

function TimeBox({ label, value, onChange }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-slate-700">{label}</span>
      <input type="time" className="input" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

function Period({ def, value, savedOn, eventDate, onChange }) {
  const hours = phaseHours(value)
  const problem = value.on ? phaseProblem(value) : ''
  const overnight = hours > 0 && value.endDate !== value.startDate
  const suggest = () => suggestPhase(def.key, { date: eventDate })
  const toggle = (on) => {
    const empty = !value.startDate && !value.endDate && !value.startTime && !value.endTime
    onChange({ on, ...(on && empty && eventDate ? suggest() : {}) })
  }
  return (
    <section className="card p-4 sm:p-5">
      <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-900">
        <input type="checkbox" className="h-4 w-4" checked={value.on} onChange={(e) => toggle(e.target.checked)} />
        {def.label}
      </label>
      {!value.on && (
        <p className={`mt-1 text-sm ${savedOn ? 'font-medium text-red-700' : 'text-slate-500'}`}>
          {savedOn ? `The saved ${def.short.toLowerCase()} will be removed when you save. Tick the box again to keep it.` : 'Tick if it had its own crew.'}
        </p>
      )}
      {value.on && (
        <div className="mt-3 space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {['start', 'end'].map((edge) => (
              <div key={edge} className="contents">
                <label className="block text-sm">
                  <span className="mb-1 block text-slate-700">{edge === 'start' ? 'Starts (date)' : 'Ends (date)'}</span>
                  <DateInput value={value[`${edge}Date`]} onChange={(e) => onChange({ [`${edge}Date`]: e.target.value })} />
                </label>
                <TimeBox label={edge === 'start' ? 'Starts (time)' : 'Ends (time)'} value={value[`${edge}Time`]} onChange={(v) => onChange({ [`${edge}Time`]: v })} />
              </div>
            ))}
          </div>
          <p className="flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
            {hours > 0 && <span className="font-medium text-slate-700">{hoursLabel(hours)}{overnight ? ', runs into the next day' : ''}</span>}
            {eventDate && (
              <button type="button" className="inline-flex items-center gap-1 text-primary-600 hover:underline" onClick={() => onChange(suggest())}>
                <RotateCcw className="h-3 w-3" /> Use suggested times
              </button>
            )}
          </p>
          {problem && <p className="text-sm text-red-600" role="alert">{def.short}: {problem}</p>}
          <CrewBoxes crew={value.crew} onChange={(k, v) => onChange({ crew: { ...value.crew, [k]: v } })} />
          <div className="max-w-xs">
            <Count label="Shifts these numbers add up" placeholder="1" value={value.shifts} onChange={(v) => onChange({ shifts: v })} />
          </div>
        </div>
      )}
    </section>
  )
}

const shown = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDateText(v) : v)
const changeLine = (c) => (c.removed ? `${c.label}: ${shown(c.from)} will be removed` : `${c.label}: ${shown(c.from) || 'empty'} → ${shown(c.to)}`)

function ChangeList({ changes }) {
  return (
    <ul className="max-h-48 space-y-0.5 overflow-y-auto">
      {changes.map((c) => <li key={c.id} className={c.removed ? 'font-medium text-red-700' : ''}>{changeLine(c)}</li>)}
    </ul>
  )
}

function RecordEditor({ event, record, onClose, onFinished, onDirtyChange }) {
  const confirm = useConfirm()
  const [before, setBefore] = useState(record) // the record as the server last had it
  const [draft, setDraft] = useState(() => draftFromRecord(record))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const top = useRef(null)
  const bar = useRef(null)
  const saved = useMemo(() => draftFromRecord(before), [before])
  const changes = useMemo(() => changesBetween(saved, draft), [saved, draft])
  const dirty = changes.length > 0
  const eventDate = dayOf(event)
  const { markSaved } = useUnsavedChanges(dirty) // menu links, Back, closing the tab

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])
  useEffect(() => { top.current?.scrollIntoView({ block: 'nearest' }) }, [])

  // the Save bar sits over the bottom of the screen: a box reached with Tab or Enter is moved clear of it
  const keepInView = (e) => {
    if (!bar.current || bar.current.contains(e.target)) return
    const box = e.target.getBoundingClientRect()
    const cover = bar.current.getBoundingClientRect()
    if (box.bottom > cover.top && box.top < cover.bottom) e.target.scrollIntoView({ block: 'center' })
  }

  const patch = (key, values) => setDraft((d) => ({ ...d, [key]: { ...d[key], ...values } }))
  const hours = clockHours(draft.event.startTime, draft.event.endTime)

  const discardOk = () =>
    confirm({ title: 'Discard your changes?', message: 'The saved record stays as it was.', confirmLabel: 'Discard changes', cancelLabel: 'Keep editing', tone: 'danger' })
  const back = async () => {
    if (!dirty || (await discardOk())) onClose()
  }
  const discard = async () => {
    if (await discardOk()) { setDraft(saved); setError('') }
  }

  /** false (and the screen updated) when someone else saved this record after it was opened here. */
  const stillCurrent = async () => {
    const rows = await api.getPlannerActuals()
    const latest = rows.find((r) => r.eventId === event.id)
    if (sameRecord(before, latest)) return true
    setDraft((d) => rebaseDraft(saved, draftFromRecord(latest), d))
    setBefore(latest)
    setError('Someone else changed this record while you had it open. Their numbers are now shown, with your own edits kept. Check them, then save again.')
    return false
  }

  const write = async (payload, deleted) => {
    setBusy(true)
    setError('')
    try {
      if (!(await stillCurrent())) return
      const after = await api.savePlannerActuals(event.id, payload)
      markSaved()
      await onFinished({ event, before, after, deleted })
    } catch (e) {
      setError(e?.message || 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  const save = async (e) => {
    e.preventDefault()
    if (!dirty || busy) return
    const problem = draftProblem(draft)
    if (problem) { setError(problem); return }
    const removed = changes.filter((c) => c.removed)
    if (removed.length) {
      const all = !hasStoredValues(draft)
      const ok = await confirm({
        title: all ? 'Remove the whole record?' : `Remove ${removed.length} saved value${removed.length === 1 ? '' : 's'}?`,
        message: <ChangeList changes={removed} />,
        confirmLabel: all ? 'Remove record' : 'Save and remove',
        cancelLabel: 'Keep editing',
        tone: 'danger',
      })
      if (!ok) return
    }
    await write(payloadFromDraft(draft), !hasStoredValues(draft))
  }

  const remove = async () => {
    const n = storedCount(saved)
    const ok = await confirm({
      title: `Delete the record for ${event.name}?`,
      message: `This removes ${n === 1 ? 'its 1 saved value' : `all ${n} saved values`}, including any set-up and tear-down. The event and its stock history are not affected.`,
      confirmLabel: 'Delete record',
      cancelLabel: 'Keep record',
      tone: 'danger',
    })
    if (ok) await write(EMPTY_PAYLOAD, true)
  }

  return (
    <form ref={top} noValidate onSubmit={save} onKeyDown={enterFlow} onFocus={keepInView} className="space-y-4">
      <div>
        <button type="button" className="btn-ghost btn-sm -ml-2" onClick={back}><ArrowLeft className="h-4 w-4" /> All events</button>
        <h2 className="text-lg font-semibold text-slate-900">{event.name}</h2>
        <p className="text-sm text-slate-500">
          {formatDate(event.startDate)}{event.location ? `, ${event.location}` : ''} ({event.status}). Leave a box empty if you do not know it.
        </p>
      </div>
      {event.status === 'upcoming' && (
        <p className="notice-info">This event is still upcoming, so predictions will not use it until it is active or completed.</p>
      )}

      <section className="card space-y-4 p-4 sm:p-5">
        <h3 className="font-semibold text-slate-900">Event day</h3>
        <div className="max-w-xs">
          <Count label="Guests per day (head-count)" value={draft.attendance} onChange={(v) => setDraft((d) => ({ ...d, attendance: v }))} />
        </div>
        <CrewBoxes crew={draft.crew} onChange={(k, v) => patch('crew', { [k]: v })} />
        <div className="space-y-2 border-t border-slate-100 pt-4">
          <p className="text-sm font-semibold text-slate-800">Hours, days and shifts <span className="font-normal text-slate-500">(optional)</span></p>
          <div className="grid grid-cols-2 items-end gap-3 lg:grid-cols-4">
            <TimeBox label="Crew worked from" value={draft.event.startTime} onChange={(v) => patch('event', { startTime: v })} />
            <TimeBox label="Crew worked to" value={draft.event.endTime} onChange={(v) => patch('event', { endTime: v })} />
            <Count label="Days the event ran" placeholder="1" value={draft.event.days} onChange={(v) => patch('event', { days: v })} />
            <Count label="Shifts these numbers add up" placeholder="1" value={draft.event.shifts} onChange={(v) => patch('event', { shifts: v })} />
          </div>
          <p className="text-xs text-slate-500">
            {hours !== null ? `${hoursLabel(hours)}. ` : ''}
            The same start and end time counts as 24 hours.{' '}
            Leave shifts at 1 if the numbers are people on duty at once. If they are totals (250 cleaners over 2 shifts on 2 days), enter 4.
          </p>
        </div>
      </section>

      {PHASES.map((def) => (
        <Period key={def.key} def={def} value={draft[def.key]} savedOn={saved[def.key].on} eventDate={eventDate} onChange={(v) => patch(def.key, v)} />
      ))}

      {before && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
          <p className="text-sm text-slate-500">Recorded against the wrong event?</p>
          <button type="button" className="btn-ghost text-red-600 hover:bg-red-50" disabled={busy} onClick={remove}>
            <Trash2 className="h-4 w-4" /> Delete record
          </button>
        </div>
      )}

      {/* always in reach, however far down the form the person is */}
      <div ref={bar} className="sticky bottom-0 z-10 space-y-2 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        {dirty && (
          <details className="text-sm text-slate-600">
            <summary className="cursor-pointer">
              {changes.length} unsaved change{changes.length === 1 ? '' : 's'}
              {changes.some((c) => c.removed) && <span className="font-medium text-red-700"> ({changes.filter((c) => c.removed).length} removing saved values)</span>}
            </summary>
            <div className="mt-1"><ChangeList changes={changes} /></div>
          </details>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-slate-500">{dirty ? '' : 'No changes yet'}</span>
          <div className="flex gap-2">
            {dirty && <button type="button" className="btn-secondary" disabled={busy} onClick={discard}>Discard</button>}
            <button type="submit" className="btn-primary" disabled={!dirty || busy}>
              <Save className="h-4 w-4" /> {busy ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </div>
      </div>
    </form>
  )
}
